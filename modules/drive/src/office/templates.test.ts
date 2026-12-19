import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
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

  // Après une retouche des sources, oublier build.sh laisserait un modèle que personne n'a relu.
  it('is exactly what its XML sources describe', async () => {
    const { entries } = await load();
    const root = join(import.meta.dirname, 'templates', 'sources', extension);
    const sources = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => posix.relative(root, join(e.parentPath, e.name)));
    expect(entries.map((e) => e.name).sort()).toEqual(sources.sort());
    for (const { name, data } of entries) {
      expect(data.equals(readFileSync(join(root, name))), `${name} : relancer build.sh`).toBe(true);
    }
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
    expect(slide).toContain('<p:ph type="ctrTitle"/>');
    expect(slide).not.toMatch(/<a:t>/);
  });

  it('autofits the text of its placeholders instead of resizing the shapes (M1)', async () => {
    const slide = text(
      readZip((await blankTemplate('presentation')).bytes),
      'ppt/slides/slide1.xml',
    );
    expect(slide).not.toContain('spAutoFit');
    expect(slide.match(/<a:normAutofit\/>/g)).toHaveLength(2);
  });
});

/** Parties liées par une partie, par identifiant de relation : type final et chemin résolu. */
function relationsOf(entries: readonly ZipEntry[], part: string) {
  const rels = text(entries, `${posix.dirname(part)}/_rels/${posix.basename(part)}.rels`);
  return [...rels.matchAll(/<Relationship ([^>]*)\/>/g)].map((m) => {
    const attr = (n: string) => new RegExp(`${n}="([^"]*)"`).exec(m[1] ?? '')?.[1] ?? '';
    return {
      id: attr('Id'),
      type: attr('Type').split('/').at(-1) ?? '',
      target: posix.join(posix.dirname(part), attr('Target')),
    };
  });
}

/** Zones réservées d'une partie : type (« obj » par défaut) et indice (0 par défaut). */
const placeholders = (xml: string): string[] =>
  [...xml.matchAll(/<p:ph( [^>]*)?\/>/g)].map((m) => {
    const type = /type="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? 'obj';
    const idx = /idx="([^"]*)"/.exec(m[1] ?? '')?.[1] ?? '0';
    return `${type}:${idx}`;
  });

describe('blank presentation: master and layouts (I1)', () => {
  const load = async () => {
    const entries = readZip((await blankTemplate('presentation')).bytes);
    const master = 'ppt/slideMasters/slideMaster1.xml';
    const layouts = relationsOf(entries, master)
      .filter((r) => r.type === 'slideLayout')
      .map((r) => ({ ...r, xml: text(entries, r.target) }));
    return { entries, master, masterXml: text(entries, master), layouts };
  };

  it('gives the master its title, body, date, footer and slide number', async () => {
    const { masterXml } = await load();
    expect(placeholders(masterXml)).toEqual(['title:0', 'body:1', 'dt:2', 'ftr:3', 'sldNum:4']);
  });

  it('offers the title, the title and content, and the blank layouts, filled in that order', async () => {
    const { layouts } = await load();
    expect(layouts.map((l) => /<p:cSld name="([^"]*)"/.exec(l.xml)?.[1])).toEqual([
      'Diapositive de titre',
      'Titre et contenu',
      'Vide',
    ]);
    expect(layouts.map((l) => /<p:sldLayout [^>]*type="([^"]*)"/.exec(l.xml)?.[1])).toEqual([
      'title',
      'obj',
      'blank',
    ]);
    const zones = layouts.map((l) => placeholders(l.xml));
    expect(zones[0]).toEqual(['ctrTitle:0', 'subTitle:1', 'dt:10', 'ftr:11', 'sldNum:12']);
    expect(zones[1]).toEqual(['title:0', 'obj:1', 'dt:10', 'ftr:11', 'sldNum:12']);
    expect(zones[2]).toEqual(['dt:10', 'ftr:11', 'sldNum:12']);
    for (const layout of layouts) {
      expect(layout.xml).toContain('<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>');
    }
  });

  it('links each layout back to the master and lists it once, with distinct identifiers', async () => {
    const { entries, master, masterXml, layouts } = await load();
    for (const layout of layouts) {
      expect(relationsOf(entries, layout.target).map((r) => r.target)).toEqual([master]);
    }
    const listed = [...masterXml.matchAll(/<p:sldLayoutId id="(\d+)" r:id="([^"]*)"\/>/g)];
    expect(listed.map((m) => m[2])).toEqual(layouts.map((l) => l.id));
    const presentation = text(entries, 'ppt/presentation.xml');
    const masterId = /<p:sldMasterId id="(\d+)"/.exec(presentation)?.[1] ?? '';
    const ids = [masterId, ...listed.map((m) => m[1] ?? '')];
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(Number(id)).toBeGreaterThanOrEqual(2_147_483_648);
    // Les identifiants de diapositive sont au moins 256 et distincts.
    const slides = [...presentation.matchAll(/<p:sldId id="(\d+)"/g)].map((m) => Number(m[1]));
    expect(new Set(slides).size).toBe(slides.length);
    for (const id of slides) expect(id).toBeGreaterThanOrEqual(256);
  });

  it('numbers the shapes of each part once', async () => {
    const { entries } = await load();
    for (const entry of entries.filter((e) =>
      /^ppt\/(slide|slideLayout|slideMaster)s\/[^/]+\.xml$/.test(e.name),
    )) {
      const ids = [...entry.data.toString().matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size, entry.name).toBe(ids.length);
    }
  });

  it('gives each zone of the slide its counterpart (type and index) in its layout', async () => {
    const { entries } = await load();
    const slide = 'ppt/slides/slide1.xml';
    const layout = relationsOf(entries, slide).find((r) => r.type === 'slideLayout');
    expect(layout?.target).toBe('ppt/slideLayouts/slideLayout1.xml');
    const offered = placeholders(text(entries, layout?.target ?? ''));
    const used = placeholders(text(entries, slide));
    expect(used).toEqual(['ctrTitle:0', 'subTitle:1']);
    for (const zone of used) expect(offered, zone).toContain(zone);
  });
});

describe('blank document: details of Word (M2, M3, M6, M8)', () => {
  it('keeps the margins of the header and footer at 708 twips', async () => {
    const xml = text(readZip((await blankTemplate('document')).bytes), 'word/document.xml');
    expect(xml).toContain('w:header="708"');
    expect(xml).toContain('w:footer="708"');
  });

  it('makes Normal the default paragraph style, without disabling widow control', async () => {
    const styles = text(readZip((await blankTemplate('document')).bytes), 'word/styles.xml');
    expect(styles).toMatch(/<w:style w:type="paragraph" w:default="1" w:styleId="Normal">/);
    expect(styles).not.toContain('widowControl');
  });

  it('declares Carlito once, with Calibri as its alternative', async () => {
    const fonts = text(readZip((await blankTemplate('document')).bytes), 'word/fontTable.xml');
    const carlito = [...fonts.matchAll(/<w:font w:name="Carlito">.*?<\/w:font>/g)];
    expect(carlito).toHaveLength(1);
    expect(carlito[0]?.[0]).toContain('<w:altName w:val="Calibri"/>');
    expect(carlito[0]?.[0]).toContain('<w:family w:val="swiss"/>');
  });

  it('opens in the mode of Word 2013 and later, not in compatibility mode', async () => {
    const settings = text(readZip((await blankTemplate('document')).bytes), 'word/settings.xml');
    const compat = /<w:compat>(.*?)<\/w:compat>/.exec(settings)?.[1] ?? '';
    expect(compat).toContain(
      '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>',
    );
  });
});

describe('blank spreadsheet: details of Excel (M4)', () => {
  it('has the default row height of Excel and an empty sheet data element', async () => {
    const sheet = text(
      readZip((await blankTemplate('spreadsheet')).bytes),
      'xl/worksheets/sheet1.xml',
    );
    expect(sheet).toMatch(/<sheetFormatPr [^>]*defaultRowHeight="15"/);
    expect(sheet).toContain('<sheetData/>');
  });
});

describe('theme (M5)', () => {
  it.each([
    ['document', 'word/theme/theme1.xml', 'Carlito'],
    ['spreadsheet', 'xl/theme/theme1.xml', 'Calibri'],
    ['presentation', 'ppt/theme/theme1.xml', 'Calibri'],
  ] as const)('uses the font of the %s, and a complete format scheme', async (kind, part, font) => {
    const theme = text(readZip((await blankTemplate(kind)).bytes), part);
    expect(theme).toContain(`<a:majorFont><a:latin typeface="${font}"/>`);
    expect(theme).toContain(`<a:minorFont><a:latin typeface="${font}"/>`);
    expect(theme).not.toContain('Arial');
    for (const list of ['fillStyleLst', 'lnStyleLst', 'effectStyleLst', 'bgFillStyleLst']) {
      const body = new RegExp(`<a:${list}>(.*?)</a:${list}>`).exec(theme)?.[1] ?? '';
      const items =
        list === 'lnStyleLst'
          ? body.match(/<a:ln /g)
          : list === 'effectStyleLst'
            ? body.match(/<a:effectStyle>/g)
            : body.match(/<a:(solidFill|gradFill)>/g);
      expect(items?.length, list).toBeGreaterThanOrEqual(3);
    }
  });
});
