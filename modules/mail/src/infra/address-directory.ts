// Adresses et place d'un compte dans Stalwart, par le compte de service de D-105. Ce compte pourrait
// aussi changer un rôle (fait 41) : ce fichier est le seul à s'en servir, et n'écrit que `aliases` et
// la limite de place (D-120).
import { z } from 'zod';
import { CAPABILITIES } from '../domain/calls.ts';
import { AddressUnavailableError, StalwartUnavailableError } from '../domain/errors.ts';
import type { JmapClient } from './jmap-client.ts';
import type { TokenIssuer } from './token-issuer.ts';

export interface AddressDirectory {
  /** Adresses du compte dans les domaines donnés. */
  read(userId: string, domains: readonly string[]): Promise<string[]>;
  /**
   * Remplace les adresses du compte dans ces domaines par ce que rend `next` ; n'écrit rien si rien
   * ne change. AddressUnavailableError si un autre compte a l'une d'elles.
   */
  change(
    userId: string,
    domains: readonly string[],
    next: (current: string[]) => string[],
  ): Promise<void>;
  /**
   * Octets pris par le compte : messages, agendas et contacts. Pose sa limite si elle n'y est pas déjà
   * (D-120).
   */
  space(userId: string, limitBytes: number): Promise<number>;
  /** Place de chaque compte de personne, le plus gros d'abord ; `address` : la première, s'il en a une. */
  spaces(): Promise<MailboxSpace[]>;
}

export interface MailboxSpace {
  userId: string;
  address: string | null;
  usedBytes: number;
  /** null : aucune limite posée. */
  limitBytes: number | null;
}

/** Comptes lus par requête ; Stalwart en admet 500. */
const PAGE = 500;

const USING = [CAPABILITIES.core, CAPABILITIES.stalwart];

const alias = z.object({ name: z.string(), domainId: z.string() }).loose();
const accountList = z.array(
  z.object({ id: z.string(), name: z.string(), aliases: z.record(z.string(), alias).nullish() }),
);
const quotas = z.object({ maxDiskQuota: z.number().nullish() }).nullish();
const measured = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    usedDiskQuota: z.number().int().nonnegative(),
    quotas,
    aliases: z.record(z.string(), alias).nullish(),
  }),
);
/** Un compte de personne porte son identifiant ; ceux du serveur (service, sonde) commencent par des zéros. */
const isPerson = (name: string) =>
  z.uuid().safeParse(name).success && !name.startsWith('00000000-');
/** Ce compte est dans les `updated` de la réponse. */
const updated = (result: Record<string, unknown> | undefined, id: string) =>
  z.record(z.string(), z.unknown()).safeParse(result?.updated).data?.[id] !== undefined;
const domainList = z.array(z.object({ id: z.string(), name: z.string() }));

/** Cherche un objet par son nom, et n'en lit que ces champs : jamais le compte entier, ni droits, ni secrets. */
const byName = (object: string, name: string, id: string, properties: string[]) =>
  [
    [`x:${object}/query`, { filter: { name } }, `${id}q`],
    [
      `x:${object}/get`,
      { '#ids': { resultOf: `${id}q`, name: `x:${object}/query`, path: '/ids' }, properties },
      `${id}g`,
    ],
  ] satisfies [string, Record<string, unknown>, string][];

export function createAddressDirectory(deps: {
  jmap: Pick<JmapClient, 'call' | 'session'>;
  tokens: Pick<TokenIssuer, 'signAddressService'>;
}): AddressDirectory {
  async function open() {
    const token = await deps.tokens.signAddressService();
    const accountId = (await deps.jmap.session(token)).primaryAccounts[CAPABILITIES.stalwart];
    if (accountId === undefined) throw new StalwartUnavailableError('compte de service absent');
    return async (calls: [string, Record<string, unknown>, string][]) => {
      const { methodResponses } = await deps.jmap.call(
        token,
        USING,
        calls.map(([method, args, id]) => [method, { accountId, ...args }, id]),
      );
      return calls.map(([method], index) => {
        const [name, body] = (methodResponses[index] ?? []) as [string?, Record<string, unknown>?];
        if (name !== method || body === undefined) {
          throw new StalwartUnavailableError('réponse JMAP inattendue');
        }
        return body;
      });
    };
  }

  /** Lit le compte et les identifiants des domaines. */
  async function load(
    call: Awaited<ReturnType<typeof open>>,
    userId: string,
    domains: readonly string[],
  ) {
    const [, found] = await call(byName('Account', userId, 'a', ['name', 'aliases']));
    const account = accountList.safeParse(found?.list).data?.find(({ name }) => name === userId);
    if (account === undefined) throw new StalwartUnavailableError('compte introuvable');
    const ids = new Map<string, string>();
    for (const domain of domains) {
      const [, answer] = await call(byName('Domain', domain, 'd', ['name']));
      const id = domainList.safeParse(answer?.list).data?.find(({ name }) => name === domain)?.id;
      if (id === undefined) throw new StalwartUnavailableError('domaine introuvable');
      ids.set(id, domain);
    }
    const aliases = Object.values(account.aliases ?? {}).map((value) => {
      const domain = ids.get(value.domainId);
      return { value, address: domain === undefined ? null : `${value.name}@${domain}` };
    });
    return { id: account.id, ids, aliases };
  }

  const addressesOf = ({ aliases }: Awaited<ReturnType<typeof load>>) =>
    aliases.flatMap(({ address }) => (address === null ? [] : [address]));

  return {
    async read(userId, domains) {
      return addressesOf(await load(await open(), userId, domains));
    },

    async change(userId, domains, next) {
      const call = await open();
      const account = await load(call, userId, domains);
      const current = addressesOf(account);
      const wanted = [...new Set(next(current))];
      if (
        wanted.length === current.length &&
        wanted.every((address) => current.includes(address))
      ) {
        return;
      }
      const domainId = (address: string) => {
        const domain = address.slice(address.indexOf('@') + 1);
        return [...account.ids].find(([, name]) => name === domain)?.[0];
      };
      const aliases = [
        // Alias d'un domaine inconnu d'ici : gardé tel quel.
        ...account.aliases
          .filter(({ address }) => address === null || wanted.includes(address))
          .map(({ value }) => value),
        ...wanted
          .filter((address) => !current.includes(address))
          .map((address) => ({
            name: address.slice(0, address.indexOf('@')),
            domainId: domainId(address),
            enable: true,
          })),
      ];
      const [result] = await call([
        [
          'x:Account/set',
          { update: { [account.id]: { aliases: Object.fromEntries(aliases.entries()) } } },
          's',
        ],
      ]);
      if (updated(result, account.id)) return;
      const refused = z
        .record(z.string(), z.object({ type: z.string() }))
        .safeParse(result?.notUpdated).data?.[account.id]?.type;
      if (refused === 'primaryKeyViolation') throw new AddressUnavailableError();
      throw new StalwartUnavailableError('adresses non modifiées');
    },

    async space(userId, limitBytes) {
      const call = await open();
      const [, found] = await call(
        byName('Account', userId, 'a', ['name', 'usedDiskQuota', 'quotas']),
      );
      const account = measured.safeParse(found?.list).data?.find(({ name }) => name === userId);
      if (account === undefined) throw new StalwartUnavailableError('place non mesurée');
      // Zéro voudrait dire « sans limite » pour Stalwart.
      const limit = Math.max(1, limitBytes);
      if (account.quotas?.maxDiskQuota !== limit) {
        const [result] = await call([
          ['x:Account/set', { update: { [account.id]: { 'quotas/maxDiskQuota': limit } } }, 's'],
        ]);
        if (!updated(result, account.id)) throw new StalwartUnavailableError('limite non posée');
      }
      return account.usedDiskQuota;
    },

    async spaces() {
      const call = await open();
      const [listed] = await call([['x:Domain/get', { ids: null, properties: ['name'] }, 'd']]);
      const domains = domainList.safeParse(listed?.list);
      const found = new Map<string, MailboxSpace>();
      // Jusqu'à une page vide : Stalwart peut en rendre moins que demandé.
      for (let position = 0; ;) {
        const [page, answer] = await call([
          ['x:Account/query', { position, limit: PAGE }, 'q'],
          [
            'x:Account/get',
            {
              '#ids': { resultOf: 'q', name: 'x:Account/query', path: '/ids' },
              properties: ['name', 'usedDiskQuota', 'quotas', 'aliases'],
            },
            'g',
          ],
        ]);
        const ids = z.array(z.string()).safeParse(page?.ids);
        const list = measured.safeParse(answer?.list);
        if (!ids.success || !list.success || !domains.success) {
          throw new StalwartUnavailableError('place non mesurée');
        }
        if (ids.data.length === 0) break;
        position += ids.data.length;
        for (const account of list.data.filter(({ name }) => isPerson(name))) {
          const { name, usedDiskQuota, quotas, aliases } = account;
          const [address] = Object.values(aliases ?? {}).flatMap((value) => {
            const domain = domains.data.find(({ id }) => id === value.domainId)?.name;
            return domain === undefined ? [] : [`${value.name}@${domain}`];
          });
          found.set(name, {
            userId: name,
            address: address ?? null,
            usedBytes: usedDiskQuota,
            limitBytes: quotas?.maxDiskQuota ?? null,
          });
        }
      }
      return [...found.values()].sort((a, b) => b.usedBytes - a.usedBytes);
    },
  };
}
