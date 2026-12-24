// Réponse d'absence (D-109) avec le rôle et les débits du plan, envoyée à un autre serveur (fait 56).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { aliasPlan } from '@newgate/core/admin/mail-addresses';
import {
  type MailWorld,
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  startMailWorld,
  WireClient,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TEMPLATE = readFileSync(
  new URL('../../../infra/stalwart/plan.ndjson.tmpl', import.meta.url),
  'utf8',
);

let world: MailWorld;
const WAIT = { timeout: 30_000, interval: 500 };
const SILENCE_MS = 5_000;
const pause = () => new Promise((resolve) => setTimeout(resolve, SILENCE_MS));

const absente = randomUUID();
const muette = randomUUID();
const ABSENTE = 'absente@newgate.test';
/** Ce compte ne peut rien envoyer (`mailSendPerDay` à 0). */
const MUETTE = 'muette@newgate.test';

beforeAll(async () => {
  world = await startMailWorld();
  for (const zone of ['puits.test', 'autre.test']) {
    await world.dns.set(zone, `@ 5 IN MX 10 ${world.mailpit.smtpHost}.`);
  }
  for (const id of [absente, muette]) await world.newgate.account(id);
  const { ndjson, missing } = aliasPlan(
    {
      technicalDomain: world.newgate.domain,
      domains: ['newgate.test'],
      addresses: { absente: [ABSENTE], muette: [MUETTE] },
    },
    new Map([
      ['absente', { userId: absente, sendPerDay: 50, maxMessageMb: 10 }],
      ['muette', { userId: muette, sendPerDay: 0, maxMessageMb: 10 }],
    ]),
  );
  expect(missing).toEqual([]);
  await world.newgate.applyPlan(ndjson);
  // Les règles antispam se chargent quelques secondes après le démarrage (fait 42).
  await pause();
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

type Args = Record<string, unknown>;
type MethodResponse = [string, Args, string];

const bearer = async (userId: string) =>
  `Bearer ${await world.issuer.sign({
    sub: userId,
    aud: 'newgate-stalwart',
    scope: 'urn:ietf:params:oauth:scope:mail',
    client_id: 'newgate-core',
  })}`;

async function call(authorization: string, method: string, args: Args) {
  const session = await fetch(`${world.newgate.baseUrl}/jmap/session`, {
    headers: { authorization },
  });
  if (!session.ok) return { status: session.status };
  const { primaryAccounts } = (await session.json()) as { primaryAccounts: Record<string, string> };
  const accountId =
    primaryAccounts['urn:ietf:params:jmap:mail'] ?? Object.values(primaryAccounts)[0];
  const response = await fetch(world.newgate.jmapUrl, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({
      using: [
        'urn:ietf:params:jmap:core',
        'urn:ietf:params:jmap:vacationresponse',
        'urn:ietf:params:jmap:sieve',
      ],
      methodCalls: [[method, { accountId, ...args }, 'c']],
    }),
  });
  if (!response.ok) return { status: response.status };
  const { methodResponses } = (await response.json()) as { methodResponses: MethodResponse[] };
  return { status: 200, name: methodResponses[0]?.[0], body: methodResponses[0]?.[1] };
}

const absence = (textBody: string, isEnabled = true) => ({
  update: { singleton: { isEnabled, subject: 'Absente', textBody, fromDate: null, toDate: null } },
});

/** Dépôt anonyme, comme un autre serveur ; l'expéditeur n'est pas vérifié. */
async function drop(from: string, to: string) {
  const smtp = await WireClient.tcp(world.newgate.smtpPort);
  try {
    await smtpReply(smtp);
    await smtpCommand(smtp, 'EHLO mx.puits.test');
    await smtpCommand(smtp, `MAIL FROM:<${from}>`);
    expect((await smtpCommand(smtp, `RCPT TO:<${to}>`)).code).toBe(250);
    const lines = [
      `From: <${from}>`,
      `To: <${to}>`,
      'Subject: question',
      `Message-ID: <${randomUUID()}@puits.test>`,
      `Date: ${new Date().toUTCString()}`,
      '',
      'Bonjour, une question.',
    ];
    expect((await smtpData(smtp, lines.join('\r\n'))).code).toBe(250);
  } finally {
    smtp.close();
  }
}

const answered = async (tag: string) =>
  (await world.mailpit.messages()).filter(
    (raw) => /^Subject: Absente/m.test(raw) && new RegExp(`^To:.*${tag}`, 'm').test(raw),
  );

describe('droits', () => {
  it('opens reading and changing to the user, and nothing else', async () => {
    const token = await bearer(absente);
    expect(await call(token, 'VacationResponse/set', absence('De retour lundi.'))).toMatchObject({
      name: 'VacationResponse/set',
      body: { updated: { singleton: null } },
    });
    expect(await call(token, 'VacationResponse/get', { ids: null })).toMatchObject({
      body: { list: [{ isEnabled: true, textBody: 'De retour lundi.' }] },
    });
    // Le droit de créer un script existe déjà pour les redirections (D-105) ; en lire, non.
    expect((await call(token, 'SieveScript/get', { ids: null })).name).toBe('error');
  });

  it('gives nothing to an app password', async () => {
    const { password, address } = await world.newgate.account(absente);
    // Le mot de passe est bon : il ouvre l'envoi, et rien d'ici.
    const smtp = await WireClient.tls(world.newgate.submissionPort);
    await smtpReply(smtp);
    await smtpCommand(smtp, 'EHLO client.test');
    expect((await smtpCommand(smtp, `AUTH PLAIN ${plainAuth(address, password)}`)).code).toBe(235);
    smtp.close();
    const basic = `Basic ${Buffer.from(`${address}:${password}`).toString('base64')}`;
    const got = await call(basic, 'VacationResponse/set', absence('Volé.'));
    expect(got.status === 200 ? got.name : 'refused').toMatch(/^(error|refused)$/);
    expect(
      (await call(await bearer(absente), 'VacationResponse/get', { ids: null })).body?.list,
    ).toMatchObject([{ textBody: 'De retour lundi.' }]);
  });

  it('takes 2 047 bytes of text and refuses one more', async () => {
    const token = await bearer(muette);
    const set = async (text: string) =>
      Object.keys((await call(token, 'VacationResponse/set', absence(text))).body?.updated ?? {});
    expect(await set('é'.repeat(1023) + 'x')).toEqual(['singleton']);
    expect(await set('é'.repeat(1024))).toEqual([]);
  });
});

describe('fait 56 : plafond et débit', () => {
  it('answers from an account that may not send: the cap does not count it', async () => {
    await call(await bearer(muette), 'VacationResponse/set', absence('Coupée.'));
    await drop('curieux@puits.test', MUETTE);
    await expect.poll(async () => (await answered('curieux')).length, WAIT).toBe(1);
  });

  it('bounds the answers sent to one domain, and leaves the others alone', async () => {
    // Le débit du plan, abaissé pour l'essai.
    const line = TEMPLATE.split('\n').find((entry) => entry.includes('"absence-default"')) ?? '';
    expect(line).toContain('"count":100');
    await world.newgate.applyPlan(line.replace('"count":100', '"count":3'));
    for (let i = 1; i <= 6; i++) await drop(`usurpe-${String(i)}@puits.test`, ABSENTE);
    await expect.poll(async () => (await answered('usurpe-')).length, WAIT).toBe(3);
    await drop('ami@autre.test', ABSENTE);
    await expect.poll(async () => (await answered('ami@autre')).length, WAIT).toBe(1);
    await pause();
    expect(await answered('usurpe-')).toHaveLength(3);
  });
});
