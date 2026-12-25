// Redirections (D-105), contre un vrai Stalwart et une vraie base. La destination est un autre compte
// du même serveur : son courrier est lisible ici. L'envoi vers un autre serveur : tools/compat/mail.
import { newId } from '@newgate/platform';
import {
  JMAP_CAPABILITY,
  smtpCommand,
  smtpData,
  smtpReply,
  type StalwartMailPorts,
  WireClient,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AddressesClosedError,
  AddressRedirectedError,
  type MailContext,
  NotFoundError,
  RedirectCodeError,
  RedirectDestinationError,
} from '../src/index.ts';
import { type MailFixture, OPEN_TENANT, startMailClientsFixture } from './support.ts';

let f: MailFixture & { stalwart: StalwartMailPorts };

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
}, 300_000);

afterAll(async () => {
  await f.close();
});

const WAIT = { timeout: 20_000, interval: 300 };
const sql = (text: string, values: unknown[]) => f.mdb.env.superuser.query(text, values);

async function person(tenant = OPEN_TENANT) {
  const ctx = f.user(tenant);
  const { address, id } = await f.mail.createAddress(ctx, `p-${newId().slice(-8)}@un.test`, 10);
  return { ctx, address, id: id ?? '' };
}
type Person = Awaited<ReturnType<typeof person>>;

/** Messages du compte : objet, texte et rôle du dossier. */
async function mailOf(ctx: MailContext) {
  const { methodResponses } = await f.mail.jmap(
    ctx,
    'mail',
    ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
    [
      ['Mailbox/get', { ids: null, properties: ['role'] }, 'b'],
      ['Email/query', {}, 'q'],
      [
        'Email/get',
        {
          '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
          properties: ['subject', 'mailboxIds', 'bodyValues', 'textBody', 'from'],
          fetchTextBodyValues: true,
        },
        'g',
      ],
    ],
  );
  const [boxes, , mails] = methodResponses as [string, { list: Record<string, unknown>[] }][];
  const roles = new Map(boxes?.[1].list.map(({ id, role }) => [id, role]));
  return (mails?.[1].list ?? []).map((mail) => ({
    subject: String(mail.subject),
    text: Object.values(mail.bodyValues as Record<string, { value: string }>)
      .map(({ value }) => value)
      .join(''),
    from: (mail.from as { email: string }[])[0]?.email,
    folders: Object.keys(mail.mailboxIds as object).map((id) => roles.get(id)),
  }));
}

/** Codes reçus pour cette adresse. Après « : » : l'adresse d'essai peut elle aussi compter huit chiffres. */
const codesOf = async (to: Person, from: string): Promise<string[]> =>
  (await mailOf(to.ctx))
    .filter(({ subject, text }) => subject.startsWith('NewGate') && text.includes(from))
    .flatMap(({ text }) => / : (\d{8})\b/.exec(text)?.[1] ?? []);

/** Attend un code qui n'est pas dans `seen` : celui d'une demande précédente ne vaut plus rien. */
async function codeFor(to: Person, from: string, seen: readonly string[] = []): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      code = (await codesOf(to, from)).find((found) => !seen.includes(found));
      return code;
    }, WAIT)
    .toBeDefined();
  return code ?? '';
}

async function redirected(from: Person, to: Person, keepCopy = true) {
  const seen = await codesOf(to, from.address);
  const { id } = await f.mail.requestRedirect(from.ctx, {
    address: from.address,
    destination: to.address,
    keepCopy,
  });
  return f.mail.confirmRedirect(from.ctx, id, await codeFor(to, from.address, seen));
}

async function drop(to: string, subject: string) {
  const smtp = await WireClient.tcp(f.stalwart.smtpPort);
  try {
    await smtpReply(smtp);
    await smtpCommand(smtp, 'EHLO mx.externe.test');
    await smtpCommand(smtp, 'MAIL FROM:<ami@externe.test>');
    expect((await smtpCommand(smtp, `RCPT TO:<${to}>`)).code).toBe(250);
    const lines = [
      'From: <ami@externe.test>',
      `To: <${to}>`,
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
const foldersOf = async ({ ctx }: Person, subject: string) =>
  (await mailOf(ctx)).filter((mail) => mail.subject === subject).map(({ folders }) => folders);
const redirectOf = async ({ ctx, address }: Person) =>
  (await f.mail.listAddresses(ctx)).items.find((item) => item.address === address)?.redirect;

/** Appel sur les règles du compte, comme Stalwart les voit ; même si le compte est suspendu. */
async function ruleCall(ctx: MailContext, method: string, args: object) {
  const account = `${ctx.userId}@${f.stalwart.technicalDomain}`;
  const { rows } = await sql(
    'select stalwart_account_id as id from mail.accounts where user_id = $1',
    [ctx.userId],
  );
  const response = await fetch(f.stalwart.jmapUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await f.tokens.sign(account, ['mail'])}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      using: Object.values(JMAP_CAPABILITY),
      methodCalls: [[method, { accountId: (rows as { id: string }[])[0]?.id, ...args }, 'r']],
    }),
  });
  const { methodResponses } = (await response.json()) as {
    methodResponses: [string, { list?: { name: string }[]; created?: object }][];
  };
  expect(methodResponses[0]?.[0], JSON.stringify(methodResponses)).toBe(method);
  return methodResponses[0]?.[1];
}
const rulesOf = async (ctx: MailContext) =>
  (await ruleCall(ctx, 'x:MailRule/get', { ids: null }))?.list?.map(({ name }) => name);

describe('demander et confirmer', () => {
  it('forwards nothing before the code, everything after, and says so to the owner', async () => {
    const [alice, bob] = [await person(), await person()];
    const asked = await f.mail.requestRedirect(alice.ctx, {
      address: alice.address.toUpperCase(),
      destination: bob.address,
      keepCopy: true,
    });
    expect(asked).toMatchObject({ destination: bob.address, state: 'pending' });
    expect(await redirectOf(alice)).toEqual(asked);
    const code = await codeFor(bob, alice.address);
    await drop(alice.address, 'avant');
    await expect.poll(() => foldersOf(alice, 'avant'), WAIT).toEqual([['inbox']]);

    const active = await f.mail.confirmRedirect(alice.ctx, asked.id, code);
    expect(active).toEqual({ ...asked, state: 'active' });
    await drop(alice.address, 'après');
    await expect.poll(() => foldersOf(bob, 'après'), WAIT).toEqual([['inbox']]);
    expect(await foldersOf(alice, 'après')).toEqual([['inbox']]);
    expect(await foldersOf(bob, 'avant')).toEqual([]);
    await expect
      .poll(
        async () => (await mailOf(alice.ctx)).some(({ text }) => text.includes(bob.address)),
        WAIT,
      )
      .toBe(true);
  });

  it('never shows the code to the person who asks', async () => {
    const [alice, bob] = [await person(), await person()];
    await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: bob.address,
      keepCopy: true,
    });
    const code = await codeFor(bob, alice.address);
    expect(JSON.stringify(await mailOf(alice.ctx))).not.toContain(code);
    const { rows } = await sql('select * from mail.redirects where address = $1', [alice.address]);
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('refuses a wrong code five times, then even the right one', async () => {
    const [alice, bob] = [await person(), await person()];
    const { id } = await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: bob.address,
      keepCopy: true,
    });
    const code = await codeFor(bob, alice.address);
    const wrong = code === '00000000' ? '00000001' : '00000000';
    for (const attempt of [wrong, wrong, wrong, wrong, wrong, code]) {
      await expect(f.mail.confirmRedirect(alice.ctx, id, attempt)).rejects.toBeInstanceOf(
        RedirectCodeError,
      );
    }
    expect(await redirectOf(alice)).toMatchObject({ state: 'pending' });
  });

  it('refuses an expired code, and one from an earlier request', async () => {
    const [alice, bob] = [await person(), await person()];
    const request = { address: alice.address, destination: bob.address, keepCopy: true };
    const first = await f.mail.requestRedirect(alice.ctx, request);
    const old = await codeFor(bob, alice.address);
    const second = await f.mail.requestRedirect(alice.ctx, request);
    await expect(f.mail.confirmRedirect(alice.ctx, first.id, old)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(f.mail.confirmRedirect(alice.ctx, second.id, old)).rejects.toBeInstanceOf(
      RedirectCodeError,
    );
    const latest = await codeFor(bob, alice.address, [old]);
    await sql("update mail.redirects set code_expires_at = now() - interval '1 s' where id = $1", [
      second.id,
    ]);
    await expect(f.mail.confirmRedirect(alice.ctx, second.id, latest)).rejects.toBeInstanceOf(
      RedirectCodeError,
    );
  });

  it('keeps nothing waiting when the destination refuses the code', async () => {
    const alice = await person();
    await expect(
      f.mail.requestRedirect(alice.ctx, {
        address: alice.address,
        destination: `inconnue-${newId().slice(-8)}@un.test`,
        keepCopy: true,
      }),
    ).rejects.toBeInstanceOf(RedirectDestinationError);
    expect(await redirectOf(alice)).toBeNull();
  });

  it('refuses a closed tenant, an address of someone else and a loop to oneself', async () => {
    const [alice, bob] = [await person(), await person()];
    const other = await f.mail.createAddress(alice.ctx, `p-${newId().slice(-8)}@un.test`, 10);
    const ask = (ctx: MailContext, address: string, destination: string) =>
      f.mail.requestRedirect(ctx, { address, destination, keepCopy: true });
    await expect(ask(f.user(), alice.address, bob.address)).rejects.toBeInstanceOf(
      AddressesClosedError,
    );
    await expect(ask(bob.ctx, alice.address, bob.address)).rejects.toBeInstanceOf(NotFoundError);
    await expect(ask(alice.ctx, alice.address, other.address)).rejects.toBeInstanceOf(
      RedirectDestinationError,
    );
  });
});

describe('une redirection en place', () => {
  it('files in the trash what is forwarded without a copy, and changes that at once', async () => {
    const [alice, bob] = [await person(), await person()];
    const active = await redirected(alice, bob, false);
    await drop(alice.address, 'sans copie');
    await expect.poll(() => foldersOf(bob, 'sans copie'), WAIT).toEqual([['inbox']]);
    expect(await foldersOf(alice, 'sans copie')).toEqual([['trash']]);
    const request = { address: alice.address, destination: bob.address, keepCopy: true };
    expect(await f.mail.requestRedirect(alice.ctx, request)).toEqual({ ...active, keepCopy: true });
    await drop(alice.address, 'avec copie');
    await expect.poll(() => foldersOf(bob, 'avec copie'), WAIT).toEqual([['inbox']]);
    expect(await foldersOf(alice, 'avec copie')).toEqual([['inbox']]);
  });

  it('stops at once, and when another destination is asked for', async () => {
    const [alice, bob, carol] = [await person(), await person(), await person()];
    await redirected(alice, bob);
    await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: carol.address,
      keepCopy: true,
    });
    // Arrivé avant la demande suivante, il n'est pas pris pour le sien.
    await codeFor(carol, alice.address);
    await drop(alice.address, 'changée');
    await expect.poll(() => foldersOf(alice, 'changée'), WAIT).toEqual([['inbox']]);
    const { id } = await redirected(alice, carol);
    await f.mail.stopRedirect(alice.ctx, id);
    expect(await redirectOf(alice)).toBeNull();
    await drop(alice.address, 'arrêtée');
    await expect.poll(() => foldersOf(alice, 'arrêtée'), WAIT).toEqual([['inbox']]);
    // Témoin : une redirection posée ensuite a eu le temps d'arriver, l'ancienne l'aurait eu aussi.
    await redirected(alice, bob);
    await drop(alice.address, 'témoin');
    await expect.poll(() => foldersOf(bob, 'témoin'), WAIT).toEqual([['inbox']]);
    for (const other of [bob, carol]) {
      expect(await foldersOf(other, 'changée')).toEqual([]);
      expect(await foldersOf(other, 'arrêtée')).toEqual([]);
    }
  });

  it('is « not found » for bob (another tenant) and carol (the same tenant)', async () => {
    const [alice, bob, carol] = [await person(), await person(), await person()];
    const { id } = await redirected(alice, bob);
    for (const other of [f.user(), carol.ctx]) {
      await expect(f.mail.stopRedirect(other, id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.mail.confirmRedirect(other, id, '00000000')).rejects.toBeInstanceOf(
        NotFoundError,
      );
    }
    expect(await redirectOf(alice)).toMatchObject({ id, state: 'active' });
    expect(await redirectOf(carol)).toBeNull();
  });

  it('keeps its address from being retired, unlike a request still waiting', async () => {
    const [alice, bob] = [await person(), await person()];
    await f.mail.createAddress(alice.ctx, `p-${newId().slice(-8)}@un.test`, 10);
    const { id } = await redirected(alice, bob);
    await expect(f.mail.retireAddress(alice.ctx, alice.id)).rejects.toBeInstanceOf(
      AddressRedirectedError,
    );
    await f.mail.stopRedirect(alice.ctx, id);
    await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: bob.address,
      keepCopy: true,
    });
    await f.mail.retireAddress(alice.ctx, alice.id);
    expect(await redirectOf(alice)).toBeNull();
  });

  it('is off while the account is suspended, and back afterwards', async () => {
    const [alice, bob] = [await person(), await person()];
    await redirected(alice, bob);
    await f.mail.suspendAccount(alice.ctx);
    await drop(alice.address, 'suspendue');
    await f.mail.resumeAccount(alice.ctx);
    await expect.poll(() => foldersOf(alice, 'suspendue'), WAIT).toEqual([['inbox']]);
    await drop(alice.address, 'reprise');
    await expect.poll(() => foldersOf(bob, 'reprise'), WAIT).toEqual([['inbox']]);
    expect(await foldersOf(bob, 'suspendue')).toEqual([]);
  });

  it('does not outlive a suspension that happens while the addresses are being read', async () => {
    const [alice, bob] = [await person(), await person()];
    await redirected(alice, bob);
    const reading = { on: true };
    const reader = (async () => {
      while (reading.on) await f.mail.listAddresses(alice.ctx).catch(() => undefined);
    })();
    const other = f.createMail();
    await other.suspendAccount(alice.ctx);
    reading.on = false;
    await reader;
    expect(await rulesOf(alice.ctx)).toEqual([]);
  });

  it('removes a rule no row knows, and leaves alone one of another name', async () => {
    const [alice, bob] = [await person(), await person()];
    const { id } = await redirected(alice, bob);
    const mine = {
      name: 'à moi',
      isEnabled: true,
      conditions: { matchAll: { 0: { '@type': 'SpamScore', percent: 99 } } },
      actions: { redirect: { addresses: { [bob.address]: true }, keepCopy: true } },
    };
    const set = await ruleCall(alice.ctx, 'x:MailRule/set', { create: { r: mine } });
    expect(set?.created).toHaveProperty('r');
    // Comme après une restauration plus ancienne que la confirmation.
    await sql('delete from mail.redirects where id = $1', [id]);
    expect(await redirectOf(alice)).toBeNull();
    expect(await rulesOf(alice.ctx)).toEqual(['à moi']);
  });

  it('never leaves a rule behind when a code and a retirement cross', async () => {
    const [alice, bob] = [await person(), await person()];
    await f.mail.createAddress(alice.ctx, `p-${newId().slice(-8)}@un.test`, 10);
    const { id } = await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: bob.address,
      keepCopy: true,
    });
    const code = await codeFor(bob, alice.address);
    await Promise.allSettled([
      f.mail.confirmRedirect(alice.ctx, id, code),
      f.mail.retireAddress(alice.ctx, alice.id),
    ]);
    const { rows } = await sql('select 1 from mail.redirects where id = $1', [id]);
    expect(await rulesOf(alice.ctx)).toHaveLength(rows.length);
  });

  it('writes the notice once, even when the first try could not', async () => {
    const [alice, bob] = [await person(), await person()];
    const { id } = await redirected(alice, bob);
    const notices = async () =>
      (await mailOf(alice.ctx)).filter(({ text }) => text.includes(bob.address)).length;
    expect(await notices()).toBe(1);
    await sql('update mail.redirects set notified_at = null where id = $1', [id]);
    await f.mail.listAddresses(alice.ctx);
    await f.mail.listAddresses(alice.ctx);
    expect(await notices()).toBe(2);
  });

  it('comes back on the next list when Stalwart never got the rule', async () => {
    const [alice, bob] = [await person(), await person()];
    const { id } = await f.mail.requestRedirect(alice.ctx, {
      address: alice.address,
      destination: bob.address,
      keepCopy: true,
    });
    await sql(
      `update mail.redirects set state = 'active', code_hash = null, code_expires_at = null where id = $1`,
      [id],
    );
    expect(await redirectOf(alice)).toMatchObject({ state: 'active' });
    await drop(alice.address, 'reposée');
    await expect.poll(() => foldersOf(bob, 'reposée'), WAIT).toEqual([['inbox']]);
  });
});

it('still lists the addresses of a full mailbox, where the notice cannot be written (D-120)', async () => {
  const [from, to] = [await person(), await person()];
  await redirected(from, to);
  await sql('update mail.redirects set notified_at = null where user_id = $1', [from.ctx.userId]);
  await f.createMail(undefined, () => Promise.resolve(1)).getSpace(from.ctx);
  expect(await redirectOf(from)).toMatchObject({ state: 'active', destination: to.address });
});

it('confirms a redirect of a full mailbox, and writes the notice once there is room (D-120)', async () => {
  const [from, to] = [await person(), await person()];
  const { id } = await f.mail.requestRedirect(from.ctx, {
    address: from.address,
    destination: to.address,
    keepCopy: true,
  });
  const code = await codeFor(to, from.address);
  await f.createMail(undefined, () => Promise.resolve(1)).getSpace(from.ctx);
  expect(await f.mail.confirmRedirect(from.ctx, id, code)).toMatchObject({ state: 'active' });
  const notices = async () =>
    (await mailOf(from.ctx)).filter(({ text }) => text.includes(to.address)).length;
  expect(await notices()).toBe(0);
  await f.createMail().getSpace(from.ctx);
  await f.mail.listAddresses(from.ctx);
  expect(await notices()).toBe(1);
});
