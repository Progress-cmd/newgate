import { spawnSync } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMailWorld, type MailWorld } from './mail-world.ts';
import {
  imapCommand,
  imapQuote,
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  WireClient,
} from './mail-wire.ts';

/*
 * Le monde mail de test (tâche 4 du plan 2.2) : le Stalwart de NewGate, un Stalwart « externe »
 * (`externe.test`), CoreDNS pour les zones de test et Mailpit comme puits, sur un réseau Docker
 * dédié. Les échanges entre les deux Stalwart passent par le MX des zones et un TLS vérifié
 * (AC de test reconnue par les deux).
 */

let world: MailWorld;

beforeAll(async () => {
  world = await startMailWorld();
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

const message = (from: string, to: string, subject: string) =>
  [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@monde.test>`,
    `Date: ${new Date().toUTCString()}`,
    '',
    'Bonjour.',
  ].join('\r\n');

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined || Date.now() > deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Soumission authentifiée sur le 465 du Stalwart de NewGate. */
async function submit(user: string, password: string, to: string, subject: string) {
  const client = await WireClient.tls(world.newgate.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    expect((await smtpCommand(client, `AUTH PLAIN ${plainAuth(user, password)}`)).code).toBe(235);
    expect((await smtpCommand(client, `MAIL FROM:<${user}>`)).code).toBe(250);
    expect((await smtpCommand(client, `RCPT TO:<${to}>`)).code).toBe(250);
    expect((await smtpData(client, message(user, to, subject))).code).toBe(250);
  } finally {
    client.close();
  }
}

describe('monde mail de test', () => {
  it('serves the test zones from CoreDNS, and zones set by the test', async () => {
    const resolver = new Resolver();
    resolver.setServers([`127.0.0.1:${String(world.dns.port)}`]);
    // Node 24 ajoute `type: 'MX'` à chaque enregistrement, Node 22 non.
    expect(await resolver.resolveMx('externe.test')).toEqual([
      expect.objectContaining({ exchange: 'mx.externe.internal', priority: 10 }),
    ]);
    expect(await resolver.resolveMx('newgate.test')).toEqual([
      expect.objectContaining({ exchange: 'mx.newgate.internal', priority: 10 }),
    ]);
    await world.dns.set('exemple.test', 'txt 300 IN TXT "v=spf1 -all"');
    expect(await resolver.resolveTxt('txt.exemple.test')).toEqual([['v=spf1 -all']]);
    await world.dns.set('exemple.test', 'txt 300 IN TXT "v=spf1 mx -all"');
    expect(await resolver.resolveTxt('txt.exemple.test')).toEqual([['v=spf1 mx -all']]);
  });

  it('reads in IMAP a message dropped in SMTP on the external server', async () => {
    const x = await world.external.account('x');
    expect(x.address).toBe('x@externe.test');
    const subject = `dépôt externe ${randomUUID()}`;
    const smtp = await WireClient.tcp(world.external.smtpPort);
    try {
      expect((await smtpReply(smtp)).code).toBe(220);
      expect((await smtpCommand(smtp, 'EHLO autre.test')).code).toBe(250);
      expect((await smtpCommand(smtp, 'MAIL FROM:<>')).code).toBe(250);
      expect((await smtpCommand(smtp, `RCPT TO:<${x.address}>`)).code).toBe(250);
      expect((await smtpData(smtp, message('a@autre.test', x.address, subject))).code).toBe(250);
    } finally {
      smtp.close();
    }

    const raw = await waitFor(async () =>
      (await world.external.mailbox('x')).find((m) => m.includes(subject)),
    );
    expect(raw).toBeDefined();

    const imap = await WireClient.tls(world.external.imapPort);
    try {
      await imap.until(/^\* OK/m, 10_000);
      const login = await imapCommand(
        imap,
        `LOGIN ${imapQuote(x.address)} ${imapQuote(x.password)}`,
      );
      expect(login.status).toBe('OK');
      expect((await imapCommand(imap, 'SELECT INBOX')).status).toBe('OK');
      const fetched = await imapCommand(imap, 'FETCH 1:* (BODY.PEEK[HEADER.FIELDS (SUBJECT)])');
      expect(fetched.status).toBe('OK');
      expect(fetched.text).toContain('dépôt externe');
    } finally {
      imap.close();
    }
  });

  it('delivers from NewGate to the external server through the MX of the zone, over verified TLS', async () => {
    const x = await world.external.account('x');
    const alice = await world.newgate.account(randomUUID());
    const subject = `vers l'externe ${randomUUID()}`;
    await submit(alice.address, alice.password, x.address, subject);
    const raw = await waitFor(async () =>
      (await world.external.mailbox('x')).find((m) => m.includes(subject)),
    );
    expect(raw).toBeDefined();
    // En-tête Received du Stalwart externe : session reçue en TLS (certificat vérifié, sinon
    // Stalwart ne livre pas : échec temporaire en TLS facultatif).
    expect(raw).toMatch(/TLSv1\.[23]/);
  });

  it('delivers to Mailpit a domain whose MX is the sink', async () => {
    await world.dns.set('puits.test', `@ 300 IN MX 10 ${world.mailpit.smtpHost}.`);
    const alice = await world.newgate.account(randomUUID());
    const subject = `vers le puits ${randomUUID()}`;
    await submit(alice.address, alice.password, 'y@puits.test', subject);
    const raw = await waitFor(async () =>
      (await world.mailpit.messages()).find((m) => m.includes(subject)),
    );
    expect(raw).toBeDefined();
  });

  it('close() leaves no container and no network behind', async () => {
    const containers = world.containerIds();
    const network = world.network.getName();
    expect(containers.length).toBeGreaterThanOrEqual(6);
    await world.close();
    for (const id of containers) {
      expect(spawnSync('docker', ['inspect', id]).status, id).not.toBe(0);
    }
    expect(spawnSync('docker', ['network', 'inspect', network]).status).not.toBe(0);
  });
});
