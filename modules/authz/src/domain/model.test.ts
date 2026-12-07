import { describe, expect, it } from 'vitest';
import { impliedBy, relationTupleSchema } from './model.ts';

const id = '01900000-0000-7000-8000-000000000001';
const id2 = '01900000-0000-7000-8000-000000000002';

describe('impliedBy', () => {
  it.each([
    ['viewer', ['viewer', 'commenter', 'editor', 'owner']],
    ['commenter', ['commenter', 'editor', 'owner']],
    ['editor', ['editor', 'owner']],
    ['owner', ['owner']],
  ] as const)('%s is granted by %j', (permission, relations) => {
    expect(impliedBy(permission)).toEqual(relations);
  });
});

describe('relationTupleSchema', () => {
  const ok = (tuple: unknown) => relationTupleSchema.safeParse(tuple).success;

  it('accepts direct, inherited and group grants', () => {
    expect(
      ok({ object: { type: 'file', id }, relation: 'viewer', subject: { type: 'user', id: id2 } }),
    ).toBe(true);
    expect(
      ok({
        object: { type: 'file', id },
        relation: 'parent',
        subject: { type: 'folder', id: id2 },
      }),
    ).toBe(true);
    expect(
      ok({
        object: { type: 'folder', id },
        relation: 'editor',
        subject: { type: 'group', id: id2, relation: 'member' },
      }),
    ).toBe(true);
    expect(
      ok({ object: { type: 'group', id }, relation: 'member', subject: { type: 'user', id: id2 } }),
    ).toBe(true);
  });

  it('refuses parent towards a subject set', () => {
    expect(
      ok({
        object: { type: 'file', id },
        relation: 'parent',
        subject: { type: 'group', id: id2, relation: 'member' },
      }),
    ).toBe(false);
  });

  it('refuses member on anything but a group', () => {
    expect(
      ok({
        object: { type: 'folder', id },
        relation: 'member',
        subject: { type: 'user', id: id2 },
      }),
    ).toBe(false);
  });

  it('refuses a subject set that is not a group', () => {
    expect(
      ok({
        object: { type: 'file', id },
        relation: 'viewer',
        subject: { type: 'user', id: id2, relation: 'member' },
      }),
    ).toBe(false);
  });

  it('refuses invalid types, ids and relations', () => {
    expect(
      ok({ object: { type: 'File', id }, relation: 'viewer', subject: { type: 'user', id: id2 } }),
    ).toBe(false);
    expect(
      ok({
        object: { type: 'file', id: 'x' },
        relation: 'viewer',
        subject: { type: 'user', id: id2 },
      }),
    ).toBe(false);
    expect(
      ok({ object: { type: 'file', id }, relation: 'admin', subject: { type: 'user', id: id2 } }),
    ).toBe(false);
  });
});
