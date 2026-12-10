import { readFileSync } from 'node:fs';
import type { StalwartTestServer } from './stalwart.ts';
import type { TestIssuer } from './stalwart-issuer.ts';

/*
 * Briques mail communes aux faits de Stalwart (stalwart-mail.int.test.ts) et au monde mail de
 * test (mail-world.ts) : permissions du rôle, portées OAuth et compte mail d'un utilisateur.
 */

export const MAIL_SCOPE = {
  mail: 'urn:ietf:params:oauth:scope:mail',
  security: 'urn:stalwart:oauth:scope:security',
} as const;

export const JMAP_CAPABILITY = {
  core: 'urn:ietf:params:jmap:core',
  mail: 'urn:ietf:params:jmap:mail',
  submission: 'urn:ietf:params:jmap:submission',
  stalwart: 'urn:stalwart:jmap',
} as const;

export const COREDNS_IMAGE =
  'coredns/coredns:1.15.0@sha256:0a9d8c8ddf34347eb59aad9a8784f0710de88d6d112726d11d271f9bc6daca26';
export const MAILPIT_IMAGE =
  'axllent/mailpit:v1.34.1@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d';

/** Permissions mail que la tâche 5 donnera au rôle `user` (D-75 : ni POP3, ni Sieve, ni ACL IMAP). */
export const MAIL_PERMISSIONS = [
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
export const MAIL_APP_PERMISSIONS = [
  'authenticate',
  'emailSend',
  ...MAIL_PERMISSIONS.filter((p) => p.startsWith('imap')),
];

/** Le rôle `user` du plan, augmenté des permissions mail. */
export function mailRolePlan(): string {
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

type MethodResponse = [string, Record<string, unknown>, string];

/** Compte mail d'un utilisateur : adresse technique, mot de passe d'application et messages bruts. */
export interface MailAccount {
  userId: string;
  address: string;
  /** Mot de passe d'application au profil « Mail » (IMAP et soumission SMTP). */
  password: string;
  /** Messages bruts du compte (RFC 5322), toutes boîtes confondues. */
  rawMessages(): Promise<string[]>;
}

/**
 * Ouvre (et crée au premier appel) le compte de `userId` : jeton de l'émetteur de test, session
 * JMAP, mot de passe d'application.
 */
export async function openMailAccount(
  server: Pick<StalwartTestServer, 'baseUrl' | 'jmapUrl' | 'technicalDomain'>,
  issuer: Pick<TestIssuer, 'sign'>,
  userId: string,
): Promise<MailAccount> {
  const bearer = async (scope: string) =>
    `Bearer ${await issuer.sign({ sub: userId, aud: 'newgate-stalwart', scope, client_id: 'newgate-core' })}`;

  const jmap = async (authorization: string, using: string[], methodCalls: unknown[]) => {
    const response = await fetch(server.jmapUrl, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ using, methodCalls }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`JMAP ${String(response.status)}: ${text}`);
    return {
      responses: (JSON.parse(text) as { methodResponses: MethodResponse[] }).methodResponses,
      text,
    };
  };

  const primaryAccount = async (authorization: string, capability: string) => {
    const response = await fetch(`${server.baseUrl}/jmap/session`, { headers: { authorization } });
    const body = (await response.json()) as { primaryAccounts: Record<string, string> };
    const id = body.primaryAccounts[capability];
    if (!id) throw new Error(`no primary account for ${capability}`);
    return id;
  };

  const security = await bearer(`${MAIL_SCOPE.security} ${MAIL_SCOPE.mail}`);
  const stalwartId = await primaryAccount(security, JMAP_CAPABILITY.stalwart);
  const created = await jmap(
    security,
    [JMAP_CAPABILITY.core, JMAP_CAPABILITY.stalwart],
    [
      [
        'x:AppPassword/set',
        {
          accountId: stalwartId,
          create: {
            p: {
              description: 'Client mail de test',
              permissions: {
                '@type': 'Replace',
                permissions: Object.fromEntries(MAIL_APP_PERMISSIONS.map((p) => [p, true])),
              },
            },
          },
        },
        's',
      ],
    ],
  );
  const secret = (
    created.responses[0]?.[1].created as Record<string, { secret: string }> | undefined
  )?.p?.secret;
  if (!secret) throw new Error(`AppPassword/set failed: ${created.text}`);

  const mail = await bearer(MAIL_SCOPE.mail);
  const mailId = await primaryAccount(mail, JMAP_CAPABILITY.mail);

  const rawMessages = async () => {
    const result = await jmap(
      mail,
      [JMAP_CAPABILITY.core, JMAP_CAPABILITY.mail],
      [
        ['Email/query', { accountId: mailId }, 'q'],
        [
          'Email/get',
          {
            accountId: mailId,
            '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
            properties: ['blobId'],
          },
          'g',
        ],
      ],
    );
    const list = result.responses[1]?.[1].list as { blobId: string }[] | undefined;
    if (!list) throw new Error(`Email/get failed: ${result.text}`);
    return Promise.all(
      list.map(async ({ blobId }) => {
        const response = await fetch(
          `${server.baseUrl}/jmap/download/${mailId}/${blobId}/message.eml?accept=message/rfc822`,
          { headers: { authorization: mail } },
        );
        if (!response.ok) throw new Error(`download ${String(response.status)}`);
        return response.text();
      }),
    );
  };

  return {
    userId,
    address: `${userId}@${server.technicalDomain}`,
    password: secret,
    rawMessages,
  };
}
