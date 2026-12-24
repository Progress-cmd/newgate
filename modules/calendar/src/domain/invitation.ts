// Invitation reçue par mail (D-110, iTIP : RFC 5546), lue par Stalwart en JSCalendar. Tout y est écrit par
// l'expéditeur : seules des propriétés choisies entrent dans l'agenda, et seul un événement venu du même
// organisateur peut changer, jamais vers une version plus ancienne.
import { type JsEvent, TITLE_MAX } from './event.ts';

/** Participants par événement : au-delà, Stalwart refuse. */
export const MAX_PARTICIPANTS = 20;

export const INVITATION_METHODS = ['request', 'cancel', 'reply', 'publish'] as const;
export type InvitationMethod = (typeof INVITATION_METHODS)[number];
export const ANSWERS = ['accepted', 'tentative', 'declined'] as const;
export type InvitationAnswer = (typeof ANSWERS)[number];

/**
 * L'invitation, à côté de l'événement de l'agenda : la même version, une plus récente, une plus ancienne, le
 * même numéro de version mais un événement modifié ici ou ailleurs, ou un événement d'un autre organisateur.
 */
export const INVITATION_STATES = ['current', 'newer', 'outdated', 'edited', 'other'] as const;
export type InvitationState = (typeof INVITATION_STATES)[number];

interface Participant {
  calendarAddress?: unknown;
  name?: unknown;
  participationStatus?: unknown;
  roles?: Record<string, boolean> | null;
  [key: string]: unknown;
}

export interface Invitation {
  method: InvitationMethod;
  event: JsEvent;
  organizer: string | null;
  /** Une seule date d'une série (D-103). */
  single: boolean;
}

type Obj = Record<string, unknown>;

/** JSON aux clés triées : même contenu, même texte. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Obj)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Adresse d'un `mailto:`, en minuscules ; null si ce n'en est pas une. */
export function mailAddress(uri: unknown): string | null {
  if (typeof uri !== 'string') return null;
  const [, address = ''] = /^mailto:([^?\s]+)/i.exec(uri) ?? [];
  return address.includes('@') ? address.toLowerCase() : null;
}

const participantsOf = (js: JsEvent): [string, Participant][] =>
  Object.entries((js.participants as Record<string, Participant> | null | undefined) ?? {});

/** L'invitation d'un fichier lu par Stalwart ; null si ce n'en est pas une. */
export function toInvitation(parsed: readonly Obj[]): Invitation | null {
  const [event, ...more] = parsed as JsEvent[];
  if (event === undefined || more.length > 0) return null;
  if (event['@type'] !== 'Event' || typeof event.uid !== 'string') return null;
  const method = INVITATION_METHODS.find((m) => m === (event.method ?? 'publish'));
  if (method === undefined) return null;
  // Une réponse ou une annulation peut ne rien dire de l'événement ; les autres le décrivent.
  const described = method === 'request' || method === 'publish';
  if (described && typeof event.start !== 'string') return null;
  // Deux organisateurs : Stalwart garde le dernier, un autre logiciel lirait le premier.
  if (participantsOf(event).filter(([, p]) => p.roles?.owner === true).length > 1) return null;
  return {
    method,
    event,
    organizer: mailAddress(event.organizerCalendarAddress),
    single: event.recurrenceId != null,
  };
}

/** Celle de mes adresses qui est invitée. */
export function invitedAs(js: JsEvent, mine: readonly string[]): string | null {
  const addresses = new Set(participantsOf(js).map(([, p]) => mailAddress(p.calendarAddress)));
  return mine.find((address) => addresses.has(address.toLowerCase())) ?? null;
}

export const isMine = (invitation: Invitation, mine: readonly string[]): boolean =>
  mine.some((address) => address.toLowerCase() === invitation.organizer);

const asAnswer = (status: unknown) => ANSWERS.find((answer) => answer === status) ?? null;

/** Ma réponse, telle que l'agenda la garde. */
export function answerOf(js: JsEvent, mine: readonly string[]): InvitationAnswer | null {
  const me = invitedAs(js, mine)?.toLowerCase();
  const found = participantsOf(js).find(([, p]) => mailAddress(p.calendarAddress) === me);
  return me === undefined ? null : asAnswer(found?.[1].participationStatus);
}

const clean = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/\p{Cc}+/gu, ' ')
        .trim()
        .slice(0, max)
    : '';

/** L'invité qui répond, dans une réponse. */
export function guestOf(
  js: JsEvent,
): { name: string | null; email: string; answer: InvitationAnswer | null } | null {
  const guests = participantsOf(js).filter(([, p]) => p.participationStatus !== undefined);
  const [first] = guests;
  const email = first === undefined ? null : mailAddress(first[1].calendarAddress);
  if (first === undefined || email === null || guests.length > 1) return null;
  const name = clean(first[1].name, 200);
  return {
    name: name === '' ? null : name,
    email,
    answer: asAnswer(first[1].participationStatus),
  };
}

export const titleOf = (js: JsEvent) => clean(js.title, TITLE_MAX);
export const locationOf = (js: JsEvent) => {
  const [first] = Object.values(js.locations ?? {});
  const name = clean(first?.name, TITLE_MAX);
  return name === '' ? null : name;
};

/** Propriétés qui viennent de l'organisateur ; une mise à jour les remplace, ou les retire. */
const COPIED = [
  'title',
  'description',
  'start',
  'duration',
  'timeZone',
  'showWithoutTime',
  'recurrenceRule',
  'recurrenceRules',
  'sequence',
  'updated',
  'status',
  'freeBusyStatus',
  'organizerCalendarAddress',
] as const;
const COPIED_PARTICIPANT = [
  '@type',
  'calendarAddress',
  'name',
  'kind',
  'roles',
  'participationStatus',
  'expectReply',
];
/** Changements d'une seule date : ni alerte, ni participant. */
const COPIED_OVERRIDE = [
  'excluded',
  'title',
  'description',
  'start',
  'duration',
  'timeZone',
  'status',
];

const pick = (from: Obj, keys: readonly string[]): Obj =>
  Object.fromEntries(keys.flatMap((key) => (from[key] == null ? [] : [[key, from[key]]])));

const locationsOf = (js: JsEvent) => {
  const named = Object.entries(js.locations ?? {}).flatMap(([key, { name }]) =>
    typeof name === 'string' ? [[key, { '@type': 'Location', name }]] : [],
  );
  return named.length === 0 ? null : (Object.fromEntries(named) as Obj);
};

const overridesOf = (js: JsEvent) => {
  const dates = Object.entries(js.recurrenceOverrides ?? {}).map(([date, patch]) => [
    date,
    pick(patch as Obj, COPIED_OVERRIDE),
  ]);
  return dates.length === 0 ? null : (Object.fromEntries(dates) as Obj);
};

/** L'organisateur, moi, puis les premiers invités ; ma réponse remplace celle du fichier. */
function peopleOf(
  { event, organizer }: Invitation,
  me: string | null,
  answer: InvitationAnswer | null,
): Obj | null {
  // Sans organisateur, Stalwart désignerait le titulaire du compte.
  if (organizer === null) return null;
  const rank = (p: Participant) => {
    const address = mailAddress(p.calendarAddress);
    return address === null ? 3 : address === organizer ? 0 : address === me?.toLowerCase() ? 1 : 2;
  };
  const kept = participantsOf(event)
    .sort(([, a], [, b]) => rank(a) - rank(b))
    .slice(0, MAX_PARTICIPANTS)
    .map(([key, p]) => [
      key,
      {
        ...pick(p, COPIED_PARTICIPANT),
        ...(answer !== null && rank(p) === 1 ? { participationStatus: answer } : {}),
      },
    ]);
  return kept.length === 0 ? null : (Object.fromEntries(kept) as Obj);
}

/** Ce que l'invitation écrit dans l'agenda ; `null` : propriété absente, à retirer d'un événement déjà là. */
export function eventOf(
  invitation: Invitation,
  me: string | null,
  answer: InvitationAnswer | null,
): Obj {
  const { event } = invitation;
  return {
    ...Object.fromEntries(COPIED.map((key) => [key, event[key] ?? null])),
    locations: locationsOf(event),
    recurrenceOverrides: overridesOf(event),
    participants: peopleOf(invitation, me, answer),
  };
}

/** Ce que voit un invité : deux fichiers qui en disent autant sont la même version. */
const contentOf = (js: JsEvent) =>
  canonical([
    ...['title', 'description', 'start', 'duration', 'timeZone', 'status'].map(
      (key) => js[key] ?? null,
    ),
    js.showWithoutTime === true,
    js.recurrenceRule ?? null,
    js.recurrenceRules ?? null,
    overridesOf(js),
    Object.values(locationsOf(js) ?? {}),
  ]);

export function stateOf(invitation: Invitation, stored: JsEvent): InvitationState {
  const { method, event, organizer } = invitation;
  const same = () => contentOf(event) === contentOf(stored);
  if (mailAddress(stored.organizerCalendarAddress) !== organizer) return 'other';
  // Sans organisateur (billet, réservation), rien ne prouve d'où viendrait une autre version.
  if (organizer === null) return method === 'publish' && same() ? 'current' : 'other';
  const sequence = (js: JsEvent) => (typeof js.sequence === 'number' ? js.sequence : 0);
  const ahead = sequence(event) - sequence(stored);
  if (ahead !== 0) return ahead > 0 ? 'newer' : 'outdated';
  // Un autre client a pu redater l'événement sans le changer.
  if (same()) return 'current';
  const stamp = (js: JsEvent) => Date.parse(typeof js.updated === 'string' ? js.updated : '') || 0;
  // Pas plus récent, mais différent : retouché par la personne, ou version à peine plus ancienne. La date ne
  // permet pas de le savoir : l'événement gardé ne doit donc pas être remplacé.
  return stamp(event) > stamp(stored) ? 'newer' : 'edited';
}

/** Les participants gardés, où seule ma réponse change ; null si je n'y suis pas. */
export function answeredPeople(
  stored: JsEvent,
  mine: readonly string[],
  answer: InvitationAnswer,
): Obj | null {
  const me = invitedAs(stored, mine)?.toLowerCase();
  if (me === undefined) return null;
  return Object.fromEntries(
    participantsOf(stored).map(([key, p]) => [
      key,
      mailAddress(p.calendarAddress) === me ? { ...p, participationStatus: answer } : p,
    ]),
  );
}
