import { describe, expect, it } from 'vitest';
import { canMove, MAX_DEPTH } from './tree.ts';

describe('tree rules', () => {
  it('limits the depth to 64', () => {
    expect(MAX_DEPTH).toBe(64);
  });

  it('refuses moving a node into itself or one of its descendants', () => {
    // Chaîne des ancêtres de la cible, de la cible vers la racine.
    expect(
      canMove({
        nodeId: 'a',
        targetAncestors: ['c', 'b', 'a', 'root'],
        targetDepth: 4,
        subtreeHeight: 1,
      }),
    ).toEqual({ ok: false, reason: 'cycle' });
    expect(
      canMove({ nodeId: 'a', targetAncestors: ['a', 'root'], targetDepth: 2, subtreeHeight: 1 }),
    ).toEqual({ ok: false, reason: 'cycle' });
  });

  it('refuses a move that would exceed the depth', () => {
    expect(
      canMove({ nodeId: 'a', targetAncestors: ['t', 'root'], targetDepth: 60, subtreeHeight: 5 }),
    ).toEqual({ ok: false, reason: 'depth' });
    expect(
      canMove({ nodeId: 'a', targetAncestors: ['t', 'root'], targetDepth: 60, subtreeHeight: 4 }),
    ).toEqual({ ok: true });
  });
});
