import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarEvent, Occurrence } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { whenLabel } from './dates.ts';
import { useEvent, useRefreshCalendar } from './queries.ts';

/** Détail d'une occurrence : texte seulement (titre, lieu, description), jamais de balisage. */
export function EventDetails({
  occurrence,
  calendarName,
  returnFocusTo,
  onClose,
  onEdit,
  onDeleted,
}: {
  occurrence: Occurrence;
  calendarName: string | undefined;
  /** Après une suppression, la pastille n'existe plus : le focus va ailleurs. */
  returnFocusTo: () => HTMLElement | null;
  onClose: () => void;
  onEdit: (event: CalendarEvent) => void;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const event = useEvent(occurrence.eventId);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const deleted = useRef(false);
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
      await api.deleteEvent(occurrence.eventId);
      deleted.current = true;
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
      returnFocusTo={() => (deleted.current ? returnFocusTo() : null)}
    >
      <div className="flex flex-col gap-4">
        <dl className="flex flex-col gap-2">
          <div>
            <dt className="text-sm text-muted">{t('calendar.details.when')}</dt>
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
          {data?.description != null && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.details.description')}</dt>
              <dd className="max-h-64 overflow-y-auto break-words whitespace-pre-wrap">
                {data.description}
              </dd>
            </div>
          )}
        </dl>
        {event.isPending && <Spinner label={t('app.loading')} />}
        {event.isError && <Alert tone="error">{problemMessage(t, event.error)}</Alert>}
        {occurrence.recurring && <Alert tone="info">{t('calendar.details.series')}</Alert>}
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {confirming ? (
          <div className="flex flex-col gap-3">
            <p>{t('calendar.details.confirmDelete', { title: occurrence.title })}</p>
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
            {!occurrence.recurring && data !== undefined && (
              <>
                <Button
                  ref={deleteButton}
                  variant="secondary"
                  onClick={() => {
                    toggle(true);
                  }}
                >
                  {t('calendar.details.delete')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    onEdit(data);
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
