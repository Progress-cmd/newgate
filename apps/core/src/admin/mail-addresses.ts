// Adresses lisibles (D-74) : alias des comptes Stalwart, déclarés dans instance.yaml et appliqués en
// mode récupération par deploy.sh, avec le plan. `admin mail-addresses` lit le fichier rendu par la
// stack (mail-addresses.json), retrouve le compte de chaque utilisateur Keycloak et écrit le NDJSON
// des alias sur la sortie standard. core ne crée jamais de domaine ni d'alias lui-même.
import { z } from 'zod';
import { AdminError } from './errors.ts';
import { ATTRIBUTE } from './tenant.ts';

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^([A-Za-z0-9][A-Za-z0-9._+-]{0,63})@([^@]+)$/;

export interface MailAddressesInput {
  technicalDomain: string;
  /** Domaine principal d'abord, puis les secondaires. */
  domains: string[];
  /** Adresses par nom d'utilisateur Keycloak. */
  addresses: Record<string, string[]>;
}

const inputSchema = z
  .strictObject({
    technicalDomain: z.string().regex(HOST),
    domains: z.array(z.string().regex(HOST)).min(1),
    addresses: z.record(z.string().min(1), z.array(z.string().regex(EMAIL))),
  })
  .refine(
    (input) =>
      Object.values(input.addresses)
        .flat()
        .every((address) => input.domains.includes(domainOf(address))),
    'adresse hors des domaines déclarés',
  );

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
 * `userIds` donne, pour chaque nom d'utilisateur, l'identifiant NewGate de son compte, ou `null`.
 */
export function aliasPlan(
  input: MailAddressesInput,
  userIds: ReadonlyMap<string, string | null>,
): { ndjson: string; missing: string[] } {
  const lines = input.domains.map((name, index) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'Domain',
      matchOn: ['name'],
      value: { [`dom-${String(index)}`]: { name } },
    }),
  );
  const missing: string[] = [];
  const known: { name: string; aliases: Record<string, unknown> }[] = [];
  for (const [username, addresses] of Object.entries(input.addresses)) {
    const userId = userIds.get(username) ?? null;
    if (userId === null) {
      missing.push(username);
      continue;
    }
    const sorted = addresses
      .map((address) => ({ address, rank: input.domains.indexOf(domainOf(address)) }))
      .sort((a, b) => a.rank - b.rank);
    const aliases = Object.fromEntries(
      sorted.map(({ address, rank }, index) => [
        String(index),
        {
          name: address.slice(0, address.lastIndexOf('@')).toLowerCase(),
          domainId: `#dom-${String(rank)}`,
          enable: true,
        },
      ]),
    );
    known.push({ name: userId, aliases });
  }
  const upsert = (index: number, value: Record<string, unknown>) =>
    JSON.stringify({
      '@type': 'upsert',
      object: 'Account',
      matchOn: ['name'],
      value: { [`acc-${String(index)}`]: { '@type': 'User', ...value } },
    });
  lines.push(...known.map(({ name }, index) => upsert(index, { name, aliases: {} })));
  lines.push(...known.map((account, index) => upsert(index, account)));
  return { ndjson: `${lines.join('\n')}\n`, missing };
}

export interface MailUserDirectory {
  keycloak: {
    findUserByUsername(
      username: string,
    ): Promise<{ id: string; attributes?: Record<string, string[]> } | null>;
  };
  identity: { getUserBySub(tenantId: string, sub: string): Promise<{ id: string } | null> };
  /** Le compte Stalwart de l'utilisateur existe (approvisionné par sa première connexion). */
  hasMailAccount(tenantId: string, userId: string): Promise<boolean>;
}

/**
 * Nom d'utilisateur Keycloak → identifiant NewGate dont le compte mail existe, sinon `null`
 * (inconnu, hors tenant, jamais connecté) : l'alias d'un compte absent créerait un compte local.
 */
export async function resolveMailUsers(
  usernames: readonly string[],
  directory: MailUserDirectory,
): Promise<Map<string, string | null>> {
  const resolved = new Map<string, string | null>();
  for (const username of usernames) {
    const user = await directory.keycloak.findUserByUsername(username);
    const tenantId = user?.attributes?.[ATTRIBUTE]?.[0];
    const found =
      user && tenantId ? await directory.identity.getUserBySub(tenantId, user.id) : null;
    const ok = found && tenantId ? await directory.hasMailAccount(tenantId, found.id) : false;
    resolved.set(username, ok && found ? found.id : null);
  }
  return resolved;
}
