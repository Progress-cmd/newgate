// Adresses lisibles (D-74) : alias des comptes Stalwart, déclarés dans instance.yaml et appliqués en
// mode récupération par deploy.sh, avec le plan. `admin mail-addresses` lit le fichier rendu par la
// stack (mail-addresses.json), retrouve le compte de chaque utilisateur Keycloak et écrit le NDJSON
// des alias et des plafonds d'envoi (D-78) sur la sortie standard. S'y ajoutent les adresses créées
// dans l'appli (D-105), lues en base. core ne crée jamais de domaine ni de plafond lui-même : un
// changement d'offre vaut donc au déploiement suivant.
import { ADDRESS_SERVICE_ID } from '@newgate/module-mail';
import { z } from 'zod';
import { AdminError } from './errors.ts';
import { ATTRIBUTE } from './tenant.ts';

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^([A-Za-z0-9][A-Za-z0-9._+-]{0,63})@([^@]+)$/;

export interface MailAddressesInput {
  technicalDomain: string;
  /** Nom public du serveur (MX, PTR, EHLO, D-82) ; le domaine technique s'il n'est pas donné. */
  mailHost?: string | undefined;
  /** Domaine principal d'abord, puis les secondaires. */
  domains: string[];
  /** Adresses par nom d'utilisateur Keycloak. */
  addresses: Record<string, string[]>;
  /** `mail.openTo` n'est pas vide : `core` écrit des messages (code d'une redirection, D-105). */
  serviceMail?: boolean | undefined;
}

const inputSchema = z
  .strictObject({
    technicalDomain: z.string().regex(HOST),
    mailHost: z.string().regex(HOST).optional(),
    domains: z.array(z.string().regex(HOST)).min(1),
    addresses: z.record(z.string().min(1), z.array(z.string().regex(EMAIL))),
    serviceMail: z.boolean().optional(),
  })
  .refine(
    (input) =>
      Object.values(input.addresses)
        .flat()
        .every((address) => input.domains.includes(domainOf(address))),
    'adresse hors des domaines déclarés',
  );

/** Utilisateur dont le compte mail existe, avec ses plafonds d'envoi (D-78). */
export interface MailUser {
  userId: string;
  tenantId?: string;
  /** Destinataires par jour ; 0 : aucun envoi (compte suspendu, ou droit d'usage nul). */
  sendPerDay: number;
  maxMessageMb: number;
}

/** Adresse créée dans l'appli (D-105), avec les plafonds de la personne à qui elle est. */
export interface CreatedMailAddress extends MailUser {
  address: string;
  /** Faux : retirée ou pas encore posée. Son compte est quand même remis à jour. */
  live: boolean;
}

/** Plafond des messages écrits par `core`, pour toute l'instance : il borne un abus des codes. */
const SERVICE_ACCOUNT: MailUser = {
  userId: ADDRESS_SERVICE_ID,
  sendPerDay: 500,
  maxMessageMb: 1,
};

/** Tables de Stalwart lues par infra/stalwart/plan.ndjson.tmpl : nom du compte → plafond. */
const SEND_LIMITS = 'newgate-send';
const SIZE_LIMITS = 'newgate-size';
const DAY_MS = 86_400_000;

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

/** Lit le fichier rendu par la stack ; les erreurs ne citent aucune valeur. */
export function parseMailAddressesInput(raw: unknown): MailAddressesInput {
  const result = inputSchema.safeParse(raw, { reportInput: false });
  if (!result.success) {
    throw new AdminError(
      `mail-addresses.json invalide : ${result.error.issues.map((i) => i.message).join(' ; ')}`,
    );
  }
  return result.data;
}

/**
 * NDJSON des alias : les domaines (référencés par `#dom-<n>`), puis, pour chaque compte connu, un
 * `upsert` qui vide sa liste d'alias, enfin un second qui la pose. Une adresse est unique : la vider
 * d'abord partout permet de la donner à un autre utilisateur. Stalwart est en mode récupération :
 * personne ne voit l'état intermédiaire. Les adresses du domaine principal viennent en premier.
 * Suivent les plafonds d'envoi (D-78) : une entrée par compte et par table, et une limite de débit par
 * valeur distincte ; Stalwart compte par compte authentifié, quelle que soit l'adresse utilisée.
 * `users` donne, pour chaque nom d'utilisateur, son compte et ses plafonds, ou `null`.
 * `created` : les adresses créées dans l'appli (D-105), posées après celles d'instance.yaml ; sans
 * elles, chaque déploiement les effacerait. Une adresse retirée, ou en attente (`core` la posera),
 * ne l'est pas. Celle d'un domaine retiré est sautée et signalée.
 */
export function aliasPlan(
  input: MailAddressesInput,
  users: ReadonlyMap<string, MailUser | null>,
  created: readonly CreatedMailAddress[] = [],
): { ndjson: string; missing: string[]; skipped: string[] } {
  const lines = input.domains.map((name, index) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'Domain',
      matchOn: ['name'],
      value: { [`dom-${String(index)}`]: { name } },
    }),
  );
  const missing: string[] = [];
  const skipped: string[] = [];
  const accounts = new Map<string, { user: MailUser; addresses: string[] }>();
  const add = (user: MailUser, addresses: readonly string[]) => {
    const account = accounts.get(user.userId) ?? { user, addresses: [] };
    account.addresses = [...new Set([...account.addresses, ...addresses])];
    accounts.set(user.userId, account);
  };
  const declared = new Map<string, string>();
  for (const [username, list] of Object.entries(input.addresses)) {
    const addresses = list.map((address) => address.toLowerCase());
    for (const address of addresses) declared.set(address, username);
    const user = users.get(username) ?? null;
    if (user === null) {
      missing.push(username);
      continue;
    }
    add(user, addresses);
  }
  for (const { address, live, ...user } of created) {
    // Même sans adresse à poser, le compte est vidé de celles qu'il n'a plus.
    add(user, []);
    if (!live) continue;
    const username = declared.get(address);
    if (username !== undefined && users.get(username)?.userId !== user.userId) {
      throw new AdminError(
        `${address} : donnée à ${username} dans instance.yaml, mais créée par quelqu'un d'autre dans l'appli ; la retirer d'un des deux côtés`,
      );
    }
    if (input.domains.includes(domainOf(address))) add(user, [address]);
    else skipped.push(address);
  }
  const noreply = `noreply@${input.domains[0] ?? ''}`;
  // Donnée à quelqu'un dans instance.yaml : le compte de service écrit de son adresse technique. Fermé,
  // il est vidé : sinon il garderait une adresse que plus personne ne pourrait recevoir.
  add(SERVICE_ACCOUNT, input.serviceMail === true && !declared.has(noreply) ? [noreply] : []);
  const known = [...accounts.values()].map(({ user, addresses }) => {
    const sorted = addresses
      .map((address) => ({ address, rank: input.domains.indexOf(domainOf(address)) }))
      .sort((a, b) => a.rank - b.rank);
    const aliases = Object.fromEntries(
      sorted.map(({ address, rank }, index) => [
        String(index),
        {
          name: address.slice(0, address.lastIndexOf('@')),
          domainId: `#dom-${String(rank)}`,
          enable: true,
        },
      ]),
    );
    return { name: user.userId, aliases };
  });
  const upsert = (index: number, value: Record<string, unknown>) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'Account',
      matchOn: ['name'],
      value: { [`acc-${String(index)}`]: { '@type': 'User', ...value } },
    });
  lines.push(...known.map(({ name }, index) => upsert(index, { name, aliases: {} })));
  lines.push(...known.map((account, index) => upsert(index, account)));
  lines.push(
    ...sendLimitPlan(
      [...accounts.values()]
        .map(({ user }) => user)
        .filter((user) => input.serviceMail === true || user !== SERVICE_ACCOUNT),
      input.technicalDomain,
    ),
  );
  return { ndjson: `${lines.join('\n')}\n`, missing, skipped };
}

function sendLimitPlan(users: readonly MailUser[], technicalDomain: string): string[] {
  const entry = (namespace: string, { userId }: MailUser, value: number) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'MemoryLookupKeyValue',
      matchOn: ['namespace', 'key'],
      value: {
        [`${namespace}-${userId}`]: {
          namespace,
          key: `${userId}@${technicalDomain}`,
          value: String(value),
          isGlobPattern: false,
        },
      },
    });
  // Une limite de débit vaut au moins 1 dans Stalwart : 0 est refusé à MAIL FROM par le plan.
  const rates = [...new Set(users.map((user) => user.sendPerDay))].filter((rate) => rate > 0);
  return [
    ...users.flatMap((user) => [
      entry(SEND_LIMITS, user, user.sendPerDay),
      entry(SIZE_LIMITS, user, user.maxMessageMb * 1024 * 1024),
    ]),
    ...rates.map((rate) =>
      JSON.stringify({
        '@type': 'upsert',
        object: 'MtaInboundThrottle',
        matchOn: ['description'],
        value: {
          [`send-${String(rate)}`]: {
            enable: true,
            description: `NewGate : plafond d'envoi ${String(rate)}`,
            key: { authenticatedAs: true },
            match: {
              match: {},
              else: `rcpt != '' && key_get('${SEND_LIMITS}', authenticated_as) == '${String(rate)}'`,
            },
            rate: { count: rate, period: DAY_MS },
          },
        },
      }),
    ),
  ];
}

export interface MailUserDirectory {
  keycloak: {
    findUserByUsername(
      username: string,
    ): Promise<{ id: string; attributes?: Record<string, string[]> } | null>;
  };
  identity: { getUserBySub(tenantId: string, sub: string): Promise<{ id: string } | null> };
  tenancy: {
    getEntitlements(
      tenantId: string,
    ): Promise<{ mailSendPerDay: number; mailMaxMessageMb: number }>;
  };
  /** État du compte Stalwart de l'utilisateur ; `null` avant sa première connexion. */
  mailAccountStatus(tenantId: string, userId: string): Promise<'active' | 'disabled' | null>;
}

/**
 * Nom d'utilisateur Keycloak → utilisateur NewGate dont le compte mail existe, sinon `null`
 * (inconnu, hors tenant, jamais connecté) : l'alias d'un compte absent créerait un compte local.
 */
export async function resolveMailUsers(
  usernames: readonly string[],
  directory: MailUserDirectory,
): Promise<Map<string, MailUser | null>> {
  const resolved = new Map<string, MailUser | null>();
  for (const username of usernames) {
    const user = await directory.keycloak.findUserByUsername(username);
    const tenantId = user?.attributes?.[ATTRIBUTE]?.[0];
    const found =
      user && tenantId ? await directory.identity.getUserBySub(tenantId, user.id) : null;
    const status = found && tenantId ? await directory.mailAccountStatus(tenantId, found.id) : null;
    if (!found || !tenantId || status === null) {
      resolved.set(username, null);
      continue;
    }
    const entitlements = await directory.tenancy.getEntitlements(tenantId);
    resolved.set(username, {
      userId: found.id,
      tenantId,
      sendPerDay: status === 'active' ? entitlements.mailSendPerDay : 0,
      maxMessageMb: entitlements.mailMaxMessageMb,
    });
  }
  return resolved;
}

/** Adresses créées dans l'appli (D-105), tous tenants confondus, avec les plafonds de leur compte. */
export async function listCreatedMailAddresses(source: {
  listTenants(): Promise<string[]>;
  tenancy: MailUserDirectory['tenancy'];
  listCreatedAddresses(
    tenantId: string,
  ): Promise<{ userId: string; address: string; live: boolean; suspended: boolean }[]>;
}): Promise<CreatedMailAddress[]> {
  const all: CreatedMailAddress[] = [];
  for (const tenantId of await source.listTenants()) {
    const rows = await source.listCreatedAddresses(tenantId);
    if (rows.length === 0) continue;
    const entitlements = await source.tenancy.getEntitlements(tenantId);
    for (const { userId, address, live, suspended } of rows) {
      all.push({
        userId,
        address,
        live,
        sendPerDay: suspended ? 0 : entitlements.mailSendPerDay,
        maxMessageMb: entitlements.mailMaxMessageMb,
      });
    }
  }
  return all;
}
