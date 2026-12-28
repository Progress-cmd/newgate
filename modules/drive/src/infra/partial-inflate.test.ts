import { randomBytes } from 'node:crypto';
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inflateWhatCan } from './partial-inflate.ts';

const MAX = 1 << 20;
const content = Buffer.from(randomBytes(20_000).toString('hex'));
const packed = deflateRawSync(content);

describe('inflateWhatCan (D-126)', () => {
  it('rend le contenu entier, sans ce qui suit', () => {
    expect(inflateWhatCan(packed, MAX)).toEqual([content]);
    expect(inflateWhatCan(Buffer.concat([packed, randomBytes(900)]), MAX)).toEqual([content]);
  });

  it('rend le début d’un contenu coupé, au plus près de la coupure', () => {
    for (const at of [40, 3000, packed.length - 1]) {
      const readings = inflateWhatCan(packed.subarray(0, at), MAX) ?? [];
      const [longest, exact] = [readings[0], readings.at(-1)];
      const node = inflateRawSync(packed.subarray(0, at), { finishFlush: constants.Z_SYNC_FLUSH });
      expect(longest?.subarray(0, node.length)).toEqual(node);
      expect(content.subarray(0, exact?.length)).toEqual(exact);
    }
    // Un bloc de type interdit : tout ce qui le précède est rendu.
    const start = deflateRawSync(content, { finishFlush: constants.Z_SYNC_FLUSH });
    expect(inflateWhatCan(Buffer.concat([start, Buffer.alloc(600, 0xff)]), MAX)).toEqual([content]);
  });

  /** Bits d'un bloc à codes fixes ; `code` : du poids fort au poids faible. */
  type Part = [value: number, count: number, code?: 'code'];
  const fixed = (...parts: Part[]): Buffer => {
    const bits: number[] = [];
    for (const [value, count, code] of [[1, 1], [1, 2], ...parts] as Part[]) {
      for (let i = 0; i < count; i += 1) {
        bits.push((value >> (code === undefined ? i : count - 1 - i)) & 1);
      }
    }
    const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
    bits.forEach((bit, i) => {
      bytes[i >> 3] = (bytes[i >> 3] ?? 0) | (bit << (i & 7));
    });
    return bytes;
  };
  const letter = (c: string): Part => [0x30 + c.charCodeAt(0), 8, 'code'];
  const end: Part = [0, 7, 'code'];
  const read = (bytes: Buffer) =>
    inflateWhatCan(bytes, MAX)?.map((part) => part.toString('latin1'));

  it('continue après une copie d’avant le début, comme unzip, et rend aussi ce qui la précède', () => {
    // Longueur 3 (code 257), distance 2, après une seule lettre.
    const bytes = fixed(letter('A'), [1, 7, 'code'], [1, 5, 'code'], letter('B'), end);
    expect(() => inflateRawSync(bytes)).toThrow('too far back');
    expect(read(bytes)).toEqual(['A\0A\0B', 'A']);
  });

  it('lit une longueur de 3 aux codes 286 et 287, comme 7-Zip', () => {
    for (const code of [0xc6, 0xc7]) {
      const bytes = fixed(letter('A'), [code, 8, 'code'], [0, 5, 'code'], letter('B'), end);
      expect(() => inflateRawSync(bytes)).toThrow();
      expect(read(bytes)).toEqual(['AAAAB', 'A']);
    }
  });

  it('finit le dernier symbole par des bits à 1, comme 7-Zip', () => {
    // 255 s'écrit par neuf bits à 1 : les données s'arrêtent après le cinquième.
    // Il en lit un second, renonce une fois un octet de remplissage passé, ou au symbole d'après.
    expect(read(fixed(letter('A'), [31, 5]))).toEqual([
      'A\u00ff\u00ff\u00ff',
      'A\u00ff\u00ff',
      'A',
    ]);
  });

  it('lit comme Node des contenus de toutes sortes, quel que soit le niveau', () => {
    const samples = [
      Buffer.alloc(0),
      Buffer.from('a'),
      Buffer.alloc(70_000, 'abcabcd'),
      randomBytes(70_000),
      Buffer.from('un contenu ordinaire, '.repeat(3000)),
    ];
    for (const sample of samples) {
      for (const level of [0, 1, 6, 9]) {
        for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FIXED]) {
          const packedSample = deflateRawSync(sample, { level, strategy });
          expect(inflateWhatCan(packedSample, MAX)).toEqual([sample]);
        }
      }
    }
  });

  it('continue là où le moteur de Node renonce et où 7-Zip continue : codes de distance incomplets', () => {
    // Bloc à codes propres : « A », « B » et la fin sur deux bits, et deux distances de deux bits (jeu incomplet).
    const bits: number[] = [];
    const put = (value: number, count: number) => {
      for (let i = 0; i < count; i += 1) bits.push((value >> i) & 1);
    };
    const code = (value: number, count: number) => {
      for (let i = count - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
    };
    put(1, 1);
    put(2, 2);
    put(0, 5); // 257 longueurs
    put(1, 5); // 2 distances
    put(14, 4); // 18 longueurs de codes
    // Ordre de la norme : 16 17 18 0 8 7 9 6 10 5 11 4 12 3 13 2 14 1. Codes 1, 2 et 18, longueurs 2, 1 et 2.
    for (const at of Array.from({ length: 18 }, (_, i) => i))
      put(at === 2 ? 2 : at === 15 ? 1 : at === 17 ? 2 : 0, 3);
    // Canonique : 2 → 0 ; 1 → 10 ; 18 → 11.
    const zeros = (count: number) => {
      code(3, 2);
      put(count - 11, 7);
    };
    zeros(65);
    code(2, 2); // 65 « A » : longueur 1
    code(0, 1); // 66 « B » : longueur 2
    zeros(138);
    zeros(51);
    code(0, 1); // 256 : longueur 2
    code(0, 1);
    code(0, 1); // deux distances de longueur 2
    // A → 0 ; B → 10 ; fin → 11.
    code(0, 1);
    code(2, 2);
    code(0, 1);
    code(3, 2);
    const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
    bits.forEach((bit, i) => {
      bytes[i >> 3] = (bytes[i >> 3] ?? 0) | (bit << (i & 7));
    });
    expect(() => inflateRawSync(bytes)).toThrow('invalid distances set');
    expect(read(bytes)).toEqual(['ABA']);
  });

  describe('à chaque écart à la norme, un logiciel s’arrête et un autre continue', () => {
    /** Suite de bits : `put` du poids faible au fort (nombres), `code` l'inverse (codes). */
    const writer = () => {
      const bits: number[] = [];
      const self = {
        put: (value: number, count: number) => {
          for (let i = 0; i < count; i += 1) bits.push((value >> i) & 1);
          return self;
        },
        code: (value: number, count: number) => {
          for (let i = count - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
          return self;
        },
        stored: (content: string, last = 0) => {
          self.put(last, 3);
          while (bits.length % 8 !== 0) bits.push(0);
          self.put(content.length, 16).put(~content.length & 0xffff, 16);
          for (const byte of Buffer.from(content, 'latin1')) self.put(byte, 8);
          return self;
        },
        /** Début d'un bloc à codes propres : 257 longueurs, une distance, et les longueurs des codes de longueur. */
        own: (last: number, lengths: Partial<Record<number, number>>) => {
          self.put(last, 1).put(2, 2).put(0, 5).put(0, 5).put(14, 4);
          for (const symbol of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1])
            self.put(lengths[symbol] ?? 0, 3);
          return self;
        },
        bytes: () => {
          const bytes = Buffer.alloc(Math.ceil(bits.length / 8));
          bits.forEach((bit, i) => {
            bytes[i >> 3] = (bytes[i >> 3] ?? 0) | (bit << (i & 7));
          });
          return bytes;
        },
      };
      return self;
    };
    type Writer = ReturnType<typeof writer>;
    // Codes de longueur 1, 2, 16 et 18, sur deux bits : dans cet ordre, 0, 1, 2 et 3.
    const FOUR = { 1: 2, 2: 2, 16: 2, 18: 2 };
    const zeros = (w: Writer, count: number, code = 3) => w.code(code, 2).put(count - 11, 7);
    /** « A » sur un bit, « B » et la fin sur deux, et le contenu « ABA ». */
    const letters = (w: Writer, code = 3) =>
      zeros(zeros(zeros(w, 65, code).code(0, 2).code(1, 2), 138, code), 51, code).code(1, 2);
    const aba = (w: Writer) => w.code(0, 1).code(2, 2).code(0, 1).code(3, 2);

    const repeatFirst = (w: Writer, last: number) => {
      // « Répéter la précédente » sans précédente : `unzip` répète zéro.
      w.own(last, FOUR).code(2, 2).put(0, 2);
      zeros(w, 62).code(0, 2).code(1, 2);
      zeros(zeros(w, 138), 51).code(1, 2).code(0, 2);
      return aba(w);
    };
    const overflow = (w: Writer, last: number) => aba(zeros(letters(w.own(last, FOUR)), 20));
    const cases: Record<string, (w: Writer, last: number) => Writer> = {
      'une répétition sans rien avant': repeatFirst,
      'une répétition qui déborde': overflow,
      'des codes de longueur incomplets': (w, last) =>
        aba(letters(w.own(last, { 1: 2, 2: 2, 18: 2 }), 2).code(0, 2)),
      'une distance seule, sur deux bits': (w, last) => aba(letters(w.own(last, FOUR)).code(1, 2)),
    };
    it.each(Object.entries(cases))('%s', (_name, block) => {
      const bytes = block(writer().stored('xyz'), 1).bytes();
      expect(() => inflateRawSync(bytes)).toThrow();
      expect(read(bytes)).toEqual(['xyzABA', 'xyz']);
    });

    it('un bloc sans aucune distance, que zlib admet et pas unzip', () => {
      // Codes de longueur 0, 1, 2 et 18 : dans cet ordre, 0, 1, 2 et 3.
      const w = writer().stored('xyz').own(1, { 0: 2, 1: 2, 2: 2, 18: 2 });
      zeros(zeros(zeros(w, 65).code(1, 2).code(2, 2), 138), 51)
        .code(2, 2)
        .code(0, 2);
      const bytes = aba(w).bytes();
      expect(inflateRawSync(bytes).toString()).toBe('xyzABA');
      expect(read(bytes)).toEqual(['xyzABA', 'xyz']);
    });

    it('un bloc sans fin', () => {
      const w = writer().stored('xyz').own(1, FOUR);
      zeros(zeros(zeros(zeros(w, 65).code(0, 2).code(0, 2), 138), 40), 12).code(0, 2);
      const bytes = w.code(0, 1).code(1, 1).bytes();
      expect(() => inflateRawSync(bytes)).toThrow();
      const readings = read(bytes) ?? [];
      expect(readings[0]?.startsWith('xyzAB')).toBe(true);
      expect(readings.at(-1)).toBe('xyz');
    });

    it('rend une lecture par sorte d’écart, de la plus longue à la plus courte', () => {
      const w = overflow(writer().stored('xyz'), 0);
      expect(read(repeatFirst(w, 1).bytes())).toEqual(['xyzABAABA', 'xyzABA', 'xyz']);
    });

    it('n’ajoute rien pour une distance seule sur un bit, que la norme admet', () => {
      const bytes = aba(letters(writer().stored('xyz').own(1, FOUR)).code(0, 2)).bytes();
      expect(inflateRawSync(bytes).toString()).toBe('xyzABA');
      expect(read(bytes)).toEqual(['xyzABA']);
    });
  });

  it('rend aussi ce qu’unzip écrit d’un contenu cassé : des blocs entiers de 64 Kio', () => {
    const large = Buffer.from(randomBytes(50_000).toString('hex'));
    const start = deflateRawSync(large, { finishFlush: constants.Z_SYNC_FLUSH });
    const readings = inflateWhatCan(Buffer.concat([start, Buffer.alloc(600, 0xff)]), MAX);
    expect(readings).toEqual([large, large.subarray(0, 65_536)]);
    expect(inflateWhatCan(deflateRawSync(large), MAX)).toEqual([large]);
  });

  it('ne rend rien de ce qui n’est pas compressé, et renonce au-delà de la limite', () => {
    expect(read(Buffer.alloc(100, 0xff))).toEqual(['']);
    expect(read(Buffer.alloc(0))).toEqual(['']);
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX + 1)), MAX)).toBeNull();
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX)), MAX)?.[0]?.length).toBe(MAX);
  });
});
