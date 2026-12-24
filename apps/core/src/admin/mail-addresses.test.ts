import { readFileSync } from 'node:fs';
import { ADDRESS_SERVICE_ID } from '@newgate/module-mail';
import { PLANS } from '@newgate/module-tenancy';
import { describe, expect, it } from 'vitest';
import {
  aliasPlan,
  listCreatedMailAddresses,
  parseMailAddressesInput,
  resolveMailUsers,
  type MailAddressesInput,
  type MailUser,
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

const user = (userId: string, over: Partial<MailUser> = {}): MailUser => ({
  userId,
  sendPerDay: 50,
  maxMessageMb: 10,
  ...over,
});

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
        ['alice', user(ALICE)],
        ['bob', user(BOB)],
      ]),
    );
    const accounts = ops(ndjson).filter((l) => l.object === 'Account');
    expect(accounts.map((op) => Object.keys(aliasesOf(op)).length)).toEqual([0, 0, 0, 2, 1, 0]);
  });

  it('declares each mail domain, then sets the aliases of each known account', () => {
    const { ndjson, missing } = aliasPlan(
      input,
      new Map([
        ['alice', user(ALICE)],
        ['bob', user(BOB)],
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
    const { ndjson, missing } = aliasPlan(input, new Map([['alice', user(ALICE)]]));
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
      new Map([['alice', user(ALICE)]]),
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

describe('aliasPlan, addresses created in the app (D-105)', () => {
  const users = new Map([
    ['alice', user(ALICE)],
    ['bob', user(BOB)],
  ]);
  const created = (userId: string, address: string, live = true) => ({
    ...user(userId),
    address,
    live,
  });
  const namesOf = (ndjson: string) =>
    Object.fromEntries(
      accountsSet(ops(ndjson)).map((op) => [
        (Object.values(op.value)[0] as { name: string }).name,
        Object.values(aliasesOf(op)).map((alias) => (alias as { name: string }).name),
      ]),
    );

  it('keeps them, after those of instance.yaml, and gives their owner the limits of the plan', () => {
    const CAROL = '0190c3d2-0000-7000-8000-00000000ca01';
    const { ndjson } = aliasPlan(input, users, [
      created(ALICE, 'boutique@example.org'),
      { ...created(CAROL, 'carol@example.org'), sendPerDay: 7 },
    ]);
    expect(namesOf(ndjson)).toEqual({
      [ALICE]: ['alice', 'contact', 'boutique'],
      [BOB]: ['bob'],
      [CAROL]: ['carol'],
    });
    expect(ndjson).toContain(`"key":"${CAROL}@newgate-dav.example.org","value":"7"`);
    expect(ndjson).toContain('"rate":{"count":7,');
  });

  it('declares an address once when instance.yaml now gives it to the same person', () => {
    const { ndjson } = aliasPlan(input, users, [created(ALICE, 'contact@example.org')]);
    expect(namesOf(ndjson)[ALICE]).toEqual(['alice', 'contact']);
  });

  it('stops when instance.yaml gives someone an address that another person created', () => {
    for (const known of [users, new Map([['bob', user(BOB)]])]) {
      expect(() => aliasPlan(input, known, [created(BOB, 'contact@example.org')])).toThrow(
        /contact@example\.org.*alice/,
      );
    }
  });

  it('skips and reports an address on a domain that the instance no longer has', () => {
    const { ndjson, skipped } = aliasPlan(input, users, [created(ALICE, 'alice@parti.example')]);
    expect(skipped).toEqual(['alice@parti.example']);
    expect(namesOf(ndjson)[ALICE]).toEqual(['alice', 'contact']);
  });

  it('gives NewGate a sender only where addresses are open, and takes it back once closed', () => {
    const closed = ops(aliasPlan(input, users).ndjson).filter(
      (op) => op.object === 'Account' && JSON.stringify(op).includes(ADDRESS_SERVICE_ID),
    );
    expect(closed.map(aliasesOf)).toEqual([{}, {}]);
    const open = { ...input, serviceMail: true };
    expect(namesOf(aliasPlan(open, users).ndjson)[ADDRESS_SERVICE_ID]).toEqual(['noreply']);
    expect(aliasPlan(open, users).ndjson).toContain('"rate":{"count":500,');
    const taken = { ...open, addresses: { alice: ['noreply@example.org'] } };
    expect(namesOf(aliasPlan(taken, users).ndjson)).toEqual({ [ALICE]: ['noreply'] });
  });

  it('empties the account of someone who has no address left, without a conflict', () => {
    const DORA = '0190c3d2-0000-7000-8000-00000000d0a0';
    const { ndjson } = aliasPlan(input, users, [
      created(DORA, 'contact@example.org', false),
      created(DORA, 'dora@parti.example'),
    ]);
    const mine = ops(ndjson).filter(
      (op) => op.object === 'Account' && JSON.stringify(op).includes(DORA),
    );
    expect(mine.map(aliasesOf)).toEqual([{}, {}]);
  });
});

describe('aliasPlan, send limits (D-78)', () => {
  const limits = (ndjson: string) =>
    ops(ndjson)
      .filter((l) => l.object === 'MemoryLookupKeyValue')
      .map((l) => Object.values(l.value)[0]);
  const throttles = (ndjson: string) =>
    ops(ndjson)
      .filter((l) => l.object === 'MtaInboundThrottle')
      .map((l) => Object.values(l.value)[0]);

  it('declares the limits of each account, then one daily throttle per distinct value', () => {
    const { ndjson } = aliasPlan(
      input,
      new Map([
        ['alice', user(ALICE, { sendPerDay: 1000, maxMessageMb: 25 })],
        ['bob', user(BOB, { sendPerDay: 1000, maxMessageMb: 5 })],
      ]),
    );
    const entry = (namespace: string, userId: string, value: string) => ({
      namespace,
      key: `${userId}@newgate-dav.example.org`,
      value,
      isGlobPattern: false,
    });
    expect(limits(ndjson)).toEqual([
      entry('newgate-send', ALICE, '1000'),
      entry('newgate-size', ALICE, String(25 * 1024 * 1024)),
      entry('newgate-send', BOB, '1000'),
      entry('newgate-size', BOB, String(5 * 1024 * 1024)),
    ]);
    expect(throttles(ndjson)).toEqual([
      {
        enable: true,
        description: "NewGate : plafond d'envoi 1000",
        key: { authenticatedAs: true },
        match: {
          match: {},
          else: "rcpt != '' && key_get('newgate-send', authenticated_as) == '1000'",
        },
        rate: { count: 1000, period: 86_400_000 },
      },
    ]);
  });

  it('writes 0 for an account that may not send, without a throttle (Stalwart refuses a rate of 0)', () => {
    const { ndjson } = aliasPlan(input, new Map([['alice', user(ALICE, { sendPerDay: 0 })]]));
    expect(limits(ndjson)).toContainEqual(
      expect.objectContaining({ namespace: 'newgate-send', value: '0' }),
    );
    expect(throttles(ndjson)).toEqual([]);
  });

  it('leaves to an undeclared account the lowest entitlements of the catalog', () => {
    const plan = ops(
      readFileSync(new URL('../../../../infra/stalwart/plan.ndjson.tmpl', import.meta.url), 'utf8'),
    );
    const throttle = plan.find((l) => l.object === 'MtaInboundThrottle');
    expect(Object.values(throttle?.value ?? {})[0]).toMatchObject({
      rate: { count: Math.min(...Object.values(PLANS).map((p) => p.mailSendPerDay)) },
    });
    expect(plan.find((l) => l.object === 'MtaStageData')?.value).toMatchObject({
      maxMessageSize: {
        else: String(
          Math.min(...Object.values(PLANS).map((p) => p.mailMaxMessageMb)) * 1024 * 1024,
        ),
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

describe('listCreatedMailAddresses', () => {
  it('reads every tenant, with its limits, and keeps a suspended account from sending', async () => {
    const other = '0190c3d2-0000-7000-8000-0000000000bb';
    const list = await listCreatedMailAddresses({
      listTenants: () => Promise.resolve([TENANT, other]),
      tenancy: {
        getEntitlements: (tenantId) =>
          Promise.resolve({
            mailSendPerDay: tenantId === TENANT ? 50 : 1000,
            mailMaxMessageMb: 10,
          }),
      },
      listCreatedAddresses: (tenantId) =>
        Promise.resolve([
          tenantId === TENANT
            ? { userId: ALICE, address: 'a@example.org', live: true, suspended: false }
            : { userId: BOB, address: 'b@example.org', live: false, suspended: true },
        ]),
    });
    expect(list).toEqual([
      { userId: ALICE, address: 'a@example.org', live: true, sendPerDay: 50, maxMessageMb: 10 },
      { userId: BOB, address: 'b@example.org', live: false, sendPerDay: 0, maxMessageMb: 10 },
    ]);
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

  const getEntitlements = () => Promise.resolve({ mailSendPerDay: 1000, mailMaxMessageMb: 25 });

  it('maps a Keycloak username to the NewGate user whose mail account exists, with its limits', async () => {
    const resolved = await resolveMailUsers(['alice', 'bob', 'carol', 'dave'], {
      keycloak,
      identity,
      tenancy: { getEntitlements },
      mailAccountStatus: (_tenant, userId) => Promise.resolve(userId === ALICE ? 'active' : null),
    });
    expect([...resolved]).toEqual([
      ['alice', { userId: ALICE, tenantId: TENANT, sendPerDay: 1000, maxMessageMb: 25 }],
      ['bob', null],
      ['carol', null],
      ['dave', null],
    ]);
  });

  it('keeps a suspended account from sending', async () => {
    const resolved = await resolveMailUsers(['alice'], {
      keycloak,
      identity,
      tenancy: { getEntitlements },
      mailAccountStatus: () => Promise.resolve('disabled' as const),
    });
    expect(resolved.get('alice')).toMatchObject({ userId: ALICE, sendPerDay: 0 });
  });
});
