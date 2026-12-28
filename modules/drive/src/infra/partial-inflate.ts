// Décompression d'un contenu coupé ou abîmé (deflate, RFC 1951) : tout ce qui se lit avant l'erreur (D-126). Le moteur
// de Node jette ce qu'il avait en main quand il échoue, et s'arrête où `unzip` ou 7-Zip continuent : ce lecteur-ci est
// lent mais tolérant, pour rendre au moins tout ce qu'un logiciel de décompression en tirerait.

const MAX_BITS = 15;
const END_OF_BLOCK = 256;
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  // 286 et 287 n'existent pas dans la norme : 7-Zip y lit une longueur de 3.
  163, 195, 227, 258, 3, 3,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0, 0, 0,
];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
/** Codes de longueur et de distance que la norme définit. */
const LENGTH_CODES = 286;
const DISTANCE_CODES = 30;
/** Au bout des données, 7-Zip finit le dernier symbole avec des bits à 1. */
const PADDING_BYTES = 16;
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** La suite ne se lit pas : ce qui précède est tout ce qu'il y a. */
class Stop extends Error {}
/** Plus de contenu que permis. */
class TooLarge extends Error {}

/** Jeu de codes canonique : nombre de codes par longueur, et symboles dans l'ordre. */
interface Codes {
  count: number[];
  symbols: number[];
  /** Des suites de bits ne mènent à aucun symbole. */
  incomplete: boolean;
}

function codesOf(lengths: readonly number[]): Codes {
  const count = new Array<number>(MAX_BITS + 1).fill(0);
  for (const length of lengths) count[length] = (count[length] ?? 0) + 1;
  count[0] = 0;
  let left = 1;
  for (let length = 1; length <= MAX_BITS; length += 1) {
    left = left * 2 - (count[length] ?? 0);
    // Plus de codes que de places : illisible pour tous. Un jeu incomplet, lui, est admis.
    if (left < 0) throw new Stop();
  }
  // Rangés par longueur, puis par valeur.
  const next = new Array<number>(MAX_BITS + 2).fill(0);
  for (let length = 1; length <= MAX_BITS; length += 1) {
    next[length + 1] = (next[length] ?? 0) + (count[length] ?? 0);
  }
  const symbols = new Array<number>(next[MAX_BITS + 1] ?? 0).fill(0);
  lengths.forEach((length, symbol) => {
    if (length === 0) return;
    symbols[next[length] ?? 0] = symbol;
    next[length] = (next[length] ?? 0) + 1;
  });
  return { count, symbols, incomplete: left > 0 && symbols.length > 1 };
}

const FIXED_LENGTHS = codesOf(
  Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
);
const FIXED_DISTANCES = codesOf(new Array<number>(30).fill(5));

class Inflater {
  readonly #input: Buffer;
  readonly #max: number;
  /** Rang du prochain bit à lire. */
  #at = 0;
  #out: Buffer;
  #size = 0;
  /** Taille rendue au premier écart à la norme : un lecteur strict s'arrête là. */
  #strict: number | null = null;

  constructor(input: Buffer, max: number) {
    this.#input = input;
    this.#max = max;
    this.#out = Buffer.alloc(Math.min(max, 65_536));
  }

  run(): Buffer[] {
    try {
      let last = false;
      while (!last) {
        last = this.#bits(1) === 1;
        const type = this.#bits(2);
        if (type === 0) this.#storedBlock();
        else if (type === 1) this.#block(FIXED_LENGTHS, FIXED_DISTANCES);
        else if (type === 2) this.#ownBlock();
        else break;
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
    }
    const all = this.#out.subarray(0, this.#size);
    const strict = this.#strict ?? this.#size;
    return strict > 0 && strict < this.#size ? [all, all.subarray(0, strict)] : [all];
  }

  #lenient(): void {
    this.#strict ??= this.#size;
  }

  #bits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      let byte = this.#input[this.#at >> 3];
      if (byte === undefined) {
        if (this.#at >> 3 >= this.#input.length + PADDING_BYTES) throw new Stop();
        this.#lenient();
        byte = 0xff;
      }
      value |= ((byte >> (this.#at & 7)) & 1) << i;
      this.#at += 1;
    }
    return value;
  }

  #symbol({ count, symbols }: Codes): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= MAX_BITS; length += 1) {
      code |= this.#bits(1);
      const here = count[length] ?? 0;
      const symbol = code - first < here ? symbols[index + code - first] : undefined;
      if (symbol !== undefined) return symbol;
      index += here;
      first = (first + here) << 1;
      code <<= 1;
    }
    throw new Stop();
  }

  /** Assure la place de `more` octets de plus. */
  #room(more: number): void {
    const needed = this.#size + more;
    if (needed > this.#max) throw new TooLarge();
    if (needed <= this.#out.length) return;
    const grown = Buffer.alloc(Math.min(this.#max, Math.max(needed, this.#out.length * 2)));
    this.#out.copy(grown, 0, 0, this.#size);
    this.#out = grown;
  }

  #storedBlock(): void {
    this.#at = (this.#at + 7) & ~7;
    const length = this.#bits(16);
    if ((this.#bits(16) ^ length) !== 0xffff) throw new Stop();
    const from = this.#at >> 3;
    const part = this.#input.subarray(from, from + length);
    this.#room(part.length);
    part.copy(this.#out, this.#size);
    this.#size += part.length;
    this.#at += part.length * 8;
    if (part.length < length) throw new Stop();
  }

  #ownBlock(): void {
    const lengthCodes = this.#bits(5) + 257;
    const total = lengthCodes + this.#bits(5) + 1;
    const own = new Array<number>(19).fill(0);
    const told = this.#bits(4) + 4;
    for (const place of CODE_LENGTH_ORDER.slice(0, told)) own[place] = this.#bits(3);
    const codes = codesOf(own);
    const lengths: number[] = [];
    while (lengths.length < total) {
      const symbol = this.#symbol(codes);
      if (symbol < 16) lengths.push(symbol);
      else {
        const value = symbol === 16 ? lengths.at(-1) : 0;
        if (value === undefined) throw new Stop();
        const times =
          symbol === 16
            ? 3 + this.#bits(2)
            : symbol === 17
              ? 3 + this.#bits(3)
              : 11 + this.#bits(7);
        for (let i = 0; i < times; i += 1) lengths.push(value);
      }
    }
    const literals = codesOf(lengths.slice(0, lengthCodes));
    const distances = codesOf(lengths.slice(lengthCodes, total));
    if (
      literals.incomplete ||
      distances.incomplete ||
      lengthCodes > LENGTH_CODES ||
      total - lengthCodes > DISTANCE_CODES
    ) {
      this.#lenient();
    }
    this.#block(literals, distances);
  }

  #block(lengths: Codes, distances: Codes): void {
    for (;;) {
      const symbol = this.#symbol(lengths);
      if (symbol === END_OF_BLOCK) return;
      if (symbol < END_OF_BLOCK) {
        this.#room(1);
        this.#out[this.#size] = symbol;
        this.#size += 1;
        continue;
      }
      const base = LENGTH_BASE[symbol - 257];
      if (base === undefined) throw new Stop();
      if (symbol >= LENGTH_CODES) this.#lenient();
      const length = base + this.#bits(LENGTH_EXTRA[symbol - 257] ?? 0);
      const place = this.#symbol(distances);
      const near = DISTANCE_BASE[place];
      if (near === undefined) throw new Stop();
      const distance = near + this.#bits(Math.max(0, (place >> 1) - 1));
      // Avant le début du contenu : `unzip` y lit des zéros et continue.
      if (distance > this.#size) this.#lenient();
      this.#room(length);
      for (let i = 0; i < length; i += 1) {
        this.#out[this.#size] = this.#out[this.#size - distance] ?? 0;
        this.#size += 1;
      }
    }
  }
}

/**
 * Tout ce qui se décompresse de `packed`, les données d'une entrée d'archive : la lecture la plus tolérante, puis, si
 * elle est plus courte, la plus stricte. Null : plus que `maxBytes`.
 */
export function inflateWhatCan(packed: Buffer, maxBytes: number): Buffer[] | null {
  // Le rang des bits tient sur 31 bits.
  if (packed.length >= 2 ** 28) return null;
  try {
    return new Inflater(packed, maxBytes).run();
  } catch (error) {
    if (error instanceof TooLarge) return null;
    throw error;
  }
}
