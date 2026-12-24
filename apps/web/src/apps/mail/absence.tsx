// Réponse d'absence (D-109) : l'écrire, la relire, l'activer ; un bandeau tant qu'elle est active.
import { Alert, Button, Dialog, Icon, useAnnounce } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAbsence } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useAbsence, useAbsenceShown } from './queries.ts';
import { Loading } from './screen.tsx';

const FIELD = 'min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
/** Comme `core` : Stalwart compte en octets. */
const TEXT_BYTES = 2000;

const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Aujourd'hui, `AAAA-MM-JJ`, dans ce fuseau. */
const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date());

function useDayName(): (day: string) => string {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'full', timeZone: 'UTC' });
  return (day) => format.format(new Date(`${day}T00:00:00Z`));
}

/** Arrêter la réponse, et montrer aussitôt qu'elle l'est. */
function useStop() {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const show = useAbsenceShown();
  return async (absence: MailAbsence) => {
    await api.stopAbsence();
    show({ ...absence, state: 'off' });
    announce(t('mail.absence.stopped'));
  };
}

/** Une réponse active se voit à chaque ouverture de Mail : oubliée, elle ne reste pas cachée. */
export function AbsenceBanner() {
  const { t } = useTranslation();
  const absence = useAbsence().data;
  const dayName = useDayName();
  const stop = useStop();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (absence === undefined || absence.state === 'off') return null;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Icon name="clock" size={18} />
        <p className="min-w-0 flex-1 basis-56">
          {absence.state === 'planned' && absence.firstDay !== null
            ? t('mail.absence.bannerPlanned', { day: dayName(absence.firstDay) })
            : absence.lastDay === null
              ? t('mail.absence.bannerOpen')
              : t('mail.absence.bannerUntil', { day: dayName(absence.lastDay) })}
        </p>
        <Button
          variant="secondary"
          aria-label={t('mail.absence.stopNamed')}
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            setError(null);
            void stop(absence)
              .then(() => {
                // Le bandeau s'en va avec le bouton qui avait le focus.
                document.querySelector<HTMLElement>('main h1')?.focus();
              })
              .catch(setError)
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {t('mail.absence.stop')}
        </Button>
      </div>
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
    </div>
  );
}

export function AbsenceDialog({
  returnFocusTo,
  onClose,
}: {
  returnFocusTo: () => HTMLElement | null | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const absence = useAbsence();
  const [busy, setBusy] = useState(false);
  // Une copie d'avant l'ouverture écraserait ce qu'un autre appareil vient d'écrire ; une fois le
  // formulaire montré, aucune relecture ne doit toucher à la saisie.
  const [start, setStart] = useState<MailAbsence | null>(null);
  if (start === null && absence.isFetchedAfterMount && absence.isSuccess) setStart(absence.data);
  return (
    <Dialog
      open
      dismissible={!busy}
      title={t('mail.absence.title')}
      returnFocusTo={returnFocusTo}
      onClose={onClose}
    >
      {start === null ? (
        <>
          {absence.isError ? (
            <Alert tone="error">{problemMessage(t, absence.error)}</Alert>
          ) : (
            <Loading queries={[absence]} />
          )}
          <Button variant="secondary" className="self-end" onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
        </>
      ) : (
        <AbsenceForm current={start} busy={busy} onBusy={setBusy} onClose={onClose} />
      )}
    </Dialog>
  );
}

function AbsenceForm({
  current,
  busy,
  onBusy,
  onClose,
}: {
  current: MailAbsence;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const show = useAbsenceShown();
  const stop = useStop();
  const dayName = useDayName();
  const on = current.state !== 'off';
  // Une absence en place garde son fuseau : à l'étranger, ses jours ne bougent pas.
  const timeZone = (on ? current.timeZone : null) ?? viewerZone();
  const today = todayIn(timeZone);
  const [fields, setFields] = useState(() => ({
    // Les dates d'une absence finie ne servent plus ; son texte, si.
    firstDay: (on ? current.firstDay : null) ?? today,
    lastDay: (on ? current.lastDay : null) ?? '',
    subject: current.subject === '' ? t('mail.absence.defaultSubject') : current.subject,
    text: current.text,
  }));
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const first = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const preview = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const excess = new TextEncoder().encode(fields.text.trim()).length - TEXT_BYTES;
  const tooLong = excess > 0;
  const set = (change: Partial<typeof fields>) => {
    setFields((all) => ({ ...all, ...change }));
  };
  // À l'arrivée du formulaire, puis à chaque passage entre lui et l'aperçu.
  useEffect(() => {
    (reading ? preview : first).current?.focus();
  }, [reading]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    onBusy(true);
    setError(null);
    try {
      await action();
      onClose();
    } catch (caught) {
      setError(caught);
      setReading(false);
      onBusy(false);
    }
  };

  if (reading) {
    return (
      <div className="flex flex-col gap-4">
        <h3 ref={preview} tabIndex={-1} className="font-medium outline-none">
          {t('mail.absence.previewTitle')}
        </h3>
        <p>
          {fields.lastDay === ''
            ? t('mail.absence.from', { first: dayName(fields.firstDay) })
            : t('mail.absence.fromTo', {
                first: dayName(fields.firstDay),
                last: dayName(fields.lastDay),
              })}
        </p>
        <div className="flex flex-col gap-2 rounded-md border border-border bg-surface px-4 py-3">
          <p className="font-semibold [overflow-wrap:anywhere]">{fields.subject.trim()}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{fields.text.trim()}</p>
        </div>
        <p className="text-sm text-muted">{t('mail.absence.strangers')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setReading(false);
            }}
          >
            {t('mail.absence.back')}
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const saved = await api.setAbsence({
                  firstDay: fields.firstDay,
                  lastDay: fields.lastDay === '' ? null : fields.lastDay,
                  timeZone,
                  subject: fields.subject.trim(),
                  text: fields.text.trim(),
                });
                show(saved);
                announce(
                  saved.state === 'planned'
                    ? t('mail.absence.bannerPlanned', { day: dayName(fields.firstDay) })
                    : t(`mail.absence.${on ? 'saved' : 'activated'}`),
                );
              })
            }
          >
            {t(`mail.absence.${on ? 'save' : 'activate'}`)}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (tooLong || fields.text.trim() === '') text.current?.focus();
        else {
          setError(null);
          setReading(true);
        }
      }}
    >
      <p className="text-sm text-muted">{t('mail.absence.strangers')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-first`} className="font-medium">
            {t('mail.absence.firstDay')}
          </label>
          <input
            ref={first}
            id={`${id}-first`}
            type="date"
            required
            value={fields.firstDay}
            className={FIELD}
            onChange={(e) => {
              set({ firstDay: e.target.value });
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-last`} className="font-medium">
            {t('mail.absence.lastDay')}
          </label>
          <input
            id={`${id}-last`}
            type="date"
            min={fields.firstDay > today ? fields.firstDay : today}
            value={fields.lastDay}
            aria-describedby={`${id}-last-help`}
            className={FIELD}
            onChange={(e) => {
              set({ lastDay: e.target.value });
            }}
          />
          <p id={`${id}-last-help`} className="text-sm text-muted">
            {t('mail.absence.lastDayHelp')}
          </p>
        </div>
      </div>
      {timeZone !== viewerZone() && (
        <p className="text-sm text-muted">{t('mail.absence.zone', { zone: timeZone })}</p>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-subject`} className="font-medium">
          {t('mail.absence.subject')}
        </label>
        <input
          id={`${id}-subject`}
          required
          pattern=".*\S.*"
          maxLength={100}
          value={fields.subject}
          className={FIELD}
          onChange={(e) => {
            set({ subject: e.target.value });
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-text`} className="font-medium">
          {t('mail.absence.text')}
        </label>
        <textarea
          ref={text}
          id={`${id}-text`}
          required
          rows={6}
          value={fields.text}
          aria-invalid={tooLong ? true : undefined}
          aria-describedby={tooLong ? `${id}-long` : undefined}
          className={FIELD}
          onChange={(e) => {
            set({ text: e.target.value });
          }}
        />
        {tooLong && (
          <div id={`${id}-long`}>
            <Alert tone="error">{t('mail.absence.tooLong', { count: excess })}</Alert>
          </div>
        )}
      </div>
      {on && <p className="text-sm text-muted">{t('mail.absence.again')}</p>}
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        {on && (
          <Button
            variant="secondary"
            className="sm:mr-auto"
            disabled={busy}
            onClick={() => void run(() => stop(current))}
          >
            {t('mail.absence.stop')}
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('common.dialog.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('mail.absence.preview')}
        </Button>
      </div>
    </form>
  );
}
