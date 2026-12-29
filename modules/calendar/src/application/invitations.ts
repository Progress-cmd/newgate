// Invitations reçues par mail (D-110) : lire, comparer à l'agenda, puis appliquer sur un clic. Aucun message
// ne part d'ici : la réponse à l'organisateur est l'affaire du module email.
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  StalwartResponseTooLargeError,
  refusedWrite,
} from '@newgate/module-mail';
import { type JsEvent, type Occurrence, toEventView, toOccurrence } from '../domain/event.ts';
import type { Recurrence } from '../domain/recurrence.ts';
import {
  answeredPeople,
  answerOf,
  eventOf,
  guestOf,
  type Invitation,
  type InvitationAnswer,
  type InvitationMethod,
  type InvitationState,
  invitedAs,
  isMine,
  locationOf,
  stateOf,
  titleOf,
  toInvitation,
} from '../domain/invitation.ts';
import type { CalendarGateway } from '../infra/stalwart/calendar-jmap.ts';

/** Taille maximale d'une invitation. */
export const INVITATION_MAX_BYTES = 2 ** 20;
const PARSE_MAX_RESPONSE_BYTES = 16 * 2 ** 20;

/** Invitation que l'agenda ne peut pas appliquer : illisible, dépassée, ou événement d'un autre. */
export class InvitationNotApplicableError extends Error {
  constructor() {
    super('Invitation sans effet possible sur cet agenda');
    this.name = 'InvitationNotApplicableError';
  }
}

export interface InvitationView {
  method: InvitationMethod;
  title: string;
  /** Dates (journée entière) ou heures locales du lecteur ; null dans une réponse qui n'en dit rien. */
  start: string | null;
  end: string | null;
  allDay: boolean;
  location: string | null;
  recurring: boolean;
  /** Répétition simple ; null si elle est plus riche. */
  recurrence: Recurrence | null;
  /** Une seule date d'une série : ni ajout, ni réponse (D-103). */
  single: boolean;
  /** J'en suis l'organisateur. */
  mine: boolean;
  /** Organisateur tel que l'agenda le lit, en minuscules : à comparer à celui que lit le mail. */
  organizer: string | null;
  invitedAs: string | null;
  /** L'invité qui répond. */
  guest: { name: string | null; email: string; answer: InvitationAnswer | null } | null;
  /** Événement de même identifiant déjà dans l'agenda. */
  existing: {
    eventId: string;
    calendarId: string;
    answer: InvitationAnswer | null;
    state: InvitationState;
  } | null;
  /** Autre événement au même moment. */
  conflict: { title: string; start: string } | null;
}

export interface CalendarInvitations {
  /** Ce que dit un fichier d'invitation, sans rien écrire ; null si ce n'en est pas une. */
  readInvitation(
    ctx: MailContext,
    body: Uint8Array,
    timeZone: string,
  ): Promise<InvitationView | null>;
  /**
   * Ajoute, met à jour ou retire l'événement. `answer` : ma réponse, null si je n'en donne pas (message
   * transféré, annulation). Rejouable. `calendarId` : agenda d'un nouvel événement.
   */
  applyInvitation(
    ctx: MailContext,
    body: Uint8Array,
    opts: { answer: InvitationAnswer | null; calendarId?: string | undefined },
  ): Promise<{ eventId: string | null }>;
}

export function createInvitations(deps: {
  gateway: CalendarGateway;
  mail: Pick<MailApi, 'uploadBlob' | 'listIdentities'>;
  listOccurrences: (
    ctx: MailContext,
    query: { from: string; to: string; timeZone: string },
  ) => Promise<{ items: Occurrence[] }>;
  remove: (ctx: MailContext, id: string) => Promise<void>;
}): CalendarInvitations {
  const { gateway, mail } = deps;

  async function parse(ctx: MailContext, body: Uint8Array): Promise<Invitation | null> {
    if (body.byteLength === 0 || body.byteLength > INVITATION_MAX_BYTES) return null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    });
    const { blobId } = await mail.uploadBlob(
      ctx,
      'calendars',
      stream,
      'text/calendar',
      INVITATION_MAX_BYTES,
    );
    const parsed = await gateway
      .parse(ctx, blobId, { maxResponseBytes: PARSE_MAX_RESPONSE_BYTES })
      .catch((error: unknown) => {
        if (error instanceof StalwartResponseTooLargeError) return null;
        throw error;
      });
    return parsed === null ? null : toInvitation(parsed);
  }

  async function storedAs(ctx: MailContext, uid: string): Promise<JsEvent | undefined> {
    const id = await gateway.findByUid(ctx, uid);
    return id === undefined ? undefined : (await gateway.events(ctx, [id]))[0];
  }

  const mineOf = async (ctx: MailContext) => (await mail.listIdentities(ctx)).map((i) => i.email);

  async function conflictWith(
    ctx: MailContext,
    { start, end, allDay }: Occurrence,
    timeZone: string,
    own: string | undefined,
  ): Promise<InvitationView['conflict']> {
    const days = (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 86_400_000;
    // Une journée entière n'occupe pas une heure ; au-delà d'un mois, tout serait « déjà pris ».
    if (allDay || !(days > 0 && days <= 31)) return null;
    const { items } = await deps.listOccurrences(ctx, { from: start, to: end, timeZone });
    const other = items.find(
      (o) => !o.allDay && o.eventId !== own && o.start < end && o.end > start,
    );
    return other === undefined ? null : { title: other.title, start: other.start };
  }

  return {
    async readInvitation(ctx, body, timeZone) {
      const invitation = await parse(ctx, body);
      if (invitation === null) return null;
      const { method, event, single } = invitation;
      const mine = await mineOf(ctx);
      const guest = method === 'reply' ? guestOf(event) : null;
      if (method === 'reply' && guest === null) return null;
      const seen = event.start === undefined ? null : toOccurrence(event, timeZone);
      const stored =
        method === 'reply' || single ? undefined : await storedAs(ctx, event.uid ?? '');
      const own = toEventView(event);
      return {
        method,
        title: titleOf(event),
        start: seen?.start ?? null,
        end: seen?.end ?? null,
        allDay: seen?.allDay ?? false,
        location: locationOf(event),
        recurring: !single && own.recurring,
        recurrence: single ? null : own.recurrence,
        single,
        mine: isMine(invitation, mine),
        organizer: invitation.organizer,
        invitedAs: method === 'request' ? invitedAs(event, mine) : null,
        guest,
        existing:
          stored === undefined
            ? null
            : {
                eventId: stored.id,
                calendarId: toEventView(stored).calendarId,
                answer: answerOf(stored, mine),
                state: stateOf(invitation, stored),
              },
        conflict:
          seen === null || method === 'reply' || method === 'cancel'
            ? null
            : await conflictWith(ctx, seen, timeZone, stored?.id),
      };
    },

    async applyInvitation(ctx, body, { answer, calendarId }) {
      const invitation = await parse(ctx, body);
      if (invitation === null) throw new InvitationNotApplicableError();
      const { method, event, single } = invitation;
      const mine = await mineOf(ctx);
      if (method === 'reply' || single || isMine(invitation, mine)) {
        throw new InvitationNotApplicableError();
      }
      const stored = await storedAs(ctx, event.uid ?? '');
      const state = stored === undefined ? null : stateOf(invitation, stored);
      if (state === 'other' || state === 'outdated') throw new InvitationNotApplicableError();

      if (method === 'cancel' || answer === 'declined') {
        if (stored !== undefined) {
          await deps.remove(ctx, stored.id).catch((error: unknown) => {
            if (!(error instanceof NotFoundError)) throw error;
          });
        }
        return { eventId: null };
      }

      let wanted: Record<string, unknown> = eventOf(invitation, invitedAs(event, mine), answer);
      if (state === 'edited' && stored !== undefined) {
        // Répondre ne défait pas ce que la personne a changé.
        const participants = answer === null ? null : answeredPeople(stored, mine, answer);
        if (participants === null) throw new InvitationNotApplicableError();
        wanted = { participants };
      }
      if (stored !== undefined) {
        const result = await gateway.set(ctx, { update: { [stored.id]: wanted } });
        const refused = (result.notUpdated as Record<string, { type: string }> | null)?.[stored.id];
        if (refused?.type === 'notFound') throw new InvitationNotApplicableError();
        if (refused !== undefined) throw refusedWrite(refused.type, 'mise à jour refusée');
        return { eventId: stored.id };
      }

      const calendars = await gateway.calendars(ctx);
      const target =
        calendarId === undefined
          ? (calendars.find((c) => c.isDefault === true) ?? calendars[0])
          : calendars.find((c) => c.id === calendarId);
      if (target === undefined) throw new NotFoundError();
      const present = Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== null));
      const result = await gateway.set(ctx, {
        create: {
          e: { '@type': 'Event', uid: event.uid, ...present, calendarIds: { [target.id]: true } },
        },
      });
      const created = (result.created as Record<string, { id: string }> | null)?.e;
      if (created !== undefined) return { eventId: created.id };
      // Ajouté entre-temps (autre onglet) : la carte se relit et dit ce qu'il en est.
      if ((await gateway.findByUid(ctx, event.uid ?? '')) !== undefined) {
        throw new InvitationNotApplicableError();
      }
      throw refusedWrite(
        (result.notCreated as Record<string, { type: string }> | null | undefined)?.e?.type,
        'invitation refusée',
      );
    },
  };
}
