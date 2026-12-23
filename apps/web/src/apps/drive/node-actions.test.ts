import { describe, expect, it } from 'vitest';
import type { DriveNode } from '../../lib/api.ts';
import { nodeActions, openTarget, selectionActions } from './node-actions.ts';

const node = (patch: Partial<DriveNode> = {}): DriveNode => ({
  nodeId: '0193a000-0000-7000-8000-000000000001',
  kind: 'file',
  parentId: '0193a000-0000-7000-8000-000000000009',
  name: 'photo.png',
  sizeBytes: 10,
  createdAt: '2026-12-08T09:00:00.000Z',
  updatedAt: '2026-12-08T09:00:00.000Z',
  trashedAt: null,
  scan: { status: 'clean', reason: null, signature: null, released: false, mine: true },
  preview: 'image',
  type: 'image',
  favorite: false,
  ...patch,
});
const scan = (patch: Partial<NonNullable<DriveNode['scan']>>) => ({
  status: 'clean' as const,
  reason: null,
  signature: null,
  released: false,
  mine: true,
  ...patch,
});
const CONTEXT = { editor: true, previewable: true };
const ids = (n: DriveNode, context = CONTEXT) => nodeActions(n, context).map((a) => a.id);

describe('nodeActions', () => {
  it('offers everything on a clean image', () => {
    expect(ids(node())).toEqual([
      'open',
      'download',
      'versions',
      'rename',
      'move',
      'favorite',
      'details',
      'trash',
    ]);
  });

  it('offers a folder as an archive, without versions', () => {
    expect(ids(node({ kind: 'folder', scan: null, preview: null, type: null }))).toEqual([
      'open',
      'archive',
      'rename',
      'move',
      'favorite',
      'details',
      'trash',
    ]);
  });

  it('offers to remove a favorite', () => {
    expect(ids(node({ favorite: true }))).toContain('unfavorite');
    expect(ids(node({ favorite: true }))).not.toContain('favorite');
  });

  it('says why a download is refused, and keeps the entry', () => {
    const infected = nodeActions(
      node({ scan: scan({ status: 'infected', signature: 'Eicar' }) }),
      CONTEXT,
    );
    expect(infected.find((a) => a.id === 'download')?.unavailable).toBe('infected');
    const waiting = nodeActions(node({ scan: scan({ status: 'pending', mine: false }) }), CONTEXT);
    expect(waiting.find((a) => a.id === 'download')?.unavailable).toBe('uploaderOnly');
  });

  it('offers to release what could not be scanned, to the depositor only', () => {
    const blocked = { status: 'unscannable', reason: 'encrypted' } as const;
    expect(ids(node({ scan: scan(blocked) }))).toContain('release');
    expect(ids(node({ scan: scan({ ...blocked, mine: false }) }))).not.toContain('release');
  });

  it('opens a document in the editor, a file in the viewer, a folder in place', () => {
    const doc = node({ name: 'a.docx', preview: null, type: 'document' });
    expect(openTarget(doc, CONTEXT)).toBe('editor');
    expect(openTarget(doc, { ...CONTEXT, editor: false })).toBe('viewer');
    expect(openTarget({ ...doc, scan: scan({ status: 'infected' }) }, CONTEXT)).toBe('viewer');
    expect(openTarget(node({ kind: 'folder' }), CONTEXT)).toBe('folder');
    expect(openTarget(node(), { editor: false, previewable: false })).toBeNull();
    expect(ids(node(), { editor: false, previewable: false })).not.toContain('open');
  });
});

describe('selectionActions', () => {
  it('is the item own list for a single item', () => {
    expect(selectionActions([node()], CONTEXT)).toEqual(nodeActions(node(), CONTEXT));
  });

  it('keeps what applies to several items', () => {
    const other = node({ nodeId: '0193a000-0000-7000-8000-000000000002' });
    expect(selectionActions([node(), other], CONTEXT).map((a) => a.id)).toEqual([
      'archive',
      'move',
      'favorite',
      'trash',
    ]);
    expect(
      selectionActions([node({ favorite: true }), { ...other, favorite: true }], CONTEXT).map(
        (a) => a.id,
      ),
    ).toEqual(['archive', 'move', 'unfavorite', 'trash']);
    expect(selectionActions([], CONTEXT)).toEqual([]);
  });
});
