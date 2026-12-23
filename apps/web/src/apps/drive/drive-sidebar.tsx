import { Icon, QuotaMeter } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../lib/format.ts';
import type { Sidebar } from '../../shell/app-frame.tsx';
import { useDriveUsage } from './queries.ts';

/** `folder` : dans « Mes fichiers », mais pas à sa racine. */
type Section = 'files' | 'folder' | 'trash';

const SECTION =
  'flex items-center gap-3 min-h-11 rounded-md px-3 py-2 hover:bg-surface aria-[current]:bg-tint aria-[current]:font-semibold aria-[current]:text-accent';

function DriveSections({ current }: { current: Section }) {
  const { t, i18n } = useTranslation();
  const usage = useDriveUsage();
  return (
    <div className="flex flex-1 flex-col gap-6">
      <nav aria-label={t('drive.sections')}>
        <ul className="flex flex-col gap-1">
          <li>
            <Link
              to="/drive"
              activeOptions={{ exact: true }}
              aria-current={
                current === 'files' ? 'page' : current === 'folder' ? 'true' : undefined
              }
              className={SECTION}
            >
              <Icon name="files" />
              {t('drive.root')}
            </Link>
          </li>
          <li>
            <Link
              to="/drive/trash"
              aria-current={current === 'trash' ? 'page' : undefined}
              className={SECTION}
            >
              <Icon name="trash" />
              {t('drive.trashLink')}
            </Link>
          </li>
        </ul>
      </nav>
      {usage.data !== undefined && (
        <QuotaMeter
          className="mt-auto px-3 pb-2"
          label={t('drive.quota.label')}
          used={usage.data.usedBytes}
          limit={usage.data.limitBytes}
          valueText={t('drive.quota.value', {
            used: formatBytes(usage.data.usedBytes, i18n.language),
            limit: formatBytes(usage.data.limitBytes, i18n.language),
          })}
          nearlyFullText={t('drive.quota.nearlyFull')}
        />
      )}
    </div>
  );
}

/** Barre latérale de Fichiers. */
export const driveSidebar = (current: Section): Sidebar => ({
  content: <DriveSections current={current} />,
});
