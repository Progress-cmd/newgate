import { Icon, type IconName, QuotaMeter } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../lib/format.ts';
import type { Place } from './place.ts';
import { useDriveUsage } from './queries.ts';

const SECTION =
  'flex items-center gap-3 min-h-11 rounded-md px-3 py-2 hover:bg-surface aria-[current]:bg-tint aria-[current]:font-semibold aria-[current]:text-accent';

const SECTIONS = [
  { kind: 'root', to: '/drive', icon: 'files', label: 'drive.root' },
  { kind: 'shared', to: '/drive/shared', icon: 'people', label: 'drive.sharing.title' },
  { kind: 'recent', to: '/drive/recent', icon: 'clock', label: 'drive.recent' },
  { kind: 'favorites', to: '/drive/favorites', icon: 'star', label: 'drive.favorites' },
  { kind: 'trash', to: '/drive/trash', icon: 'trash', label: 'drive.trashLink' },
] as const satisfies readonly { kind: Place['kind']; to: string; icon: IconName; label: string }[];

/**
 * Barre latérale de Fichiers : ses vues et l'espace utilisé. Dans un dossier, la vue d'où il vient reste marquée :
 * « Mes fichiers », ou « Partagés avec moi » s'il est à quelqu'un d'autre.
 */
export function DriveSections({ current, foreign }: { current: Place['kind']; foreign: boolean }) {
  const { t, i18n } = useTranslation();
  const usage = useDriveUsage();
  return (
    <div className="flex flex-1 flex-col gap-6">
      <nav aria-label={t('drive.sections')}>
        <ul className="flex flex-col gap-1">
          {SECTIONS.map(({ kind, to, icon, label }) => (
            <li key={kind}>
              <Link
                to={to}
                activeOptions={{ exact: true }}
                aria-current={
                  current === kind
                    ? 'page'
                    : current === 'folder' && kind === (foreign ? 'shared' : 'root')
                      ? 'true'
                      : undefined
                }
                className={SECTION}
              >
                <Icon name={icon} />
                {t(label)}
              </Link>
            </li>
          ))}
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
