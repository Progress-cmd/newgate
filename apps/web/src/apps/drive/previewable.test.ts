import { describe, expect, it } from 'vitest';
import type { DriveNode } from '../../lib/api.ts';
import { neighbourOf, positionOf, previewableRows, refusalOf } from './previewable.ts';
import type { ScanInfo } from './scan-status.tsx';

const scan = (over: Partial<ScanInfo> = {}): ScanInfo => ({
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
  ...over,
});

const node = (nodeId: string, over: Partial<DriveNode> = {}): DriveNode => ({
  nodeId,
  kind: 'file',
  parentId: 'root',
  name: nodeId,
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  trashedAt: null,
  scan: scan(),
  preview: 'image',
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  ...over,
});

// Dossier, image, texte, PDF, menace (dont la lecture de `preview` est périmée), image.
const rows = [
  node('dir', { kind: 'folder', scan: null, preview: null }),
  node('a'),
  node('txt', { preview: null }),
  node('b', { preview: 'pdf' }),
  node('virus', { scan: scan({ status: 'infected' }) }),
  node('c'),
];
const ids = (list: readonly DriveNode[]) => list.map((n) => n.nodeId);

describe('previewableRows', () => {
  it('keeps, in list order, the files the list says can be previewed', () => {
    expect(ids(previewableRows(rows))).toEqual(['a', 'b', 'c']);
  });
});

describe('positionOf', () => {
  it('ranks a previewable file among the previewable ones', () => {
    expect(positionOf(rows, 'b')).toEqual({ index: 2, total: 3 });
  });

  it('has nothing to say about another file, or one that left the list', () => {
    expect(positionOf(rows, 'txt')).toBeNull();
    expect(positionOf(rows, 'gone')).toBeNull();
  });
});

describe('neighbourOf', () => {
  const at = (id: string, direction: -1 | 1, lastIndex = 0) =>
    neighbourOf(rows, id, lastIndex, direction)?.nodeId ?? null;

  it('skips what cannot be previewed, in list order', () => {
    expect(at('a', 1)).toBe('b');
    expect(at('b', 1)).toBe('c');
    expect(at('c', -1)).toBe('b');
  });

  it('does not loop', () => {
    expect(at('a', -1)).toBeNull();
    expect(at('c', 1)).toBeNull();
  });

  it('starts from a file that cannot be previewed', () => {
    expect(at('txt', 1)).toBe('b');
    expect(at('txt', -1)).toBe('a');
  });

  it('starts again from the last known rank of a file that left the list', () => {
    // « b » (rang 3) retiré : ce qui occupe désormais ce rang est son suivant.
    const without = rows.filter((n) => n.nodeId !== 'b');
    expect(neighbourOf(without, 'b', 3, 1)?.nodeId).toBe('c');
    expect(neighbourOf(without, 'b', 3, -1)?.nodeId).toBe('a');
  });
});

describe('refusalOf (maquettes, § 3.1)', () => {
  it('says nothing about a sound file before the server has answered', () => {
    expect(refusalOf(scan(), null)).toBeNull();
    expect(refusalOf(null, null)).toBeNull();
  });

  it.each([
    [scan({ status: 'pending' }), 'pending'],
    [scan({ status: 'infected' }), 'infected'],
    [scan({ status: 'unscannable', reason: 'encrypted' }), 'unscannable'],
    [scan({ status: 'unscannable', reason: 'bomb' }), 'unscannable'],
    [scan({ status: 'unscannable', reason: 'encrypted', released: true }), 'released'],
    [scan({ status: 'unscannable', reason: 'protected', released: true }), 'protected'],
    [scan({ status: 'unscannable', reason: 'too_large' }), 'scan-too-large'],
  ])('reads the analysis status first (%o)', (info, kind) => {
    expect(refusalOf(info, null)).toEqual({ kind, scan: info });
  });

  it.each(['format', 'too-large', 'disabled'])('takes the reason %s of the server', (reason) => {
    expect(refusalOf(scan(), reason)).toEqual({ kind: reason, scan: scan() });
  });

  it.each([
    ['file-infected', 'infected', 'infected'],
    ['file-unscannable', 'unscannable', 'unscannable'],
    ['scan-pending', 'pending', 'pending'],
  ])('lets a %s refusal win over a stale sound reading', (problem, kind, status) => {
    const refusal = refusalOf(scan({ mine: false }), problem);
    expect(refusal?.kind).toBe(kind);
    expect(refusal?.scan).toMatchObject({ status, mine: false, released: false });
  });

  it('uses the sub-reason of the server for a file it cannot scan', () => {
    expect(refusalOf(scan(), 'file-unscannable', 'too_large')?.kind).toBe('scan-too-large');
    expect(refusalOf(scan(), 'file-unscannable', 'bomb')?.scan?.reason).toBe('bomb');
  });

  it('keeps the fuller reading when it agrees with the server', () => {
    const info = scan({ status: 'infected', signature: 'Win.Test.X' });
    expect(refusalOf(info, 'file-infected')).toEqual({ kind: 'infected', scan: info });
  });

  it('ignores a reason it does not know', () => {
    expect(refusalOf(scan(), 'autre')).toBeNull();
  });
});
