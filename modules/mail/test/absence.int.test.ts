// Réponse d'absence (D-109), contre un vrai Stalwart et une vraie base. Droits, débit et envoi vers un
// autre serveur : tools/compat/mail/absence.int.test.ts.
import { newId } from '@newgate/platform';
import {
  smtpCommand,
  smtpData,
  smtpReply,
  type StalwartMailPorts,
  WireClient,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AbsenceOverError,
  AccountConflictError,
  AccountDisabledError,
  type MailContext,
  MailNotAvailableError,
} from '../src/index.ts';
import { type MailFixture, OPEN_TENANT, startMailClientsFixture } from './support.ts';

let f: MailFixture & { stalwart: StalwartMailPorts };
const PARIS = 'Europe/Paris';
const WAIT = { timeout: 20_000, interval: 300 };
const SILENCE_MS = 4_000;
const pause = () => new Promise((resolve) => setTimeout(resolve, SILENCE_MS));

beforeAll(async () => {
  f = await startMailClientsFixture();
  // Comme en production : `core` est exempté des limites par adresse (fait 13).
  await f.stalwart.applyPlan(
    ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']
      .map((address) =>
        JSON.stringify({
          '@type': 'upsert',
          object: 'AllowedIp',
          matchOn: ['address'],
          value: { docker: { address, reason: 'essais' } },
        }),
      )
      .join('\n'),
  );
  // Les règles antispam se chargent quelques secondes après le démarrage (fait 42).
  await pause();
}, 300_000);

afterAll(async () => {
  await f.close();
});

async function person() {
  const ctx = f.user(OPEN_TENANT);
  const { address } = await f.mail.createAddress(ctx, `a-${newId().slice(-8)}@un.test`, 10);
  return { ctx, address };
}
type Person = Awaited<ReturnType<typeof person>>;

const day = (offset: number) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: PARIS }).format(Date.now() + offset * 86_400_000);
const request = (change: object = {}) => ({
  firstDay: day(0),
  lastDay: day(7),
  timeZone: PARIS,
  subject: 'Absente',
  text: 'Je reviens bientôt.',
  ...change,
});

async function subjectsOf(ctx: MailContext): Promise<string[]> {
  const { methodResponses } = await f.mail.jmap(
    ctx,
    'mail',
    ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
    [
      ['Email/query', {}, 'q'],
      [
        'Email/get',
        {
          '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
          properties: ['subject'],
        },
        'g',
      ],
    ],
  );
  const mails = methodResponses[1] as [string, { list: { subject: string }[] }];
  return mails[1].list.map(({ subject }) => subject);
}

async function write(from: Person, to: Person, subject = 'question') {
  const smtp = await WireClient.tcp(f.stalwart.smtpPort);
  try {
    await smtpReply(smtp);
    await smtpCommand(smtp, 'EHLO mx.externe.test');
    await smtpCommand(smtp, `MAIL FROM:<${from.address}>`);
    expect((await smtpCommand(smtp, `RCPT TO:<${to.address}>`)).code).toBe(250);
    const lines = [
      `From: <${from.address}>`,
      `To: <${to.address}>`,
      `Subject: ${subject}`,
      `Message-ID: <${newId()}@externe.test>`,
      `Date: ${new Date().toUTCString()}`,
      '',
      'Bonjour.',
    ];
    expect((await smtpData(smtp, lines.join('\r\n'))).code).toBe(250);
  } finally {
    smtp.close();
  }
}
const answersTo = async ({ ctx }: Person) =>
  (await subjectsOf(ctx)).filter((subject) => subject === 'Absente').length;

describe('réponse d’absence', () => {
  it('is off until set, answers, then stops and keeps its text', async () => {
    const [alice, bob, carol] = await Promise.all([person(), person(), person()]);
    expect(await f.mail.getAbsence(alice.ctx, PARIS)).toEqual({
      state: 'off',
      firstDay: null,
      lastDay: null,
      subject: '',
      text: '',
    });

    const { timeZone, ...shown } = request();
    expect(await f.mail.setAbsence(alice.ctx, request())).toEqual({ state: 'active', ...shown });
    expect(await f.mail.getAbsence(alice.ctx, timeZone)).toEqual({ state: 'active', ...shown });
    await write(bob, alice);
    await expect.poll(() => answersTo(bob), WAIT).toBe(1);

    await f.mail.stopAbsence(alice.ctx);
    expect(await f.mail.getAbsence(alice.ctx, PARIS)).toEqual({ state: 'off', ...shown });
    await write(carol, alice);
    await expect.poll(() => subjectsOf(alice.ctx), WAIT).toHaveLength(2);
    await pause();
    expect(await answersTo(carol)).toBe(0);
  });

  it('writes nothing when nothing changes: nobody is answered twice', async () => {
    const [alice, bob] = await Promise.all([person(), person()]);
    await f.mail.setAbsence(alice.ctx, request());
    await write(bob, alice);
    await expect.poll(() => answersTo(bob), WAIT).toBe(1);
    await f.mail.setAbsence(alice.ctx, request());
    await write(bob, alice, 'relance');
    await pause();
    expect(await answersTo(bob)).toBe(1);
  });

  it('waits for the first day, and refuses an absence already over', async () => {
    const [alice, bob] = await Promise.all([person(), person()]);
    const later = request({ firstDay: day(2) });
    expect((await f.mail.setAbsence(alice.ctx, later)).state).toBe('planned');
    await write(bob, alice);
    await pause();
    expect(await answersTo(bob)).toBe(0);
    await expect(
      f.mail.setAbsence(alice.ctx, request({ firstDay: day(-3), lastDay: day(-1) })),
    ).rejects.toThrow(AbsenceOverError);
    expect((await f.mail.getAbsence(alice.ctx, PARIS)).firstDay).toBe(day(2));
  });

  it('works beside a redirection, which it does not remove', async () => {
    const [alice, bob, home] = await Promise.all([person(), person(), person()]);
    const { id } = await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: home.address,
      keepCopy: true,
    });
    const code = async () => {
      const { methodResponses } = await f.mail.jmap(
        home.ctx,
        'mail',
        ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
        [
          ['Email/query', {}, 'q'],
          [
            'Email/get',
            {
              '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
              properties: ['bodyValues', 'textBody'],
              fetchTextBodyValues: true,
            },
            'g',
          ],
        ],
      );
      return / : (\d{8})\b/.exec(JSON.stringify(methodResponses))?.[1];
    };
    await expect.poll(code, WAIT).toBeDefined();
    await f.mail.confirmRedirect(alice.ctx, id, (await code()) ?? '');
    await f.mail.setAbsence(alice.ctx, request());

    await write(bob, alice, 'les deux');
    await expect.poll(() => answersTo(bob), WAIT).toBe(1);
    await expect.poll(() => subjectsOf(home.ctx), WAIT).toContain('les deux');
    expect(await subjectsOf(alice.ctx)).toContain('les deux');

    await f.mail.stopAbsence(alice.ctx);
    await write(bob, alice, 'encore suivie');
    await expect.poll(() => subjectsOf(home.ctx), WAIT).toContain('encore suivie');
  });

  it('stops with a suspension, and does not come back by itself', async () => {
    const [alice, bob] = await Promise.all([person(), person()]);
    await f.mail.setAbsence(alice.ctx, request());
    await f.mail.suspendAccount(alice.ctx);
    await write(bob, alice);
    await pause();
    expect(await answersTo(bob)).toBe(0);
    await expect(f.mail.setAbsence(alice.ctx, request())).rejects.toThrow(AccountDisabledError);
    await expect(f.mail.stopAbsence(alice.ctx)).rejects.toThrow(AccountDisabledError);

    await f.mail.resumeAccount(alice.ctx);
    expect((await f.mail.getAbsence(alice.ctx, PARIS)).state).toBe('off');
  });

  it('does not outlive a suspension that happens while it is being written', async () => {
    const alice = await person();
    const other = f.createMail();
    for (let i = 0; i < 4; i++) {
      await Promise.allSettled([
        f.mail.setAbsence(alice.ctx, request({ text: `essai ${String(i)}` })),
        other.suspendAccount(alice.ctx),
      ]);
      await f.mail.resumeAccount(alice.ctx);
      expect((await f.mail.getAbsence(alice.ctx, PARIS)).state).toBe('off');
    }
  });

  it('belongs to one person only, who has an address', async () => {
    const [alice, carol] = await Promise.all([person(), person()]);
    await f.mail.setAbsence(alice.ctx, request());
    expect((await f.mail.getAbsence(carol.ctx, PARIS)).state).toBe('off');
    expect((await f.mail.getAbsence(f.user(), PARIS)).state).toBe('off');
    await f.mail.stopAbsence(carol.ctx);
    expect((await f.mail.getAbsence(alice.ctx, PARIS)).state).toBe('active');
    await expect(f.mail.setAbsence(f.user(), request())).rejects.toThrow(MailNotAvailableError);
    // Le même utilisateur vu d'un autre tenant : jamais son compte.
    await expect(
      f.mail.getAbsence({ ...f.user(), userId: alice.ctx.userId }, PARIS),
    ).rejects.toThrow(AccountConflictError);
  });
});
