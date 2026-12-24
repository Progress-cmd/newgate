import { describe, expect, it } from 'vitest';
import type { Mailbox } from '../../lib/api.ts';
import { folderTree } from './folders.ts';

const box = (id: string, parentId: string | null = null): Mailbox => ({
  id,
  role: null,
  name: id.toUpperCase(),
  parentId,
  total: 0,
  unread: 0,
});

describe('folderTree', () => {
  it('puts each folder under its parent, and shows one whose parent is unknown', () => {
    const tree = folderTree([box('a2', 'a'), box('a'), box('b'), box('a1', 'a2'), box('z', 'x')]);
    expect(tree.map(({ box: { id }, depth, path }) => [id, depth, path.join('/')])).toEqual([
      ['a', 0, 'A'],
      ['a2', 1, 'A/A2'],
      ['a1', 2, 'A/A2/A1'],
      ['b', 0, 'B'],
      ['z', 0, 'Z'],
    ]);
  });
});
