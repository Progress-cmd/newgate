// Signatures (D-107) contre Postgres : une par adresse, triées, bornées, isolées.
import { newId, parseTenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createEmailSignatures,
  EMAIL_MIGRATIONS_DIR,
  ForbiddenSenderError,
  SignatureTooLongError,
} from '../src/index.ts';
import { createSanitizer } from '../src/infra/sanitize.ts';

let db: ModuleTestDatabase;
const sanitizer = createSanitizer();
beforeAll(async () => {
  db = await startModuleTestDatabase({
    modules: [{ module: 'email', migrationsDir: EMAIL_MIGRATIONS_DIR }],
  });
}, 120_000);
afterAll(async () => {
  await Promise.all([db.close(), sanitizer.close()]);
});

const person = (tenantId = parseTenantId(newId())) => ({ tenantId, userId: newId() });

/** Tout le monde a ces adresses : seul le compte sépare les signatures. */
const api = (addresses = ['Moi@un.test', 'pro@un.test']) =>
  createEmailSignatures({
    db: db.open('email'),
    mail: {
      listIdentities: () =>
        Promise.resolve(addresses.map((email, i) => ({ id: String(i), email, name: '' }))),
    },
    compose: async (html) => {
      const body = await sanitizer.compose(html);
      if (typeof body === 'string') throw new Error(body);
      return body;
    },
  });

it('keeps one signature per address, sorted out, until it is emptied', async () => {
  const signatures = api();
  const me = person();
  const html = '<div><strong>Alice</strong></div>';
  await signatures.save(me, { email: 'moi@un.test', html: `<style>x{}</style>${html}` });
  expect(await signatures.list(me)).toEqual([
    { email: 'Moi@un.test', html },
    { email: 'pro@un.test', html: null },
  ]);
  await signatures.save(me, { email: 'Moi@un.test', html: '<div>A.</div>' });
  expect((await signatures.list(me))[0]?.html).toBe('<div>A.</div>');
  await signatures.save(me, { email: 'moi@un.test', html: '<div> </div><div></div>' });
  expect((await signatures.list(me))[0]?.html).toBeNull();
});

it('refuses the address of someone else, and what is too long', async () => {
  const signatures = api();
  const me = person();
  await expect(
    signatures.save(me, { email: 'autre@un.test', html: '<div>x</div>' }),
  ).rejects.toBeInstanceOf(ForbiddenSenderError);
  for (const html of ['<div>x</div>'.repeat(11), 'x'.repeat(5_001)]) {
    await expect(signatures.save(me, { email: 'pro@un.test', html })).rejects.toBeInstanceOf(
      SignatureTooLongError,
    );
  }
  await signatures.save(me, { email: 'pro@un.test', html: '<div>x</div>'.repeat(10) });
});

it('gives nothing to another member, nor to another tenant', async () => {
  const signatures = api();
  const alice = person();
  await signatures.save(alice, { email: 'pro@un.test', html: '<div>Alice</div>' });
  for (const other of [
    person(alice.tenantId),
    person(),
    { ...alice, tenantId: person().tenantId },
  ]) {
    expect((await signatures.list(other)).map(({ html }) => html)).toEqual([null, null]);
    await signatures.save(other, { email: 'pro@un.test', html: '' });
  }
  expect((await signatures.list(alice))[1]?.html).toBe('<div>Alice</div>');
});
