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
  locked: false,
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
      'compress',
      'protect',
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
      'compress',
      'protect',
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

  it('extracts a ZIP, compresses the rest', () => {
    const zip = (patch: Partial<DriveNode> = {}) =>
      node({ name: 'Photos.ZIP', preview: null, type: 'other', ...patch });
    expect(ids(zip())).toContain('extract');
    expect(ids(zip())).toContain('protect');
    expect(ids(zip())).not.toContain('compress');
    expect(ids(node())).not.toContain('extract');
    const why = (id: string, patch: Parameters<typeof scan>[0]) =>
      nodeActions(zip({ scan: scan(patch) }), CONTEXT).find((a) => a.id === id)?.unavailable;
    const encrypted = { status: 'unscannable', reason: 'encrypted' } as const;
    // Chiffrée ou trop grosse, la personne qui l'a déposée peut l'extraire : chaque fichier sera analysé.
    expect(why('extract', encrypted)).toBeUndefined();
    expect(why('extract', { ...encrypted, reason: 'too_large' })).toBeUndefined();
    expect(why('extract', { ...encrypted, reason: 'protected', released: true })).toBeUndefined();
    expect(why('extract', { ...encrypted, mine: false })).toBe('notScanned');
    expect(why('extract', { ...encrypted, reason: 'bomb' })).toBe('notScanned');
    expect(why('extract', { status: 'pending' })).toBe('waitForScan');
    expect(why('extract', { status: 'infected' })).toBe('threat');
    expect(why('protect', encrypted)).toBe('notScanned');
    expect(why('protect', { status: 'pending' })).toBe('waitForScan');
  });

  it('removes the password of a protected document, which the editor does not open', () => {
    const doc = (patch: Partial<DriveNode> = {}) =>
      node({ name: 'a.docx', preview: null, type: 'document', locked: true, ...patch });
    expect(ids(doc())).toContain('unprotect');
    expect(openTarget(doc(), CONTEXT)).toBe('viewer');
    expect(ids(doc({ locked: false }))).not.toContain('unprotect');
    expect(ids(doc({ name: 'a.doc' }))).not.toContain('unprotect');
    const why = (patch: Parameters<typeof scan>[0]) =>
      nodeActions(doc({ scan: scan(patch) }), CONTEXT).find((a) => a.id === 'unprotect')
        ?.unavailable;
    const encrypted = { status: 'unscannable', reason: 'encrypted' } as const;
    expect(why(encrypted)).toBeUndefined();
    expect(why({ ...encrypted, mine: false })).toBe('notScanned');
    expect(why({ status: 'infected' })).toBe('threat');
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
      'compress',
      'protect',
      'favorite',
      'trash',
    ]);
    expect(
      selectionActions([node({ favorite: true }), { ...other, favorite: true }], CONTEXT).map(
        (a) => a.id,
      ),
    ).toEqual(['archive', 'move', 'compress', 'protect', 'unfavorite', 'trash']);
    expect(selectionActions([], CONTEXT)).toEqual([]);
  });
});
