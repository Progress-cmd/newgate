import { describe, expect, it } from 'vitest';
import { createLockFinder, protectableKind } from './protection.ts';

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const office = Buffer.concat([
  Buffer.from(OLE),
  Buffer.alloc(2_000),
  Buffer.from('EncryptedPackage', 'utf16le'),
  Buffer.alloc(100),
]);
const pdf = (trailer: string) =>
  Buffer.from(`%PDF-1.7\n${'x'.repeat(3_000)}\ntrailer<</Root 1 0 R${trailer}>>\n%%EOF`);
const locked = (bytes: Uint8Array, size = bytes.length) => {
  const finder = createLockFinder();
  for (let at = 0; at < bytes.length; at += size) finder.push(bytes.subarray(at, at + size));
  return finder.locked();
};

describe('protectableKind', () => {
  it.each([
    ['a.PDF', 'pdf'],
    ['a.docx', 'office'],
    ['a.xlsx', 'office'],
    ['a.pptx', 'office'],
    ['a.doc', null],
    ['a.docm', null],
    ['a.odt', null],
    ['pdf', null],
  ])('%s: %s', (name, kind) => {
    expect(protectableKind(name)).toBe(kind);
  });
});

describe('createLockFinder', () => {
  it.each([1, 7, 64, 100_000])('finds a password, in pieces of %i bytes', (size) => {
    expect(locked(office, size)).toBe(true);
    expect(locked(pdf('/Encrypt 12 0 R'), size)).toBe(true);
    expect(locked(pdf('/Encrypt<</Filter/Standard>>'), size)).toBe(true);
  });

  it('is not fooled by what only looks like one', () => {
    expect(locked(pdf(''))).toBe(false);
    expect(locked(pdf('/EncryptMetadata false'))).toBe(false);
    expect(locked(Buffer.from('texte : /Encrypt 12 0 R'))).toBe(false);
    expect(locked(Buffer.from('EncryptedPackage', 'utf16le'))).toBe(false);
    expect(locked(new Uint8Array())).toBe(false);
  });
});
