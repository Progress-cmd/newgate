import { describe, expect, it } from 'vitest';
import { createEntryNames, createMacroFinder } from './macros.ts';

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const stream = (name: string) => Buffer.from(name, 'utf16le');
const ole = (name: string) => Buffer.concat([OLE, Buffer.alloc(700, 7), stream(name)]);

const found = (bytes: Uint8Array, { name = '', size = bytes.length } = {}) => {
  const finder = createMacroFinder(name);
  for (let at = 0; at < bytes.length; at += size) finder.push(bytes.subarray(at, at + size));
  return finder.found();
};

describe('macros dans un contenu (D-125)', () => {
  it.each([1, 7, 64, 4096])('reconnaît un projet VBA, lu par morceaux de %i', (size) => {
    expect(found(ole('_VBA_PROJECT'), { size })).toBe(true);
  });

  it('un document OLE sans projet VBA, ou un texte qui en parle, n’en porte pas', () => {
    expect(found(ole('WordDocument'))).toBe(false);
    expect(found(stream('_VBA_PROJECT'))).toBe(false);
    expect(found(Buffer.concat([Buffer.from('x'), ole('_VBA_PROJECT')]))).toBe(false);
    expect(found(new Uint8Array())).toBe(false);
  });

  it.each([1, 5, 4096])('reconnaît une feuille de macros Excel 4, par morceaux de %i', (size) => {
    const types = '<Override ContentType="application/vnd.ms-excel.macrosheet+xml"/>';
    const name = '[Content_Types].xml';
    expect(found(Buffer.from(types), { name, size })).toBe(true);
    expect(found(Buffer.from(types, 'utf16le'), { name, size })).toBe(true);
    expect(found(Buffer.from(types), { name: name.toUpperCase(), size })).toBe(true);
    expect(found(Buffer.from(types.replace('macrosheet', 'MacroSheet')), { name, size })).toBe(
      true,
    );
    expect(found(Buffer.from('<Types/>'), { name, size })).toBe(false);
    expect(found(Buffer.from(types), { name: 'word/document.xml', size })).toBe(false);
  });
});

describe('liste des types démesurée (D-125)', () => {
  it('n’en lit que le début : un contenu piégé ne retient pas l’antivirus', () => {
    const finder = createMacroFinder('[Content_Types].xml');
    const chunk = Buffer.alloc(2 ** 16, 'x');
    const start = process.cpuUsage().user;
    for (let i = 0; i < 4096; i += 1) finder.push(chunk);
    finder.push(Buffer.from('macrosheet'));
    expect(finder.found()).toBe(false);
    // 256 Mio : plusieurs secondes si chaque octet était regardé.
    expect((process.cpuUsage().user - start) / 1000).toBeLessThan(1000);
  });
});

describe('macros d’après les noms des entrées (D-125)', () => {
  const names = (...all: string[]) => {
    const entries = createEntryNames();
    for (const name of all) entries.see(name);
    return entries.found();
  };

  it('reconnaît les macros d’un document LibreOffice, où que soit son type', () => {
    expect(names('mimetype', 'Basic/script-lc.xml')).toBe(true);
    expect(names('Scripts/python/a.py', 'mimetype')).toBe(true);
    expect(names('mimetype', 'scripts\\python\\a.py')).toBe(true);
  });

  it('une archive ordinaire qui range des scripts n’en est pas un', () => {
    expect(names('Scripts/python/a.py', 'Basic/script-lc.xml')).toBe(false);
    expect(names('mimetype', 'content.xml', 'OEBPS/Scripts/a.js')).toBe(false);
    expect(names('mimetype', 'Scripts/')).toBe(false);
  });
});
