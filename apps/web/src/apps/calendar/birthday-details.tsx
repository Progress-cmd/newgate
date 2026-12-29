import { Button, Dialog } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { Occurrence } from '../../lib/api.ts';
import { formatBirthday } from '../contacts/birthday.ts';
import { whenLabel } from './dates.ts';

/** Un anniversaire se lit ici et se change dans la fiche du contact. */
export function BirthdayDetails({
  occurrence,
  birthday,
  onClose,
}: {
  occurrence: Occurrence;
  /** Tel qu'il est dans la fiche. */
  birthday: string | undefined;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const known = birthday !== undefined && !birthday.startsWith('-');
  return (
    <Dialog open title={occurrence.title} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <dl className="flex flex-col gap-2">
          <div>
            <dt className="text-sm text-muted">{t('calendar.details.when')}</dt>
            <dd>{whenLabel(occurrence, i18n.language)}</dd>
          </div>
          {known && (
            <div>
              <dt className="text-sm text-muted">{t('calendar.birthdays.born')}</dt>
              <dd>{formatBirthday(birthday, i18n.language)}</dd>
            </div>
          )}
          <div>
            <dt className="text-sm text-muted">{t('calendar.details.calendar')}</dt>
            <dd>{t('calendar.birthdays.title')}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="secondary">
            <Link to="/contacts/$contactId" params={{ contactId: occurrence.eventId }}>
              {t('calendar.birthdays.open')}
            </Link>
          </Button>
          <Button onClick={onClose}>{t('calendar.details.close')}</Button>
        </div>
      </div>
    </Dialog>
  );
}
