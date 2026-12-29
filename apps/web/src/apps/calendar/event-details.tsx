import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent, Occurrence } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { PageActions } from '../../shell/page-actions.tsx';
import { idOf, whenLabel } from './dates.ts';
import { useAlertText, useRepeatText } from './labels.ts';
import { useEvent, useRefreshCalendar } from './queries.ts';

/** Détail d'une occurrence : texte seulement (titre, lieu, description), jamais de balisage. */
export function EventDetails({
  occurrence,
  calendarName,
  exclusive,
  returnFocusTo,
  onClose,
  onEdit,
  onCopy,
  onShow,
  onDeleted,
}: {
  occurrence: Occurrence;
  calendarName: string | undefined;
  /** Une écriture retire l'annulation de la précédente, qui écraserait celle-ci. */
  exclusive: PageActions['exclusive'];
  /** Après une suppression, la pastille n'existe plus : le focus va ailleurs. */
  returnFocusTo: () => HTMLElement | null;
  onClose: () => void;
  onEdit: (event: CalendarEvent) => void;
  onCopy: (event: CalendarEvent) => void;
  /** Ouvert depuis une recherche : va au jour de l'événement. */
  onShow?: (() => void) | undefined;
  /** `single` : une seule date d'une série. */
  onDeleted: (single: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const repeatText = useRepeatText();
  const alertText = useAlertText();
  const event = useEvent(idOf(occurrence));
  const series = useEvent(occurrence.eventId);
  /** Une date d'une série ; la recherche rend la série elle-même. */
  const single = idOf(occurrence) !== occurrence.eventId;
  /** Ce qui reste à confirmer, ou à dire pour cette date ou toute la série. */
  const [asking, setAsking] = useState<'edit' | 'delete' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  /** L'élément d'origine n'est plus à l'écran : supprimé, ou recherche quittée. */
  const gone = useRef(false);
  // Le bouton qui avait le focus disparaît à chaque bascule : le focus suit (WCAG 2.4.3).
  const confirmButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const asked = useRef<'edit' | 'delete' | null>(null);
  useEffect(() => {
    if (asked.current === null) return;
    const origin = asked.current === 'edit' ? editButton : deleteButton;
    (asking === null ? origin : confirmButton).current?.focus();
  }, [asking]);
  const ask = (what: 'edit' | 'delete') => {
    asked.current = what;
    setAsking(what);
  };

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await exclusive(() => api.deleteEvent(id));
      gone.current = true;
      await refresh();
      onDeleted(id !== occurrence.eventId);
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const data = event.data;
  const whole = series.data;
  const ready = data !== undefined && whole !== undefined;
  const failure = event.error ?? series.error;
  return (
    <Dialog
      open
      title={occurrence.title}
      onClose={onClose}
      returnFocusTo={() => (gone.current ? returnFocusTo() : null)}
    >
      <div className="flex flex-col gap-4">
        <dl className="flex flex-col gap-2">
          <div>
            <dt className="text-sm text-muted">
              {t(
                // La recherche rend une série à sa première date.
                onShow !== undefined && occurrence.recurring
                  ? 'calendar.details.first'
                  : 'calendar.details.when',
              )}
            </dt>
            <dd>{whenLabel(occurrence, i18n.language)}</dd>
          </div>
          {calendarName !== undefined && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.details.calendar')}</dt>
              <dd className="break-words">{calendarName}</dd>
            </div>
          )}
          {data?.location != null && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.details.where')}</dt>
              <dd className="break-words">{data.location}</dd>
            </div>
          )}
          {data !== undefined && data.alerts.length + data.otherAlerts > 0 && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.details.alerts')}</dt>
              {data.alerts.map((minutes) => (
                <dd key={minutes}>{alertText(minutes, data.allDay)}</dd>
              ))}
              {data.otherAlerts > 0 && (
                <dd className="text-sm text-muted">
                  {t('calendar.alert.others', { count: data.otherAlerts })}
                </dd>
              )}
            </div>
          )}
          {data?.description != null && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.details.description')}</dt>
              <dd className="max-h-64 overflow-y-auto break-words whitespace-pre-wrap">
                {data.description}
              </dd>
            </div>
          )}
        </dl>
        {onShow !== undefined && (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              gone.current = true;
              onShow();
            }}
          >
            {t('calendar.details.show')}
          </Button>
        )}
        {!ready && failure === null && <Spinner label={t('app.loading')} />}
        {failure !== null && <Alert tone="error">{problemMessage(t, failure)}</Alert>}
        {whole?.recurring === true && (
          <Alert tone="info">
            {whole.recurrence === null
              ? t('calendar.details.series')
              : `${repeatText(whole.recurrence)}.`}
          </Alert>
        )}
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {asking !== null && ready ? (
          <div className="flex flex-col gap-3">
            <p>
              {t(
                !single
                  ? whole.recurring
                    ? 'calendar.details.confirmDeleteSeries'
                    : 'calendar.details.confirmDelete'
                  : asking === 'edit'
                    ? 'calendar.details.whichEdit'
                    : 'calendar.details.whichDelete',
                { title: whole.title },
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setAsking(null);
                }}
              >
                {t('calendar.details.cancel')}
              </Button>
              {single && (
                <Button
                  variant={asking === 'edit' ? 'secondary' : 'danger'}
                  disabled={busy}
                  onClick={() => {
                    if (asking === 'edit') onEdit(whole);
                    else void remove(occurrence.eventId);
                  }}
                >
                  {t('calendar.details.wholeSeries')}
                </Button>
              )}
              <Button
                ref={confirmButton}
                variant={asking === 'edit' ? 'primary' : 'danger'}
                disabled={busy}
                onClick={() => {
                  if (asking === 'edit') onEdit(data);
                  else void remove(idOf(occurrence));
                }}
              >
                {t(single ? 'calendar.details.thisDate' : 'calendar.details.confirm')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            {ready && (
              <>
                <Button
                  ref={deleteButton}
                  variant="secondary"
                  onClick={() => {
                    ask('delete');
                  }}
                >
                  {t('calendar.details.delete')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    onCopy(data);
                  }}
                >
                  {t('calendar.details.duplicate')}
                </Button>
                <Button
                  ref={editButton}
                  variant="secondary"
                  onClick={() => {
                    if (single) ask('edit');
                    else onEdit(data);
                  }}
                >
                  {t('calendar.details.edit')}
                </Button>
              </>
            )}
            <Button onClick={onClose}>{t('calendar.details.close')}</Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
