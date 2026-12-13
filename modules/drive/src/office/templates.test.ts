import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readZip, type ZipEntry } from '../../test/zip.ts';
import { blankTemplate, type DocumentKind } from './templates.ts';

const XML = 'application/xml';
const OPC = 'application/vnd.openxmlformats-package.relationships+xml';
const OFFICE = 'application/vnd.openxmlformats-officedocument';

const KINDS: readonly {
  kind: DocumentKind;
  extension: string;
  main: string;
  mainType: string;
}[] = [
  {
    kind: 'document',
    extension: 'docx',
    main: 'word/document.xml',
    mainType: `${OFFICE}.wordprocessingml.document.main+xml`,
  },
  {
    kind: 'spreadsheet',
    extension: 'xlsx',
    main: 'xl/workbook.xml',
    mainType: `${OFFICE}.spreadsheetml.sheet.main+xml`,
  },
  {
    kind: 'presentation',
    extension: 'pptx',
    main: 'ppt/presentation.xml',
    mainType: `${OFFICE}.presentationml.presentation.main+xml`,
  },
];

const text = (entries: readonly ZipEntry[], name: string): string => {
  const entry = entries.find((e) => e.name === name);
  if (entry === undefined) throw new Error(`partie ${name} absente`);
  return entry.data.toString('utf8');
};

/** Types de contenu déclarés : par partie (Override) et par extension (Default). */
function contentTypes(entries: readonly ZipEntry[]) {
  const xml = text(entries, '[Content_Types].xml');
  const attr = (tag: string, a: string, b: string) =>
    [...xml.matchAll(new RegExp(`<${tag} ${a}="([^"]*)" ${b}="([^"]*)"/>`, 'g'))].map(
      (m) => [m[1] ?? '', m[2] ?? ''] as const,
    );
  return {
    overrides: new Map(attr('Override', 'PartName', 'ContentType')),
    defaults: new Map(attr('Default', 'Extension', 'ContentType')),
  };
}

describe.each(KINDS)('blank template: $kind', ({ kind, extension, main, mainType }) => {
  const load = async () => {
    const template = await blankTemplate(kind);
    return { template, entries: readZip(template.bytes) };
  };

  it('is a small ZIP archive with the extension of its format', async () => {
    const { template } = await load();
    expect(template.extension).toBe(extension);
    expect([...template.bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(template.bytes.length).toBeLessThan(20 * 1024);
  });

  it('declares the exact content type of its main part, first in the archive', async () => {
    const { entries } = await load();
    expect(entries[0]?.name).toBe('[Content_Types].xml');
    expect(new Set(entries.map((e) => e.name)).size).toBe(entries.length);
    expect(contentTypes(entries).overrides.get(`/${main}`)).toBe(mainType);
    const root = text(entries, '_rels/.rels');
    expect(root).toMatch(
      new RegExp(`Type="[^"]*/officeDocument" Target="${main.replaceAll('.', '\\.')}"`),
    );
  });

  it('is coherent: every part has a type, every relationship and override has a target', async () => {
    const { entries } = await load();
    const names = new Set(entries.map((e) => e.name));
    const { overrides, defaults } = contentTypes(entries);
    for (const name of names) {
      if (name === '[Content_Types].xml') continue;
      const ext = name.slice(name.lastIndexOf('.') + 1);
      expect(overrides.has(`/${name}`) || defaults.has(ext), `${name} sans type de contenu`).toBe(
        true,
      );
    }
    for (const part of overrides.keys()) {
      expect(names.has(part.slice(1)), `${part} déclarée mais absente`).toBe(true);
    }
    for (const [ext, type] of defaults) {
      if (ext === 'xml') expect(type).toBe(XML);
      if (ext === 'rels') expect(type).toBe(OPC);
    }
    const rels = entries.filter((e) => e.name.endsWith('.rels'));
    expect(rels.length).toBeGreaterThan(1);
    for (const rel of rels) {
      // `_rels/x.rels` décrit la partie `x` du dossier parent de `_rels`.
      const owner = posix.join(
        posix.dirname(posix.dirname(rel.name)),
        posix.basename(rel.name, '.rels'),
      );
      for (const m of rel.data.toString('utf8').matchAll(/<Relationship [^>]*>/g)) {
        const tag = m[0];
        expect(tag, `${rel.name} : relation externe`).not.toMatch(/TargetMode/);
        const target = /Target="([^"]*)"/.exec(tag)?.[1] ?? '';
        const resolved = target.startsWith('/')
          ? target.slice(1)
          : posix.join(posix.dirname(owner), target);
        expect(names.has(resolved), `${rel.name} : ${target} absent`).toBe(true);
      }
    }
  });

  it('holds no macro, active content, author, date or trace of the tool that made it', async () => {
    const { entries } = await load();
    for (const entry of entries) {
      expect(entry.name, 'partie à exclure').not.toMatch(
        /vba|macro|activeX|\.bin$|docProps|embeddings|customXml|printerSettings|externalLinks|oleObject/i,
      );
      expect(entry.dosDate, `${entry.name} : date d'archive`).toBe(0x0021);
      const content = entry.data.toString('utf8');
      expect(content, entry.name).not.toMatch(
        /macroEnabled|vbaProject|Collabora|LibreOffice|libreoffice|coext|loext|lastModifiedBy|dc:creator|dcterms:|w:date=|w:author=|<Application>/,
      );
      expect(content, entry.name).not.toMatch(/\.localhost|\.lan\b|\/home\//);
    }
  });
});

describe('blank document', () => {
  it('is an A4 portrait page with a Carlito default font and no language set', async () => {
    const entries = readZip((await blankTemplate('document')).bytes);
    expect(text(entries, 'word/document.xml')).toContain('<w:pgSz w:w="11906" w:h="16838"/>');
    const styles = text(entries, 'word/styles.xml');
    expect(styles).toMatch(/<w:rFonts w:ascii="Carlito" w:hAnsi="Carlito"/);
    expect(styles).not.toContain('<w:lang');
    expect(styles).not.toContain('DejaVu');
  });
});

describe('blank spreadsheet', () => {
  it('has a single empty A4 sheet and a Calibri (Carlito) 11 point default font', async () => {
    const entries = readZip((await blankTemplate('spreadsheet')).bytes);
    expect(text(entries, 'xl/worksheets/sheet1.xml')).toContain('paperSize="9"');
    expect(text(entries, 'xl/worksheets/sheet1.xml')).not.toMatch(/<c /);
    expect(text(entries, 'xl/workbook.xml').match(/<sheet /g)).toHaveLength(1);
    expect(text(entries, 'xl/styles.xml')).toMatch(
      /<fonts [^>]*><font><sz val="11"\/><name val="(Calibri|Carlito)"\/>/,
    );
  });
});

describe('blank presentation', () => {
  it('has one 16:9 slide with an empty title and subtitle', async () => {
    const entries = readZip((await blankTemplate('presentation')).bytes);
    const presentation = text(entries, 'ppt/presentation.xml');
    expect(presentation).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
    expect(presentation.match(/<p:sldId /g)).toHaveLength(1);
    const slide = text(entries, 'ppt/slides/slide1.xml');
    expect(slide).toContain('<p:ph type="title"/>');
    expect(slide).not.toMatch(/<a:t>/);
  });
});
