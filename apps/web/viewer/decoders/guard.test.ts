// Le contrôle au décodeur (AV87) : pdf.js ne compare son plafond qu'aux dimensions écrites dans le dictionnaire
// du PDF, et jamais à celles d'un masque. La taille réelle n'est connue que du flux de l'image.
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardJbig2, guardJpx, jbig2Refusal, jpxRefusal, MAX_IMAGE_PIXELS } from './guard.ts';

const u32 = (...values: number[]) =>
  Buffer.concat(
    values.map((v) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(v);
      return b;
    }),
  );
const u16 = (v: number) => Buffer.from([v >> 8, v & 0xff]);

interface Siz {
  size?: [number, number];
  origin?: [number, number];
  tile?: [number, number];
  components?: number;
}

/** Début d'un flux JPEG 2000 : SOC puis SIZ (ISO 15444-1, A.5.1). */
function codestream({
  size = [100, 100],
  origin = [0, 0],
  tile = [1024, 1024],
  components = 3,
}: Siz = {}): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0x4f, 0xff, 0x51]),
    u16(38 + 3 * components),
    u16(0),
    u32(...size, ...origin, ...tile, 0, 0),
    u16(components),
    Buffer.alloc(3 * components, 1),
  ]);
}

const box = (type: string, data: Buffer) =>
  Buffer.concat([u32(8 + data.length), Buffer.from(type, 'latin1'), data]);
const SIGNATURE = box('jP  ', Buffer.from([0x0d, 0x0a, 0x87, 0x0a]));
const jp2 = (...boxes: Buffer[]) =>
  Buffer.concat([SIGNATURE, box('ftyp', Buffer.from('jp2 \0\0\0\0jp2 ')), ...boxes]);

describe('JPEG 2000, size read from SIZ', () => {
  it('lets through what stays under the limit, raw or in a JP2 file', () => {
    expect(jpxRefusal(codestream({ size: [4960, 7016] }))).toBeNull();
    expect(jpxRefusal(codestream({ size: [8000, 5000] }))).toBeNull();
    expect(jpxRefusal(jp2(box('jp2h', Buffer.alloc(22)), box('jp2c', codestream())))).toBeNull();
    // Longueur 0 (jusqu'à la fin) et longueur étendue sur 64 bits.
    const open = Buffer.concat([u32(0), Buffer.from('jp2c'), codestream()]);
    expect(jpxRefusal(jp2(open))).toBeNull();
    const code = codestream();
    const long = Buffer.concat([u32(1), Buffer.from('jp2c'), u32(0, 16 + code.length), code]);
    expect(jpxRefusal(jp2(long))).toBeNull();
    // Une origine décalée ne compte que la surface de l'image.
    expect(jpxRefusal(codestream({ size: [9000, 9000], origin: [8000, 8000] }))).toBeNull();
  });

  it('refuses what exceeds it, raw or in a JP2 file', () => {
    for (const size of [
      [8192, 8192],
      [61_440, 61_440],
      [40_000_001, 1],
      [0xffffffff, 0xffffffff],
    ] as [number, number][]) {
      expect(jpxRefusal(codestream({ size })), String(size)).toBe('too-large');
    }
    expect(jpxRefusal(jp2(box('jp2c', codestream({ size: [8192, 8192] }))))).toBe('too-large');
  });

  it('refuses what it cannot read', () => {
    const cases: Record<string, Buffer> = {
      empty: Buffer.alloc(0),
      truncated: codestream().subarray(0, 30),
      'no SIZ after SOC': Buffer.concat([Buffer.from([0xff, 0x4f, 0xff, 0x52]), Buffer.alloc(60)]),
      'not JPEG 2000': Buffer.alloc(64, 1),
      'no codestream box': jp2(box('jp2h', Buffer.alloc(22))),
      'no signature': box('jp2c', codestream()),
      'box shorter than its header': jp2(Buffer.concat([u32(4), Buffer.from('free')])),
      'codestream box without SIZ': jp2(box('jp2c', Buffer.alloc(60))),
      'huge extended box': jp2(Buffer.concat([u32(1), Buffer.from('free'), u32(1, 0)])),
      'empty image': codestream({ size: [100, 100], origin: [100, 0] }),
      'empty tile': codestream({ tile: [0, 1024] }),
      'more tiles than the standard allows': codestream({ size: [6000, 6000], tile: [1, 1] }),
      'too many components': codestream({ components: 9 }),
      'no component': codestream({ components: 0 }),
    };
    for (const [name, data] of Object.entries(cases)) {
      expect(jpxRefusal(data), name).toBe('unreadable');
    }
  });
});

/** En-tête de segment JBIG2 (T.88, 7.2), puis ses données. */
function segment(
  number: number,
  type: number,
  data: Buffer,
  { refs = [] as number[], wide = false, length = data.length } = {},
): Buffer {
  const count =
    refs.length > 4
      ? Buffer.concat([
          u32(0xe0000000 + refs.length),
          Buffer.alloc(Math.ceil((refs.length + 1) / 8)),
        ])
      : Buffer.from([refs.length << 5]);
  const ref = (r: number) =>
    number <= 256 ? Buffer.from([r]) : number <= 65_536 ? u16(r) : u32(r);
  return Buffer.concat([
    u32(number),
    Buffer.from([type | (wide ? 0x40 : 0)]),
    count,
    ...refs.map(ref),
    wide ? u32(1) : Buffer.from([1]),
    u32(length),
    data,
  ]);
}
const page = (w: number, h: number) => segment(0, 48, Buffer.concat([u32(w, h), Buffer.alloc(11)]));
const region = (w: number, h: number, number = 1, type = 38) =>
  segment(number, type, Buffer.concat([u32(w, h, 0, 0), Buffer.alloc(20)]));
const end = segment(2, 49, Buffer.alloc(0));

describe('JBIG2, sizes read from the segments', () => {
  it('lets through a scanned page', () => {
    expect(jbig2Refusal(Buffer.concat([page(4960, 7016), region(4960, 7016), end]))).toBeNull();
    // Hauteur inconnue (page en bandes), dictionnaire de symboles en variables globales, renvois.
    const globals = segment(0, 0, Buffer.alloc(30));
    const stream = Buffer.concat([
      page(4960, 0xffffffff),
      segment(300, 6, Buffer.concat([u32(100, 100, 0, 0), Buffer.alloc(4)]), {
        refs: [0, 1, 2, 3, 4, 5, 6],
        wide: true,
      }),
      segment(70_000, 7, Buffer.concat([u32(100, 100, 0, 0), Buffer.alloc(4)]), { refs: [300] }),
    ]);
    expect(jbig2Refusal(stream, globals)).toBeNull();
    // Quelques octets de bourrage après le dernier segment.
    expect(jbig2Refusal(Buffer.concat([page(100, 100), Buffer.from([0, 0, 10])]))).toBeNull();
  });

  it.each([4, 6, 7, 20, 22, 23, 36, 38, 39, 40, 42, 43])(
    'refuses an oversized region of type %i',
    (type) => {
      expect(jbig2Refusal(region(12_000, 12_000, 1, type))).toBe('too-large');
    },
  );

  it('refuses an oversized page, a region in the globals and regions that add up', () => {
    expect(jbig2Refusal(page(30_000, 30_000))).toBe('too-large');
    expect(jbig2Refusal(page(40_000_001, 0xffffffff))).toBe('too-large');
    expect(jbig2Refusal(page(10, 10), region(12_000, 12_000))).toBe('too-large');
    const three = [1, 2, 3].map((n) => region(6000, 6000, n));
    expect(jbig2Refusal(Buffer.concat(three))).toBe('too-large');
  });

  it('refuses what it cannot walk', () => {
    const cases: Record<string, Buffer> = {
      'unknown data length': segment(1, 38, Buffer.alloc(30), { length: 0xffffffff }),
      'region shorter than its size': segment(1, 38, Buffer.alloc(3)),
      'header cut short': Buffer.concat([u32(1), Buffer.from([0, 0xe0]), Buffer.alloc(6)]),
      'absurd reference count': Buffer.concat([u32(1), Buffer.from([0]), u32(0xffffffff), u32(0)]),
    };
    for (const [name, data] of Object.entries(cases)) {
      expect(jbig2Refusal(data), name).toBe('unreadable');
    }
  });
});

describe('the decoders, guarded', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Les exports d'un module : mémoire, décodeur sous son nom court, le reste intact. */
  function module(data: Uint8Array, globals: Uint8Array = new Uint8Array()) {
    const buffer = new ArrayBuffer(8 + data.length + globals.length);
    new Uint8Array(buffer).set(data, 8);
    new Uint8Array(buffer).set(globals, 8 + data.length);
    const decode = vi.fn<(...args: number[]) => number>(() => 0);
    const free = () => undefined;
    return { exports: { m: decode, i: { buffer }, l: free }, decode, free };
  }
  const warned = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const REMOVED = 'Warning: Image exceeded maximum allowed size and was removed.';

  it('shares the limit of the viewer and the words of pdf.js', () => {
    expect(MAX_IMAGE_PIXELS).toBe(40_000_000);
  });

  it('runs the JPEG 2000 decoder for a small image, and leaves the other exports alone', () => {
    const warn = warned();
    const data = codestream();
    const fake = module(data);
    const imports = {};
    const instantiate = vi.fn<(imports: object) => typeof fake.exports>(() => fake.exports);
    const guarded = guardJpx(instantiate, 'm')(imports);
    expect(instantiate).toHaveBeenCalledWith(imports);
    expect(guarded.i).toBe(fake.exports.i);
    expect(guarded.l).toBe(fake.free);
    expect(guarded.m(8, data.length, 3)).toBe(0);
    expect(fake.decode).toHaveBeenCalledWith(8, data.length, 3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not run it for a large one, and says so in the words of pdf.js', () => {
    const warn = warned();
    const data = codestream({ size: [8192, 8192] });
    const fake = module(data);
    expect(guardJpx(() => fake.exports, 'm')({}).m(8, data.length)).not.toBe(0);
    expect(fake.decode).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(REMOVED);
  });

  it('does not run it for an unreadable one, without blaming its size', () => {
    const warn = warned();
    const fake = module(Buffer.alloc(32));
    expect(guardJpx(() => fake.exports, 'm')({}).m(8, 32)).not.toBe(0);
    expect(fake.decode).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Warning: Image could not be checked and was not decoded.',
    );
  });

  it('guards JBIG2 the same way, globals included', () => {
    const warn = warned();
    const stream = page(10, 10);
    const small = module(stream);
    guardJbig2(() => small.exports, 'm')({}).m(8, stream.length, 64, 64, 0, 0);
    expect(small.decode).toHaveBeenCalledOnce();

    const globals = region(12_000, 12_000);
    const large = module(stream, globals);
    guardJbig2(
      () => large.exports,
      'm',
    )({}).m(8, stream.length, 64, 64, 8 + stream.length, globals.length);
    expect(large.decode).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(REMOVED);
  });

  it('breaks if the module no longer has the shape it expects', () => {
    const fake = module(codestream());
    expect(() => guardJpx(() => fake.exports, 'zz')({})).toThrow(/zz/);
    expect(() => guardJpx(() => ({ m: fake.decode }), 'm')({})).toThrow(/memory/);
  });
});
