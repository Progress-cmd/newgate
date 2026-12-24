// Adresses créées dans l'appli (D-105), contre un vrai Stalwart et une vraie base.
import { newId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccountDisabledError,
  AddressesClosedError,
  AddressLimitError,
  AddressUnavailableError,
  LastAddressError,
  listCreatedAddresses,
  type MailContext,
  NotFoundError,
  reserveManagedAddresses,
} from '../src/index.ts';
import { MANAGED_ADDRESS, type MailFixture, OPEN_TENANT, startMailFixture } from './support.ts';

let f: MailFixture;

beforeAll(async () => {
  f = await startMailFixture();
  await f.stalwart.applyPlan(
    ['un.test', 'deux.test']
      .map((name) =>
        JSON.stringify({
          '@type': 'upsert',
          object: 'Domain',
          matchOn: ['name'],
          value: { d: { name } },
        }),
      )
      .join('\n'),
  );
}, 300_000);

afterAll(async () => {
  await f.close();
});

const MAX = 10;
const fresh = (domain = 'un.test') => `a-${newId().slice(-8)}@${domain}`;
const placed = async (ctx: MailContext) =>
  (await f.mail.listIdentities(ctx)).map(({ email }) => email);
const items = async (ctx: MailContext) =>
  // Les redirections ont leurs propres essais.
  (await f.mail.listAddresses(ctx)).items.map(({ id, address, state, redirect }) => {
    expect(redirect).toBeNull();
    return { id, address, state };
  });
const sql = (text: string, values: unknown[]) => f.mdb.env.superuser.query(text, values);

describe('créer une adresse', () => {
  it('is in place at once, and listed with the domains open to the user', async () => {
    const alice = f.user(OPEN_TENANT);
    const address = fresh();
    const created = await f.mail.createAddress(alice, address.toUpperCase(), MAX);
    expect(created).toMatchObject({ address, state: 'active' });
    expect(await placed(alice)).toEqual([address]);
    expect(await f.mail.listAddresses(alice)).toEqual({
      items: [{ ...created, redirect: null }],
      domains: ['deux.test', 'un.test'],
    });
  });

  it('keeps the addresses already there, and is the same when asked twice', async () => {
    const alice = f.user(OPEN_TENANT);
    const [one, two] = [fresh(), fresh('deux.test')];
    const first = await f.mail.createAddress(alice, one, MAX);
    await f.mail.createAddress(alice, two, MAX);
    expect(await f.mail.createAddress(alice, one, MAX)).toEqual(first);
    expect((await placed(alice)).sort()).toEqual([one, two].sort());
  });

  it('loses none of the addresses created at the same time', async () => {
    const alice = f.user(OPEN_TENANT);
    const wanted = Array.from({ length: 4 }, () => fresh());
    await Promise.all(wanted.map((address) => f.mail.createAddress(alice, address, MAX)));
    expect((await placed(alice)).sort()).toEqual([...wanted].sort());
  });

  it('is closed to a tenant that instance.yaml does not list', async () => {
    const bob = f.user();
    await expect(f.mail.createAddress(bob, fresh(), MAX)).rejects.toBeInstanceOf(
      AddressesClosedError,
    );
    expect(await f.mail.listAddresses(bob)).toEqual({ items: [], domains: [] });
  });

  it('gives one answer for a taken, reserved, managed or retired address', async () => {
    const alice = f.user(OPEN_TENANT);
    const carol = f.user(OPEN_TENANT);
    const taken = fresh();
    await f.mail.createAddress(alice, taken, MAX);
    const retired = await f.mail.createAddress(alice, fresh(), MAX);
    await f.mail.retireAddress(alice, retired.id ?? '');
    for (const address of [taken, retired.address, 'postmaster@un.test', MANAGED_ADDRESS]) {
      await expect(f.mail.createAddress(carol, address, MAX)).rejects.toBeInstanceOf(
        AddressUnavailableError,
      );
    }
    expect(await items(carol)).toEqual([]);
  });

  it('keeps no reservation for an address that only Stalwart knows to be taken', async () => {
    const alice = f.user(OPEN_TENANT);
    const carol = f.user(OPEN_TENANT);
    const { address, id } = await f.mail.createAddress(alice, fresh(), MAX);
    await sql('delete from mail.addresses where id = $1', [id]);
    await expect(f.mail.createAddress(carol, address, MAX)).rejects.toBeInstanceOf(
      AddressUnavailableError,
    );
    const { rows } = await sql('select 1 from mail.addresses where address = $1', [address]);
    expect(rows).toEqual([]);
  });

  it('says the same of any address once the limit is reached', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.createAddress(alice, fresh(), 1);
    for (const address of [fresh(), 'postmaster@un.test', MANAGED_ADDRESS]) {
      await expect(f.mail.createAddress(alice, address, 1)).rejects.toBeInstanceOf(
        AddressLimitError,
      );
    }
  });

  it('serves many people at once through the single service account', async () => {
    const people = Array.from({ length: 12 }, () => f.user(OPEN_TENANT));
    await Promise.all(people.map((ctx) => f.mail.ensureAccount(ctx)));
    const created = await Promise.all(people.map((ctx) => f.mail.createAddress(ctx, fresh(), MAX)));
    expect(created.map(({ state }) => state)).toEqual(Array(12).fill('active'));
  });

  it('stops at the entitlement, even with simultaneous requests', async () => {
    const alice = f.user(OPEN_TENANT);
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => f.mail.createAddress(alice, fresh(), 2)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(AddressLimitError);
    }
  });

  it('does not let someone reserve names without end by retiring them', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.createAddress(alice, fresh(), 2);
    for (let i = 0; i < 5; i++) {
      const { id } = await f.mail.createAddress(alice, fresh(), 2);
      await f.mail.retireAddress(alice, id ?? '');
    }
    await expect(f.mail.createAddress(alice, fresh(), 2)).rejects.toBeInstanceOf(AddressLimitError);
  });
});

describe('retirer une adresse', () => {
  it('stops it at once, keeps it for its owner, who can take it back', async () => {
    const alice = f.user(OPEN_TENANT);
    const kept = await f.mail.createAddress(alice, fresh(), MAX);
    const gone = await f.mail.createAddress(alice, fresh(), MAX);
    await f.mail.retireAddress(alice, gone.id ?? '');
    expect(await placed(alice)).toEqual([kept.address]);
    expect(await items(alice)).toEqual([kept, { ...gone, state: 'retired' }]);
    expect(await f.mail.createAddress(alice, gone.address, MAX)).toEqual(gone);
    expect(await placed(alice)).toContain(gone.address);
  });

  it('refuses the last one', async () => {
    const alice = f.user(OPEN_TENANT);
    const { id } = await f.mail.createAddress(alice, fresh(), MAX);
    await expect(f.mail.retireAddress(alice, id ?? '')).rejects.toBeInstanceOf(LastAddressError);
    expect(await placed(alice)).toHaveLength(1);
  });

  it('is « not found » for bob (another tenant) and carol (the same tenant)', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.createAddress(alice, fresh(), MAX);
    const { id, address } = await f.mail.createAddress(alice, fresh(), MAX);
    for (const other of [f.user(), f.user(OPEN_TENANT)]) {
      await expect(f.mail.retireAddress(other, id ?? '')).rejects.toBeInstanceOf(NotFoundError);
      expect(await items(other)).toEqual([]);
    }
    expect(await placed(alice)).toContain(address);
  });
});

describe('reprise après une panne', () => {
  it('places an address left pending, and one that Stalwart lost, on the next list', async () => {
    const alice = f.user(OPEN_TENANT);
    const pending = await f.mail.createAddress(alice, fresh(), MAX);
    const lost = await f.mail.createAddress(alice, fresh(), MAX);
    await f.stalwart.applyPlan(
      JSON.stringify({
        '@type': 'upsert',
        object: 'Account',
        matchOn: ['name'],
        value: { a: { '@type': 'User', name: alice.userId, aliases: {} } },
      }),
    );
    await sql("update mail.addresses set state = 'pending' where id = $1", [pending.id]);
    expect(await items(alice)).toEqual(expect.arrayContaining([pending, lost]));
    expect((await placed(alice)).sort()).toEqual([pending.address, lost.address].sort());
  });

  it('removes an address whose retirement did not reach Stalwart', async () => {
    const alice = f.user(OPEN_TENANT);
    const kept = await f.mail.createAddress(alice, fresh(), MAX);
    const gone = await f.mail.createAddress(alice, fresh(), MAX);
    await sql("update mail.addresses set state = 'retired' where id = $1", [gone.id]);
    expect(await items(alice)).toEqual([kept, { ...gone, state: 'retired' }]);
    expect(await placed(alice)).toEqual([kept.address]);
  });
});

describe('adresse tenue par un autre compte dans Stalwart seulement', () => {
  /** Une adresse que Bob a dans Stalwart, sans ligne en base. */
  async function held() {
    const bob = f.user(OPEN_TENANT);
    const { id, address } = await f.mail.createAddress(bob, fresh(), MAX);
    await sql('delete from mail.addresses where id = $1', [id]);
    return address;
  }
  const reserve = (ctx: MailContext, address: string) =>
    sql('insert into mail.addresses (tenant_id, id, user_id, address) values ($1, $2, $3, $4)', [
      ctx.tenantId,
      newId(),
      ctx.userId,
      address,
    ]);

  it('frees a reservation left by a timeout, and does not block the other addresses', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.ensureAccount(alice);
    const [first, second] = [await held(), await held()];
    await reserve(alice, first);
    await expect(f.mail.createAddress(alice, first, MAX)).rejects.toBeInstanceOf(
      AddressUnavailableError,
    );
    await reserve(alice, second);
    const created = await f.mail.createAddress(alice, fresh(), MAX);
    expect(created.state).toBe('active');
    expect(await items(alice)).toEqual([created]);
  });

  it('lets a person retire a reservation that never reached Stalwart', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.ensureAccount(alice);
    await reserve(alice, fresh());
    const { rows } = await sql('select id from mail.addresses where user_id = $1', [alice.userId]);
    await f.mail.retireAddress(alice, (rows[0] as { id: string }).id);
    expect(await items(alice)).toMatchObject([{ state: 'retired' }]);
  });
});

describe('compte suspendu et déploiement', () => {
  it('refuses everything to a suspended account', async () => {
    const alice = f.user(OPEN_TENANT);
    await f.mail.createAddress(alice, fresh(), MAX);
    await f.mail.suspendAccount(alice);
    await expect(f.mail.listAddresses(alice)).rejects.toBeInstanceOf(AccountDisabledError);
    await expect(f.mail.createAddress(alice, fresh(), MAX)).rejects.toBeInstanceOf(
      AccountDisabledError,
    );
  });

  it('keeps an address of instance.yaml for its last holder once it leaves the file', async () => {
    const db = f.mdb.open('mail');
    const alice = f.user(OPEN_TENANT);
    const bob = f.user(OPEN_TENANT);
    const carol = f.user(OPEN_TENANT);
    for (const ctx of [alice, bob, carol]) await f.mail.ensureAccount(ctx);
    const address = fresh();
    const hold = ({ tenantId, userId }: MailContext) =>
      reserveManagedAddresses(db, [OPEN_TENANT], [{ tenantId, userId, address }]);
    await hold(alice);
    await hold(bob);
    await hold(bob);
    for (const other of [alice, carol]) {
      await expect(f.mail.createAddress(other, address, MAX)).rejects.toBeInstanceOf(
        AddressUnavailableError,
      );
    }
    expect(await f.mail.createAddress(bob, address, MAX)).toMatchObject({ state: 'active' });
    // Une adresse vivante de la même personne n'est pas retirée au passage.
    await hold(bob);
    expect(await items(bob)).toMatchObject([{ address, state: 'active' }]);
  });

  it('gives the deployment the addresses of one tenant only, and says which to place', async () => {
    const db = f.mdb.open('mail');
    const alice = f.user(OPEN_TENANT);
    const kept = await f.mail.createAddress(alice, fresh(), MAX);
    const gone = await f.mail.createAddress(alice, fresh(), MAX);
    await f.mail.retireAddress(alice, gone.id ?? '');
    const rows = await listCreatedAddresses(db, OPEN_TENANT);
    expect(rows.filter(({ userId }) => userId === alice.userId)).toEqual([
      { userId: alice.userId, address: kept.address, live: true, suspended: false },
      { userId: alice.userId, address: gone.address, live: false, suspended: false },
    ]);
    expect(await listCreatedAddresses(db, f.user().tenantId)).toEqual([]);
  });
});
