import { Icon } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../lib/format.ts';
import { isNearlyFull, useMailboxes, useMailSpace } from './queries.ts';

/** Au-delà, un message ordinaire peut déjà ne plus entrer : le serveur refuse avant le dernier octet. */
const FULL = 0.99;

/** Boîte presque pleine ou pleine (D-120) : ce que cela change, et où faire de la place. */
export function SpaceBanner() {
  const { t, i18n } = useTranslation();
  const space = useMailSpace().data;
  const trash = useMailboxes().data?.find(({ role }) => role === 'trash');
  if (space === undefined || !isNearlyFull(space)) return null;
  const full = space.usedBytes >= FULL * space.limitBytes;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-danger bg-surface px-4 py-2">
      <Icon name="info" size={18} />
      <p className="min-w-0 flex-1 basis-56">
        {full
          ? t('mail.space.full')
          : t('mail.space.nearly', {
              used: formatBytes(space.usedBytes, i18n.language),
              limit: formatBytes(space.limitBytes, i18n.language),
            })}
      </p>
      {trash !== undefined && (
        <Link
          to="/mail/$mailboxId"
          params={{ mailboxId: trash.id }}
          className="flex min-h-11 items-center font-medium text-accent underline"
        >
          {t('mail.space.trash')}
        </Link>
      )}
    </div>
  );
}
