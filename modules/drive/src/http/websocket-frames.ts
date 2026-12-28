// Limites des trames WebSocket (RFC 6455), sans lire leur contenu : de quoi glisser un message entre deux
// autres, puis fermer en règle, dans une connexion que core relaie (D-128).

const CONTROL = 0x08;
const FIN = 0x80;
const CLOSE_NORMAL = [0x03, 0xe8];

export class FrameTracker {
  /** En-tête en cours de lecture. */
  #header: number[] = [];
  /** Octets de la charge encore attendus. */
  #left = 0;
  /** Un message commencé attend ses trames suivantes. */
  #open = false;

  /** Aucun message n'est en cours. */
  get between(): boolean {
    return this.betweenFrames && !this.#open;
  }

  /** Aucune trame n'est en cours : une trame de contrôle peut passer, même au milieu d'un message. */
  get betweenFrames(): boolean {
    return this.#left === 0 && this.#header.length === 0;
  }

  feed(bytes: Uint8Array): void {
    let at = 0;
    while (at < bytes.length) at += this.#step(bytes, at);
  }

  /** Lit au plus jusqu'à la fin du message en cours ; rend le nombre d'octets lus. */
  feedToBoundary(bytes: Uint8Array): number {
    let at = 0;
    do {
      if (at >= bytes.length) return at;
      at += this.#step(bytes, at);
    } while (!this.between);
    return at;
  }

  /** Un octet d'en-tête, ou tout ce qui est là de la charge. */
  #step(bytes: Uint8Array, at: number): number {
    if (this.#left > 0) {
      const taken = Math.min(this.#left, bytes.length - at);
      this.#left -= taken;
      return taken;
    }
    this.#header.push(bytes[at] ?? 0);
    const [first = 0, second] = this.#header;
    if (second === undefined) return 1;
    const short = second & 0x7f;
    const extended = short === 126 ? 2 : short === 127 ? 8 : 0;
    const size = 2 + extended + ((second & 0x80) === 0 ? 0 : 4);
    if (this.#header.length < size) return 1;
    this.#left =
      extended === 0
        ? short
        : this.#header.slice(2, 2 + extended).reduce((total, byte) => total * 256 + byte, 0);
    this.#header = [];
    if ((first & CONTROL) === 0) this.#open = (first & FIN) === 0;
    return 1;
  }
}

/** Message texte court, du serveur vers le navigateur. */
export function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  if (payload.length > 125) throw new RangeError('message trop long pour une trame courte');
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

/** Fermeture normale. Masquée vers un serveur, comme la règle l'exige d'un client. */
export function closeFrame(opts: { masked?: boolean } = {}): Buffer {
  return opts.masked === true
    ? Buffer.from([0x88, 0x82, 0, 0, 0, 0, ...CLOSE_NORMAL])
    : Buffer.from([0x88, 0x02, ...CLOSE_NORMAL]);
}
