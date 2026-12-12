// Résolveur du mail (D-73, D-82) : Stalwart derrière l'Unbound de la stack, avec sa vraie
// configuration. Le réseau de test n'a que des adresses privées : un MX y est livré seulement si sa
// zone est déclarée privée (`private-domain`, témoin), et jamais depuis une zone quelconque.
import { randomUUID } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  startMailWorld,
  startUnbound,
  WireClient,
  type MailWorld,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderUnboundConf, UNBOUND_IMAGE } from '../../ops/stack/mail-out.ts';

const TEMPLATE = join(import.meta.dirname, '../../../infra/stack/unbound.conf');

let world: MailWorld;
let unbound: Awaited<ReturnType<typeof startUnbound>>;

/** Unbound de la stack, plus les zones de test servies par CoreDNS (hors de la racine publique). */
function testConf(): string {
  return [
    renderUnboundConf(readFileSync(TEMPLATE, 'utf8'), '0.0.0.0/0'),
    '    private-domain: "internal."',
    ...['internal.', 'test.'].flatMap((zone) => [
      `    domain-insecure: "${zone}"`,
      `    local-zone: "${zone}" nodefault`,
    ]),
    ...['internal.', 'test.'].flatMap((zone) => [
      'forward-zone:',
      `    name: "${zone}"`,
      `    forward-addr: ${world.dns.address}`,
    ]),
    '',
  ].join('\n');
}

beforeAll(async () => {
  world = await startMailWorld();
  unbound = await startUnbound(world, { image: UNBOUND_IMAGE, conf: testConf() });
  await world.newgate.applyPlan(
    JSON.stringify({
      '@type': 'update',
      object: 'DnsResolver',
      value: {
        '@type': 'Custom',
        servers: {
          0: { protocol: 'udp', address: unbound.address, port: 53 },
        },
      },
    }),
  );
}, 600_000);

afterAll(async () => {
  await unbound.stop();
  await world.close();
}, 120_000);

async function send(to: string, subject: string) {
  const account = await world.newgate.account(randomUUID());
  const client = await WireClient.tls(world.newgate.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    await smtpCommand(client, `AUTH PLAIN ${plainAuth(account.address, account.password)}`);
    expect((await smtpCommand(client, `MAIL FROM:<${account.address}>`)).code).toBe(250);
    expect((await smtpCommand(client, `RCPT TO:<${to}>`)).code).toBe(250);
    const message = `From: <${account.address}>\r\nTo: <${to}>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\n\r\nBonjour.`;
    expect((await smtpData(client, message)).code).toBe(250);
  } finally {
    client.close();
  }
  return account;
}

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined || Date.now() > deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

describe('Unbound of the stack in front of Stalwart', () => {
  it('lets Stalwart deliver to a server it resolves', async () => {
    const subject = `par Unbound ${randomUUID()}`;
    await world.external.account('paul');
    await send('paul@externe.test', subject);
    expect(
      await waitFor(async () =>
        (await world.external.mailbox('paul')).find((raw) => raw.includes(subject)),
      ),
    ).toBeDefined();
  });

  it('never delivers to an MX whose public answer is a private address', async () => {
    // Mailpit accepte tout : sans Unbound, ce message lui arrive (fait 22).
    const resolver = new Resolver();
    resolver.setServers([`127.0.0.1:${String(world.dns.port)}`]);
    const [address = ''] = await resolver.resolve4(world.mailpit.smtpHost);
    expect(address).toMatch(/^(10|172|192)\./);
    await world.dns.set('prive.test', `@ 5 IN MX 10 mx\nmx 5 IN A ${address}`);
    const subject = `vers le réseau privé ${randomUUID()}`;
    const account = await send('dest@prive.test', subject);
    // Échec dit à l'expéditeur : le nom du MX n'a pas d'adresse.
    const bounce = await waitFor(async () =>
      (await account.rawMessages()).find((raw) => raw.includes('dest@prive.test')),
    );
    expect(bounce).toBeDefined();
    expect((await world.mailpit.messages()).filter((raw) => raw.includes(subject))).toEqual([]);
  });
});
