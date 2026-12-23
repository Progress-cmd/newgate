// Échanges avec l'extérieur simulé (D-79) : envoi et réception entre NewGate et un autre serveur,
// vus des clients (nodemailer, imapflow), et signatures vérifiées par un tiers (mailauth).
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { aliasPlan, type MailAddressesInput } from '@newgate/core/admin/mail-addresses';
import { type DomainZone, mailDns } from '@newgate/core/admin/mail-dns';
import { mailRule } from '@newgate/module-mail';
import {
  type MailAccount,
  JMAP_CAPABILITY,
  MAIL_SCOPE,
  type MailWorld,
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  startMailWorld,
  WireClient,
} from '@newgate/testing';
import { type FetchMessageObject, ImapFlow, type MessageStructureObject } from 'imapflow';
import { authenticate, dkimSign, type DNSResolver } from 'mailauth';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let world: MailWorld;
const ALICE = randomUUID();
const BOB = randomUUID();
const alice = 'alice@newgate.test';
const bob = 'bob@newgate.test';

async function zones(): Promise<DomainZone[]> {
  return world.newgate.withRecovery(async (admin) => {
    const [response] = await admin.jmap(
      ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
      [
        [
          'x:Domain/get',
          { accountId: admin.accountId, ids: null, properties: ['name', 'dnsZoneFile'] },
          'g',
        ],
      ],
    );
    return response?.[1].list as DomainZone[];
  });
}

beforeAll(async () => {
  world = await startMailWorld();
  await world.newgate.account(ALICE);
  await world.newgate.account(BOB);
  const input: MailAddressesInput = {
    technicalDomain: world.newgate.domain,
    domains: ['newgate.test'],
    addresses: { alice: [alice], bob: [bob] },
  };
  const limits = { sendPerDay: 1000, maxMessageMb: 25 };
  const { ndjson } = aliasPlan(
    input,
    new Map([
      ['alice', { userId: ALICE, ...limits }],
      ['bob', { userId: BOB, ...limits }],
    ]),
  );
  await world.newgate.applyPlan(ndjson);

  // Le DNS que `admin mail-dns` demande de publier, publié tel quel ; les clés DKIM arrivent après
  // le démarrage de Stalwart. DMARC durci comme après la période d'observation.
  let dns = mailDns(input, await zones());
  for (let attempt = 1; dns.pending.length > 0 && attempt <= 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    dns = mailDns(input, await zones());
  }
  expect(dns.pending).toEqual([]);
  const own = dns.text.slice(dns.text.indexOf('; newgate.test'), dns.text.indexOf('; dav.'));
  await world.dns.set(
    'newgate.test',
    own
      .replace(`MX 10 ${world.newgate.domain}.`, `MX 10 ${world.newgate.smtpHost}.`)
      .replace('p=none', 'p=reject'),
  );
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

interface Server {
  smtpHost: string;
  submissionPort: number;
  imapPort: number;
}

async function submit(server: Server, user: string, pass: string, message: SendMailOptions) {
  const transport = nodemailer.createTransport({
    host: '127.0.0.1',
    port: server.submissionPort,
    secure: true,
    tls: { ca: world.ca, servername: server.smtpHost },
    auth: { user, pass },
  });
  try {
    return await transport.sendMail({ from: user, ...message });
  } finally {
    transport.close();
  }
}

async function withImap<T>(
  server: Server,
  user: string,
  pass: string,
  run: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const client = new ImapFlow({
    host: '127.0.0.1',
    port: server.imapPort,
    secure: true,
    tls: { ca: world.ca, servername: server.smtpHost },
    auth: { user, pass },
    logger: false,
  });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.logout();
  }
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

async function read(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function attachmentPart(node: MessageStructureObject | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.disposition === 'attachment') return node.part;
  for (const child of node.childNodes ?? []) {
    const found = attachmentPart(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Attend un message (par son sujet) dans `mailbox` et rend sa source et sa pièce jointe. */
async function received(
  server: Server,
  user: string,
  pass: string,
  subject: string,
  mailbox = 'INBOX',
): Promise<{ source: Buffer; attachment: Buffer | null }> {
  return withImap(server, user, pass, async (client) => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const lock = await client.getMailboxLock(mailbox);
      try {
        // Sans quoi une boîte déjà ouverte ne montre pas les messages arrivés depuis.
        await client.noop();
        for await (const message of client.fetch('1:*', {
          envelope: true,
          source: true,
          bodyStructure: true,
          uid: true,
        })) {
          const { envelope, source, bodyStructure, uid }: FetchMessageObject = message;
          if (envelope?.subject !== subject || source === undefined) continue;
          const part = attachmentPart(bodyStructure);
          return { source, attachment: part === undefined ? null : await download(uid, part) };
        }
      } finally {
        lock.release();
      }
      if (Date.now() > deadline) throw new Error(`« ${subject} » jamais reçu par ${user}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    async function download(uid: number, part: string): Promise<Buffer> {
      // imapflow n'admet qu'une commande à la fois par session : une autre lit la partie.
      return withImap(server, user, pass, async (second) => {
        const lock = await second.getMailboxLock(mailbox);
        try {
          const { content } = await second.download(String(uid), part, { uid: true });
          if (content === undefined) throw new Error('partie absente');
          return await read(content);
        } finally {
          lock.release();
        }
      });
    }
  });
}

const file = randomBytes(200_000);
const withFile = (to: string, subject: string): SendMailOptions => ({
  to,
  subject,
  text: 'Voir la pièce jointe.',
  attachments: [{ filename: 'été 2026.bin', content: file }],
});
const account = (userId: string): Promise<MailAccount> => world.newgate.account(userId);

describe('envoi et réception', () => {
  it('delivers from alice to bob, the attachment unchanged', async () => {
    const subject = `interne ${randomUUID()}`;
    await submit(world.newgate, alice, (await account(ALICE)).password, withFile(bob, subject));
    const got = await received(world.newgate, bob, (await account(BOB)).password, subject);
    expect(sha256(got.attachment ?? Buffer.alloc(0))).toBe(sha256(file));
  });

  it('delivers to another server a message it can authenticate: DKIM, SPF and DMARC pass', async () => {
    const subject = `sortant ${randomUUID()}`;
    const x = await world.external.account('x');
    await submit(
      world.newgate,
      alice,
      (await account(ALICE)).password,
      withFile(x.address, subject),
    );
    const got = await received(world.external, x.address, x.password, subject);
    expect(sha256(got.attachment ?? Buffer.alloc(0))).toBe(sha256(file));

    const source = got.source.toString('latin1');
    // Adresse vue par l'autre serveur, pas celle que donne le DNS : SPF compare les deux.
    const [, helo, ip] =
      /^Received: from (\S+) \(.*?\[([\d.]+)\]/m.exec(source.replace(/\r\n[ \t]+/g, ' ')) ?? [];
    expect(ip, source.slice(0, 2_000)).toBeDefined();
    const resolver = new Resolver();
    resolver.setServers([`127.0.0.1:${String(world.dns.port)}`]);
    const result = await authenticate(got.source, {
      ip,
      helo,
      sender: alice,
      mta: 'verificateur.test',
      resolver: ((name: string, type: string) => resolver.resolve(name, type)) as DNSResolver,
    });
    const passing = result.dkim.results.filter((r) => r.status.result === 'pass');
    expect(passing.map((r) => r.signingDomain)).toEqual(['newgate.test', 'newgate.test']);
    expect(new Set(passing.map((r) => r.algo))).toEqual(new Set(['ed25519-sha256', 'rsa-sha256']));
    expect(result.spf && result.spf.status.result).toBe('pass');
    expect(result.dmarc && result.dmarc.status.result).toBe('pass');
    expect(result.dmarc && result.dmarc.policy).toBe('reject');
    // Rien du réseau interne ni du client dans les en-têtes.
    expect(source).not.toContain(ALICE);
  });

  it('receives from another server', async () => {
    const subject = `entrant ${randomUUID()}`;
    const x = await world.external.account('x');
    await submit(world.external, x.address, x.password, withFile(alice, subject));
    const got = await received(world.newgate, alice, (await account(ALICE)).password, subject);
    expect(sha256(got.attachment ?? Buffer.alloc(0))).toBe(sha256(file));
  });
});

/** Session sur le port 25 depuis un client quelconque ; codes de RCPT et de DATA. */
async function inbound(
  mailFrom: string,
  rcpt: string,
  message: string,
): Promise<{ rcpt: number; data: number | null; text: string }> {
  const smtp = await WireClient.tcp(world.newgate.smtpPort);
  try {
    expect((await smtpReply(smtp)).code).toBe(220);
    await smtpCommand(smtp, 'EHLO client.autre.test');
    await smtpCommand(smtp, `MAIL FROM:<${mailFrom}>`);
    const to = await smtpCommand(smtp, `RCPT TO:<${rcpt}>`);
    if (to.code !== 250) return { rcpt: to.code, data: null, text: to.text };
    const data = await smtpData(smtp, message);
    return { rcpt: to.code, data: data.code, text: data.text };
  } finally {
    smtp.close();
  }
}

const plain = (from: string, to: string, subject: string) =>
  [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@autre.test>`,
    `Date: ${new Date().toUTCString()}`,
    '',
    'Bonjour.',
  ].join('\r\n');

describe('entrant refusé pendant la session', () => {
  it('refuses a message that claims to come from alice (DMARC), without any bounce', async () => {
    const subject = `usurpé ${randomUUID()}`;
    const before = (await (await account(ALICE)).rawMessages()).length;
    const result = await inbound('x@autre.test', bob, plain(alice, bob, subject));
    expect(result.rcpt).toBe(250);
    expect(result.data, result.text).toBeGreaterThanOrEqual(500);
    expect((await (await account(BOB)).rawMessages()).some((m) => m.includes(subject))).toBe(false);
    expect(await (await account(ALICE)).rawMessages()).toHaveLength(before);
  });

  it('refuses an unknown recipient and an outside one at RCPT: no open relay', async () => {
    for (const rcpt of ['inconnu@newgate.test', 'x@externe.test', 'x%externe.test@newgate.test']) {
      expect((await inbound('x@autre.test', rcpt, '')).rcpt, rcpt).toBe(550);
    }
    // L'expéditeur annoncé ne donne aucun droit.
    expect((await inbound(alice, 'x@externe.test', '')).rcpt).toBe(550);
  });

  it('files GTUBE as junk, or refuses it', async () => {
    const gtube = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
    // Dans l'objet : Stalwart 1.2.4 ne cherche pas la chaîne dans le corps.
    const result = await inbound('x@autre.test', bob, plain('x@autre.test', bob, gtube));
    if (result.data === 250) {
      const { password } = await account(BOB);
      await received(world.newgate, bob, password, gtube, 'Junk Mail');
    } else {
      expect(result.data).toBeGreaterThanOrEqual(500);
    }
  });

  it('refuses a program as attachment', async () => {
    const subject = `programme ${randomUUID()}`;
    const message = [
      'From: <x@autre.test>',
      `To: <${bob}>`,
      `Subject: ${subject}`,
      `Message-ID: <${randomUUID()}@autre.test>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'Votre facture.',
      '--b',
      'Content-Type: application/octet-stream; name="facture.exe"',
      'Content-Disposition: attachment; filename="facture.exe"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('MZ factice').toString('base64'),
      '--b--',
    ].join('\r\n');
    const result = await inbound('x@autre.test', bob, message);
    expect(result.data, result.text).toBeGreaterThanOrEqual(500);
    expect((await (await account(BOB)).rawMessages()).some((m) => m.includes(subject))).toBe(false);
  });
});

describe('redirection vers un autre serveur (D-105)', () => {
  /** La règle même que pose le module `mail`. */
  async function forward(address: string, to: string): Promise<void> {
    const bearer = await world.issuer.sign({
      sub: ALICE,
      aud: 'newgate-stalwart',
      scope: MAIL_SCOPE.mail,
      client_id: 'newgate-core',
    });
    const headers = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' };
    const session = (await (
      await fetch(`${world.newgate.baseUrl}/jmap/session`, { headers })
    ).json()) as { primaryAccounts: Record<string, string> };
    const response = await fetch(world.newgate.jmapUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        using: Object.values(JMAP_CAPABILITY),
        methodCalls: [
          [
            'x:MailRule/set',
            {
              accountId: session.primaryAccounts[JMAP_CAPABILITY.mail],
              create: {
                r: mailRule(
                  { id: randomUUID(), address, destination: to, keepCopy: true },
                  undefined,
                ),
              },
            },
            's',
          ],
        ],
      }),
    });
    const { methodResponses } = (await response.json()) as {
      methodResponses: [string, { created?: Record<string, unknown> }][];
    };
    expect(methodResponses[0]?.[1].created, JSON.stringify(methodResponses)).toHaveProperty('r');
  }

  it('keeps the DKIM signature of the author valid; junk, a forged sender and a bounce stay home', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    // Un enregistrement TXT se découpe en chaînes de 255 octets au plus.
    const record = [`v=DKIM1; k=rsa; p=${key.slice(0, 200)}`, key.slice(200)];
    // Domaine qu'aucun autre essai n'emploie : Stalwart garde en cache l'absence de politique DMARC.
    await world.dns.set(
      'signe.test',
      [
        `s1._domainkey 5 IN TXT ${record.map((part) => `"${part}"`).join(' ')}`,
        '_dmarc 5 IN TXT "v=DMARC1; p=none"',
        '@ 5 IN TXT "v=spf1 ?all"',
      ].join('\n'),
    );
    const x = await world.external.account('x');
    await forward(alice, x.address);

    const subject = `suivi ${randomUUID()}`;
    const message = Buffer.from(plain('ami@signe.test', alice, subject));
    const signer = {
      signingDomain: 'signe.test',
      selector: 's1',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      algorithm: 'rsa-sha256' as const,
    };
    const signed = await dkimSign(message, {
      signatureData: [signer],
    });
    expect(signed.errors).toEqual([]);
    const sent = await inbound('ami@signe.test', alice, signed.signatures + message.toString());
    expect(sent.data, sent.text).toBe(250);

    const got = await received(world.external, x.address, x.password, subject);
    const resolver = new Resolver();
    resolver.setServers([`127.0.0.1:${String(world.dns.port)}`]);
    const technical = `${ALICE}@${world.newgate.domain}`;
    const result = await authenticate(got.source, {
      ip: '192.0.2.1',
      helo: world.newgate.smtpHost,
      sender: technical,
      mta: 'verificateur.test',
      resolver: ((name: string, type: string) => resolver.resolve(name, type)) as DNSResolver,
    });
    const author = result.dkim.results.filter((r) => r.signingDomain === 'signe.test');
    expect(author.map((r) => r.status.result)).toEqual(['pass']);
    // Le SPF ne peut pas passer après une redirection : DMARC tient par la signature.
    expect(result.dmarc && result.dmarc.status.result).toBe('pass');
    expect(got.source.toString('latin1')).toContain(`Return-Path: <${technical}>`);

    // Ni un indésirable, ni un message sans la signature que son domaine promet, ne repart d'ici.
    const gtube = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
    const forged = `usurpé ${randomUUID()}`;
    for (const kept of [gtube, forged]) {
      const answer = await inbound('ami@signe.test', alice, plain('ami@signe.test', alice, kept));
      expect(answer.data, answer.text).toBe(250);
    }

    // Refus après coup : l'avis revient à l'adresse technique, et n'est pas redirigé à son tour.
    const bounce = `non remis ${randomUUID()}`;
    const back = await inbound('', technical, plain('mailer-daemon@signe.test', technical, bounce));
    expect(back.data, back.text).toBe(250);
    await received(world.newgate, alice, (await account(ALICE)).password, bounce);
    // Témoin signé, envoyé en dernier : une fois arrivé, les autres l'auraient été aussi.
    const witness = `témoin ${randomUUID()}`;
    const last = Buffer.from(plain('ami@signe.test', alice, witness));
    const { signatures } = await dkimSign(last, { signatureData: [signer] });
    expect((await inbound('ami@signe.test', alice, signatures + last.toString())).data).toBe(250);
    await received(world.external, x.address, x.password, witness);
    const there = await x.rawMessages();
    for (const kept of [gtube, forged, bounce]) {
      expect(there.find((m) => m.includes(kept))?.slice(0, 2_500), kept).toBeUndefined();
    }
  });
});

describe('soumission', () => {
  it('refuses alice the address of bob, in the envelope and in From', async () => {
    const { password } = await account(ALICE);
    const subject = `pour un autre ${randomUUID()}`;
    const message = { to: bob, subject, text: 'x' };
    await expect(
      submit(world.newgate, alice, password, { ...message, from: bob }),
    ).rejects.toMatchObject({ responseCode: expect.any(Number) as number });
    await expect(
      submit(world.newgate, alice, password, {
        ...message,
        from: bob,
        envelope: { from: alice, to: bob },
      }),
    ).rejects.toMatchObject({ responseCode: 550 });
    const { password: bobPassword } = await account(BOB);
    const marker = `après ${randomUUID()}`;
    await submit(world.newgate, alice, password, { ...message, subject: marker });
    await received(world.newgate, bob, bobPassword, marker);
    expect((await (await account(BOB)).rawMessages()).some((m) => m.includes(subject))).toBe(false);
  });

  it('refuses a password in clear on 587 before STARTTLS', async () => {
    const { password } = await account(ALICE);
    const smtp = await WireClient.tcp(world.newgate.submissionStartTlsPort);
    try {
      await smtpReply(smtp);
      const ehlo = await smtpCommand(smtp, 'EHLO client.test');
      expect(ehlo.text).toMatch(/STARTTLS/);
      expect(ehlo.text).not.toMatch(/AUTH/);
      const auth = await smtpCommand(smtp, `AUTH PLAIN ${plainAuth(alice, password)}`);
      expect(auth.code).toBeGreaterThanOrEqual(500);
      expect((await smtpCommand(smtp, `MAIL FROM:<${alice}>`)).code).toBeGreaterThanOrEqual(500);
    } finally {
      smtp.close();
    }
  });
});

describe('corpus', () => {
  const dir = new URL('corpus/', import.meta.url);
  it.each(readdirSync(dir).filter((name) => name.endsWith('.eml')))(
    'gives %s back byte for byte over IMAP',
    async (name) => {
      const raw = readFileSync(new URL(name, dir));
      const { password } = await account(ALICE);
      const source = await withImap(world.newgate, alice, password, async (client) => {
        const appended = await client.append('INBOX', raw);
        const uid = appended === false ? undefined : appended.uid;
        const lock = await client.getMailboxLock('INBOX');
        try {
          const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
          return message === false ? undefined : message.source;
        } finally {
          lock.release();
        }
      });
      expect(source?.equals(raw)).toBe(true);
    },
  );
});
