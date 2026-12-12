// Garde des appels JMAP de core vers Stalwart (D-59, D-60, T17) : par portée, une liste fermée de
// capacités et de méthodes ; le compte vient toujours du jeton, jamais de l'appelant. Stalwart
// refuse déjà ces appels (rôle en liste blanche) : la garde est une seconde barrière.
import { ForbiddenCallError } from './errors.ts';

export const MAIL_SCOPES = ['calendars', 'contacts', 'mail', 'security'] as const;
export type MailScope = (typeof MAIL_SCOPES)[number];

export const CAPABILITIES = {
  core: 'urn:ietf:params:jmap:core',
  calendars: 'urn:ietf:params:jmap:calendars',
  contacts: 'urn:ietf:params:jmap:contacts',
  mail: 'urn:ietf:params:jmap:mail',
  submission: 'urn:ietf:params:jmap:submission',
  stalwart: 'urn:stalwart:jmap',
} as const;

/** Capacité JMAP qui désigne le compte de chaque portée dans `primaryAccounts`. */
export const PRIMARY_CAPABILITY: Readonly<Record<MailScope, string>> = {
  calendars: CAPABILITIES.calendars,
  contacts: CAPABILITIES.contacts,
  mail: CAPABILITIES.mail,
  security: CAPABILITIES.stalwart,
};

const RULES: Readonly<Record<MailScope, { using: readonly string[]; methods: readonly string[] }>> =
  {
    calendars: {
      using: [CAPABILITIES.core, CAPABILITIES.calendars],
      methods: [
        'Calendar/get',
        'Calendar/changes',
        'Calendar/set',
        'CalendarEvent/get',
        'CalendarEvent/changes',
        'CalendarEvent/query',
        'CalendarEvent/queryChanges',
        'CalendarEvent/set',
        'CalendarEvent/parse',
      ],
    },
    contacts: {
      using: [CAPABILITIES.core, CAPABILITIES.contacts],
      methods: [
        'AddressBook/get',
        'AddressBook/changes',
        'AddressBook/set',
        'ContactCard/get',
        'ContactCard/changes',
        'ContactCard/query',
        'ContactCard/queryChanges',
        'ContactCard/set',
        'ContactCard/parse',
      ],
    },
    // Ni copie entre comptes, ni écriture d'identité, ni réponse automatique ou Sieve (D-75, D-76).
    mail: {
      using: [CAPABILITIES.core, CAPABILITIES.mail, CAPABILITIES.submission],
      methods: [
        'Mailbox/get',
        'Mailbox/changes',
        'Mailbox/query',
        'Mailbox/queryChanges',
        'Mailbox/set',
        'Thread/get',
        'Thread/changes',
        'Email/get',
        'Email/changes',
        'Email/query',
        'Email/queryChanges',
        'Email/set',
        'Email/import',
        'Email/parse',
        'SearchSnippet/get',
        'Identity/get',
        'EmailSubmission/get',
        'EmailSubmission/changes',
        'EmailSubmission/query',
        'EmailSubmission/queryChanges',
        'EmailSubmission/set',
      ],
    },
    security: {
      using: [CAPABILITIES.core, CAPABILITIES.stalwart],
      methods: ['x:AppPassword/get', 'x:AppPassword/query', 'x:AppPassword/set'],
    },
  };

/** Appels par requête : `maxCallsInRequest` de Stalwart 1.2.4. */
export const MAX_CALLS = 16;

export type MethodCall = [string, Record<string, unknown>, string];

/** Méthodes qui écrivent un objet partageable (`shareWith`). */
const SHAREABLE = new Set(['Calendar/set', 'AddressBook/set', 'Mailbox/set']);

const ACCOUNT_KEYS = ['accountId', 'fromAccountId', 'toAccountId'] as const;

/** Vrai si un objet (ou un correctif JMAP) touche au partage : `shareWith` ou `shareWith/…`. */
function touchesSharing(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  return Object.entries(value).some(
    ([key, inner]) => key === 'shareWith' || key.startsWith('shareWith/') || touchesSharing(inner),
  );
}

/**
 * Vérifie un lot d'appels pour une portée et rend une copie où chaque appel porte `accountId`
 * égal au compte de l'utilisateur. Lève ForbiddenCallError sans rien envoyer sinon.
 */
export function guardCalls(
  scope: MailScope,
  using: readonly string[],
  methodCalls: readonly unknown[],
  accountId: string,
): MethodCall[] {
  const rules = RULES[scope];
  for (const capability of using) {
    if (!rules.using.includes(capability)) throw new ForbiddenCallError('capacité hors portée');
  }
  if (methodCalls.length === 0 || methodCalls.length > MAX_CALLS) {
    throw new ForbiddenCallError('nombre d’appels');
  }
  return methodCalls.map((call) => {
    if (
      !Array.isArray(call) ||
      call.length !== 3 ||
      typeof call[0] !== 'string' ||
      typeof call[2] !== 'string' ||
      call[1] === null ||
      typeof call[1] !== 'object' ||
      Array.isArray(call[1])
    ) {
      throw new ForbiddenCallError('appel mal formé');
    }
    const [method, rawArgs, callId] = call as [string, Record<string, unknown>, string];
    if (!rules.methods.includes(method)) throw new ForbiddenCallError('méthode hors portée');
    for (const key of ACCOUNT_KEYS) {
      if (key in rawArgs && rawArgs[key] !== accountId) {
        throw new ForbiddenCallError('autre compte');
      }
      // Référence à un résultat précédent (RFC 8620 §3.7) : le compte ne serait connu que de Stalwart.
      if (`#${key}` in rawArgs) throw new ForbiddenCallError('autre compte');
    }
    const args: Record<string, unknown> = { ...rawArgs, accountId };
    if (SHAREABLE.has(method)) {
      if (touchesSharing(args.create) || touchesSharing(args.update)) {
        throw new ForbiddenCallError('partage');
      }
    }
    // Planification iTIP coupée (D-59) : jamais de message aux participants.
    if (method === 'CalendarEvent/set') args.sendSchedulingMessages = false;
    return [method, args, callId];
  });
}
