// Décompression d'un contenu coupé ou abîmé (deflate, RFC 1951) : tout ce qui se lit avant l'erreur (D-126). Le moteur
// de Node jette ce qu'il avait en main quand il échoue, et s'arrête où `unzip` ou 7-Zip continuent : ce lecteur-ci est
// lent mais tolérant, et rend chaque longueur à laquelle un logiciel de décompression s'arrêterait.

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
/** `unzip` écrit par blocs de cette taille : d'un contenu cassé, il ne garde que ceux qui étaient pleins. */
const UNZIP_WINDOW = 65_536;
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** La suite ne se lit pas : ce qui précède est tout ce qu'il y a. */
class Stop extends Error {}
/** Plus de contenu que permis. */
class TooLarge extends Error {}

/** Écarts à la norme que des logiciels acceptent, et d'autres non. */
type Leniency =
  | 'padding'
  | 'past-padding'
  | 'too-many-lengths'
  | 'too-many-distances'
  | 'repeat-nothing'
  | 'repeat-too-far'
  | 'incomplete-own'
  | 'incomplete-lengths'
  | 'incomplete-longer-lengths'
  | 'incomplete-distances'
  | 'no-distances'
  | 'no-end'
  | 'unknown-length'
  | 'before-start';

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
  return { count, symbols, incomplete: left > 0 };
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
  /**
   * Taille rendue au premier écart de chaque sorte. Un logiciel s'arrête au premier de ceux qu'il refuse, quels qu'ils
   * soient : sa lecture est donc l'une de celles-là.
   */
  readonly #stops = new Map<Leniency, number>();

  constructor(input: Buffer, max: number) {
    this.#input = input;
    this.#max = max;
    this.#out = Buffer.alloc(Math.min(max, 65_536));
  }

  run(): Buffer[] {
    let whole = false;
    try {
      let last = false;
      while (!last) {
        last = this.#bits(1) === 1;
        const type = this.#bits(2);
        if (type === 0) this.#storedBlock();
        else if (type === 1) this.#block(FIXED_LENGTHS, FIXED_DISTANCES);
        else if (type === 2) this.#ownBlock();
        else throw new Stop();
      }
      whole = true;
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
    }
    const all = this.#out.subarray(0, this.#size);
    if (whole && this.#stops.size === 0) return [all];
    const sizes = [this.#size, ...this.#stops.values()];
    const flushed = sizes.map((size) => size - (size % UNZIP_WINDOW));
    const shorter = [...new Set([...sizes, ...flushed])]
      .filter((size) => size > 0 && size < this.#size)
      .sort((a, b) => b - a);
    return [all, ...shorter.map((size) => all.subarray(0, size))];
  }

  #lenient(what: Leniency): void {
    if (!this.#stops.has(what)) this.#stops.set(what, this.#size);
  }

  #bits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      let byte = this.#input[this.#at >> 3];
      if (byte === undefined) {
        if (this.#at >> 3 >= this.#input.length + PADDING_BYTES) throw new Stop();
        this.#lenient('padding');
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
    if (codes.incomplete) this.#lenient('incomplete-own');
    const lengths: number[] = [];
    while (lengths.length < total) {
      const symbol = this.#symbol(codes);
      if (symbol < 16) lengths.push(symbol);
      else {
        // Sans précédente, `unzip` répète zéro.
        if (symbol === 16 && lengths.length === 0) this.#lenient('repeat-nothing');
        const value = symbol === 16 ? (lengths.at(-1) ?? 0) : 0;
        const times =
          symbol === 16
            ? 3 + this.#bits(2)
            : symbol === 17
              ? 3 + this.#bits(3)
              : 11 + this.#bits(7);
        for (let i = 0; i < times; i += 1) lengths.push(value);
      }
    }
    if (lengths.length > total) this.#lenient('repeat-too-far');
    const literals = codesOf(lengths.slice(0, lengthCodes));
    const distances = codesOf(lengths.slice(lengthCodes, total));
    if (lengthCodes > LENGTH_CODES) this.#lenient('too-many-lengths');
    if (total - lengthCodes > DISTANCE_CODES) this.#lenient('too-many-distances');
    if ((lengths[END_OF_BLOCK] ?? 0) === 0) this.#lenient('no-end');
    if (literals.incomplete) {
      this.#lenient('incomplete-lengths');
      // zlib admet un code seul, sur un bit.
      if (literals.count[1] !== 1 || literals.symbols.length > 1) {
        this.#lenient('incomplete-longer-lengths');
      }
    }
    // Une seule distance, sur un bit : tous l'admettent. Aucune : zlib l'admet, `unzip` non.
    const alone = distances.symbols.length === 1 && distances.count[1] === 1;
    if (distances.symbols.length === 0) this.#lenient('no-distances');
    else if (distances.incomplete && !alone) this.#lenient('incomplete-distances');
    this.#block(literals, distances);
  }

  #block(lengths: Codes, distances: Codes): void {
    for (;;) {
      // 7-Zip renonce une fois un octet de remplissage passé, ou un symbole plus tard.
      if (this.#at >> 3 > this.#input.length) {
        if (this.#stops.has('past-padding')) throw new Stop();
        this.#lenient('past-padding');
      }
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
      if (symbol >= LENGTH_CODES) this.#lenient('unknown-length');
      const length = base + this.#bits(LENGTH_EXTRA[symbol - 257] ?? 0);
      const place = this.#symbol(distances);
      const near = DISTANCE_BASE[place];
      if (near === undefined) throw new Stop();
      const distance = near + this.#bits(Math.max(0, (place >> 1) - 1));
      // Avant le début du contenu : `unzip` y lit des zéros et continue.
      if (distance > this.#size) this.#lenient('before-start');
      this.#room(length);
      for (let i = 0; i < length; i += 1) {
        this.#out[this.#size] = this.#out[this.#size - distance] ?? 0;
        this.#size += 1;
      }
    }
  }
}

/**
 * Tout ce qui se décompresse de `packed`, les données d'une entrée d'archive : la lecture la plus tolérante, puis
 * celles, plus courtes, des logiciels qui s'arrêtent plus tôt. Null : plus que `maxBytes`.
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
