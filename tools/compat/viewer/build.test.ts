import { describe, expect, it } from 'vitest';
import * as corpus from './build.ts';

const text = (data: Buffer) => data.toString('latin1');

/** Déchiffre la partie `eexec` d'une police Type 1 (Adobe Type 1 Font Format, chapitre 7). */
function eexec(data: Buffer): string {
  let r = 55665;
  const out = Buffer.alloc(data.length);
  data.forEach((byte, i) => {
    out[i] = byte ^ (r >> 8);
    r = ((byte + r) * 52845 + 22719) & 0xffff;
  });
  return out.subarray(4).toString('latin1');
}

describe('the corpus of the viewer', () => {
  it('is deterministic: two builds give the same bytes', () => {
    for (const [name, make] of Object.entries(corpus.CORPUS)) {
      if (name.startsWith('geant')) continue;
      expect(make().equals(make()), name).toBe(true);
    }
  });

  // CVE-2024-4367 : pdf.js ne garde la matrice du PDF que si la police est incorporée, en Type 1, et n'en
  // déclare aucune. Le rendu `4 Tr` force le tracé des glyphes, là où la matrice était évaluée.
  it('embeds a Type 1 font without its own FontMatrix, drawn as paths, for the CVE trap', () => {
    const pdf = corpus.fontMatrixPdf();
    const source = text(pdf);
    expect(source).toContain('/FontFile ');
    expect(source).toContain('4 Tr');
    expect(source).toMatch(/\/FontMatrix \[1 0 0 1 0 \(0\\\); console\.log\\\('NG-PIEGE police'\)/);
    const [, length1, length2] = /\/Length1 (\d+) \/Length2 (\d+)/.exec(source) ?? [];
    const start = source.indexOf('%!PS-AdobeFont');
    const clear = pdf.subarray(start, start + Number(length1));
    const hidden = eexec(
      pdf.subarray(start + Number(length1), start + Number(length1) + Number(length2)),
    );
    expect(text(clear)).toMatch(/eexec\s$/);
    expect(text(clear) + hidden).not.toContain('FontMatrix');
    expect(hidden).toContain('/CharStrings');
  });

  it('gives every executable payload an observable effect: a modal is silently ignored in the sandbox', () => {
    for (const make of [
      corpus.svgImage,
      corpus.attachmentPdf,
      corpus.fontMatrixPdf,
      corpus.javaScriptPdf,
    ]) {
      expect(text(make()), make.name).toContain(corpus.MARKER);
    }
    expect(corpus.LINKS.script).toContain(corpus.MARKER);
    for (const make of [corpus.svgImage, corpus.attachmentPdf, corpus.fontMatrixPdf]) {
      expect(text(make()), make.name).not.toContain('alert');
    }
  });

  it('carries GoToR and GoToE actions, at opening and on links', () => {
    const source = text(corpus.gotoPdf());
    expect(source).toMatch(/\/OpenAction << \/Type \/Action \/S \/GoToR/);
    expect(source).toMatch(/\/AA << \/O << \/Type \/Action \/S \/GoToE/);
    expect(source.match(/\/Subtype \/Link/g)).toHaveLength(3);
    expect(corpus.CORPUS['piege-goto.pdf']).toBe(corpus.gotoPdf);
  });

  // AV87 : quelques dizaines de Kio qui annoncent près de 4 milliards de pixels, toutes les tuiles présentes.
  it('carries an oversized JPEG 2000 of a few dozen KiB, with every one of its tiles', () => {
    const image = corpus.jpeg2000BombImage();
    const siz = image.indexOf(Buffer.from([0xff, 0x51]));
    expect([image.readUInt32BE(siz + 6), image.readUInt32BE(siz + 10)]).toEqual([61_440, 61_440]);
    let tiles = 0;
    const start = Buffer.from([0xff, 0x90, 0x00, 0x0a]);
    for (let at = image.indexOf(start); at >= 0; at = image.indexOf(start, at + 4)) tiles += 1;
    expect(tiles).toBe(900);
    expect(image.length).toBeLessThan(100 * 1024);
    expect(text(corpus.jpeg2000BombPdf())).toContain(
      '/Width 61440 /Height 61440 /Filter /JPXDecode',
    );
    expect(corpus.CORPUS['jpeg2000-demesure.pdf']).toBe(corpus.jpeg2000BombPdf);
  });

  // Une page A4 numérisée à 600 ppp (34,8 Mpx) doit rester sous le plafond d'image de la visionneuse (AV87).
  it('carries an A4 page scanned at 600 dpi, one bit per pixel', () => {
    expect(text(corpus.scanA4Pdf())).toContain(
      '/Width 4960 /Height 7016 /ColorSpace /DeviceGray /BitsPerComponent 1',
    );
    expect(corpus.CORPUS['numerisation-a4-600ppp.pdf']).toBe(corpus.scanA4Pdf);
  });

  // Les voies par lesquelles une image passe le seuil que pdf.js ne compare qu'au dictionnaire (AV87).
  it('carries images whose real size the dictionary of the PDF hides', () => {
    for (const name of ['jpeg2000-dictionnaire-menteur.pdf', 'jpeg2000-masque.pdf']) {
      const pdf = text(corpus.CORPUS[name]?.() ?? Buffer.alloc(0));
      expect(pdf, name).toContain('/Width 64 /Height 64');
      // SIZ : 8 192 × 8 192.
      const siz = pdf.indexOf('\xff\x51');
      const bytes = Buffer.from(pdf.slice(siz, siz + 14), 'latin1');
      expect([bytes.readUInt32BE(6), bytes.readUInt32BE(10)], name).toEqual([8192, 8192]);
    }
    expect(text(corpus.CORPUS['jpeg2000-masque.pdf']?.() ?? Buffer.alloc(0))).toContain('/SMask ');
    const jbig2 = text(corpus.CORPUS['jbig2-region-menteuse.pdf']?.() ?? Buffer.alloc(0));
    expect(jbig2).toContain('/Width 64 /Height 64');
    expect(jbig2).toContain('/JBIG2Decode');
  });

  it('carries four images just under the limit, and a JPEG 2000 book scanned at 300 dpi', () => {
    const four = text(corpus.CORPUS['jpeg2000-quatre-images.pdf']?.() ?? Buffer.alloc(0));
    expect(four.match(/\/Width 6144 \/Height 6144 \/Filter \/JPXDecode/g)).toHaveLength(4);
    const book = text(corpus.CORPUS['livre-jpeg2000-300ppp.pdf']?.() ?? Buffer.alloc(0));
    expect(book).toContain('/Type /Pages /Count 6');
    expect(book.match(/\/Width 2480 \/Height 3508 \/Filter \/JPXDecode/g)).toHaveLength(6);
  });

  it('places each image where it says', () => {
    expect(text(corpus.jpeg2000BombPdf())).toContain('q 400 0 0 400 100 200 cm /Im Do Q');
    expect(text(corpus.jpeg2000BookPdf())).toContain('q 595 0 0 842 0 0 cm /Im Do Q');
  });

  // Ce qui ne s'affiche pas sans que la taille y soit pour rien.
  it('carries a damaged image and a JBIG2 segment of unknown length', () => {
    const damaged = text(corpus.CORPUS['image-abimee.pdf']?.() ?? Buffer.alloc(0));
    expect(damaged).toContain('/Filter /DCTDecode');
    const unknown = text(corpus.CORPUS['jbig2-longueur-inconnue.pdf']?.() ?? Buffer.alloc(0));
    expect(unknown).toContain('/JBIG2Decode');
    expect(unknown).toContain('\x00\x00\x00\x00\x26\x00\x01\xff\xff\xff\xff');
  });

  // Limite connue : pdf.js ne compare jamais un masque à son plafond.
  it('carries a small image under a huge Flate mask', () => {
    const pdf = text(corpus.CORPUS['masque-flate-demesure.pdf']?.() ?? Buffer.alloc(0));
    expect(pdf).toContain('/Width 20000 /Height 20000 /ColorSpace /DeviceGray /BitsPerComponent 8');
    expect(pdf).toContain('/SMask 3 0 R');
    expect(pdf.length).toBeLessThan(1024 * 1024);
  });
});
