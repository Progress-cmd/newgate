import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  imapCommand,
  imapQuote,
  plainAuth,
  proxyV2Header,
  smtpCommand,
  smtpData,
  smtpReply,
  WireClient,
} from './mail-wire.ts';
import {
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
} from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';

/*
 * Faits de la version épinglée de Stalwart pour le mail (tâche 2 du plan 2.2, faits 15 à 25).
 * Contrat de la version, comme stalwart.int.test.ts : une montée de version qui en casse un
 * rouvre la décision liée (D-72 à D-80). Les tests s'exécutent dans l'ordre du fichier : les
 * derniers changent des réglages globaux (DNS, antispam, PROXY).
 */

const SCOPE = {
  mail: 'urn:ietf:params:oauth:scope:mail',
  security: 'urn:stalwart:oauth:scope:security',
} as const;

const CORE = 'urn:ietf:params:jmap:core';
const MAIL = 'urn:ietf:params:jmap:mail';
const SUBMISSION = 'urn:ietf:params:jmap:submission';
const STALWART = 'urn:stalwart:jmap';

const COREDNS_IMAGE =
  'coredns/coredns:1.15.0@sha256:0a9d8c8ddf34347eb59aad9a8784f0710de88d6d112726d11d271f9bc6daca26';
const MAILPIT_IMAGE =
  'axllent/mailpit:v1.34.1@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d';

/** Permissions mail que la tâche 5 donnera au rôle `user` (D-75 : ni POP3, ni Sieve, ni ACL IMAP). */
const MAIL_PERMISSIONS = [
  'emailSend',
  'emailReceive',
  'jmapMailboxGet',
  'jmapMailboxChanges',
  'jmapMailboxQuery',
  'jmapMailboxQueryChanges',
  'jmapMailboxCreate',
  'jmapMailboxUpdate',
  'jmapMailboxDestroy',
  'jmapThreadGet',
  'jmapThreadChanges',
  'jmapEmailGet',
  'jmapEmailChanges',
  'jmapEmailQuery',
  'jmapEmailQueryChanges',
  'jmapEmailCreate',
  'jmapEmailUpdate',
  'jmapEmailDestroy',
  'jmapEmailCopy',
  'jmapEmailImport',
  'jmapEmailParse',
  'jmapSearchSnippetGet',
  'jmapIdentityGet',
  'jmapEmailSubmissionGet',
  'jmapEmailSubmissionChanges',
  'jmapEmailSubmissionQuery',
  'jmapEmailSubmissionQueryChanges',
  'jmapEmailSubmissionCreate',
  'imapAuthenticate',
  'imapAppend',
  'imapCapability',
  'imapId',
  'imapCopy',
  'imapMove',
  'imapCreate',
  'imapDelete',
  'imapEnable',
  'imapExpunge',
  'imapFetch',
  'imapIdle',
  'imapList',
  'imapLsub',
  'imapNamespace',
  'imapRename',
  'imapSearch',
  'imapSort',
  'imapSelect',
  'imapExamine',
  'imapStatus',
  'imapStore',
  'imapSubscribe',
  'imapThread',
] as const;

/** Profil « Mail » d'un mot de passe d'application (D-75) : IMAP et soumission SMTP. */
const MAIL_APP_PERMISSIONS = [
  'authenticate',
  'emailSend',
  ...MAIL_PERMISSIONS.filter((p) => p.startsWith('imap')),
];

/** Le rôle `user` du plan, augmenté des permissions mail. */
function mailRolePlan(): string {
  const template = readFileSync(
    new URL('../../../infra/stalwart/plan.ndjson.tmpl', import.meta.url),
    'utf8',
  );
  const line = template.split('\n').find((l) => l.includes('"object":"Role"'));
  if (!line) throw new Error('no Role in the plan');
  const role = JSON.parse(line) as {
    value: { 'role-user': { enabledPermissions: Record<string, boolean> } };
  };
  for (const permission of MAIL_PERMISSIONS) {
    role.value['role-user'].enabledPermissions[permission] = true;
  }
  return JSON.stringify(role);
}

/** Règles antispam locales minimales (F24) : le score de l'étiquette GTUBE des règles publiées. */
const LOCAL_SPAM_RULES = JSON.stringify({
  SpamTag: [{ '@type': 'Score', score: 1000.0, tag: 'GTUBE_TEST' }],
});
const SPAM_RULES_PATH = '/tmp/newgate-spam-rules.json';

type MethodResponse = [string, Record<string, unknown>, string];

let issuer: TestIssuer;
let server: StalwartTestServer & StalwartMailPorts;

beforeAll(async () => {
  issuer = await createTestIssuer({ publicUrl: MAIL_TEST_ISSUER_URL });
  server = await startStalwartTestServer({
    issuer,
    mail: true,
    extraPlan: mailRolePlan(),
    files: [{ content: LOCAL_SPAM_RULES, target: SPAM_RULES_PATH }],
  });
}, 300_000);

afterAll(async () => {
  await server.stop();
  await issuer.stop();
});

const newUser = () => {
  const userId = randomUUID();
  return { userId, account: `${userId}@${server.technicalDomain}` };
};

const bearer = async (userId: string, scope: string) =>
  `Bearer ${await issuer.sign({ sub: userId, aud: 'newgate-stalwart', scope, client_id: 'newgate-core' })}`;

async function jmap(authorization: string, using: string[], methodCalls: unknown[]) {
  const response = await fetch(server.jmapUrl, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ using, methodCalls }),
  });
  const text = await response.text();
  if (!response.ok) return { status: response.status, responses: [] as MethodResponse[], text };
  const body = JSON.parse(text) as { methodResponses: MethodResponse[] };
  return { status: response.status, responses: body.methodResponses, text };
}

async function accountId(authorization: string, capability: string): Promise<string> {
  const response = await fetch(`${server.baseUrl}/jmap/session`, { headers: { authorization } });
  const body = (await response.json()) as { primaryAccounts: Record<string, string> };
  const id = body.primaryAccounts[capability];
  if (!id) throw new Error(`no primary account for ${capability}`);
  return id;
}

/** Session JMAP mail d'un utilisateur (crée le compte au premier appel). */
async function mailSession(userId: string) {
  const auth = await bearer(userId, SCOPE.mail);
  const id = await accountId(auth, MAIL);
  const call = (methodCalls: unknown[]) => jmap(auth, [CORE, MAIL, SUBMISSION], methodCalls);
  return { auth, accountId: id, call };
}

interface Received {
  subject: string;
  from: string;
  mailboxRoles: string[];
  headers: { name: string; value: string }[];
}

/** Messages du compte (toutes boîtes), avec les rôles de leurs boîtes et leurs en-têtes. */
async function received(userId: string): Promise<Received[]> {
  const { accountId: id, call } = await mailSession(userId);
  const result = await call([
    ['Mailbox/get', { accountId: id, properties: ['role'] }, 'm'],
    ['Email/query', { accountId: id }, 'q'],
    [
      'Email/get',
      {
        accountId: id,
        '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
        properties: ['subject', 'from', 'mailboxIds', 'headers'],
      },
      'g',
    ],
  ]);
  const mailboxes = result.responses[0]?.[1].list as { id: string; role: string | null }[];
  const list = result.responses[2]?.[1].list as
    | {
        subject: string;
        from: { email: string }[] | null;
        mailboxIds: Record<string, boolean>;
        headers: { name: string; value: string }[];
      }[]
    | undefined;
  if (!list) throw new Error(`Email/get failed: ${result.text}`);
  return list.map((email) => ({
    subject: email.subject,
    from: email.from?.[0]?.email ?? '',
    mailboxRoles: Object.keys(email.mailboxIds).map(
      (mailboxId) => mailboxes.find((m) => m.id === mailboxId)?.role ?? '',
    ),
    headers: email.headers,
  }));
}

/** Attend qu'un message de ce sujet arrive (la livraison locale passe par la file). */
async function waitForMessage(userId: string, subject: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (await received(userId)).find((m) => m.subject === subject);
    if (found || Date.now() > deadline) return found;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

const message = (from: string, to: string, subject: string, body = 'Bonjour.') =>
  [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@externe.test>`,
    `Date: ${new Date().toUTCString()}`,
    '',
    body,
  ].join('\r\n');

/** Dépôt sur l'écoute d'entrée (le 25), comme un MTA extérieur. */
async function deliverInbound(to: string, subject: string, client?: WireClient) {
  const connection = client ?? (await WireClient.tcp(server.smtpPort));
  try {
    expect((await smtpReply(connection)).code).toBe(220);
    expect((await smtpCommand(connection, 'EHLO mx.externe.test')).code).toBe(250);
    expect((await smtpCommand(connection, 'MAIL FROM:<>')).code).toBe(250);
    const rcpt = await smtpCommand(connection, `RCPT TO:<${to}>`);
    if (rcpt.code !== 250) return rcpt;
    return await smtpData(connection, message('expediteur@externe.test', to, subject));
  } finally {
    connection.close();
  }
}

/** Soumission authentifiée sur le 465 ; rend la réponse de chaque étape. */
async function submit(opts: {
  user: string;
  secret: string;
  mailFrom: string;
  rcpts: string[];
  headerFrom?: string;
  subject?: string;
}) {
  const client = await WireClient.tls(server.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    const auth = await smtpCommand(client, `AUTH PLAIN ${plainAuth(opts.user, opts.secret)}`);
    if (auth.code !== 235) return { auth, mailFrom: null, rcpts: [], data: null };
    const mailFrom = await smtpCommand(client, `MAIL FROM:<${opts.mailFrom}>`);
    if (mailFrom.code !== 250) return { auth, mailFrom, rcpts: [], data: null };
    const rcpts = [];
    for (const rcpt of opts.rcpts) rcpts.push(await smtpCommand(client, `RCPT TO:<${rcpt}>`));
    if (!rcpts.some((r) => r.code === 250)) return { auth, mailFrom, rcpts, data: null };
    const data = await smtpData(
      client,
      message(
        opts.headerFrom ?? opts.mailFrom,
        opts.rcpts[0] ?? '',
        opts.subject ?? `soumission ${randomUUID()}`,
      ),
    );
    return { auth, mailFrom, rcpts, data };
  } finally {
    client.close();
  }
}

/** Mot de passe d'application aux permissions données (`Replace`), créé par JMAP. */
async function createAppPassword(userId: string, permissions: readonly string[]) {
  const auth = await bearer(userId, `${SCOPE.security} ${SCOPE.mail}`);
  const id = await accountId(auth, STALWART);
  const result = await jmap(
    auth,
    [CORE, STALWART],
    [
      [
        'x:AppPassword/set',
        {
          accountId: id,
          create: {
            p: {
              description: 'Client mail',
              permissions: {
                '@type': 'Replace',
                permissions: Object.fromEntries(permissions.map((p) => [p, true])),
              },
            },
          },
        },
        's',
      ],
    ],
  );
  const created = (
    result.responses[0]?.[1].created as Record<string, { id: string; secret: string }> | undefined
  )?.p;
  if (!created) throw new Error(`AppPassword/set failed: ${result.text}`);
  const destroy = () =>
    jmap(
      auth,
      [CORE, STALWART],
      [['x:AppPassword/set', { accountId: id, destroy: [created.id] }, 'd']],
    );
  return { secret: created.secret, destroy };
}

/** Upsert d'un compte du plan, apparié par son nom (la partie locale `<userId>`). */
const accountPlan = (userId: string, value: Record<string, unknown>) =>
  JSON.stringify({
    '@type': 'upsert',
    object: 'Account',
    matchOn: ['name'],
    value: { a: { '@type': 'User', name: userId, ...value } },
  });

const domainRef = (name: string, value: Record<string, unknown> = {}) =>
  JSON.stringify({
    '@type': 'upsert',
    object: 'Domain',
    matchOn: ['name'],
    value: { dom: { name, ...value } },
  });

describe('fait 15 : SMTP et IMAP compilés sans les fonctions par défaut', () => {
  it('greets on the SMTP, submission and IMAP listeners', async () => {
    const smtp = await WireClient.tcp(server.smtpPort);
    expect((await smtpReply(smtp)).code).toBe(220);
    smtp.close();
    const submission = await WireClient.tls(server.submissionPort);
    expect((await smtpReply(submission)).code).toBe(220);
    submission.close();
    const imap = await WireClient.tls(server.imapPort);
    expect(await imap.until(/^\* OK/)).toMatch(/^\* OK/);
    imap.close();
  });
});

describe('fait 16 : emailReceive gouverne la livraison', () => {
  it('delivers to an account whose role grants emailReceive', async () => {
    const { userId, account } = newUser();
    await mailSession(userId);
    expect((await deliverInbound(account, 'avec emailReceive')).code).toBe(250);
    expect(await waitForMessage(userId, 'avec emailReceive')).toBeDefined();
  });

  it('accepts but never delivers to an account deprived of emailReceive', async () => {
    const { userId, account } = newUser();
    await mailSession(userId);
    await server.applyPlan(
      accountPlan(userId, {
        permissions: { '@type': 'Merge', disabledPermissions: { emailReceive: true } },
      }),
    );
    expect((await deliverInbound(account, 'sans emailReceive')).code).toBe(250);
    expect(await waitForMessage(userId, 'sans emailReceive', 5_000)).toBeUndefined();

    // Contrôle : la permission rendue, le même compte reçoit.
    await server.applyPlan(accountPlan(userId, { permissions: { '@type': 'Inherit' } }));
    expect((await deliverInbound(account, 'emailReceive rendu')).code).toBe(250);
    expect(await waitForMessage(userId, 'emailReceive rendu')).toBeDefined();
  });
});

describe('fait 17 : alias posé par le plan sur un compte de l’annuaire OIDC', () => {
  it('delivers to the alias, keeps it after a new OIDC login, and accepts it for IMAP', async () => {
    const { userId } = newUser();
    await mailSession(userId);
    const local = `prenom.${userId.slice(0, 8)}`;
    await server.applyPlan(
      `${domainRef(server.technicalDomain)}\n${accountPlan(userId, {
        aliases: { 0: { name: local, domainId: '#dom', enable: true } },
      })}`,
    );
    const alias = `${local}@${server.technicalDomain}`;

    // Nouvelle authentification OIDC (synchronisation du compte), puis livraison à l'alias.
    await mailSession(userId);
    expect((await deliverInbound(alias, 'pour l’alias')).code).toBe(250);
    expect(await waitForMessage(userId, 'pour l’alias')).toBeDefined();

    // Mot de passe d'application du profil « Mail », connexion avec l'alias.
    const { secret } = await createAppPassword(userId, MAIL_APP_PERMISSIONS);
    const imap = await WireClient.tls(server.imapPort);
    await imap.until(/^\* OK/);
    const login = await imapCommand(imap, `LOGIN ${imapQuote(alias)} ${imapQuote(secret)}`);
    imap.close();
    expect(login.status, login.text).toBe('OK');
  });
});

describe('fait 18 : identités et contrôle de l’expéditeur en JMAP', () => {
  /** Brouillon puis soumission ; rend la réponse de `EmailSubmission/set`. */
  async function sendJmap(
    userId: string,
    opts: { headerFrom: string; to: string; subject: string; envelopeFrom?: string },
  ) {
    const { accountId: id, call } = await mailSession(userId);
    const setup = await call([
      ['Mailbox/query', { accountId: id, filter: { role: 'drafts' } }, 'm'],
      ['Identity/get', { accountId: id }, 'i'],
    ]);
    const drafts = (setup.responses[0]?.[1].ids as string[])[0] ?? '';
    const identities = setup.responses[1]?.[1].list as { id: string; email: string }[];
    const identity = identities[0];
    if (!identity) throw new Error(`no identity: ${setup.text}`);
    const result = await call([
      [
        'Email/set',
        {
          accountId: id,
          create: {
            e: {
              mailboxIds: { [drafts]: true },
              from: [{ email: opts.headerFrom }],
              to: [{ email: opts.to }],
              subject: opts.subject,
              bodyValues: { b: { value: 'Bonjour.' } },
              textBody: [{ partId: 'b', type: 'text/plain' }],
            },
          },
        },
        'e',
      ],
      [
        'EmailSubmission/set',
        {
          accountId: id,
          create: {
            s: {
              identityId: identity.id,
              emailId: '#e',
              ...(opts.envelopeFrom
                ? {
                    envelope: {
                      mailFrom: { email: opts.envelopeFrom },
                      rcptTo: [{ email: opts.to }],
                    },
                  }
                : {}),
            },
          },
        },
        's',
      ],
    ]);
    const submission: Record<string, unknown> = result.responses[1]?.[1] ?? {};
    return { identities, submission, text: result.text };
  }

  it('lists one identity per address, the technical address included', async () => {
    const { userId, account } = newUser();
    const { accountId: id, call } = await mailSession(userId);
    const result = await call([['Identity/get', { accountId: id }, 'i']]);
    const emails = (result.responses[0]?.[1].list as { email: string }[]).map((i) => i.email);
    expect(emails).toContain(account);
  });

  it('refuses an envelope sender outside the identity (forbiddenFrom)', async () => {
    const alice = newUser();
    const bob = newUser();
    await mailSession(bob.userId);
    const { submission } = await sendJmap(alice.userId, {
      headerFrom: alice.account,
      to: bob.account,
      subject: 'enveloppe usurpée',
      envelopeFrom: bob.account,
    });
    const notCreated = submission.notCreated as Record<string, { type: string }> | undefined;
    expect(notCreated?.s?.type).toBe('forbiddenFrom');
  });

  it('refuses Identity/set for the address of another account', async () => {
    const alice = newUser();
    const bob = newUser();
    await mailSession(bob.userId);
    const { accountId: id, call } = await mailSession(alice.userId);
    const result = await call([
      ['Identity/set', { accountId: id, create: { i: { email: bob.account, name: 'Bob' } } }, 'i'],
    ]);
    const [name, args]: [string, Record<string, unknown>] = [
      result.responses[0]?.[0] ?? '',
      result.responses[0]?.[1] ?? {},
    ];
    // Le rôle n'a pas jmapIdentityCreate : refus de la méthode entière, ou de la création.
    const refused =
      name === 'error' || (args.notCreated as Record<string, unknown> | undefined)?.i !== undefined;
    expect(refused, result.text).toBe(true);
  });

  it('does not check the From header: a forged From is delivered (fact)', async () => {
    const alice = newUser();
    const bob = newUser();
    const carol = newUser();
    await mailSession(bob.userId);
    await mailSession(carol.userId);
    const subject = `From usurpé ${randomUUID()}`;
    const { submission, text } = await sendJmap(alice.userId, {
      headerFrom: bob.account,
      to: carol.account,
      subject,
    });
    expect(submission.created, text).toHaveProperty('s');
    const delivered = await waitForMessage(carol.userId, subject);
    expect(delivered?.from).toBe(bob.account);
  });
});

describe('fait 19 : contrôle de l’expéditeur en SMTP authentifié', () => {
  it('refuses MAIL FROM of another account (mustMatchSender, true by default)', async () => {
    const alice = newUser();
    const bob = newUser();
    await mailSession(bob.userId);
    const { secret } = await createAppPassword(alice.userId, MAIL_APP_PERMISSIONS);
    const result = await submit({
      user: alice.account,
      secret,
      mailFrom: bob.account,
      rcpts: [bob.account],
    });
    expect(result.auth.code).toBe(235);
    expect(result.mailFrom?.code).toBeGreaterThanOrEqual(500);
  });

  it('does not check the From header: a forged From is delivered (fact)', async () => {
    const alice = newUser();
    const bob = newUser();
    const carol = newUser();
    await mailSession(bob.userId);
    await mailSession(carol.userId);
    const { secret } = await createAppPassword(alice.userId, MAIL_APP_PERMISSIONS);
    const subject = `From usurpé en SMTP ${randomUUID()}`;
    const result = await submit({
      user: alice.account,
      secret,
      mailFrom: alice.account,
      headerFrom: bob.account,
      rcpts: [carol.account],
      subject,
    });
    expect(result.data?.code).toBe(250);
    expect((await waitForMessage(carol.userId, subject))?.from).toBe(bob.account);
  });
});

describe('fait 20 : mot de passe d’application du profil « Mail »', () => {
  it('opens IMAP and SMTP submission, but not JMAP', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId, MAIL_APP_PERMISSIONS);
    const imap = await WireClient.tls(server.imapPort);
    await imap.until(/^\* OK/);
    const login = await imapCommand(imap, `LOGIN ${imapQuote(account)} ${imapQuote(secret)}`);
    imap.close();
    expect(login.status, login.text).toBe('OK');

    const basic = `Basic ${Buffer.from(`${account}:${secret}`).toString('base64')}`;
    const result = await jmap(basic, [CORE, MAIL], [['Mailbox/get', { accountId: 'x' }, 'm']]);
    expect(result.status === 200 ? result.text : result.status).not.toMatch(/"list"/);
  });

  it('refuses IMAP to a password without imapAuthenticate', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId, ['authenticate', 'emailSend']);
    const imap = await WireClient.tls(server.imapPort);
    await imap.until(/^\* OK/);
    const status = await imapCommand(imap, `LOGIN ${imapQuote(account)} ${imapQuote(secret)}`).then(
      (login) => login.status,
      () => 'closed',
    );
    imap.close();
    expect(status).not.toBe('OK');
  });

  it('closes an IDLE session at its next event once the password is revoked', async () => {
    const { userId, account } = newUser();
    await mailSession(userId);
    const password = await createAppPassword(userId, MAIL_APP_PERMISSIONS);
    const imap = await WireClient.tls(server.imapPort);
    await imap.until(/^\* OK/);
    expect(
      (await imapCommand(imap, `LOGIN ${imapQuote(account)} ${imapQuote(password.secret)}`)).status,
    ).toBe('OK');
    expect((await imapCommand(imap, 'SELECT INBOX')).status).toBe('OK');
    imap.write('i1 IDLE\r\n');
    await imap.until(/^\+ /);
    await password.destroy();
    // IDLE ne revérifie l'accès qu'à son prochain réveil (événement de la boîte, ou fin d'IDLE) :
    // un nouveau message le réveille, et la session doit se fermer sans annoncer le message.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(imap.closed).toBe(false);
    expect((await deliverInbound(account, 'après la révocation')).code).toBe(250);
    const closedAfter = await imap.waitClosed(15_000);
    const tail = imap.pending();
    imap.close();
    expect(tail).toMatch(/^\* BYE/m);
    expect(tail).not.toMatch(/EXISTS/);
    expect(closedAfter).toBeLessThan(15_000);
  }, 60_000);
});

describe('fait 21 : plafond d’envoi par compte hors Enterprise', () => {
  it('refuses the recipient beyond a per-account daily limit, in SMTP and in JMAP', async () => {
    const sender = newUser();
    // Destinataires distincts : un RCPT répété n'est pas recompté.
    const rcpts = [newUser(), newUser(), newUser(), newUser(), newUser()];
    for (const user of [sender, ...rcpts]) await mailSession(user.userId);
    const rcpt = rcpts[4] ?? sender;
    // Limite de l'étape RCPT (l'expression lit `rcpt`), clé : le compte authentifié.
    await server.applyPlan(
      JSON.stringify({
        '@type': 'upsert',
        object: 'MtaInboundThrottle',
        matchOn: ['description'],
        value: {
          t: {
            enable: true,
            description: `plafond ${sender.userId}`,
            key: { authenticatedAs: true },
            match: { else: `authenticated_as == '${sender.account}' && rcpt != ''` },
            rate: { count: 3, period: 86_400_000 },
          },
        },
      }),
    );
    const { secret } = await createAppPassword(sender.userId, MAIL_APP_PERMISSIONS);
    const result = await submit({
      user: sender.account,
      secret,
      mailFrom: sender.account,
      rcpts: rcpts.slice(0, 4).map((user) => user.account),
    });
    expect(result.rcpts.map((r) => r.code)).toEqual([250, 250, 250, expect.any(Number)]);
    expect(result.rcpts[3]?.code).toBeGreaterThanOrEqual(400);

    // Le webmail soumet par une session SMTP locale : même compteur.
    const { accountId: id, call } = await mailSession(sender.userId);
    const setup = await call([
      ['Mailbox/query', { accountId: id, filter: { role: 'drafts' } }, 'm'],
      ['Identity/get', { accountId: id }, 'i'],
    ]);
    const drafts = (setup.responses[0]?.[1].ids as string[])[0] ?? '';
    const identity = (setup.responses[1]?.[1].list as { id: string }[])[0]?.id ?? '';
    const sent = await call([
      [
        'Email/set',
        {
          accountId: id,
          create: {
            e: {
              mailboxIds: { [drafts]: true },
              from: [{ email: sender.account }],
              to: [{ email: rcpt.account }],
              subject: 'au-delà du plafond',
              bodyValues: { b: { value: 'Bonjour.' } },
              textBody: [{ partId: 'b', type: 'text/plain' }],
            },
          },
        },
        'e',
      ],
      [
        'EmailSubmission/set',
        { accountId: id, create: { s: { identityId: identity, emailId: '#e' } } },
        's',
      ],
    ]);
    // Destinataire refusé : la soumission est créée sans rien mettre en file (`undoStatus`
    // `final`), et le refus est dans `deliveryStatus` (le webmail doit le lire, tâche 11).
    const created = (
      sent.responses[1]?.[1].created as Record<string, { id: string; undoStatus: string }>
    ).s;
    expect(created?.undoStatus, sent.text).toBe('final');
    const status = await call([
      [
        'EmailSubmission/get',
        { accountId: id, ids: [created?.id], properties: ['deliveryStatus'] },
        'g',
      ],
    ]);
    const delivery = (
      status.responses[0]?.[1].list as {
        deliveryStatus: Record<string, { delivered: string; smtpReply: string }>;
      }[]
    )[0]?.deliveryStatus[rcpt.account];
    expect(delivery?.delivered, status.text).toBe('no');
    expect(delivery?.smtpReply).toMatch(/^4\d\d/);
  });
});

describe('fait 22 : MX en boucle locale ou sur une adresse privée', () => {
  let dns: StartedTestContainer;
  let sink: StartedTestContainer;

  beforeAll(async () => {
    sink = await new GenericContainer(MAILPIT_IMAGE)
      .withNetwork(server.network)
      .withEnvironment({ MP_SMTP_BIND_ADDR: '0.0.0.0:25' })
      .withExposedPorts(8025)
      .withWaitStrategy(Wait.forLogMessage(/accessible via/))
      .start();
    const sinkIp = sink.getIpAddress(server.network.getName());
    const zone = (origin: string, mx: string) =>
      [
        `$ORIGIN ${origin}.`,
        `@ 3600 IN SOA ns.${origin}. admin.${origin}. 1 7200 3600 1209600 3600`,
        `@ 3600 IN NS ns.${origin}.`,
        `ns 3600 IN A ${sinkIp}`,
        `@ 3600 IN MX 10 mx.${origin}.`,
        `mx 3600 IN A ${mx}`,
        '',
      ].join('\n');
    dns = await new GenericContainer(COREDNS_IMAGE)
      .withNetwork(server.network)
      .withCopyContentToContainer([
        {
          target: '/Corefile',
          content:
            'prive.test {\n  file /prive.zone\n}\nboucle.test {\n  file /boucle.zone\n}\n. {\n  errors\n}\n',
        },
        { target: '/prive.zone', content: zone('prive.test', sinkIp) },
        { target: '/boucle.zone', content: zone('boucle.test', '127.0.0.1') },
      ])
      .withCommand(['-conf', '/Corefile'])
      .withWaitStrategy(Wait.forLogMessage(/CoreDNS-/))
      .start();
    await server.applyPlan(
      JSON.stringify({
        '@type': 'update',
        object: 'DnsResolver',
        value: {
          '@type': 'Custom',
          servers: {
            0: { protocol: 'udp', address: dns.getIpAddress(server.network.getName()), port: 53 },
          },
        },
      }),
    );
  }, 120_000);

  afterAll(async () => {
    // Retour au résolveur du système avant d'arrêter le DNS de test (les faits suivants
    // livrent en entrée, avec des vérifications DNS).
    await server.applyPlan(
      JSON.stringify({ '@type': 'update', object: 'DnsResolver', value: { '@type': 'System' } }),
    );
    await sink.stop();
    await dns.stop();
  }, 60_000);

  const sinkMessages = async () => {
    const response = await fetch(
      `http://127.0.0.1:${String(sink.getMappedPort(8025))}/api/v1/messages`,
    );
    return ((await response.json()) as { messages: { Subject: string }[] }).messages;
  };

  async function waitSink(subject: string, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if ((await sinkMessages()).some((m) => m.Subject === subject)) return true;
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  it('delivers to an MX on a private address (fact: not refused by Stalwart)', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId, MAIL_APP_PERMISSIONS);
    const subject = `vers une adresse privée ${randomUUID()}`;
    const result = await submit({
      user: account,
      secret,
      mailFrom: account,
      rcpts: ['dest@prive.test'],
      subject,
    });
    expect(result.data?.code).toBe(250);
    expect(await waitSink(subject, 30_000)).toBe(true);
  });

  it('refuses an MX on the loopback address at once, with a bounce to the sender', async () => {
    const { userId, account } = newUser();
    const { secret } = await createAppPassword(userId, MAIL_APP_PERMISSIONS);
    const result = await submit({
      user: account,
      secret,
      mailFrom: account,
      rcpts: ['dest@boucle.test'],
      subject: `vers la boucle locale ${randomUUID()}`,
    });
    expect(result.data?.code).toBe(250);
    // Échec permanent (« host resolves loopback address ») : avis de non-remise immédiat.
    const deadline = Date.now() + 15_000;
    let bounces: Received[] = [];
    while (bounces.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      bounces = await received(userId);
    }
    expect(bounces.length).toBe(1);
    expect(server.logs()).toMatch(/host resolves loopback address/);
  });
});

describe('fait 23 : PROXY v2 seulement depuis les réseaux de confiance de l’écoute', () => {
  const smtpListener = (trusted: Record<string, boolean>) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'NetworkListener',
      matchOn: ['name'],
      value: { smtp: { name: 'smtp', overrideProxyTrustedNetworks: trusted } },
    });

  afterAll(async () => {
    await server.applyPlan(smtpListener({}));
  });

  /** Sous-réseau du réseau Docker du serveur : les connexions de l'hôte viennent de sa passerelle. */
  const testSubnet = () => {
    const result = spawnSync(
      'docker',
      [
        'network',
        'inspect',
        server.network.getName(),
        '--format',
        '{{(index .IPAM.Config 0).Subnet}}',
      ],
      { encoding: 'utf8' },
    );
    return result.stdout.trim();
  };

  it('takes the client address from a PROXY header sent from a trusted network', async () => {
    await server.applyPlan(smtpListener({ [testSubnet()]: true }));
    const { userId, account } = newUser();
    await mailSession(userId);
    const subject = `derrière PROXY ${randomUUID()}`;
    const client = await WireClient.tcp(
      server.smtpPort,
      proxyV2Header('203.0.113.7', 40_000, '198.51.100.1', 25),
    );
    expect((await deliverInbound(account, subject, client)).code).toBe(250);
    const delivered = await waitForMessage(userId, subject);
    const receivedHeaders = delivered?.headers.filter((h) => h.name.toLowerCase() === 'received');
    expect(receivedHeaders?.map((h) => h.value).join('\n')).toContain('203.0.113.7');
  });

  it('never honours a PROXY header sent from an untrusted network', async () => {
    await server.applyPlan(smtpListener({ '192.0.2.0/24': true }));
    const { userId, account } = newUser();
    await mailSession(userId);
    const subject = `PROXY non approuvé ${randomUUID()}`;
    const client = await WireClient.tcp(
      server.smtpPort,
      proxyV2Header('203.0.113.7', 40_000, '198.51.100.1', 25),
    );
    // L'en-tête n'est pas lu comme PROXY : ses octets arrivent comme des commandes SMTP (sa
    // signature contient « QUIT »), et la session se termine sans rien livrer.
    const transcript: string[] = [];
    const outcome = await (async () => {
      transcript.push((await smtpReply(client)).text);
      transcript.push((await smtpCommand(client, 'EHLO mx.externe.test')).text);
      transcript.push((await smtpCommand(client, 'MAIL FROM:<>')).text);
      transcript.push((await smtpCommand(client, `RCPT TO:<${account}>`)).text);
      return (await smtpData(client, message('expediteur@externe.test', account, subject))).code;
    })().catch(() => 'closed');
    client.close();
    expect(transcript.join(''), String(outcome)).toMatch(/^500 /m);
    expect([221, 'closed']).toContain(outcome);
    expect(await waitForMessage(userId, subject, 3_000)).toBeUndefined();
  });
});

describe('fait 24 : antispam sur des règles locales', () => {
  it('scores GTUBE from rules read in a local file', async () => {
    await server.applyPlan(
      JSON.stringify({
        '@type': 'update',
        object: 'SpamSettings',
        value: { enable: true, spamFilterRulesUrl: `file://${SPAM_RULES_PATH}` },
      }),
    );
    const { userId, account } = newUser();
    await mailSession(userId);
    const gtube = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
    // Les règles se chargent par une tâche au démarrage : on réessaie jusqu'au classement.
    const deadline = Date.now() + 30_000;
    let junk = false;
    while (!junk && Date.now() < deadline) {
      await deliverInbound(account, gtube);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      junk = (await received(userId)).some(
        (m) => m.subject === gtube && m.mailboxRoles.includes('junk'),
      );
    }
    expect(junk).toBe(true);
    expect((await deliverInbound(account, 'message ordinaire')).code).toBe(250);
    expect((await waitForMessage(userId, 'message ordinaire'))?.mailboxRoles).toEqual(['inbox']);
    // Aucune requête liée à l'antispam (le téléchargement ASN du premier démarrage est connu, 2.1).
    expect(server.logs()).not.toMatch(/spam-filter|openphish|phishtank|disposable|okutbay/i);
  }, 90_000);
});

describe('fait 25 : zone DNS d’un domaine à DKIM automatique', () => {
  it('gives a zone file with MX, SPF, DKIM, DMARC, MTA-STS and TLS-RPT', async () => {
    await server.applyPlan(
      domainRef('courrier.test', { dkimManagement: { '@type': 'Automatic' } }),
    );
    // Les clés DKIM se créent par une tâche en mode normal.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const zone = await server.withRecovery(async (admin) => {
      const query = await admin.jmap(
        [CORE, STALWART],
        [
          [
            'x:Domain/query',
            { accountId: admin.accountId, filter: { name: 'courrier.test' } },
            'q',
          ],
        ],
      );
      const ids = query[0]?.[1].ids as string[];
      const got = await admin.jmap(
        [CORE, STALWART],
        [['x:Domain/get', { accountId: admin.accountId, ids, properties: ['dnsZoneFile'] }, 'g']],
      );
      return (got[0]?.[1].list as { dnsZoneFile: string }[])[0]?.dnsZoneFile ?? '';
    });
    expect(zone).toMatch(/\bMX\b/);
    expect(zone).toMatch(/v=spf1/);
    expect(zone).toMatch(/v=DKIM1/);
    expect(zone).toMatch(/_dmarc/);
    expect(zone).toMatch(/_mta-sts/);
    expect(zone).toMatch(/_smtp\._tls/);
  }, 120_000);
});
