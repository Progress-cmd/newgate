import { randomBytes } from 'node:crypto';
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inflateWhatCan } from './partial-inflate.ts';

const MAX = 1 << 20;
const content = Buffer.from(randomBytes(20_000).toString('hex'));
const packed = deflateRawSync(content);

describe('inflateWhatCan (D-126)', () => {
  it('rend le contenu entier, sans ce qui suit', () => {
    expect(inflateWhatCan(packed, MAX)?.equals(content)).toBe(true);
    expect(inflateWhatCan(Buffer.concat([packed, randomBytes(900)]), MAX)?.equals(content)).toBe(
      true,
    );
  });

  it('rend le début d’un contenu coupé, au plus près de la coupure', () => {
    for (const at of [1, 40, 3000, packed.length - 1]) {
      const kept = inflateWhatCan(packed.subarray(0, at), MAX);
      expect(kept && content.subarray(0, kept.length).equals(kept)).toBe(true);
    }
    // Un bloc de type interdit : tout ce qui le précède est rendu.
    const start = deflateRawSync(content, { finishFlush: constants.Z_SYNC_FLUSH });
    const broken = inflateWhatCan(Buffer.concat([start, Buffer.alloc(600, 0xff)]), MAX);
    expect(broken?.equals(content)).toBe(true);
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
          const read = inflateWhatCan(deflateRawSync(sample, { level, strategy }), MAX);
          expect(read?.equals(sample)).toBe(true);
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
    expect(inflateWhatCan(bytes, MAX)?.toString()).toBe('ABA');
  });

  it('ne rend rien de ce qui n’est pas compressé, et renonce au-delà de la limite', () => {
    expect(inflateWhatCan(Buffer.alloc(100, 0xff), MAX)?.length).toBe(0);
    expect(inflateWhatCan(Buffer.alloc(0), MAX)?.length).toBe(0);
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX + 1)), MAX)).toBeNull();
    expect(inflateWhatCan(deflateRawSync(Buffer.alloc(MAX)), MAX)?.length).toBe(MAX);
  });
});
