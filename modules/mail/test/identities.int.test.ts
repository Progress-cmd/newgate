// Adresses lisibles vues du module mail (D-74) : compte approvisionné, identités de l'utilisateur.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAccountProvisioned, type MailContext } from '../src/index.ts';
import { type MailFixture, startMailFixture } from './support.ts';

let f: MailFixture;

beforeAll(async () => {
  f = await startMailFixture();
}, 300_000);

afterAll(async () => {
  await f.close();
});

/** Plan d'alias tel que `admin mail-addresses` l'écrit. */
function aliases(ctx: MailContext, addresses: string[]): string {
  const domains = [...new Set(addresses.map((a) => a.slice(a.indexOf('@') + 1)))];
  return `${[
    ...domains.map((name, i) => ({
      '@type': 'upsert',
      object: 'Domain',
      matchOn: ['name'],
      value: { [`dom-${String(i)}`]: { name } },
    })),
    {
      '@type': 'upsert',
      object: 'Account',
      matchOn: ['name'],
      value: {
        'acc-0': {
          '@type': 'User',
          name: ctx.userId,
          aliases: Object.fromEntries(
            addresses.map((a, i) => [
              String(i),
              {
                name: a.slice(0, a.indexOf('@')),
                domainId: `#dom-${String(domains.indexOf(a.slice(a.indexOf('@') + 1)))}`,
                enable: true,
              },
            ]),
          ),
        },
      },
    },
  ]
    .map((op) => JSON.stringify(op))
    .join('\n')}\n`;
}

const emails = async (ctx: MailContext) => (await f.mail.listIdentities(ctx)).map((i) => i.email);

describe('isAccountProvisioned', () => {
  it('is true only once the Stalwart account exists, and only in its own tenant', async () => {
    const db = f.mdb.open('mail');
    const ctx = f.user();
    expect(await isAccountProvisioned(db, ctx)).toBe(false);
    await f.mail.ensureAccount(ctx);
    expect(await isAccountProvisioned(db, ctx)).toBe(true);
    expect(await isAccountProvisioned(db, { ...f.user(), userId: ctx.userId })).toBe(false);
  });
});

describe('listIdentities', () => {
  it('never shows the technical address, even when the user has no readable one', async () => {
    const ctx = f.user();
    expect(await f.mail.listIdentities(ctx)).toEqual([]);
  });

  it('lists the addresses declared after the first visit, the primary domain first', async () => {
    const ctx = f.user();
    expect(await emails(ctx)).toEqual([]);
    await f.stalwart.applyPlan(aliases(ctx, ['alice@un.test', 'contact@un.test']));
    expect(await emails(ctx)).toEqual(['alice@un.test', 'contact@un.test']);
    // Changement de domaine : le nouveau en principal, l'ancien gardé en secondaire.
    await f.stalwart.applyPlan(
      aliases(ctx, ['alice@deux.test', 'alice@un.test', 'contact@un.test']),
    );
    expect(await emails(ctx)).toEqual(['alice@deux.test', 'alice@un.test', 'contact@un.test']);
    // Adresse retirée : elle ne peut plus servir d'expéditeur.
    await f.stalwart.applyPlan(aliases(ctx, ['alice@deux.test']));
    expect(await emails(ctx)).toEqual(['alice@deux.test']);
    for (const identity of await f.mail.listIdentities(ctx)) {
      expect(Object.keys(identity).sort()).toEqual(['email', 'id', 'name']);
    }
  }, 240_000);
});
