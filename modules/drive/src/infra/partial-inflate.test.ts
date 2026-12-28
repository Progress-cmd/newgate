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
      const [longest, exact] = inflateWhatCan(packed.subarray(0, at), MAX) ?? [];
      const node = inflateRawSync(packed.subarray(0, at), { finishFlush: constants.Z_SYNC_FLUSH });
      expect(longest?.subarray(0, node.length)).toEqual(node);
      expect(content.subarray(0, exact?.length)).toEqual(exact ?? longest);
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
    const [longest, exact] = read(fixed(letter('A'), [31, 5])) ?? [];
    expect(longest?.startsWith('A\u00ff')).toBe(true);
    expect(exact).toBe('A');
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

  it('ne rend rien de ce qui n’est pas compressé, et renonce au-delà de la limite', () => {
    expect(read(Buffer.alloc(100, 0xff))).toEqual(['']);
    expect(read(Buffer.alloc(0))).toEqual(['']);
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX + 1)), MAX)).toBeNull();
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX)), MAX)?.[0]?.length).toBe(MAX);
  });
});
