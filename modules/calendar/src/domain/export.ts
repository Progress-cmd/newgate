// Un agenda entier en un seul fichier `.ics` : chaque objet y passe tel que Stalwart le garde, rappels, dates
// particulières et propriétés inconnues compris.

const utf8 = new TextEncoder();
const LINE_MAX_BYTES = 75;

const escapeText = (text: string) =>
  text.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r\n|[\r\n]/g, ' ');

/** Lignes de 75 octets au plus (RFC 5545, 3.1), sans couper un caractère. */
function fold(line: string): string {
  let out = '';
  let length = 0;
  for (const char of line) {
    const size = utf8.encode(char).length;
    if (length + size > LINE_MAX_BYTES) {
      out += '\r\n ';
      length = 1;
    }
    out += char;
    length += size;
  }
  return `${out}\r\n`;
}

/** Composants directs d'un VCALENDAR, lignes comprises. */
function componentsOf(ics: string): string[][] {
  const found: string[][] = [];
  const open: string[] = [];
  let current: string[] = [];
  for (const line of ics.split(/\r?\n/)) {
    const begin = /^BEGIN:(.+)$/i.exec(line)?.[1]?.toUpperCase();
    if (begin !== undefined) {
      open.push(begin);
      if (open.length === 2) current = [];
    }
    if (open.length >= 2) current.push(line);
    const end = /^END:(.+)$/i.exec(line)?.[1]?.toUpperCase();
    if (end === undefined) continue;
    if (open.pop() !== end) throw new Error('objet iCalendar mal formé');
    if (open.length === 1) found.push(current);
  }
  if (open.length > 0) throw new Error('objet iCalendar incomplet');
  return found;
}

const valueOf = (lines: readonly string[], name: string) =>
  lines.find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1) ?? '';
const firstStart = (zone: readonly string[]) =>
  zone
    .filter((line) => line.startsWith('DTSTART:'))
    .sort()
    .at(0) ?? '';

/** Le fichier de cet agenda, à partir de ses objets. */
export function mergeCalendars(name: string, objects: readonly string[]): string {
  const zones = new Map<string, string[]>();
  const items: string[][] = [];
  for (const component of objects.flatMap(componentsOf)) {
    if (component[0]?.toUpperCase() !== 'BEGIN:VTIMEZONE') {
      items.push(component);
      continue;
    }
    // Stalwart décrit un fuseau à partir de l'année de chaque événement : la description qui commence
    // le plus tôt vaut pour tous.
    const id = valueOf(component, 'TZID');
    const known = zones.get(id);
    if (known === undefined || firstStart(component) < firstStart(known)) zones.set(id, component);
  }
  return [
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NewGate//NewGate//FR\r\n',
    fold(`X-WR-CALNAME:${escapeText(name)}`),
    ...[...zones.values(), ...items].map((lines) => `${lines.join('\r\n')}\r\n`),
    'END:VCALENDAR\r\n',
  ].join('');
}
