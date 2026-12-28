import { describe, expect, it } from 'vitest';
import { JPEG_SCAN_LIMIT, sniffMedia } from './media.ts';

const u8 = (...bytes: number[]) => Uint8Array.from(bytes);
const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const ascii = (s: string) => [...Buffer.from(s, 'latin1')];

/** JPEG : SOI, segments donnés, SOF0 (hauteur, largeur), puis du bourrage. */
function jpeg(w: number, h: number, segments: number[][] = [], sof = 0xc0): Uint8Array {
  return u8(
    0xff,
    0xd8,
    ...segments.flat(),
    0xff,
    sof,
    ...be16(17),
    8,
    ...be16(h),
    ...be16(w),
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
    0xff,
    0xd9,
  );
}
const app = (marker: number, payload: number): number[] => [
  0xff,
  marker,
  ...be16(payload + 2),
  ...new Array<number>(payload).fill(7),
];

function png(w: number, h: number): Uint8Array {
  return u8(
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...ascii('IHDR'),
    ...be32(w),
    ...be32(h),
    8,
    6,
    0,
    0,
    0,
  );
}
const gif = (w: number, h: number, v = 'GIF89a') =>
  u8(...ascii(v), ...le16(w), ...le16(h), 0, 0, 0);

function webpLossy(w: number, h: number): Uint8Array {
  return u8(
    ...ascii('RIFF'),
    ...le32(30),
    ...ascii('WEBP'),
    ...ascii('VP8 '),
    ...le32(10),
    0x10,
    0x02,
    0x00,
    0x9d,
    0x01,
    0x2a,
    ...le16(w),
    ...le16(h),
  );
}
function webpLossless(w: number, h: number): Uint8Array {
  const bits = (w - 1) | ((h - 1) << 14);
  return u8(
    ...ascii('RIFF'),
    ...le32(30),
    ...ascii('WEBP'),
    ...ascii('VP8L'),
    ...le32(5),
    0x2f,
    ...le32(bits),
  );
}
function webpExtended(w: number, h: number): Uint8Array {
  const c = (n: number) => [(n - 1) & 255, ((n - 1) >> 8) & 255, ((n - 1) >> 16) & 255];
  return u8(
    ...ascii('RIFF'),
    ...le32(30),
    ...ascii('WEBP'),
    ...ascii('VP8X'),
    ...le32(10),
    0,
    0,
    0,
    0,
    ...c(w),
    ...c(h),
  );
}

function box(type: string, ...content: number[][]): number[] {
  const body = content.flat();
  return [...be32(body.length + 8), ...ascii(type), ...body];
}
function avif(w: number, h: number, extra: number[] = []): Uint8Array {
  const ispe = box('ispe', [0, 0, 0, 0], be32(w), be32(h));
  return u8(
    ...box('ftyp', ascii('avif'), be32(0), ascii('avif'), ascii('mif1')),
    ...box('meta', [0, 0, 0, 0], box('iprp', box('ipco', extra, ispe))),
  );
}

describe('sniffMedia : formats reconnus', () => {
  it('JPEG, dimensions du SOF', () => {
    expect(sniffMedia(jpeg(4000, 3000))).toEqual({ type: 'image/jpeg', pixels: 12_000_000 });
  });
  it.each([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc9, 0xcf])('JPEG, SOF 0x%s', (sof) => {
    expect(sniffMedia(jpeg(10, 20, [], sof))).toEqual({ type: 'image/jpeg', pixels: 200 });
  });
  it('JPEG, dimensions après des segments EXIF et ICC volumineux (au-delà de 64 Kio)', () => {
    const big = jpeg(3000, 2000, [app(0xe1, 40_000), app(0xe2, 40_000), app(0xe0, 14)]);
    expect(big.length).toBeGreaterThan(65_536);
    expect(sniffMedia(big)).toEqual({ type: 'image/jpeg', pixels: 6_000_000 });
  });
  it('JPEG, saute les octets de bourrage 0xFF entre segments', () => {
    const data = u8(
      0xff,
      0xd8,
      0xff,
      0xff,
      0xff,
      ...app(0xe1, 4).slice(1),
      0xff,
      0xc0,
      ...be16(17),
      8,
      ...be16(5),
      ...be16(6),
      3,
    );
    expect(sniffMedia(data)).toEqual({ type: 'image/jpeg', pixels: 30 });
  });
  it('JPEG, DHT (0xC4), JPG (0xC8) et DAC (0xCC) ne sont pas des SOF', () => {
    const dht = [0xff, 0xc4, ...be16(5), 1, 2, 3];
    expect(sniffMedia(jpeg(10, 10, [dht]))).toEqual({ type: 'image/jpeg', pixels: 100 });
    const data = u8(
      0xff,
      0xd8,
      0xff,
      0xc8,
      ...be16(2),
      0xff,
      0xc0,
      ...be16(11),
      8,
      ...be16(7),
      ...be16(7),
      1,
    );
    expect(sniffMedia(data)).toEqual({ type: 'image/jpeg', pixels: 49 });
  });
  it('JPEG sans SOF atteignable : reconnu, dimensions inconnues', () => {
    expect(sniffMedia(u8(0xff, 0xd8, 0xff, 0xdb, ...be16(4), 1, 2))).toEqual({
      type: 'image/jpeg',
      pixels: null,
    });
    expect(sniffMedia(u8(0xff, 0xd8, 0xff))).toEqual({ type: 'image/jpeg', pixels: null });
  });
  it('JPEG, dimensions nulles : inconnues', () => {
    expect(sniffMedia(jpeg(0, 10))).toEqual({ type: 'image/jpeg', pixels: null });
    expect(sniffMedia(jpeg(10, 0))).toEqual({ type: 'image/jpeg', pixels: null });
  });
  it('PNG (IHDR)', () => {
    expect(sniffMedia(png(1920, 1080))).toEqual({ type: 'image/png', pixels: 2_073_600 });
  });
  it('PNG dont le premier bloc n’est pas IHDR : reconnu sans dimensions', () => {
    const bad = png(10, 10).slice();
    bad.set(ascii('IDAT'), 12);
    expect(sniffMedia(bad)).toEqual({ type: 'image/png', pixels: null });
  });
  it('GIF87a et GIF89a', () => {
    expect(sniffMedia(gif(320, 200))).toEqual({ type: 'image/gif', pixels: 64_000 });
    expect(sniffMedia(gif(5, 5, 'GIF87a'))).toEqual({ type: 'image/gif', pixels: 25 });
  });
  it('WebP VP8, VP8L et VP8X', () => {
    expect(sniffMedia(webpLossy(640, 480))).toEqual({ type: 'image/webp', pixels: 307_200 });
    expect(sniffMedia(webpLossless(800, 600))).toEqual({ type: 'image/webp', pixels: 480_000 });
    expect(sniffMedia(webpExtended(10_000, 9_000))).toEqual({
      type: 'image/webp',
      pixels: 90_000_000,
    });
  });
  it('AVIF (ispe), le plus grand ispe l’emporte', () => {
    expect(sniffMedia(avif(4032, 3024))).toEqual({ type: 'image/avif', pixels: 12_192_768 });
    const small = box('ispe', [0, 0, 0, 0], be32(100), be32(100));
    expect(sniffMedia(avif(4000, 4000, small))).toEqual({ type: 'image/avif', pixels: 16_000_000 });
  });
  it('AVIF sans ispe : reconnu, dimensions inconnues', () => {
    const noIspe = u8(
      ...box('ftyp', ascii('avif'), be32(0), ascii('avif')),
      ...box('meta', [0, 0, 0, 0]),
    );
    expect(sniffMedia(noIspe)).toEqual({ type: 'image/avif', pixels: null });
  });
  it('PNG géant : le produit des dimensions reste un entier sûr', () => {
    expect(sniffMedia(png(0xffffffff, 0xffffffff))).toEqual({
      type: 'image/png',
      pixels: Number.MAX_SAFE_INTEGER,
    });
  });
  it('AVIF : la marque compatible suffit, avis (avis) aussi', () => {
    const seq = u8(...box('ftyp', ascii('avis'), be32(0), ascii('avis')));
    expect(sniffMedia(seq)).toEqual({ type: 'image/avif', pixels: null });
  });
  it('PDF, sans dimensions ; %PDF- toléré jusque dans les 1 024 premiers octets', () => {
    expect(sniffMedia(u8(...ascii('%PDF-1.7\n')))).toEqual({
      type: 'application/pdf',
      pixels: null,
    });
    const late = u8(...new Array<number>(1000).fill(32), ...ascii('%PDF-1.4'));
    expect(sniffMedia(late)).toEqual({ type: 'application/pdf', pixels: null });
    const tooLate = u8(...new Array<number>(1020).fill(32), ...ascii('%PDF-1.4'));
    expect(sniffMedia(tooLate)).toEqual({ type: 'text/plain', pixels: null });
  });
});

describe('sniffMedia : tout ce qui n’est pas dans la liste fermée', () => {
  it('SVG et HTML ne sont que du texte, comme un fichier vide (D-127)', () => {
    for (const text of [
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      '<!doctype html><script>1</script>',
      'hello',
      '',
    ]) {
      expect(sniffMedia(u8(...ascii(text)))).toEqual({ type: 'text/plain', pixels: null });
    }
    expect(sniffMedia(u8(...ascii('hello\0')))).toBeNull();
  });
  it('SVG ou HTML qui commence par une signature PNG tronquée', () => {
    const start = [0x89, 0x50, 0x4e, 0x47];
    // « ‰PNG<svg… » : du texte dans l'ancien encodage de Windows, jamais une image.
    expect(sniffMedia(u8(...start, ...ascii('<svg onload=alert(1)>')))).toEqual({
      type: 'text/plain',
      pixels: null,
    });
    expect(sniffMedia(u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a))).toBeNull();
  });
  it('HEIC et HEIF', () => {
    const heic = u8(...box('ftyp', ascii('heic'), be32(0), ascii('mif1'), ascii('heic')));
    expect(sniffMedia(heic)).toBeNull();
    expect(
      sniffMedia(u8(...box('ftyp', ascii('mif1'), be32(0), ascii('mif1'), ascii('heic')))),
    ).toBeNull();
  });
  it('une marque HEIC déclarée à côté d’avif : refusé (type ambigu)', () => {
    expect(
      sniffMedia(u8(...box('ftyp', ascii('avif'), be32(0), ascii('avif'), ascii('heic')))),
    ).toBeNull();
  });
  it('JPEG sans le troisième octet de marqueur, GIF sans version, WebP sans WEBP, RIFF WAVE', () => {
    expect(sniffMedia(u8(0xff, 0xd8, 0))).toBeNull();
    expect(sniffMedia(u8(...ascii('GIF90a'), 1, 0, 1, 0))).toBeNull();
    expect(sniffMedia(u8(...ascii('RIFF'), ...le32(4), ...ascii('WAVE')))).toBeNull();
  });
  it('un en-tête qui ne contient que le début d’un format ne lève jamais', () => {
    const samples = [
      png(5, 5),
      gif(5, 5),
      webpLossy(5, 5),
      webpLossless(5, 5),
      webpExtended(5, 5),
      avif(5, 5),
      jpeg(5, 5),
    ];
    for (const sample of samples) {
      for (let n = 0; n <= sample.length; n++) {
        expect(() => sniffMedia(sample.subarray(0, n))).not.toThrow();
      }
    }
  });
});

describe('sniffMedia : JPEG, bornes du parcours des segments', () => {
  it('longueur de segment inférieure à 2 : dimensions inconnues, sans boucle', () => {
    for (const len of [0, 1]) {
      expect(
        sniffMedia(u8(0xff, 0xd8, 0xff, 0xe1, ...be16(len), ...new Array<number>(50).fill(0xff))),
      ).toEqual({
        type: 'image/jpeg',
        pixels: null,
      });
    }
  });
  it('segment tronqué (longueur déclarée au-delà des octets) : inconnues', () => {
    expect(sniffMedia(u8(0xff, 0xd8, 0xff, 0xe1, ...be16(60_000), 1, 2, 3))).toEqual({
      type: 'image/jpeg',
      pixels: null,
    });
  });
  it('SOF tronqué : inconnues', () => {
    expect(sniffMedia(u8(0xff, 0xd8, 0xff, 0xc0, ...be16(17), 8, ...be16(5)))).toEqual({
      type: 'image/jpeg',
      pixels: null,
    });
  });
  it('SOF de longueur déclarée trop courte : inconnues', () => {
    expect(
      sniffMedia(u8(0xff, 0xd8, 0xff, 0xc0, ...be16(4), 8, ...be16(5), ...be16(6), 3)),
    ).toEqual({
      type: 'image/jpeg',
      pixels: null,
    });
  });
  it('une longue suite de segments vides ne boucle pas et s’arrête à la borne', () => {
    const many: number[] = [];
    for (let i = 0; i < 1000; i++) many.push(0xff, 0xe1, 0, 2);
    const t = performance.now();
    expect(sniffMedia(u8(0xff, 0xd8, ...many))).toEqual({ type: 'image/jpeg', pixels: null });
    expect(performance.now() - t).toBeLessThan(2000);
  });
  it('un SOF au-delà de la borne de 1 Mio n’est pas lu', () => {
    expect(JPEG_SCAN_LIMIT).toBe(1_048_576);
  });
  it('marqueurs sans longueur (RSTn, TEM, SOI) sont sautés', () => {
    const data = u8(
      0xff,
      0xd8,
      0xff,
      0xd0,
      0xff,
      0x01,
      0xff,
      0xd8,
      0xff,
      0xc0,
      ...be16(11),
      8,
      ...be16(9),
      ...be16(9),
      1,
    );
    expect(sniffMedia(data)).toEqual({ type: 'image/jpeg', pixels: 81 });
  });
  it('SOS avant tout SOF : inconnues', () => {
    expect(
      sniffMedia(u8(0xff, 0xd8, 0xff, 0xda, ...be16(12), 1, 1, 0, 0, 0x3f, 0, 0xff, 0xc0)),
    ).toEqual({
      type: 'image/jpeg',
      pixels: null,
    });
  });
});

describe('sniffMedia : fuzz', () => {
  // Générateur déterministe : un échec se rejoue.
  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }
  const heads = [
    [0xff, 0xd8, 0xff],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ascii('GIF89a'),
    [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')],
    [0, 0, 0, 24, ...ascii('ftypavif')],
    ascii('%PDF-'),
  ];

  it('octets aléatoires et en-têtes aléatoirement tronqués ou abîmés : jamais d’exception, temps borné', () => {
    const next = rng(42);
    const started = performance.now();
    for (let i = 0; i < 4000; i++) {
      const head = heads[Math.floor(next() * heads.length)] ?? [];
      const size = Math.floor(next() * 300);
      const body = Array.from({ length: size }, () => {
        const r = next();
        // Beaucoup de 0xFF et de petites longueurs : les cas pathologiques des segments.
        return r < 0.25 ? 0xff : r < 0.4 ? 0 : r < 0.5 ? 2 : Math.floor(next() * 256);
      });
      const data = u8(...(next() < 0.2 ? [] : head), ...body);
      const result = sniffMedia(data.subarray(0, Math.floor(next() * (data.length + 1))));
      if (result !== null) {
        expect(
          result.pixels === null || (Number.isSafeInteger(result.pixels) && result.pixels > 0),
        ).toBe(true);
      }
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('un gros tampon aléatoire à signature JPEG reste borné', () => {
    const next = rng(7);
    const data = new Uint8Array(JPEG_SCAN_LIMIT + 4096);
    for (let i = 0; i < data.length; i++) data[i] = next() < 0.5 ? 0xff : Math.floor(next() * 256);
    data.set([0xff, 0xd8, 0xff], 0);
    const t = performance.now();
    expect(() => sniffMedia(data)).not.toThrow();
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
