import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AddressUnavailableError, StalwartUnavailableError } from '../domain/errors.ts';
import { createAddressDirectory } from './address-directory.ts';

const userId = randomUUID();

type Call = [string, Record<string, unknown>, string];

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
      return [method, answers[method] ?? defaults[method], id];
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
