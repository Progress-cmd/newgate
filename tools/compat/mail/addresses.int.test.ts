// Adresses lisibles (D-74) de bout en bout : plan d'`admin mail-addresses` appliqué à un vrai
// Stalwart, livraison et connexion IMAP par alias, zones DNS et autoconfiguration.
import { randomUUID } from 'node:crypto';
import {
  aliasPlan,
  type CreatedMailAddress,
  type MailAddressesInput,
} from '@newgate/core/admin/mail-addresses';
import { type DomainZone, mailDns } from '@newgate/core/admin/mail-dns';
import {
  imapCommand,
  imapQuote,
  type MailWorld,
  smtpCommand,
  smtpData,
  smtpReply,
  startMailWorld,
  WireClient,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let world: MailWorld;
const ALICE = randomUUID();
const BOB = randomUUID();

const input = (over: Partial<MailAddressesInput> = {}): MailAddressesInput => ({
  technicalDomain: world.newgate.domain,
  domains: ['nouveau.test', 'newgate.test'],
  addresses: {
    alice: ['alice@nouveau.test', 'alice@newgate.test', 'contact@nouveau.test'],
    bob: ['bob@nouveau.test'],
  },
  ...over,
});

const LIMITS = { sendPerDay: 50, maxMessageMb: 10 };

const apply = async (value: MailAddressesInput, created: CreatedMailAddress[] = []) => {
  const { ndjson, missing } = aliasPlan(
    value,
    new Map([
      ['alice', { userId: ALICE, ...LIMITS }],
      ['bob', { userId: BOB, ...LIMITS }],
    ]),
    created,
  );
  expect(missing).toEqual([]);
  await world.newgate.applyPlan(ndjson);
};

beforeAll(async () => {
  world = await startMailWorld();
  // Première connexion des deux utilisateurs : leurs comptes existent avant les adresses.
  await world.newgate.account(ALICE);
  await world.newgate.account(BOB);
  await apply(input());
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

/** Dépose un message sur le 25 de NewGate ; rend le code du RCPT et le sujet. */
async function drop(to: string) {
  const subject = `pour ${randomUUID()}`;
  const smtp = await WireClient.tcp(world.newgate.smtpPort);
  try {
    expect((await smtpReply(smtp)).code).toBe(220);
    await smtpCommand(smtp, 'EHLO client.autre.test');
    await smtpCommand(smtp, 'MAIL FROM:<x@autre.test>');
    const { code } = await smtpCommand(smtp, `RCPT TO:<${to}>`);
    if (code === 250) {
      const message = [
        'From: <x@autre.test>',
        `To: <${to}>`,
        `Subject: ${subject}`,
        `Message-ID: <${randomUUID()}@autre.test>`,
        `Date: ${new Date().toUTCString()}`,
        '',
        'Bonjour.',
      ].join('\r\n');
      expect((await smtpData(smtp, message)).code).toBe(250);
    }
    return { code, subject };
  } finally {
    smtp.close();
  }
}

async function received(userId: string, subject: string): Promise<boolean> {
  const account = await world.newgate.account(userId);
  const deadline = Date.now() + 30_000;
  for (;;) {
    if ((await account.rawMessages()).some((m) => m.includes(subject))) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe('adresses lisibles', () => {
  it('delivers to the new and the old domain, and refuses an undeclared address', async () => {
    for (const to of ['alice@nouveau.test', 'alice@newgate.test', 'contact@nouveau.test']) {
      const { code, subject } = await drop(to);
      expect(code, to).toBe(250);
      expect(await received(ALICE, subject), to).toBe(true);
    }
    expect((await drop('bob@newgate.test')).code).toBe(550);
  });

  it('signs in over IMAP with a readable address and an app password', async () => {
    const { password } = await world.newgate.account(ALICE);
    const login = async (user: string) => {
      const imap = await WireClient.tls(world.newgate.imapPort);
      try {
        await imap.until(/^\* OK/m, 10_000);
        return (await imapCommand(imap, `LOGIN ${imapQuote(user)} ${imapQuote(password)}`)).status;
      } finally {
        imap.close();
      }
    };
    expect(await login('alice@nouveau.test')).toBe('OK');
    expect(await login('alice@newgate.test')).toBe('OK');
    expect(await login('bob@nouveau.test')).not.toBe('OK');
  });

  it('moves an address from one user to another in a single plan', async () => {
    await apply(
      input({
        addresses: {
          // Bob passe avant Alice dans le fichier, alors qu'Alice détient encore l'adresse.
          bob: ['bob@nouveau.test', 'contact@nouveau.test'],
          alice: ['alice@nouveau.test', 'alice@newgate.test'],
        },
      }),
    );
    const { code, subject } = await drop('contact@nouveau.test');
    expect(code).toBe(250);
    expect(await received(BOB, subject)).toBe(true);
    const alice = await world.newgate.account(ALICE);
    expect((await alice.rawMessages()).some((m) => m.includes(subject))).toBe(false);
  });

  it('keeps an address created in the app from one deployment to the next (D-105)', async () => {
    const created = { address: 'boutique@nouveau.test', userId: BOB, live: true, ...LIMITS };
    // Deux déploiements : le premier la pose, le second vide puis repose chaque liste.
    for (let deployment = 0; deployment < 2; deployment++) {
      await apply(input(), [created]);
      const { code, subject } = await drop(created.address);
      expect(code).toBe(250);
      expect(await received(BOB, subject)).toBe(true);
    }
    await apply(input());
    expect((await drop(created.address)).code).toBe(550);
  });

  it('gives the DNS records to publish from the zones of Stalwart', async () => {
    const zones = await world.newgate.withRecovery(async (admin) => {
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
    const { text, pending } = mailDns(input(), zones);
    expect(pending).toEqual([]);
    for (const domain of input().domains) {
      expect(text).toContain(`${domain}. IN MX 10 ${world.newgate.domain}.`);
      expect(text).toContain(`${domain}. IN TXT "v=spf1 mx -all"`);
      expect(text).toMatch(
        new RegExp(`_domainkey\\.${domain.replace('.', '\\.')}\\. IN TXT .*k=ed25519`),
      );
      expect(text).toContain(`_dmarc.${domain}. IN TXT "v=DMARC1; p=none;`);
    }
    expect(text).toContain(`${world.newgate.domain}. IN MX 10 ${world.newgate.domain}.`);
  });

  it('serves the Thunderbird configuration: 993 and 465 over TLS, the address as user name', async () => {
    for (const path of ['/mail/config-v1.1.xml', '/.well-known/autoconfig/mail/config-v1.1.xml']) {
      const response = await fetch(
        `${world.newgate.baseUrl}${path}?emailaddress=alice@nouveau.test`,
      );
      expect(response.status).toBe(200);
      const xml = await response.text();
      const servers = [
        ...xml.matchAll(
          /<(?:incoming|outgoing)Server type="(\w+)">\s*<hostname>([^<]+)<\/hostname>\s*<port>(\d+)<\/port>\s*<socketType>(\w+)<\/socketType>\s*<username>([^<]+)</g,
        ),
      ].map((m) => m.slice(1));
      expect(servers).toEqual([
        ['imap', world.newgate.domain, '993', 'SSL', '%EMAILADDRESS%'],
        ['smtp', world.newgate.domain, '465', 'SSL', '%EMAILADDRESS%'],
      ]);
    }
  });
});
