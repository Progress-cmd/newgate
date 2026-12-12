import { describe, expect, it } from 'vitest';
import {
  aliasPlan,
  parseMailAddressesInput,
  resolveMailUsers,
  type MailAddressesInput,
} from './mail-addresses.ts';

const ALICE = '0190c3d2-0000-7000-8000-00000000a11c';
const BOB = '0190c3d2-0000-7000-8000-000000000b0b';
const TENANT = '0190c3d2-0000-7000-8000-0000000000aa';

const input: MailAddressesInput = {
  technicalDomain: 'newgate-dav.example.org',
  domains: ['example.org', 'ancien.example.org'],
  addresses: {
    alice: ['alice@example.org', 'contact@example.org'],
    bob: ['bob@ancien.example.org'],
  },
};

type Op = { '@type': string; object: string; matchOn: string[]; value: Record<string, unknown> };
const ops = (ndjson: string) =>
  ndjson
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Op);

const aliasesOf = (op: Op) =>
  (Object.values(op.value)[0] as { aliases: Record<string, unknown> }).aliases;
/** Opérations qui posent des alias (après celles qui vident les listes). */
const accountsSet = (lines: Op[]) =>
  lines.filter((l) => l.object === 'Account' && Object.keys(aliasesOf(l)).length > 0);

describe('aliasPlan', () => {
  it('empties every list first, so that an address can move from one user to another', () => {
    const { ndjson } = aliasPlan(
      input,
      new Map([
        ['alice', ALICE],
        ['bob', BOB],
      ]),
    );
    const accounts = ops(ndjson).filter((l) => l.object === 'Account');
    expect(accounts.map((op) => Object.keys(aliasesOf(op)).length)).toEqual([0, 0, 2, 1]);
  });

  it('declares each mail domain, then sets the aliases of each known account', () => {
    const { ndjson, missing } = aliasPlan(
      input,
      new Map([
        ['alice', ALICE],
        ['bob', BOB],
      ]),
    );
    expect(missing).toEqual([]);
    const lines = ops(ndjson);
    expect(lines.filter((l) => l.object === 'Domain')).toEqual([
      {
        '@type': 'upsert',
        object: 'Domain',
        matchOn: ['name'],
        value: { 'dom-0': { name: 'example.org' } },
      },
      {
        '@type': 'upsert',
        object: 'Domain',
        matchOn: ['name'],
        value: { 'dom-1': { name: 'ancien.example.org' } },
      },
    ]);
    expect(accountsSet(lines)).toEqual([
      {
        '@type': 'upsert',
        object: 'Account',
        matchOn: ['name'],
        value: {
          'acc-0': {
            '@type': 'User',
            name: ALICE,
            aliases: {
              0: { name: 'alice', domainId: '#dom-0', enable: true },
              1: { name: 'contact', domainId: '#dom-0', enable: true },
            },
          },
        },
      },
      {
        '@type': 'upsert',
        object: 'Account',
        matchOn: ['name'],
        value: {
          'acc-1': {
            '@type': 'User',
            name: BOB,
            aliases: { 0: { name: 'bob', domainId: '#dom-1', enable: true } },
          },
        },
      },
    ]);
  });

  it('reports a user without account, never an error, and sets nothing for them', () => {
    const { ndjson, missing } = aliasPlan(input, new Map([['alice', ALICE]]));
    expect(missing).toEqual(['bob']);
    expect(ndjson).not.toContain('"bob"');
    expect(accountsSet(ops(ndjson))).toHaveLength(1);
  });

  it('keeps the addresses of the old domain after a change of primary domain, the new ones first', () => {
    const { ndjson } = aliasPlan(
      {
        ...input,
        domains: ['nouveau.example', 'example.org'],
        addresses: { alice: ['alice@example.org', 'alice@nouveau.example'] },
      },
      new Map([['alice', ALICE]]),
    );
    const [account] = accountsSet(ops(ndjson));
    expect(account?.value['acc-0']).toMatchObject({
      aliases: {
        0: { name: 'alice', domainId: '#dom-0' },
        1: { name: 'alice', domainId: '#dom-1' },
      },
    });
  });
});

describe('parseMailAddressesInput', () => {
  it('reads the file rendered by the stack and refuses an address outside its domains', () => {
    expect(parseMailAddressesInput(input)).toEqual(input);
    expect(() =>
      parseMailAddressesInput({ ...input, addresses: { alice: ['alice@autre.example'] } }),
    ).toThrow(/domaine/);
  });
});

describe('resolveMailUsers', () => {
  const keycloak = {
    findUserByUsername: (username: string) =>
      Promise.resolve(
        {
          alice: { id: 'kc-alice', attributes: { newgate_tenant_id: [TENANT] } },
          bob: { id: 'kc-bob', attributes: { newgate_tenant_id: [TENANT] } },
          carol: { id: 'kc-carol', attributes: {} },
        }[username] ?? null,
      ),
  };
  const identity = {
    getUserBySub: (_tenant: string, sub: string) =>
      Promise.resolve(
        ({ 'kc-alice': { id: ALICE }, 'kc-bob': { id: BOB } } as Record<string, { id: string }>)[
          sub
        ] ?? null,
      ),
  };

  it('maps a Keycloak username to the NewGate user whose mail account exists', async () => {
    const resolved = await resolveMailUsers(['alice', 'bob', 'carol', 'dave'], {
      keycloak,
      identity,
      hasMailAccount: (_tenant, userId) => Promise.resolve(userId === ALICE),
    });
    expect([...resolved]).toEqual([
      ['alice', ALICE],
      ['bob', null],
      ['carol', null],
      ['dave', null],
    ]);
  });
});
