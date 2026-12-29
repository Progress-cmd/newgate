// Archives tar fabriquées champ par champ, pour les tests de la seconde lecture (D-132).
export interface CraftedTarEntry {
  name?: string;
  /** Genre de l'entrée : fichier par défaut. */
  type?: string;
  content?: Uint8Array;
  /** Champ « taille », tel quel. */
  size?: string;
  /** Octets réécrits dans l'en-tête, avant (`fields`) ou après (`broken`) le calcul de la somme de contrôle. */
  fields?: readonly (readonly [number, string])[];
  broken?: readonly (readonly [number, string])[];
  /** Octet qui complète le dernier bloc. */
  padding?: number;
  /** Somme de contrôle comptée avec le signe des octets, comme d'anciens outils. */
  signedSum?: boolean;
}

const octal = (value: number, digits: number): string => value.toString(8).padStart(digits, '0');

export function tarEntry(entry: CraftedTarEntry = {}): Buffer {
  const content = entry.content ?? Buffer.alloc(0);
  const head = Buffer.alloc(512);
  head.write(entry.name ?? 'a.txt', 0, 100, 'latin1');
  head.write(`${octal(0o644, 7)}\0${octal(1000, 7)}\0${octal(1000, 7)}\0`, 100);
  head.write(entry.size ?? `${octal(content.length, 11)}\0`, 124, 'latin1');
  head.write(`${octal(1_700_000_000, 11)}\0`, 136);
  head.write(entry.type ?? '0', 156, 'latin1');
  head.write('ustar\u000000', 257);
  for (const [at, value] of entry.fields ?? []) head.write(value, at, 'latin1');
  head.write(' '.repeat(8), 148);
  const signed = (byte: number) => (entry.signedSum === true && byte > 127 ? byte - 256 : byte);
  const total = head.reduce((sum, byte) => sum + signed(byte), 0);
  head.write(`${octal(total, 6)}\0 `, 148);
  for (const [at, value] of entry.broken ?? []) head.write(value, at, 'latin1');
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512, entry.padding ?? 0);
  return Buffer.concat([head, content, padding]);
}

/** `end` : ce qui suit la dernière entrée, deux blocs vides d'ordinaire. */
export function craftTar(
  entries: readonly CraftedTarEntry[],
  end: Uint8Array = Buffer.alloc(1024),
): Buffer {
  return Buffer.concat([...entries.map(tarEntry), end]);
}

/** En-tête étendu à un attribut. */
export function attribute(key: string, value: string, type = 'x'): CraftedTarEntry {
  const line = ` ${key}=${value}\n`;
  let length = line.length;
  while (String(length).length + line.length !== length) length += 1;
  return { type, content: Buffer.from(String(length) + line, 'latin1') };
}

/** Un gzip dont le nom interne est donné : `packed` est le contenu déjà compressé, sans en-tête. */
export function craftGzip(name: string, packed: Uint8Array): Buffer {
  return Buffer.concat([
    Buffer.from([31, 139, 8, 8, 0, 0, 0, 0, 0, 3]),
    Buffer.from(`${name}\0`, 'latin1'),
    packed,
    // Empreinte et taille : ClamAV ne les compare pas.
    Buffer.alloc(8),
  ]);
}

/**
 * Contenus que ClamAV prend pour un tar, un disque ou un document coréen, et déclare sains sans les avoir lus (mesuré
 * avec clamd 1.4.7) : ces signatures passent avant celle du vrai format.
 */
export function mistaken(witness: Uint8Array, packed: Uint8Array): Record<string, Buffer> {
  const mail = (subject: string) =>
    Buffer.from(
      [
        `Subject: ${subject}`,
        'From: a@example.org',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: application/octet-stream; name=a.bin',
        'Content-Disposition: attachment; filename=a.bin',
        'Content-Transfer-Encoding: base64',
        '',
        ...(Buffer.from(witness)
          .toString('base64')
          .match(/.{1,76}/g) ?? []),
        '--b--',
        '',
      ].join('\r\n'),
      'latin1',
    );
  const korean = craftGzip('n'.repeat(20), packed);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(korean, 4);
  const hidden = { content: craftGzip('a', packed) };
  return {
    'gzip pris pour un tar': craftGzip(`${'n'.repeat(247)}ustar`, packed),
    'gzip pris pour un disque': craftGzip(`${'n'.repeat(502)}EFI PART`, packed),
    'gzip pris pour un document coréen': korean,
    'mail pris pour un tar': mail(`${'n'.repeat(248)}ustar`),
    'mail pris pour un disque': mail(`${'n'.repeat(503)}EFI PART`),
    'tar suivi d’autre chose': craftTar([{ content: Buffer.from('rien') }], hidden.content),
    'tar suivi de blocs vides, puis d’autre chose': craftTar(
      [{ content: Buffer.from('rien') }],
      Buffer.concat([Buffer.alloc(1024), hidden.content]),
    ),
    'tar dont une entrée sans données en a': craftTar([{ ...hidden, type: '5' }]),
    'tar dont l’en-tête étendu est vide': craftTar([{ type: 'x' }, hidden]),
  };
}

/** Sans la marque « ustar », comme les tar d'avant 1988. */
const OLD = [[257, '\0'.repeat(8)]] as const;

/** Des tar bien formés, que des logiciels ouvrent et que ClamAV lit de travers ou pas du tout (mesuré de même). */
export function misread(packed: Uint8Array): Record<string, Buffer> {
  const content = craftGzip('a', packed);
  const hidden = { name: 't.gz', content };
  const named = (name: string, fields: CraftedTarEntry['fields'] = []) =>
    craftTar([{ name, content: Buffer.from('rien'), fields }, hidden]);
  const block = Buffer.concat([Buffer.from('rien'), Buffer.alloc(508)]);
  const map = Buffer.alloc(512);
  map.write(`1\n0\n${String(content.length)}\n`);
  const sparse = Object.entries({
    major: '1',
    minor: '0',
    name: 't.gz',
    realsize: String(content.length),
  }).map(([key, value]) => attribute(`GNU.sparse.${key}`, value).content ?? map);
  return {
    'premier nom : TIFF': named('MM-rapport'),
    'premier nom : TIFF, autre sens': named('II*'),
    'premier nom : GIF': named('GIF'),
    'premier nom : PostScript': named('%!PS-Adobe-3'),
    'premier nom : SQLite': named('SQLite format 3'),
    'fichier à trous': craftTar([
      { type: 'x', content: Buffer.concat(sparse) },
      { name: 't', content: Buffer.concat([map, content]) },
    ]),
    'taille redéfinie derrière un blanc': craftTar([
      attribute(' size', '512'),
      { content: Buffer.concat([block, craftTar([hidden])]) },
    ]),
    'dossier d’ancien genre avec des données': craftTar([
      { name: 'd/', type: '\0', content: craftTar([{ ...hidden, name: 'MM.gz', fields: OLD }]) },
    ]),
    'ancien tar, en-tête étendu vide': craftTar([
      { type: 'x', fields: OLD },
      { ...hidden, fields: OLD },
    ]),
    'ancien tar, premier nom : TIFF': named('MM-rapport', OLD),
    'ancien tar, somme signée': craftTar([
      { name: '\xc3\xa9', content: Buffer.from('rien'), fields: OLD, signedSum: true },
      { ...hidden, fields: OLD },
    ]),
  };
}
