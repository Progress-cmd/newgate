import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent, Occurrence } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { PageActions } from '../../shell/page-actions.tsx';
import { whenLabel } from './dates.ts';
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
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const repeatText = useRepeatText();
  const alertText = useAlertText();
  const event = useEvent(occurrence.eventId);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  /** L'élément d'origine n'est plus à l'écran : supprimé, ou recherche quittée. */
  const gone = useRef(false);
  // Le bouton qui avait le focus disparaît à chaque bascule : le focus suit (WCAG 2.4.3).
  const confirmButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    (confirming ? confirmButton : deleteButton).current?.focus();
  }, [confirming]);
  const toggle = (value: boolean) => {
    toggled.current = true;
    setConfirming(value);
  };

  const remove = async () => {
    setBusy(true);
    try {
      await exclusive(() => api.deleteEvent(occurrence.eventId));
      gone.current = true;
      await refresh();
      onDeleted();
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const data = event.data;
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
        {event.isPending && <Spinner label={t('app.loading')} />}
        {event.isError && <Alert tone="error">{problemMessage(t, event.error)}</Alert>}
        {data?.recurring === true && (
          <Alert tone="info">
            {data.recurrence === null
              ? t('calendar.details.series')
              : `${repeatText(data.recurrence)}.`}
          </Alert>
        )}
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {confirming ? (
          <div className="flex flex-col gap-3">
            <p>
              {t(
                data?.recurring === true
                  ? 'calendar.details.confirmDeleteSeries'
                  : 'calendar.details.confirmDelete',
                { title: occurrence.title },
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  toggle(false);
                }}
              >
                {t('calendar.details.cancel')}
              </Button>
              <Button
                ref={confirmButton}
                variant="danger"
                disabled={busy}
                onClick={() => void remove()}
              >
                {t('calendar.details.confirm')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            {data !== undefined && (
              <>
                <Button
                  ref={deleteButton}
                  variant="secondary"
                  onClick={() => {
                    toggle(true);
                  }}
                >
                  {t(data.recurring ? 'calendar.details.deleteSeries' : 'calendar.details.delete')}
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
                  variant="secondary"
                  onClick={() => {
                    onEdit(data);
                  }}
                >
                  {t(data.recurring ? 'calendar.details.editSeries' : 'calendar.details.edit')}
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
