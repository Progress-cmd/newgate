// Adresses d'un compte dans Stalwart, par le compte de service de D-105. Ce compte pourrait aussi
// changer un rôle (fait 41) : ce fichier est le seul à s'en servir, et n'écrit que `aliases`.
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
}

const USING = [CAPABILITIES.core, CAPABILITIES.stalwart];

const alias = z.object({ name: z.string(), domainId: z.string() }).loose();
const accountList = z.array(
  z.object({ id: z.string(), name: z.string(), aliases: z.record(z.string(), alias).nullish() }),
);
const domainList = z.array(z.object({ id: z.string(), name: z.string() }));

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
    const byName = (object: string, name: string, id: string) =>
      [
        [`x:${object}/query`, { filter: { name } }, `${id}q`],
        [
          `x:${object}/get`,
          {
            '#ids': { resultOf: `${id}q`, name: `x:${object}/query`, path: '/ids' },
            // Jamais le compte entier : ni droits, ni secrets.
            properties: object === 'Account' ? ['name', 'aliases'] : ['name'],
          },
          `${id}g`,
        ],
      ] satisfies [string, Record<string, unknown>, string][];
    const [, found] = await call(byName('Account', userId, 'a'));
    const account = accountList.safeParse(found?.list).data?.find(({ name }) => name === userId);
    if (account === undefined) throw new StalwartUnavailableError('compte introuvable');
    const ids = new Map<string, string>();
    for (const domain of domains) {
      const [, answer] = await call(byName('Domain', domain, 'd'));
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
      if (
        z.record(z.string(), z.unknown()).safeParse(result?.updated).data?.[account.id] !==
        undefined
      ) {
        return;
      }
      const refused = z
        .record(z.string(), z.object({ type: z.string() }))
        .safeParse(result?.notUpdated).data?.[account.id]?.type;
      if (refused === 'primaryKeyViolation') throw new AddressUnavailableError();
      throw new StalwartUnavailableError('adresses non modifiées');
    },
  };
}
