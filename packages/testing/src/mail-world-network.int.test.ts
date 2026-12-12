import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { connect } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMailWorld, testCertificates, type MailWorld } from './mail-world.ts';
import { plainAuth, smtpCommand, smtpData, smtpReply, WireClient } from './mail-wire.ts';

/*
 * Faits 36 à 39 (tâche 15 du plan 2.2) : ce que la stack de production demande à la version
 * épinglée de Stalwart pour le réseau. Certificat lu dans des fichiers et remplacé sous ses pieds,
 * nom annoncé en sortie, résolveur DNS muet.
 */

const HOSTNAME = 'mail.newgate.test';
const CERT_DIR = '/etc/newgate-cert';

let world: MailWorld;
const certificates = testCertificates([HOSTNAME, 'renouvele.newgate.test']);
const pem = (host: string) => {
  const found = certificates.servers.get(host);
  if (!found) throw new Error(`no certificate for ${host}`);
  return found;
};

beforeAll(async () => {
  world = await startMailWorld({
    newgateFiles: [
      { content: pem(HOSTNAME).cert, target: `${CERT_DIR}/tls.crt`, mode: 0o644 },
      { content: pem(HOSTNAME).key, target: `${CERT_DIR}/tls.key`, mode: 0o644 },
    ],
    newgatePlan: [
      {
        '@type': 'create',
        object: 'Certificate',
        value: {
          'cert-mail': {
            certificate: { '@type': 'File', filePath: `${CERT_DIR}/tls.crt` },
            privateKey: { '@type': 'File', filePath: `${CERT_DIR}/tls.key` },
          },
        },
      },
      {
        '@type': 'update',
        object: 'SystemSettings',
        value: { defaultHostname: HOSTNAME, defaultCertificateId: '#cert-mail' },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n'),
  });
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

/** Noms du certificat présenté sur l'IMAP, pour un client qui demande `servername`. */
async function presented(servername?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
      port: world.newgate.imapPort,
      // Lecture du certificat seulement : il est signé par une AC de test.
      // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
      rejectUnauthorized: false,
      ...(servername ? { servername } : {}),
    });
    socket.once('secureConnect', () => {
      const raw = socket.getPeerCertificate().raw;
      socket.destroy();
      resolve(new X509Certificate(raw).subjectAltName);
    });
    socket.once('error', reject);
  });
}

async function submit(subject: string, to: string) {
  const account = await world.newgate.account(randomUUID());
  const client = await WireClient.tls(world.newgate.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    expect(
      (await smtpCommand(client, `AUTH PLAIN ${plainAuth(account.address, account.password)}`))
        .code,
    ).toBe(235);
    expect((await smtpCommand(client, `MAIL FROM:<${account.address}>`)).code).toBe(250);
    expect((await smtpCommand(client, `RCPT TO:<${to}>`)).code).toBe(250);
    const text = `From: <${account.address}>\r\nTo: <${to}>\r\nSubject: ${subject}\r\nMessage-ID: <${randomUUID()}@newgate.test>\r\nDate: ${new Date().toUTCString()}\r\n\r\nBonjour.`;
    expect((await smtpData(client, text)).code).toBe(250);
  } finally {
    client.close();
  }
  return account;
}

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined || Date.now() > deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

describe('fait 36 : nom annoncé réglable (SystemSettings.defaultHostname)', () => {
  it('greets clients with the configured name', async () => {
    const client = await WireClient.tcp(world.newgate.smtpPort);
    expect((await smtpReply(client)).text).toContain(`220 ${HOSTNAME}`);
    client.close();
  });

  it('announces the same name in EHLO to the servers it delivers to', async () => {
    const subject = `nom annoncé ${randomUUID()}`;
    await world.external.account('ehlo');
    await submit(subject, 'ehlo@externe.test');
    const delivered = await waitFor(
      async () => (await world.external.mailbox('ehlo')).find((raw) => raw.includes(subject)),
      30_000,
    );
    expect(delivered?.replace(/\r\n\s+/g, ' ')).toMatch(/^Received: from mail\.newgate\.test /m);
  });
});

describe('fait 37 : certificat lu dans des fichiers', () => {
  it('presents the certificate by name, and by default without SNI', async () => {
    expect(await presented(HOSTNAME)).toBe(`DNS:${HOSTNAME}`);
    expect(await presented()).toBe(`DNS:${HOSTNAME}`);
  });

  it('keeps the old certificate until a restart, then reads the new files', async () => {
    const renewed = pem('renouvele.newgate.test');
    const write = (name: string, content: string) =>
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          '-u',
          '0',
          world.newgate.containerId,
          'sh',
          '-c',
          `cat > ${CERT_DIR}/${name}`,
        ],
        { input: content },
      );
    write('tls.crt', renewed.cert);
    write('tls.key', renewed.key);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    expect(await presented()).toBe(`DNS:${HOSTNAME}`);
    await world.newgate.restart();
    expect(await presented()).toBe('DNS:renouvele.newgate.test');
  });
});

describe('fait 38 : résolveur DNS muet', () => {
  it('defers outgoing mail, keeps local delivery, and recovers with the resolver', async () => {
    const subject = `résolveur muet ${randomUUID()}`;
    await world.external.account('muet');
    const recipient = await world.newgate.account(randomUUID());
    await world.dns.pause();
    let sender;
    try {
      sender = await submit(subject, 'muet@externe.test');
      const local = `local ${randomUUID()}`;
      await submit(local, recipient.address);
      expect(
        await waitFor(
          async () => (await recipient.rawMessages()).find((raw) => raw.includes(local)),
          60_000,
        ),
      ).toBeDefined();
      // Assez long pour épuiser les essais de la première tentative de livraison.
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      expect(world.newgate.logs()).toMatch(/delivery\.mx-lookup-failed/);
      // Échec temporaire : ni livré, ni rendu à l'expéditeur.
      expect(await sender.rawMessages()).toEqual([]);
    } finally {
      await world.dns.resume();
    }
    const delivered = await waitFor(
      async () => (await world.external.mailbox('muet')).find((raw) => raw.includes(subject)),
      240_000,
    );
    expect(delivered).toBeDefined();
    expect(await sender.rawMessages()).toEqual([]);
  }, 400_000);
});
