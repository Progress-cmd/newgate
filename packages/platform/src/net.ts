// Blocs d'adresses de confiance (D-51) : seuls des réseaux privés (RFC 1918), d'au plus /8, peuvent
// désigner les proxies dont on croit l'en-tête X-Forwarded-For.

const PRIVATE_RANGES: readonly [base: number, prefix: number][] = [
  [0x0a000000, 8],
  [0xac100000, 12],
  [0xc0a80000, 16],
];

/** Vrai pour un bloc CIDR IPv4 inclus dans une plage privée RFC 1918, de préfixe /8 à /32. */
export function isPrivateIpv4Cidr(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
  if (match === null) return false;
  const [a, b, c, d, bits] = match.slice(1).map(Number) as [number, number, number, number, number];
  if (![a, b, c, d].every((n) => n <= 255) || bits < 8 || bits > 32) return false;
  const address = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  return PRIVATE_RANGES.some(([base, prefix]) => {
    if (bits < prefix) return false;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (address & mask) >>> 0 === base;
  });
}

const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Groupes de 16 bits d'une adresse IPv6, ou `null` si elle ne se lit pas. */
function ipv6Groups(ip: string): number[] | null {
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const side = (text: string | undefined): number[] | null => {
    if (text === undefined || text === '') return [];
    const out: number[] = [];
    for (const piece of text.split(':')) {
      if (IPV4.test(piece)) {
        const [a = 0, b = 0, c = 0, d = 0] = piece.split('.').map(Number);
        out.push((a << 8) | b, (c << 8) | d);
      } else if (/^[0-9a-f]{1,4}$/i.test(piece)) {
        out.push(Number.parseInt(piece, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = side(parts[0]);
  const tail = side(parts[1]);
  if (head === null || tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (parts.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<number>(Math.max(0, missing)).fill(0), ...tail];
}

/**
 * Clé de limitation d'une adresse cliente (D-51) : une IPv4 telle quelle (y compris écrite
 * `::ffff:a.b.c.d`), une IPv6 réduite à son /64, le bloc qu'un seul abonné reçoit d'ordinaire.
 * Une valeur illisible est rendue telle quelle.
 */
export function clientAddressKey(ip: string): string {
  const mapped = MAPPED_IPV4.exec(ip);
  if (mapped?.[1] !== undefined) return mapped[1];
  if (!ip.includes(':')) return ip;
  const groups = ipv6Groups(ip.replace(/%.*$/, ''));
  if (groups === null) return ip;
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}
