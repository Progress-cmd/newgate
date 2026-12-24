// Invitation reçue par mail (D-110) : à qui répondre, et le fichier de la réponse (iTIP, RFC 5546 §3.2.3).
// L'agenda est tenu ailleurs ; ici, le fichier n'est lu que ligne à ligne. Tout y est écrit par
// l'expéditeur : aucune de ses valeurs ne peut ajouter une ligne, un paramètre ni un destinataire.
import { EMAIL } from './compose.ts';
import type { Address, Locale } from './views.ts';

export const ANSWERS = ['accepted', 'tentative', 'declined'] as const;
export type InvitationAnswer = (typeof ANSWERS)[number];

/** Titre cité dans la réponse, au plus. */
export const MAX_TITLE = 500;
const MAX_NAME = 200;
const MAX_UID = 1_000;
/** Fuseau écrit dans la réponse, au plus : au-delà, ses dates restent sans lui. */
const MAX_ZONE_LENGTH = 20_000;
/** Lignes d'événement reprises dans la réponse, si leur valeur a la forme attendue. */
const DATE_TIME = /^\d{8}(T\d{6}Z?)?$/;
const ECHOED = {
  SEQUENCE: /^\d{1,9}$/,
  DTSTART: DATE_TIME,
  DTEND: DATE_TIME,
  DURATION: /^[+-]?P[\dWDTHMS]{1,30}$/,
};
/** Lignes de fuseau reprises de même. */
const ZONE_LINES: Record<string, RegExp> = {
  DTSTART: /^\d{8}T\d{6}$/,
  TZOFFSETFROM: /^[+-]\d{4}(\d{2})?$/,
  TZOFFSETTO: /^[+-]\d{4}(\d{2})?$/,
  RRULE: /^[A-Z\d=;,+-]{1,300}$/,
  RDATE: /^[\dTZ,]{1,2000}$/,
};
/** Noms dont dépend le sens du fichier : écrits de travers, un autre lecteur pourrait les comprendre. */
const CRITICAL = new Set([
  ...['BEGIN', 'END', 'METHOD', 'UID', 'SEQUENCE', 'DTSTART', 'RECURRENCE-ID'],
  ...['ORGANIZER', 'ATTENDEE'],
]);

export interface InvitationFile {
  method: string;
  /** Null s'il n'y en a pas, s'il y en a deux, ou s'il n'a pas une adresse mail. */
  organizer: Address | null;
  attendees: string[];
  title: string;
  /** Une seule date d'une série. */
  single: boolean;
  uid: string;
  /** Lignes de la réponse, refaites d'après celles du fichier. */
  echoed: string[];
  zones: string[];
}

interface Line {
  name: string;
  params: string[];
  value: string;
}

/** `NOM;PARAM="a:b":valeur`, lu en un seul passage : un texte hostile ne coûte que sa longueur. */
function parseLine(raw: string): Line | null {
  const head: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === ';' || c === ':')) {
      head.push(raw.slice(from, i));
      from = i + 1;
      if (c === ':') {
        const [name = '', ...params] = head;
        return { name: name.toUpperCase(), params, value: raw.slice(from) };
      }
    }
  }
  return null;
}

const param = (line: Line, name: string): string | null => {
  const found = line.params.find((p) => p.toUpperCase().startsWith(`${name}=`));
  return found === undefined ? null : found.slice(name.length + 1).replaceAll('"', '');
};

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

/** Adresse d'un `mailto:`, ou null. */
function mailto(line: Line): string | null {
  const [, address = ''] = /^mailto:([^?]*)/i.exec(line.value.trim()) ?? [];
  try {
    const email = decodeURIComponent(address);
    return EMAIL.test(email) ? email : null;
  } catch {
    return null;
  }
}

const unescape = (text: string) =>
  text.replace(/\\(.)/gs, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c));

/** Valeur de paramètre, entre guillemets s'il le faut ; null si elle ne peut pas être écrite. */
function quoted(value: string): string | null {
  if (value === '' || value.length > MAX_NAME || /["\p{Cc}]/u.test(value)) return null;
  return /[;:,]/.test(value) ? `"${value}"` : value;
}

/** Une ligne de l'événement, refaite sans les paramètres inconnus. */
function echo(line: Line | undefined, form: RegExp): string | null {
  if (line === undefined || !form.test(line.value)) return null;
  const zone = param(line, 'TZID');
  const id = zone === null ? null : quoted(zone);
  if (zone !== null && id === null) return null;
  const day = /^\d{8}$/.test(line.value) ? ';VALUE=DATE' : '';
  return `${line.name}${id === null ? day : `;TZID=${id}`}:${line.value}`;
}

const isRule = (component: string | undefined) =>
  component === 'STANDARD' || component === 'DAYLIGHT';

/** Lit un fichier d'invitation ; null s'il ne porte pas un seul événement, ou se lit de deux façons. */
export function readInvitationFile(ics: string): InvitationFile | null {
  const events: Line[][] = [];
  const zones = new Map<string, string[]>();
  let method = '';
  const path: string[] = [];
  let zone: { id: string; lines: string[] } | null = null;
  // Un retour chariot isolé finit une ligne pour les uns, pas pour les autres.
  if (/\r(?!\n)/.test(ics)) return null;
  const unfolded = ics.replaceAll('\r\n', '\n').replace(/\n[ \t]/g, '');
  for (const raw of unfolded.split('\n')) {
    const line = parseLine(raw);
    if (line === null) continue;
    const { name, value } = line;
    if (!CRITICAL.has(name) && CRITICAL.has(name.replace(/[^A-Z\d-]/g, ''))) return null;
    const component = value.trim().toUpperCase();
    const top = path[0] === 'VCALENDAR' ? path[1] : undefined;
    if (name === 'BEGIN') {
      path.push(component);
      if (path.length === 2 && component === 'VEVENT') events.push([]);
      if (path.length === 2 && component === 'VTIMEZONE') zone = { id: '', lines: [] };
      if (path.length === 3 && isRule(component)) zone?.lines.push(`BEGIN:${component}`);
    } else if (name === 'END') {
      if (path.pop() !== component) return null;
      if (path.length === 2 && isRule(component)) zone?.lines.push(`END:${component}`);
      if (path.length === 1 && zone !== null) {
        zones.set(zone.id, zone.lines);
        zone = null;
      }
    } else if (path.length === 1 && path[0] === 'VCALENDAR' && name === 'METHOD') {
      method = component;
    } else if (path.length === 2 && top === 'VEVENT') {
      events.at(-1)?.push(line);
    } else if (path.length === 2 && zone !== null && name === 'TZID') {
      zone.id = value;
    } else if (path.length === 3 && isRule(path[2]) && ZONE_LINES[name]?.test(value) === true) {
      zone?.lines.push(`${name}:${value}`);
    }
  }

  const has = (event: Line[], name: string) => event.some((l) => l.name === name);
  const whole = events.filter((event) => !has(event, 'RECURRENCE-ID'));
  const event = whole[0] ?? events[0];
  if (event === undefined || whole.length > 1) return null;
  const all = (name: string) => event.filter((l) => l.name === name);
  const uid = all('UID')[0]?.value;
  const uids = new Set(events.map((e) => e.find((l) => l.name === 'UID')?.value));
  if (uid === undefined || uids.size > 1) return null;
  if (uid.length > MAX_UID || /\p{Cc}/u.test(uid)) return null;

  const organizers = all('ORGANIZER');
  const [first] = organizers;
  const email = first === undefined || organizers.length > 1 ? null : mailto(first);
  const name = first === undefined ? '' : oneLine(param(first, 'CN') ?? '').slice(0, MAX_NAME);
  const echoed = Object.entries(ECHOED).flatMap(([one, form]) => echo(all(one)[0], form) ?? []);
  const dates = [...all('DTSTART').slice(0, 1), ...all('DTEND').slice(0, 1)];
  const used = new Set(dates.flatMap((line) => param(line, 'TZID') ?? []));
  const copied = [...used].flatMap((id) => {
    const lines = quoted(id) === null ? undefined : zones.get(id);
    if (lines === undefined || lines.length === 0) return [];
    return ['BEGIN:VTIMEZONE', `TZID:${id}`, ...lines, 'END:VTIMEZONE'];
  });
  return {
    method,
    organizer: email === null ? null : { name: name === '' ? null : name, email },
    attendees: all('ATTENDEE').flatMap((line) => mailto(line) ?? []),
    title: oneLine(unescape(all('SUMMARY')[0]?.value ?? '')).slice(0, MAX_TITLE),
    single: whole.length === 0,
    uid,
    echoed,
    zones: copied.join('').length > MAX_ZONE_LENGTH ? [] : copied,
  };
}

/** Lignes de 75 octets au plus, sans couper un caractère (RFC 5545 §3.1). */
function fold(line: string): string {
  const parts: string[] = [];
  let part = '';
  let size = 0;
  for (const c of line) {
    const bytes = Buffer.byteLength(c);
    if (size + bytes > 75) {
      parts.push(part);
      part = ' ';
      size = 1;
    }
    part += c;
    size += bytes;
  }
  return [...parts, part].join('\r\n');
}

const escape = (text: string) => text.replace(/[\\;,]/g, (c) => `\\${c}`);

/** Fichier de la réponse d'un invité : lui seul y figure. */
export function replyFile(
  file: InvitationFile & { organizer: Address },
  { as, name, answer, now }: { as: string; name: string; answer: InvitationAnswer; now: Date },
): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  const cn = (text: string) => `CN="${oneLine(text.replaceAll('"', '')).slice(0, MAX_NAME)}"`;
  const { name: host, email } = file.organizer;
  return [
    'BEGIN:VCALENDAR',
    'PRODID:-//NewGate//NewGate//FR',
    'VERSION:2.0',
    'METHOD:REPLY',
    ...file.zones,
    'BEGIN:VEVENT',
    `UID:${file.uid}`,
    `DTSTAMP:${stamp}`,
    `ORGANIZER${host === null ? '' : `;${cn(host)}`}:mailto:${email}`,
    `ATTENDEE;PARTSTAT=${answer.toUpperCase()};${cn(name)}:mailto:${as}`,
    ...file.echoed,
    `SUMMARY:${escape(file.title)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}

const WORDS = {
  fr: {
    untitled: '(sans titre)',
    subject: { accepted: 'Accepté :', tentative: 'Peut-être :', declined: 'Refusé :' },
    text: {
      accepted: (who: string, title: string) => `${who} a accepté l’invitation « ${title} ».`,
      tentative: (who: string, title: string) =>
        `${who} a répondu « peut-être » à l’invitation « ${title} ».`,
      declined: (who: string, title: string) => `${who} a refusé l’invitation « ${title} ».`,
    },
  },
  en: {
    untitled: '(no title)',
    subject: { accepted: 'Accepted:', tentative: 'Tentative:', declined: 'Declined:' },
    text: {
      accepted: (who: string, title: string) => `${who} has accepted “${title}”.`,
      tentative: (who: string, title: string) => `${who} may attend “${title}”.`,
      declined: (who: string, title: string) => `${who} has declined “${title}”.`,
    },
  },
} as const;

/** Objet et texte de la réponse, pour qui ne lit pas le fichier. */
export function replyWords(
  answer: InvitationAnswer,
  locale: Locale,
  name: string,
  title: string,
): { subject: string; text: string } {
  const words = WORDS[locale];
  const shown = title === '' ? words.untitled : title;
  return {
    subject: `${words.subject[answer]} ${shown}`,
    text: `${words.text[answer](oneLine(name), shown)}\n`,
  };
}
