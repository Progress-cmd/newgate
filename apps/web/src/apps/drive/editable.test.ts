import { describe, expect, it } from 'vitest';
import type { DriveNode } from '../../lib/api.ts';
import { extensionOf, isEditable, MAX_EDITABLE_BYTES } from './editable.ts';

const node = (name: string, overrides: Partial<DriveNode> = {}): DriveNode => ({
  nodeId: 'n',
  kind: 'file',
  parentId: 'p',
  name,
  sizeBytes: 3000,
  createdAt: '',
  updatedAt: '',
  trashedAt: null,
  preview: null,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  scan: null,
  ...overrides,
});

describe('isEditable', () => {
  it.each(['a.docx', 'a.xlsx', 'a.pptx', 'a.odt', 'a.ods', 'a.odp', 'A.DOCX', 'a.b.docx'])(
    'opens %s',
    (name) => {
      expect(isEditable(node(name))).toBe(true);
    },
  );
  it.each(['a.doc', 'a.docm', 'a.pdf', 'a.txt', 'docx', '.docx', 'a.docx.zip', 'a'])(
    'leaves %s to the download',
    (name) => {
      expect(isEditable(node(name))).toBe(false);
    },
  );
  it('leaves a folder and a file over 100 MiB', () => {
    expect(isEditable(node('a.docx', { kind: 'folder' }))).toBe(false);
    expect(isEditable(node('a.docx', { sizeBytes: MAX_EDITABLE_BYTES }))).toBe(true);
    expect(isEditable(node('a.docx', { sizeBytes: MAX_EDITABLE_BYTES + 1 }))).toBe(false);
  });
  it('reads the extension in lower case', () => {
    expect(['A.ODT', 'a.b.xlsx', '.docx', 'a'].map(extensionOf)).toEqual(['odt', 'xlsx', '', '']);
  });
});
