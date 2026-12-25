import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AddressUnavailableError, StalwartUnavailableError } from '../domain/errors.ts';
import { createAddressDirectory } from './address-directory.ts';

const userId = randomUUID();

type Call = [string, Record<string, unknown>, string];

type Answer = (args: Record<string, unknown>) => unknown;

/** Stalwart simulé : un compte, un alias posé par le serveur, un domaine. */
function setup(answers: Record<string, unknown> = {}) {
  const sent: Call[] = [];
  const call = vi.fn((_token: string, _using: readonly string[], calls: readonly unknown[]) => {
    const responses = (calls as Call[]).map(([method, args, id]) => {
      sent.push([method, args, id]);
      const defaults: Record<string, unknown> = {
        'x:Account/query': { ids: ['acc'] },
        'x:Account/get': {
          list: [
            {
              id: 'acc',
              name: userId,
              aliases: { 0: { name: 'alice', domainId: 'dom', enable: true, description: null } },
            },
          ],
        },
        'x:Domain/query': { ids: ['dom'] },
        'x:Domain/get': { list: [{ id: 'dom', name: 'example.org' }] },
        'x:Account/set': { updated: { acc: null } },
      };
      const answer = answers[method] ?? defaults[method];
      return [method, typeof answer === 'function' ? (answer as Answer)(args) : answer, id];
    });
    return Promise.resolve({ methodResponses: responses });
  });
  const session = vi.fn(() =>
    Promise.resolve({ primaryAccounts: { 'urn:stalwart:jmap': 'service' } }),
  );
  const signAddressService = vi.fn(() => Promise.resolve('jeton'));
  const directory = createAddressDirectory({
    jmap: { call, session },
    tokens: { signAddressService },
  });
  return { directory, sent };
}

describe('createAddressDirectory (D-105)', () => {
  it('reads the addresses of one account', async () => {
    const { directory } = setup();
    expect(await directory.read(userId, ['example.org'])).toEqual(['alice@example.org']);
  });

  it('only ever writes the aliases of one account: no role, no permission, no secret', async () => {
    const { directory, sent } = setup();
    await directory.change(userId, ['example.org'], (now) => [...now, 'achats@example.org']);
    const writes = sent.filter(([method]) => method.endsWith('/set'));
    expect(writes).toEqual([
      [
        'x:Account/set',
        {
          accountId: 'service',
          update: {
            acc: {
              aliases: {
                0: { name: 'alice', domainId: 'dom', enable: true, description: null },
                1: { name: 'achats', domainId: 'dom', enable: true },
              },
            },
          },
        },
        's',
      ],
    ]);
  });

  it('writes nothing when nothing changes', async () => {
    const { directory, sent } = setup();
    await directory.change(userId, ['example.org'], (now) => now);
    expect(sent.some(([method]) => method.endsWith('/set'))).toBe(false);
  });

  it('keeps an alias of a domain it does not know', async () => {
    const { directory, sent } = setup({
      'x:Account/get': {
        list: [
          {
            id: 'acc',
            name: userId,
            aliases: { 0: { name: 'vieux', domainId: 'inconnu', enable: true } },
          },
        ],
      },
    });
    await directory.change(userId, ['example.org'], (now) => [...now, 'achats@example.org']);
    expect(JSON.stringify(sent.at(-1))).toContain('"vieux"');
  });

  it('says « unavailable » when Stalwart gives the address to another account', async () => {
    const { directory } = setup({
      'x:Account/set': { notUpdated: { acc: { type: 'primaryKeyViolation' } } },
    });
    await expect(
      directory.change(userId, ['example.org'], (now) => [...now, 'prise@example.org']),
    ).rejects.toBeInstanceOf(AddressUnavailableError);
  });

  it.each([
    ['another refusal', { 'x:Account/set': { notUpdated: { acc: { type: 'forbidden' } } } }],
    ['an unreadable answer', { 'x:Account/set': {} }],
    ['no account', { 'x:Account/query': { ids: [] }, 'x:Account/get': { list: [] } }],
    [
      'the account of someone else',
      { 'x:Account/get': { list: [{ id: 'z', name: 'bob', aliases: {} }] } },
    ],
    ['no domain', { 'x:Domain/query': { ids: [] }, 'x:Domain/get': { list: [] } }],
  ])('fails on %s', async (_name, answers) => {
    const { directory } = setup(answers);
    await expect(
      directory.change(userId, ['example.org'], (now) => [...now, 'achats@example.org']),
    ).rejects.toBeInstanceOf(StalwartUnavailableError);
  });
});

describe('place prise par les boîtes (D-119)', () => {
  const other = randomUUID();
  const account = (
    id: string,
    name: string,
    usedDiskQuota: number,
    aliases = {},
    quotas: Record<string, number> = {},
  ) => ({ id, name, usedDiskQuota, aliases, quotas });

  it('reads the bytes used by one account, and writes nothing when its limit is in place', async () => {
    const { directory, sent } = setup({
      'x:Account/get': { list: [account('acc', userId, 1234, {}, { maxDiskQuota: 5000 })] },
    });
    expect(await directory.space(userId, 5000)).toBe(1234);
    expect(sent.some(([method]) => method.endsWith('/set'))).toBe(false);
    // Jamais le compte entier : ni droits, ni secrets.
    expect(sent.find(([method]) => method === 'x:Account/get')?.[1].properties).toEqual([
      'name',
      'usedDiskQuota',
      'quotas',
    ]);
  });

  it.each([
    ['none yet', {}, 5000, 5000],
    ['another one', { maxDiskQuota: 9000 }, 5000, 5000],
    // Pour Stalwart, zéro veut dire « sans limite ».
    ['zero', {}, 0, 1],
  ])('sets the limit and nothing else: %s (D-120)', async (_name, quotas, wanted, written) => {
    const { directory, sent } = setup({
      'x:Account/get': { list: [account('acc', userId, 1234, {}, quotas)] },
    });
    expect(await directory.space(userId, wanted)).toBe(1234);
    expect(sent.filter(([method]) => method.endsWith('/set'))).toEqual([
      [
        'x:Account/set',
        { accountId: 'service', update: { acc: { 'quotas/maxDiskQuota': written } } },
        's',
      ],
    ]);
  });

  it('does not pretend a refused limit is in place', async () => {
    const { directory } = setup({
      'x:Account/get': { list: [account('acc', userId, 1234)] },
      'x:Account/set': { notUpdated: { acc: { type: 'forbidden' } } },
    });
    await expect(directory.space(userId, 5000)).rejects.toBeInstanceOf(StalwartUnavailableError);
  });

  it.each([
    ['no such account', { list: [] }],
    ['the account of someone else', { list: [account('acc', other, 1234)] }],
    ['no measure', { list: [{ id: 'acc', name: userId }] }],
  ])('does not make up a figure: %s', async (_name, answer) => {
    const { directory } = setup({ 'x:Account/get': answer });
    await expect(directory.space(userId, 5000)).rejects.toBeInstanceOf(StalwartUnavailableError);
  });

  it('lists the mailboxes of people, fullest first, with an address when there is one', async () => {
    const pages = [['b', 'c'], ['d', 'e', 'f'], []];
    let page = -1;
    const people = [
      account('b', '00000000-0000-4000-8000-000000000105', 0),
      account('c', userId, 10, { 0: { name: 'alice', domainId: 'dom', enable: true } }),
      account('d', other, 500, {}, { maxDiskQuota: 5000 }),
      account('e', 'service', 9000),
      account('f', '00000000-0000-0000-0000-000000000000', 7),
    ];
    const { directory, sent } = setup({
      'x:Account/query': () => ({ ids: pages[(page += 1)] }),
      'x:Account/get': () => ({ list: people.filter(({ id }) => pages[page]?.includes(id)) }),
    });
    expect(await directory.spaces()).toEqual([
      { userId: other, address: null, usedBytes: 500, limitBytes: 5000 },
      { userId, address: 'alice@example.org', usedBytes: 10, limitBytes: null },
    ]);
    // Une page après l'autre, jusqu'à la première vide : le serveur peut en rendre moins que demandé.
    expect(
      sent.filter(([method]) => method === 'x:Account/query').map(([, args]) => args.position),
    ).toEqual([0, 2, 5]);
  });
});
