// Cas d'usage du module mail (D-57 à D-62) : seul module à parler à Stalwart. Le compte vient
// toujours du contexte authentifié (tenant et utilisateur), jamais d'une saisie.
import {
  type ModuleDatabase,
  newId,
  parseTenantId,
  publishEvent,
  type TenantId,
} from '@newgate/platform';
import { z } from 'zod';
import { CAPABILITIES, guardCalls, type MailScope, PRIMARY_CAPABILITY } from '../domain/calls.ts';
import {
  type Absence,
  type AbsenceRequest,
  absenceRequest,
  absenceView,
  windowOf,
} from '../domain/absence.ts';
import { readAbsence, stopAbsence, writeAbsence } from '../infra/absence.ts';
import {
  AbsenceOverError,
  AccountConflictError,
  AccountDisabledError,
  AppPasswordLimitError,
  MailNotAvailableError,
  NotFoundError,
  StalwartUnavailableError,
} from '../domain/errors.ts';
import { ACCOUNT_PROVISIONED } from '../events.ts';
import * as accounts from '../infra/accounts.ts';
import { createAddressDirectory } from '../infra/address-directory.ts';
import * as addressTable from '../infra/addresses.ts';
import { createPerAccount } from '../infra/per-account.ts';
import type { CalendarCollections, CalendarProps } from '../infra/calendar-collections.ts';
import type { JmapBlob, JmapCallOptions, JmapClient } from '../infra/jmap-client.ts';
import { ADDRESS_SERVICE_ID, type TokenIssuer } from '../infra/token-issuer.ts';
import { createAddresses, type MailAddress } from './addresses.ts';
import {
  type AllowCode,
  createRedirects,
  type MailRedirect,
  type RedirectRequest,
} from './redirects.ts';
import { applyRedirectRules, fileNotice, type RedirectRule } from '../infra/redirect-rules.ts';
import { createServiceMailer } from '../infra/service-mailer.ts';

export const MAIL_MODULE = 'mail';

/** Utilisateur authentifié : tenant et identifiant viennent du jeton (requireAuth, identity). */
export interface MailContext {
  tenantId: TenantId;
  userId: string;
}

export interface MailAccount {
  /** `<userId>@<domaine technique>` : identifiant DAV (E6). */
  accountName: string;
  /** Identifiant JMAP du compte dans Stalwart. */
  accountId: string;
}

/** Durée pendant laquelle une place mesurée est gardée ; moins près du plein, où l'on fait de la place. */
const SPACE_TTL_MS = 5 * 60_000;
const NEARLY_FULL_TTL_MS = 15_000;
export interface MailSpace {
  usedBytes: number;
  limitBytes: number;
}

export interface MailApi {
  /** Compte Stalwart de l'utilisateur, créé au premier appel avec son agenda et son carnet. */
  ensureAccount(ctx: MailContext): Promise<MailAccount>;
  /**
   * Appels JMAP sur le seul compte de l'utilisateur, avec un jeton dérivé d'une portée. Les appels
   * sont vérifiés avant l'envoi (guardCalls) ; leur `accountId` est posé par mail.
   */
  jmap(
    ctx: MailContext,
    scope: MailScope,
    using: readonly string[],
    methodCalls: readonly unknown[],
    opts?: JmapCallOptions,
  ): Promise<{ methodResponses: unknown[] }>;
  /** Envoie un contenu (import) d'au plus `maxBytes` octets ; rend son blobId JMAP. */
  uploadBlob(
    ctx: MailContext,
    scope: MailScope,
    body: ReadableStream<Uint8Array>,
    type: string,
    maxBytes: number,
    opts?: { timeoutMs?: number },
  ): Promise<{ blobId: string }>;
  /**
   * Contenu d'un blob du compte (message ou pièce jointe), en flux ; NotFoundError s'il n'existe
   * pas ou appartient à un autre compte. `type` est déclaré par l'expéditeur : jamais de confiance.
   */
  downloadBlob(ctx: MailContext, scope: MailScope, blobId: string): Promise<JmapBlob>;
  /** Crée un agenda ; DuplicateCalendarError si un autre a déjà ce nom et cette couleur. */
  createCalendar(ctx: MailContext, props: CalendarProps): Promise<void>;
  /** Change l'agenda qui porte aujourd'hui le nom et la couleur de `current` (D-103). */
  updateCalendar(
    ctx: MailContext,
    current: CalendarProps,
    changes: Partial<CalendarProps>,
  ): Promise<void>;
  /** Objets iCalendar de l'agenda qui porte ce nom et cette couleur ; DuplicateCalendarError s'il y en a deux. */
  readCalendar(ctx: MailContext, current: CalendarProps): Promise<string[]>;
  /** Adresse du serveur DAV et identifiant à saisir dans DAVx⁵ ou Thunderbird. */
  getDavSettings(ctx: MailContext): Promise<{ server: string; username: string }>;
  /**
   * Adresses d'expédition de l'utilisateur, celles du domaine principal d'abord ; jamais l'adresse
   * technique du compte (D-74). Vide tant qu'aucune adresse lisible ne lui est attribuée.
   */
  listIdentities(ctx: MailContext): Promise<MailIdentity[]>;
  /** Adresses de l'utilisateur, celles d'`instance.yaml` comprises (D-105). */
  listAddresses(ctx: MailContext): Promise<{
    items: (MailAddress & { redirect: MailRedirect | null })[];
    domains: string[];
  }>;
  /**
   * Demande à faire suivre une adresse vers une autre boîte : un code part vers la destination, et
   * rien n'est redirigé avant `confirmRedirect`. Ne changer que `keepCopy` vaut tout de suite.
   */
  requestRedirect(
    ctx: MailContext,
    request: RedirectRequest,
    allowCode?: AllowCode,
  ): Promise<MailRedirect>;
  /** RedirectCodeError si le code est faux, expiré (30 min) ou épuisé (5 essais). */
  confirmRedirect(ctx: MailContext, id: string, code: string): Promise<MailRedirect>;
  stopRedirect(ctx: MailContext, id: string): Promise<void>;
  /** Réponse d'absence (D-109), en jours du fuseau où ils ont été choisis ; le texte reste après l'arrêt. */
  getAbsence(ctx: MailContext): Promise<Absence>;
  /**
   * Écrit et active la réponse. MailNotAvailableError sans adresse lisible, AbsenceOverError si le
   * dernier jour est passé.
   */
  setAbsence(ctx: MailContext, request: AbsenceRequest): Promise<Absence>;
  stopAbsence(ctx: MailContext): Promise<void>;
  /**
   * Crée une adresse, dans la limite de `max` (droit d'usage `mailMaxAddresses`).
   * AddressesClosedError, AddressLimitError, ou AddressUnavailableError sans dire pourquoi.
   */
  createAddress(ctx: MailContext, address: string, max: number): Promise<MailAddress>;
  /**
   * Retire une adresse créée par l'utilisateur ; LastAddressError si c'est la seule,
   * AddressRedirectedError si elle est redirigée.
   */
  retireAddress(ctx: MailContext, id: string): Promise<void>;
  /**
   * Octets pris par les messages, agendas et contacts de l'utilisateur, à cinq minutes près (D-119), et
   * sa limite, posée dans Stalwart au passage (D-120).
   */
  getSpace(ctx: MailContext): Promise<MailSpace>;
  /** Mots de passe d'application de l'utilisateur, sans leur secret. */
  listAppPasswords(ctx: MailContext): Promise<AppPassword[]>;
  /**
   * Réglages IMAP et SMTP à saisir dans un client, ou null si l'utilisateur n'a pas d'adresse
   * lisible (ou l'instance pas de mail).
   */
  getMailSettings(ctx: MailContext): Promise<MailClientSettings | null>;
  /**
   * Crée un mot de passe restreint à un profil (D-62, D-75) ; le secret n'est rendu qu'ici, une
   * fois. MailNotAvailableError pour le profil `mail` quand getMailSettings rend null.
   */
  createAppPassword(
    ctx: MailContext,
    label: string,
    profile?: AppPasswordProfile,
  ): Promise<CreatedAppPassword>;
  /** Révoque un mot de passe de l'utilisateur ; NotFoundError s'il n'est pas à lui. */
  revokeAppPassword(ctx: MailContext, id: string): Promise<void>;
  /** Révoque tous les mots de passe d'application de l'utilisateur (D-119) ; son compte reste ouvert. */
  revokeAllAppPasswords(ctx: MailContext): Promise<void>;
  /**
   * Suspend le compte (D-78) : plus aucun jeton dérivé, et tous ses mots de passe d'application
   * détruits, donc ni SMTP, ni IMAP, ni DAV. Le compte reçoit toujours. NotFoundError s'il n'existe
   * pas dans ce tenant ; relancer la commande est sans effet. Une coupure inachevée reste notée
   * (`cut_pending`) jusqu'à ce qu'un appel réussisse.
   */
  suspendAccount(ctx: MailContext): Promise<void>;
  /** Rétablit le compte ; ses anciens mots de passe d'application restent détruits. */
  resumeAccount(ctx: MailContext): Promise<void>;
}

export interface MailIdentity {
  id: string;
  email: string;
  name: string;
}

/** `dav` : agenda et contacts (CalDAV, CardDAV) ; `mail` : IMAP et soumission SMTP. */
export const APP_PASSWORD_PROFILES = ['dav', 'mail'] as const;
export type AppPasswordProfile = (typeof APP_PASSWORD_PROFILES)[number];

export interface MailClientSettings {
  imap: { host: string; port: 993 };
  smtp: { host: string; port: 465 };
  /** Adresse lisible de l'utilisateur. */
  username: string;
}

export interface AppPassword {
  id: string;
  label: string;
  profile: AppPasswordProfile;
  createdAt: string;
}

export interface CreatedAppPassword {
  id: string;
  /** Affiché une seule fois ; jamais stocké par NewGate. */
  secret: string;
  username: string;
  server: string;
}

/**
 * Seules permissions d'un mot de passe d'application, par profil (D-62, D-75). Jamais JMAP, POP3,
 * Sieve, ACL IMAP ni administration ; toutes sont dans le rôle `user` du plan.
 */
export const APP_PASSWORD_PERMISSIONS: Readonly<Record<AppPasswordProfile, readonly string[]>> = {
  dav: [
    'authenticate',
    'davSyncCollection',
    ...['davCal', 'davCard'].flatMap((prefix) =>
      ['PropFind', 'PropPatch', 'Get', 'MkCol', 'Delete', 'Put', 'Move', 'Query', 'MultiGet'].map(
        (verb) => `${prefix}${verb}`,
      ),
    ),
  ],
  mail: [
    'authenticate',
    'emailSend',
    ...[
      'Authenticate',
      'Capability',
      'Id',
      'Enable',
      'Namespace',
      'Select',
      'Examine',
      'Status',
      'List',
      'Lsub',
      'Subscribe',
      'Create',
      'Delete',
      'Rename',
      'Append',
      'Fetch',
      'Store',
      'Copy',
      'Move',
      'Expunge',
      'Search',
      'Sort',
      'Thread',
      'Idle',
    ].map((verb) => `imap${verb}`),
  ],
};

/** Libellé : 1 à 64 caractères visibles, sans caractère de contrôle. */
export const appPasswordLabel = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}]+$/u);

/** Identifiant JMAP d'un objet de Stalwart, tel qu'il peut figurer dans une URL. */
export const jmapId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Identifiant d'un blob : celui d'une partie de message dépasse 64 caractères (RFC 8620 : 255). */
const jmapBlobId = z.string().regex(/^[A-Za-z0-9_-]{1,255}$/);

/** Portées du jeton qui crée un mot de passe d'application (D-68, D-75). */
const APP_PASSWORD_SCOPES: MailScope[] = ['security', 'calendars', 'contacts', 'mail'];
const SECURITY_USING = [CAPABILITIES.core, CAPABILITIES.stalwart];

type MethodResponse = [string, Record<string, unknown>, string];

/** Une écriture de ce lot a été refusée faute de place. */
const refusedForSpace = (responses: readonly unknown[]): boolean =>
  (responses as Partial<MethodResponse>[]).some(([, args]) =>
    [args?.notCreated, args?.notUpdated].some((refusals) =>
      Object.values((refusals ?? {}) as Record<string, { type?: unknown } | null>).some(
        (refusal) => refusal?.type === 'overQuota',
      ),
    ),
  );

const contextSchema = z.object({ tenantId: z.uuid(), userId: z.uuid() });

/**
 * État du compte Stalwart de l'utilisateur, ou null s'il n'existe pas encore. Lecture de la base
 * seule, pour `admin mail-addresses`, lancé sans Stalwart ni clé de signature.
 */
export async function mailAccountStatus(
  db: ModuleDatabase,
  raw: MailContext,
): Promise<'active' | 'disabled' | null> {
  const { tenantId, userId } = contextSchema.parse(raw);
  const row = await db.withTenant(parseTenantId(tenantId), (tx) =>
    accounts.findAccount(tx, userId.toLowerCase()),
  );
  return row === null || row.stalwartAccountId === null ? null : row.status;
}

/**
 * Adresses créées dans l'appli (D-105) : `live` pour celles que le déploiement pose, les autres
 * pour que leur compte soit remis à jour. Lecture de la base seule, comme mailAccountStatus.
 */
export function listCreatedAddresses(
  db: ModuleDatabase,
  tenantId: TenantId,
): Promise<addressTable.KeptAddress[]> {
  return db.withTenant(tenantId, (tx) => addressTable.listKeptAddresses(tx));
}

/**
 * Garde la trace de qui tient chaque adresse d'`instance.yaml` : si elle en sort un jour, elle reste
 * réservée à son dernier titulaire, comme une adresse retirée dans l'appli. `tenants` : tous ceux de
 * l'instance, la réservation d'une autre personne devant d'abord tomber.
 */
export async function reserveManagedAddresses(
  db: ModuleDatabase,
  tenants: readonly TenantId[],
  holders: readonly { tenantId: TenantId; userId: string; address: string }[],
): Promise<void> {
  if (holders.length === 0) return;
  for (const tenantId of tenants) {
    await db.withTenant(tenantId, async (tx) => {
      for (const { address, userId } of holders) {
        await addressTable.releaseAddress(tx, address, userId);
      }
    });
  }
  for (const { tenantId, userId, address } of holders) {
    await db.withTenant(tenantId, async (tx) => {
      const id = newId();
      if (await addressTable.insertAddress(tx, { tenantId, id, userId, address })) {
        await addressTable.setAddressState(tx, id, 'retired');
      }
    });
  }
}

export function createMailModule(deps: {
  db: ModuleDatabase;
  tokens: TokenIssuer;
  jmap: JmapClient;
  calendars: CalendarCollections;
  /** Domaine technique des comptes (NEWGATE_STALWART_ACCOUNT_DOMAIN). */
  accountDomain: string;
  /** URL publique de l'hôte DAV (D-63). */
  davUrl: string;
  /** Domaines des adresses lisibles, le principal d'abord : ordre de `listIdentities` (D-74). */
  mailDomains?: readonly string[];
  /** Tenants dont les membres peuvent créer des adresses (`mail.openTo`, D-105) ; aucun par défaut. */
  addressesOpenTo?: readonly string[];
  /** Place d'une boîte, tirée des droits d'usage du tenant (D-120). */
  mailboxBytes: (tenantId: TenantId) => Promise<number>;
  /** Adresses attribuées par `instance.yaml` : jamais créées ni retirées dans l'appli. */
  managedAddresses?: readonly string[];
  /** Requêtes simultanées par compte : `maxConcurrentRequests` de Stalwart (4 en 1.2.4). */
  maxConcurrentPerAccount?: number;
  /** Attente entre deux essais d'approvisionnement (fait 12), en millisecondes. */
  provisionRetryMs?: number;
}): MailApi {
  const { db, tokens, jmap, calendars } = deps;
  const perAccount = createPerAccount(deps.maxConcurrentPerAccount ?? 4);
  const retryMs = deps.provisionRetryMs ?? 250;

  function parse(ctx: MailContext): MailContext {
    const { tenantId, userId } = contextSchema.parse(ctx);
    return { tenantId: parseTenantId(tenantId), userId: userId.toLowerCase() };
  }

  // Stalwart rend les identités dans l'ordre de leur création : l'ancien domaine resterait en tête.
  const domains = deps.mailDomains ?? [];
  const domainRank = (email: string) => {
    const rank = domains.indexOf(email.slice(email.lastIndexOf('@') + 1));
    return rank === -1 ? domains.length : rank;
  };

  // Une adresse créée dans l'appli ne devient pas l'expéditeur par défaut à la place d'une attribuée.
  const managed = new Set((deps.managedAddresses ?? []).map((address) => address.toLowerCase()));
  const managedRank = (email: string) => (managed.has(email) ? 0 : 1);

  const nameOf = (userId: string) => `${userId}@${deps.accountDomain}`;

  /** Compte Stalwart : session (crée le compte), puis agenda et carnet par défaut (fait 2). */
  async function provisionOnce(accountName: string): Promise<string> {
    const calendarsToken = await tokens.sign(accountName, ['calendars']);
    const session = await jmap.session(calendarsToken);
    const accountId = session.primaryAccounts[PRIMARY_CAPABILITY.calendars];
    if (accountId === undefined) throw new StalwartUnavailableError('session sans agenda');
    await jmap.call(
      calendarsToken,
      [CAPABILITIES.core, CAPABILITIES.calendars],
      [['Calendar/get', { accountId, ids: null, properties: ['id'] }, 'c']],
    );
    const contactsToken = await tokens.sign(accountName, ['contacts']);
    await jmap.call(
      contactsToken,
      [CAPABILITIES.core, CAPABILITIES.contacts],
      [['AddressBook/get', { accountId, ids: null, properties: ['id'] }, 'b']],
    );
    return accountId;
  }

  /**
   * Un seul approvisionnement à la fois par compte dans ce processus, et trois essais : Stalwart
   * fait échouer une partie des premières requêtes simultanées d'un compte neuf (fait 12).
   */
  function provision(ctx: MailContext): Promise<string> {
    const accountName = nameOf(ctx.userId);
    return perAccount.once(accountName, async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          const accountId = await perAccount.run(accountName, () => provisionOnce(accountName));
          // Sans sa limite (D-120), un compte ne s'ouvre pas : l'appel suivant recommence.
          await measure(ctx);
          return accountId;
        } catch (error) {
          if (!(error instanceof StalwartUnavailableError) || attempt >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, retryMs * attempt));
        }
      }
    });
  }

  async function ensureAccount(raw: MailContext): Promise<MailAccount> {
    const ctx = parse(raw);
    const accountName = nameOf(ctx.userId);
    const row = await db.withTenant(ctx.tenantId, async (tx) => {
      const found = await accounts.findAccount(tx, ctx.userId);
      if (found !== null) return found;
      await accounts.insertAccount(tx, ctx.tenantId, ctx.userId, accountName);
      return accounts.findAccount(tx, ctx.userId);
    });
    // Nom de compte pris sous un autre tenant : jamais d'accès à ce compte.
    if (row === null || row.accountName !== accountName) throw new AccountConflictError();
    if (row.status !== 'active') throw new AccountDisabledError();
    if (row.stalwartAccountId !== null) return { accountName, accountId: row.stalwartAccountId };

    const accountId = await provision(ctx);
    await db.withTenant(ctx.tenantId, async (tx) => {
      if (await accounts.setStalwartAccountId(tx, ctx.userId, accountId)) {
        await publishEvent(tx, MAIL_MODULE, {
          type: ACCOUNT_PROVISIONED,
          payload: { userId: ctx.userId },
        });
      }
    });
    return { accountName, accountId };
  }

  async function listIdentities(raw: MailContext): Promise<MailIdentity[]> {
    const { accountName, accountId } = await ensureAccount(raw);
    const using = [CAPABILITIES.core, CAPABILITIES.submission];
    const calls = guardCalls('mail', using, [['Identity/get', { ids: null }, 'i']], accountId);
    const { methodResponses } = await perAccount.run(accountName, async () =>
      jmap.call(await tokens.sign(accountName, ['mail']), using, calls),
    );
    const [name, result] = (methodResponses[0] ?? []) as Partial<MethodResponse>;
    if (name !== 'Identity/get') throw new StalwartUnavailableError('identités illisibles');
    return z
      .array(z.object({ id: z.string(), email: z.string(), name: z.string() }))
      .parse(result?.list)
      .filter((identity) => identity.email !== accountName)
      .sort(
        (a, b) =>
          managedRank(a.email) - managedRank(b.email) || domainRank(a.email) - domainRank(b.email),
      );
  }

  async function getMailSettings(raw: MailContext): Promise<MailClientSettings | null> {
    if (domains.length === 0) return null;
    const [identity] = await listIdentities(raw);
    if (identity === undefined) return null;
    // Les clients joignent Stalwart par l'hôte DAV ; le nom du MX est public et n'ouvre que le 25 (D-82).
    const host = deps.accountDomain;
    return { imap: { host, port: 993 }, smtp: { host, port: 465 }, username: identity.email };
  }

  // Un seul compte de service pour tous : ses requêtes simultanées sont limitées comme les autres.
  const serviceJmap: Pick<JmapClient, 'call' | 'session'> = {
    call: (...args) => perAccount.run(ADDRESS_SERVICE_ID, () => jmap.call(...args)),
    session: (...args) => perAccount.run(ADDRESS_SERVICE_ID, () => jmap.session(...args)),
  };
  const directory = createAddressDirectory({ jmap: serviceJmap, tokens });
  // La mesure passe par le compte de service commun : une personne à la fois, et gardée un moment, pour
  // laisser ses places aux adresses et aux codes de redirection.
  const measures = createPerAccount(1);
  const spaces = new Map<string, MailSpace & { until: number }>();
  /** Mesure la place, et pose la limite si elle a changé. */
  async function measure({ tenantId, userId }: MailContext): Promise<MailSpace> {
    const limitBytes = await deps.mailboxBytes(tenantId);
    const usedBytes = await measures.run('space', () => directory.space(userId, limitBytes));
    return { usedBytes, limitBytes };
  }
  const spaceOf = (ctx: MailContext): Promise<MailSpace> =>
    measures.once(ctx.userId, async () => {
      const kept = spaces.get(ctx.userId);
      if (kept !== undefined && kept.until > Date.now()) return kept;
      const { usedBytes, limitBytes } = await measure(ctx);
      for (const [key, { until }] of spaces) if (until <= Date.now()) spaces.delete(key);
      const ttl = usedBytes >= 0.9 * limitBytes ? NEARLY_FULL_TTL_MS : SPACE_TTL_MS;
      const space = { usedBytes, limitBytes, until: Date.now() + ttl };
      spaces.set(ctx.userId, space);
      return space;
    });
  const addresses = createAddresses({
    db,
    directory,
    inPlace: async (owner) => (await listIdentities(owner)).map(({ email }) => email),
    domains,
    openTo: deps.addressesOpenTo ?? [],
    managed: deps.managedAddresses ?? [],
  });
  const applyRules = (
    account: { accountName: string; accountId: string },
    rules: readonly RedirectRule[],
  ) =>
    perAccount.run(account.accountName, () => applyRedirectRules({ jmap, tokens }, account, rules));
  const redirects = createRedirects({
    db,
    mailer: createServiceMailer({ jmap: serviceJmap, tokens }),
    async apply(ctx, rules) {
      const account = await ensureAccount(ctx);
      await applyRules(account, rules);
      // `admin mail-suspend` tourne dans un autre processus : suspendu entre-temps, tout est retiré.
      try {
        await ensureAccount(ctx);
      } catch (error) {
        if (error instanceof AccountDisabledError) await applyRules(account, []);
        throw error;
      }
    },
    notify: async (ctx, notice) => {
      const account = await ensureAccount(ctx);
      await perAccount.run(account.accountName, () =>
        fileNotice({ jmap, tokens }, account, notice),
      );
    },
    inPlace: async (ctx) => (await listIdentities(ctx)).map(({ email }) => email),
    accountDomain: deps.accountDomain,
    openTo: deps.addressesOpenTo ?? [],
  });
  const silence = (account: { accountName: string; accountId: string }) =>
    perAccount.run(account.accountName, () => stopAbsence({ jmap, tokens }, account));
  async function stopIfSuspended(
    raw: MailContext,
    account: { accountName: string; accountId: string },
  ): Promise<void> {
    try {
      await ensureAccount(raw);
    } catch (error) {
      if (error instanceof AccountDisabledError) await silence(account);
      throw error;
    }
  }
  /** Compte ouvert et non suspendu, exigé avant toute lecture ou écriture d'adresse. */
  async function owner(raw: MailContext) {
    await ensureAccount(raw);
    return parse(raw);
  }

  return {
    ensureAccount,

    async listAddresses(raw) {
      const ctx = await owner(raw);
      const { items, domains: open } = await addresses.list(ctx);
      const byAddress = await redirects.list(ctx);
      return {
        items: items.map((item) => ({ ...item, redirect: byAddress.get(item.address) ?? null })),
        domains: open,
      };
    },
    requestRedirect: async (ctx, request, allowCode) =>
      redirects.request(await owner(ctx), request, allowCode),
    confirmRedirect: async (ctx, id, code) => redirects.confirm(await owner(ctx), id, code),
    stopRedirect: async (ctx, id) => redirects.stop(await owner(ctx), id),
    createAddress: async (ctx, address, max) => addresses.create(await owner(ctx), address, max),
    async retireAddress(raw, id) {
      const ctx = await owner(raw);
      await addresses.retire(ctx, id, (address) => redirects.beforeRetire(ctx, address));
    },

    async getSpace(raw) {
      const { usedBytes, limitBytes } = await spaceOf(await owner(raw));
      return { usedBytes, limitBytes };
    },

    async getAbsence(raw) {
      const account = await ensureAccount(raw);
      const { tenantId, userId } = parse(raw);
      const [stored, timeZone] = await Promise.all([
        perAccount.run(account.accountName, () => readAbsence({ jmap, tokens }, account)),
        db.withTenant(tenantId, (tx) => accounts.absenceTimeZoneOf(tx, userId)),
      ]);
      return absenceView(stored, timeZone, new Date());
    },

    async setAbsence(raw, input) {
      const { subject, text, ...days } = absenceRequest.parse(input);
      const { from, to } = windowOf(days);
      if (to !== null && to.getTime() < Date.now()) throw new AbsenceOverError();
      const account = await ensureAccount(raw);
      if ((await listIdentities(raw)).length === 0) throw new MailNotAvailableError();
      const { tenantId, userId } = parse(raw);
      try {
        await perAccount.run(account.accountName, () =>
          writeAbsence({ jmap, tokens }, account, { from, to, subject, text }),
        );
        await db.withTenant(tenantId, (tx) =>
          accounts.setAbsenceTimeZone(tx, userId, days.timeZone),
        );
      } finally {
        // `admin mail-suspend` tourne dans un autre processus : suspendu entre-temps, elle s'arrête.
        // Même après un échec : hors délai, Stalwart a pu écrire quand même.
        await stopIfSuspended(raw, account);
      }
      const state = from.getTime() > Date.now() ? 'planned' : 'active';
      return { state, ...days, subject, text };
    },

    stopAbsence: async (raw) => silence(await ensureAccount(raw)),

    async jmap(ctx, scope, using, methodCalls, opts) {
      const { accountName, accountId } = await ensureAccount(ctx);
      const calls = guardCalls(scope, using, methodCalls, accountId);
      const answer = await perAccount.run(accountName, async () =>
        jmap.call(await tokens.sign(accountName, [scope]), using, calls, opts),
      );
      // La mesure gardée contredirait le refus.
      if (refusedForSpace(answer.methodResponses)) spaces.delete(parse(ctx).userId);
      return answer;
    },

    async uploadBlob(ctx, scope, body, type, maxBytes, opts) {
      const { accountName, accountId } = await ensureAccount(ctx);
      return perAccount.run(accountName, async () =>
        jmap.upload(await tokens.sign(accountName, [scope]), accountId, body, type, maxBytes, opts),
      );
    },

    async downloadBlob(ctx, scope, rawId) {
      const blobId = jmapBlobId.safeParse(rawId);
      if (!blobId.success) throw new NotFoundError();
      const { accountName, accountId } = await ensureAccount(ctx);
      return perAccount.run(accountName, async () =>
        jmap.download(await tokens.sign(accountName, [scope]), accountId, blobId.data),
      );
    },

    async createCalendar(ctx, props) {
      const { accountName } = await ensureAccount(ctx);
      await perAccount.run(accountName, async () =>
        calendars.create(await tokens.sign(accountName, ['calendars']), accountName, props),
      );
    },

    async updateCalendar(ctx, current, changes) {
      const { accountName } = await ensureAccount(ctx);
      await perAccount.run(accountName, async () =>
        calendars.update(
          await tokens.sign(accountName, ['calendars']),
          accountName,
          current,
          changes,
        ),
      );
    },

    async readCalendar(ctx, current) {
      const { accountName } = await ensureAccount(ctx);
      return perAccount.run(accountName, async () =>
        calendars.read(await tokens.sign(accountName, ['calendars']), accountName, current),
      );
    },

    async getDavSettings(raw) {
      const { accountName } = await ensureAccount(raw);
      return { server: deps.davUrl, username: accountName };
    },

    listIdentities,

    async listAppPasswords(raw) {
      const response = await security(
        raw,
        ['security'],
        [
          [
            'x:AppPassword/get',
            { ids: null, properties: ['description', 'createdAt', 'permissions'] },
            'g',
          ],
        ],
      );
      const list = z
        .array(
          z.object({
            id: z.string(),
            description: z.string(),
            createdAt: z.string(),
            permissions: z.object({ permissions: z.record(z.string(), z.boolean()).optional() }),
          }),
        )
        .parse(response.list);
      return list.map(({ id, description, createdAt, permissions }) => ({
        id,
        label: description,
        profile: permissions.permissions?.imapAuthenticate === true ? 'mail' : 'dav',
        createdAt,
      }));
    },

    getMailSettings,

    async createAppPassword(raw, rawLabel, profile = 'dav') {
      const label = appPasswordLabel.parse(rawLabel);
      const { accountName, accountId } = await ensureAccount(raw);
      const mailSettings = profile === 'mail' ? await getMailSettings(raw) : null;
      if (profile === 'mail' && mailSettings === null) throw new MailNotAvailableError();
      const permissions = Object.fromEntries(
        APP_PASSWORD_PERMISSIONS[profile].map((p) => [p, true]),
      );
      const response = await security(raw, APP_PASSWORD_SCOPES, [
        [
          'x:AppPassword/set',
          {
            create: {
              p: { description: label, permissions: { '@type': 'Replace', permissions } },
            },
          },
          's',
        ],
      ]);
      const created = z
        .object({ p: z.object({ id: z.string(), secret: z.string() }) })
        .safeParse(response.created);
      if (!created.success) {
        const refused = z
          .object({ p: z.object({ type: z.string() }) })
          .safeParse(response.notCreated);
        if (refused.success && refused.data.p.type === 'overQuota') {
          throw new AppPasswordLimitError();
        }
        throw new StalwartUnavailableError('mot de passe non créé');
      }
      // `admin mail-suspend` tourne dans un autre processus : suspendu entre-temps, tout est retiré.
      try {
        await ensureAccount(raw);
      } catch (error) {
        if (error instanceof AccountDisabledError)
          await destroyAppPasswords(accountName, accountId);
        throw error;
      }
      return {
        id: created.data.p.id,
        secret: created.data.p.secret,
        username: mailSettings?.username ?? accountName,
        server: mailSettings?.imap.host ?? deps.davUrl,
      };
    },

    async revokeAppPassword(raw, rawId) {
      const id = jmapId.safeParse(rawId);
      if (!id.success) throw new NotFoundError();
      const response = await security(
        raw,
        ['security'],
        [['x:AppPassword/set', { destroy: [id.data] }, 'd']],
      );
      const destroyed = z.array(z.string()).safeParse(response.destroyed);
      if (destroyed.success && destroyed.data.includes(id.data)) return;
      const notDestroyed = z
        .record(z.string(), z.object({ type: z.string() }))
        .safeParse(response.notDestroyed);
      if (notDestroyed.success && notDestroyed.data[id.data]?.type === 'notFound') {
        throw new NotFoundError();
      }
      throw new StalwartUnavailableError('mot de passe non révoqué');
    },

    async revokeAllAppPasswords(raw) {
      const { accountName, accountId } = await ensureAccount(raw);
      await destroyAppPasswords(accountName, accountId);
    },

    async suspendAccount(raw) {
      // L'état d'abord : core ne signe plus rien pour ce compte, même si Stalwart ne répond pas.
      const { accountName, stalwartAccountId } = await setStatus(raw, 'disabled');
      const { tenantId, userId } = parse(raw);
      const finish = () => db.withTenant(tenantId, (tx) => accounts.finishCut(tx, userId));
      if (stalwartAccountId === null) return finish();
      // Plus rien ne sort d'un compte suspendu, redirections comprises (D-105).
      // Leur échec n'empêche pas de couper les mots de passe ; il se dit à la fin.
      // La réponse d'absence échappe au plafond d'envoi (fait 56) : elle s'arrête aussi.
      const account = { accountName, accountId: stalwartAccountId };
      // L'une après l'autre : elles réécrivent le même script. Et chacune, même si l'autre échoue.
      const cuts = [
        ...(await Promise.allSettled([applyRules(account, [])])),
        ...(await Promise.allSettled([silence(account)])),
      ];
      await destroyAppPasswords(accountName, stalwartAccountId);
      for (const cut of cuts) if (cut.status === 'rejected') throw cut.reason;
      await finish();
    },

    async resumeAccount(raw) {
      const { accountName, stalwartAccountId } = await setStatus(raw, 'active');
      if (stalwartAccountId === null) return;
      const rules = await redirects.activeRules(parse(raw));
      if (rules.length > 0) await applyRules({ accountName, accountId: stalwartAccountId }, rules);
    },
  };

  /** Sans contrôle de l'état du compte, comme securityCall. */
  async function destroyAppPasswords(accountName: string, accountId: string): Promise<void> {
    // Deuxième tour : une création déjà en cours au moment de l'appel a pu aboutir.
    for (let pass = 1; pass <= 3; pass++) {
      const response = await securityCall(
        accountName,
        accountId,
        ['security'],
        [['x:AppPassword/get', { ids: null, properties: ['id'] }, 'g']],
      );
      const ids = z
        .array(z.object({ id: z.string() }))
        .parse(response.list)
        .map(({ id }) => id);
      if (ids.length === 0) return;
      await securityCall(
        accountName,
        accountId,
        ['security'],
        [['x:AppPassword/set', { destroy: ids }, 'd']],
      );
    }
    throw new StalwartUnavailableError('mots de passe non révoqués');
  }

  async function setStatus(
    raw: MailContext,
    status: accounts.AccountRow['status'],
  ): Promise<accounts.AccountRow> {
    const ctx = parse(raw);
    const row = await db.withTenant(ctx.tenantId, (tx) =>
      accounts.setAccountStatus(tx, ctx.userId, status),
    );
    if (row === null) throw new NotFoundError();
    return row;
  }

  /**
   * Un appel de la capacité Stalwart (x:AppPassword) sur le compte de l'utilisateur ; rend les
   * arguments de la première réponse, ou StalwartUnavailableError pour une erreur JMAP.
   */
  async function security(
    raw: MailContext,
    scopes: MailScope[],
    methodCalls: unknown[],
  ): Promise<Record<string, unknown>> {
    const { accountName, accountId } = await ensureAccount(raw);
    return securityCall(accountName, accountId, scopes, methodCalls);
  }

  /** Sans contrôle de l'état du compte : réservé à `security` et à la suspension. */
  async function securityCall(
    accountName: string,
    accountId: string,
    scopes: MailScope[],
    methodCalls: unknown[],
  ): Promise<Record<string, unknown>> {
    const calls = guardCalls('security', SECURITY_USING, methodCalls, accountId);
    const { methodResponses } = await perAccount.run(accountName, async () =>
      jmap.call(await tokens.sign(accountName, scopes), SECURITY_USING, calls),
    );
    const [name, args] = (methodResponses[0] ?? []) as Partial<MethodResponse>;
    if (name !== calls[0]?.[0] || args === undefined) {
      throw new StalwartUnavailableError('réponse JMAP inattendue');
    }
    return args;
  }
}
