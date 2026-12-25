// Carte d'une invitation reçue (D-110) : l'agenda la lit et la tient, le mail répond ; cet écran enchaîne les
// deux, et sait renvoyer la réponse seule. Rien ne part et rien n'entre dans l'agenda sans un clic.
import { Alert, Button, Icon, Spinner, useAnnounce } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  type InvitationAnswer,
  type InvitationView,
  type MailMessage,
} from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { fullDate, spanOf, timeOfDay, viewerTimeZone, whenLabel } from '../calendar/dates.ts';
import { useCalendars, useRefreshCalendar } from '../calendar/queries.ts';
import { Temporal } from '../calendar/temporal.ts';
import { useInvitation, useRefreshInvitations } from './queries.ts';

const ANSWERS = [
  ['accepted', 'accept'],
  ['tentative', 'maybe'],
  ['declined', 'decline'],
] as const satisfies readonly (readonly [InvitationAnswer, string])[];

type Read = NonNullable<ReturnType<typeof useInvitation>['data']>;

/** Le mail et l'agenda ne lisent pas le même organisateur : l'un des deux serait trompé. */
const ambiguous = ({ view, organizer }: Read) =>
  view.method !== 'reply' && (organizer?.email.toLowerCase() ?? null) !== view.organizer;

/** Texte de l'expéditeur dans une phrase : son sens d'écriture ne déborde pas. */
const isolated = (text: string) => `\u2068${text}\u2069`;

/** Ce que l'on peut faire de l'invitation : répondre, ajouter seulement, retirer, ou rien. */
function choicesOf(read: Read): 'answer' | 'add' | 'remove' | 'none' {
  const { view, answerAs } = read;
  const { method, mine, single, existing } = view;
  const blocked = existing?.state === 'other' || existing?.state === 'outdated';
  if (method === 'reply' || mine || single || blocked || ambiguous(read)) return 'none';
  if (method === 'cancel') return existing === null ? 'none' : 'remove';
  if (method === 'request' && answerAs !== null) return 'answer';
  return existing === null || existing.state === 'newer' ? 'add' : 'none';
}

function useRepeatLabel() {
  const { t, i18n } = useTranslation();
  return ({ recurring, recurrence }: InvitationView) => {
    if (!recurring) return null;
    if (recurrence === null) return t('mail.invitation.recurring');
    const rule = t(`calendar.repeat.${recurrence.frequency}`);
    if (recurrence.until === null) return rule;
    const date = fullDate(i18n.language).format(Temporal.PlainDate.from(recurrence.until));
    return t('mail.invitation.until', { rule, date });
  };
}

/** Où en est l'invitation, en une phrase ou deux. */
function useStatus() {
  const { t } = useTranslation();
  return (read: Read): string[] => {
    const { view, answer } = read;
    const { method, existing, guest } = view;
    if (guest !== null) {
      const name = isolated(guest.name === null ? guest.email : `${guest.name} (${guest.email})`);
      return [t(`mail.invitation.guest.${guest.answer ?? 'none'}`, { name })];
    }
    if (ambiguous(read)) return [t('mail.invitation.ambiguous')];
    if (view.mine) return [t('mail.invitation.mine')];
    if (view.single) return [t('mail.invitation.single')];
    if (existing?.state === 'other') return [t('mail.invitation.other')];
    if (existing?.state === 'outdated') return [t('mail.invitation.outdated')];
    if (method === 'cancel') {
      return [
        t(existing === null ? 'mail.invitation.cancelledAbsent' : 'mail.invitation.cancelled'),
      ];
    }
    if (existing?.state === 'newer') return [t('mail.invitation.updated')];
    const said = answer === null ? [] : [t(`mail.invitation.answered.${answer}`)];
    if (existing === null) return said;
    if (existing.state === 'edited') return [...said, t('mail.invitation.edited')];
    const silent = answer === null && choicesOf(read) === 'answer';
    return [...said, t(silent ? 'mail.invitation.heldUnanswered' : 'mail.invitation.held')];
  };
}

function Card({
  message,
  read,
  onChanged,
}: {
  message: MailMessage;
  read: Read;
  /** Relit les invitations affichées : un échange peut en montrer plusieurs du même événement. */
  onChanged: () => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refreshCalendar = useRefreshCalendar();
  const calendars = useCalendars();
  const repeatLabel = useRepeatLabel();
  const statusOf = useStatus();
  const ids = { title: useId(), calendar: useId() };
  const heading = useRef<HTMLHeadingElement>(null);
  const [calendarId, setCalendarId] = useState<string>();
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** Réponse à renvoyer : l'agenda l'a déjà prise en compte. */
  const [unsent, setUnsent] = useState<InvitationAnswer | null>(null);

  const { view, file, organizer, answerAs } = read;
  const title = view.title === '' ? t('mail.invitation.untitled') : view.title;
  const choices = choicesOf(read);
  const sender = message.from[0]?.email;
  /** De qui ce message devrait venir. */
  const author = view.guest?.email ?? organizer?.email;
  const several = (calendars.data ?? []).length > 1;
  const chosen =
    calendarId ?? calendars.data?.find((c) => c.isDefault)?.id ?? calendars.data?.[0]?.id ?? '';
  const asksCalendar =
    view.existing === null && several && (choices === 'answer' || choices === 'add');
  // Sans réponse du serveur, le message a pu partir. 507, boîte pleine : refusé avant tout envoi.
  const unsure =
    !(error instanceof ApiError) ||
    error.status === 0 ||
    (error.status >= 500 && error.status !== 507);
  const repeat = repeatLabel(view);
  const status = statusOf(read);

  // Le bouton choisi a pu disparaître : le focus reste dans la carte.
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current && document.activeElement === document.body) heading.current?.focus();
  }, [choices, unsent, busy]);

  /** Une action à la fois : un double clic n'envoie pas deux réponses. */
  const act = async (task: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    acted.current = true;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(cause);
    } finally {
      await onChanged();
      working.current = false;
      setBusy(false);
    }
  };
  const send = async (answer: InvitationAnswer) => {
    setUnsent(answer);
    await api.answerInvitation(message.id, answer);
    setUnsent(null);
    announce(t(`mail.invitation.answered.${answer}`));
  };
  const apply = async (answer?: InvitationAnswer) => {
    setUnsent(null);
    await api.applyInvitation(file, {
      ...(answer === undefined ? {} : { answer }),
      ...(asksCalendar && answer !== 'declined' ? { calendarId: chosen } : {}),
    });
    await refreshCalendar();
    if (answer !== undefined) return;
    announce(t(choices === 'remove' ? 'mail.invitation.removed' : 'mail.invitation.added'));
  };

  return (
    <section
      aria-labelledby={ids.title}
      aria-busy={busy}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-surface p-4"
    >
      <div className="flex min-w-0 items-start gap-3">
        <Icon name="calendar" className="mt-1 shrink-0 text-accent" />
        <div className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <h2
            id={ids.title}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold outline-none"
          >
            <bdi>{title}</bdi>
          </h2>
          {view.start !== null && view.end !== null && (
            <p className="first-letter:uppercase">
              {whenLabel({ start: view.start, end: view.end, allDay: view.allDay }, i18n.language)}
            </p>
          )}
          {repeat !== null && <p>{repeat}</p>}
          {view.location !== null && (
            <p>
              <bdi>{view.location}</bdi>
            </p>
          )}
          {organizer !== null && !view.mine && (
            <p className="text-muted">
              {t('mail.invitation.organizer')}{' '}
              {organizer.name !== null && <bdi className="text-text">{organizer.name}</bdi>}{' '}
              <bdi>{`<${organizer.email}>`}</bdi>
            </p>
          )}
          {author !== undefined &&
            sender !== undefined &&
            sender.toLowerCase() !== author.toLowerCase() && (
              <p className="font-medium">
                {t(view.guest === null ? 'mail.invitation.sender' : 'mail.invitation.guestSender', {
                  address: sender,
                })}
              </p>
            )}
        </div>
      </div>

      {view.conflict !== null && choices !== 'none' && (
        <p className="flex min-w-0 items-start gap-2 font-medium [overflow-wrap:anywhere]">
          <Icon name="clock" size={18} className="mt-0.5 shrink-0" />
          <span>
            {t('mail.invitation.conflict', {
              title: isolated(view.conflict.title),
              time: timeOfDay(i18n.language).format(
                spanOf({ start: view.conflict.start, end: view.conflict.start }).start,
              ),
            })}
          </span>
        </p>
      )}

      {status.length > 0 && (
        <p>
          {status.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </p>
      )}

      {error !== null && (
        <Alert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 basis-60">
              {unsent !== null &&
                `${t(unsure ? 'mail.invitation.maybeSent' : 'mail.invitation.notSent')} `}
              {problemMessage(t, error)}
            </p>
            {unsent !== null && (
              <Button variant="secondary" onClick={() => void act(() => send(unsent))}>
                {t('mail.invitation.sendAgain')}
              </Button>
            )}
          </div>
        </Alert>
      )}

      {asksCalendar && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={ids.calendar} className="font-medium">
            {t('mail.invitation.calendar')}
          </label>
          <select
            id={ids.calendar}
            value={chosen}
            className="max-w-full rounded-md border border-border bg-bg px-3 py-2 text-text"
            onChange={(e) => {
              setCalendarId(e.target.value);
            }}
          >
            {calendars.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {choices === 'answer' && (
        <div
          role="group"
          aria-label={t('mail.invitation.answers')}
          className="flex flex-wrap gap-2 max-sm:gap-3"
        >
          {ANSWERS.map(([answer, label]) => (
            <Button
              key={answer}
              variant={read.answer === answer ? 'primary' : 'secondary'}
              aria-pressed={read.answer === answer}
              aria-disabled={busy ? true : undefined}
              className="max-sm:flex-1"
              onClick={() =>
                void act(async () => {
                  await apply(answer);
                  await send(answer);
                })
              }
            >
              {t(`mail.invitation.${label}`)}
            </Button>
          ))}
        </div>
      )}
      {(choices === 'add' || choices === 'remove') && (
        <Button
          className="self-start"
          aria-disabled={busy ? true : undefined}
          onClick={() => void act(() => apply())}
        >
          {t(
            choices === 'remove'
              ? 'mail.invitation.remove'
              : view.existing === null
                ? 'mail.invitation.add'
                : 'mail.invitation.update',
          )}
        </Button>
      )}

      {choices === 'answer' && (
        <p className="text-sm text-muted">
          {t(read.answer === null ? 'mail.invitation.willSend' : 'mail.invitation.willSendAgain', {
            organizer: organizer?.email,
            address: answerAs,
          })}
        </p>
      )}
      {choices === 'add' && view.method === 'request' && (
        <p className="text-sm text-muted">
          {t(
            view.invitedAs === null ? 'mail.invitation.notInvited' : 'mail.invitation.noOrganizer',
          )}
        </p>
      )}
    </section>
  );
}

/** Invitation d'un message ouvert ; rien si son fichier n'en est pas une. */
export function InvitationCard({ message }: { message: MailMessage }) {
  const { t } = useTranslation();
  const query = useInvitation(message.id, viewerTimeZone());
  const refresh = useRefreshInvitations();
  if (query.isPending) return <Spinner label={t('mail.invitation.reading')} />;
  if (query.data === undefined) {
    return (
      <Alert tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 basis-60">
            {t('mail.invitation.unreadable')} {problemMessage(t, query.error)}
          </p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('mail.invitation.retry')}
          </Button>
        </div>
      </Alert>
    );
  }
  if (query.data === null) return null;
  return <Card message={message} read={query.data} onChanged={refresh} />;
}
