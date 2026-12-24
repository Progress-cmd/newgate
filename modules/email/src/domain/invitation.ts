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
/** Fuseaux recopiés dans la réponse, au plus : au-delà, ses dates restent sans eux. */
const MAX_ZONE_LENGTH = 20_000;
/** Lignes d'événement recopiées telles quelles dans la réponse. */
const ECHOED = ['SEQUENCE', 'DTSTART', 'DTEND', 'DURATION'] as const;

export interface InvitationFile {
  method: string;
  /** Null s'il n'y en a pas, s'il y en a deux, ou s'il n'a pas une adresse mail. */
  organizer: Address | null;
  attendees: string[];
  title: string;
  /** Une seule date d'une série. */
  single: boolean;
  /** Lignes recopiées dans la réponse. */
  uid: string;
  organizerLine: string;
  echoed: string[];
  zones: string[];
}

interface Line {
  raw: string;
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
        return { raw, name: name.toUpperCase(), params, value: raw.slice(from) };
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

/** Lit un fichier d'invitation ; null s'il ne porte pas un seul événement. */
export function readInvitationFile(ics: string): InvitationFile | null {
  const events: Line[][] = [];
  const zones = new Map<string, string[]>();
  let method = '';
  const path: string[] = [];
  let zone: { id: string; lines: string[] } | null = null;
  const unfolded = ics.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  for (const raw of unfolded.split('\n')) {
    const line = parseLine(raw);
    if (line === null) continue;
    const { name, value } = line;
    const component = value.trim().toUpperCase();
    if (name === 'BEGIN') {
      path.push(component);
      if (path.length === 2 && component === 'VEVENT') events.push([]);
      if (path.length === 2 && component === 'VTIMEZONE') zone = { id: '', lines: [] };
    }
    if (zone !== null) {
      zone.lines.push(raw);
      if (path.length === 2 && name === 'TZID') zone.id = value;
    }
    if (name === 'END') {
      if (path.length === 2 && zone !== null) {
        zones.set(zone.id, zone.lines);
        zone = null;
      }
      path.pop();
    } else if (path.length === 1 && path[0] === 'VCALENDAR' && name === 'METHOD') {
      method = component;
    } else if (path.length === 2 && path[1] === 'VEVENT' && name !== 'BEGIN') {
      events.at(-1)?.push(line);
    }
  }

  const has = (event: Line[], name: string) => event.some((l) => l.name === name);
  const whole = events.filter((event) => !has(event, 'RECURRENCE-ID'));
  const event = whole[0] ?? events[0];
  if (event === undefined || whole.length > 1) return null;
  const all = (name: string) => event.filter((l) => l.name === name);
  const uid = all('UID')[0]?.raw;
  const uids = new Set(events.map((e) => e.find((l) => l.name === 'UID')?.value));
  if (uid === undefined || uids.size > 1) return null;

  const organizers = all('ORGANIZER');
  const [first] = organizers;
  const email = first === undefined || organizers.length > 1 ? null : mailto(first);
  const name = first === undefined ? '' : oneLine(param(first, 'CN') ?? '').slice(0, MAX_NAME);
  const echoed = ECHOED.flatMap((one) => all(one).slice(0, 1));
  const used = new Set(echoed.flatMap((line) => param(line, 'TZID') ?? []));
  const copied = [...used].flatMap((id) => zones.get(id) ?? []);
  return {
    method,
    organizer: email === null ? null : { name: name === '' ? null : name, email },
    attendees: all('ATTENDEE').flatMap((line) => mailto(line) ?? []),
    title: oneLine(unescape(all('SUMMARY')[0]?.value ?? '')).slice(0, MAX_TITLE),
    single: whole.length === 0,
    uid,
    organizerLine: first?.raw ?? '',
    echoed: echoed.map((line) => line.raw),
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
  file: InvitationFile,
  { as, name, answer, now }: { as: string; name: string; answer: InvitationAnswer; now: Date },
): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  const cn = oneLine(name.replaceAll('"', '')).slice(0, MAX_NAME);
  return [
    'BEGIN:VCALENDAR',
    'PRODID:-//NewGate//NewGate//FR',
    'VERSION:2.0',
    'METHOD:REPLY',
    ...file.zones,
    'BEGIN:VEVENT',
    file.uid,
    `DTSTAMP:${stamp}`,
    file.organizerLine,
    `ATTENDEE;PARTSTAT=${answer.toUpperCase()};CN="${cn}":mailto:${as}`,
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
