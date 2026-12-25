import { Icon } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useServices } from '../lib/services.ts';

/** Applis de l'instance ; « Mail » n'existe que sur une instance qui a un webmail (`webmail`). */
const APPS = [
  { id: 'mail', to: '/mail', icon: 'mail' },
  { id: 'files', to: '/drive', icon: 'files' },
  { id: 'calendar', to: '/calendar', icon: 'calendar' },
  { id: 'contacts', to: '/contacts', icon: 'people' },
] as const;

/**
 * Applis, toujours visibles : à gauche, ou en bas sur téléphone. Sur un écran étroit et bas (zoom à 400 %,
 * clavier ouvert), la barre reste dans la page au lieu de couvrir le contenu.
 */
export function AppRail() {
  const { t } = useTranslation();
  const { config } = useServices();
  return (
    <nav
      aria-label={t('launcher.label')}
      className="z-30 border-border bg-surface max-sm:not-low:fixed max-sm:not-low:inset-x-0 max-sm:not-low:bottom-0 max-sm:not-low:border-t sm:not-low:sticky sm:not-low:top-14 sm:not-low:h-[calc(100dvh-3.5rem)] sm:w-20 sm:shrink-0 sm:overflow-y-auto"
    >
      <ul className="flex gap-1 px-2 py-1 max-sm:gap-[4px] max-sm:px-[8px] sm:flex-col">
        {APPS.filter(({ id }) => id !== 'mail' || config.webmail).map(({ id, to, icon }) => (
          <li key={id} className="min-w-0 flex-1 sm:flex-none">
            <Link
              to={to}
              // Courante aussi sur ses sous-pages (Corbeille, un message).
              activeOptions={{ exact: false, includeSearch: false }}
              className="flex h-14 flex-col items-center justify-center gap-0.5 rounded-md text-sm text-muted hover:bg-bg aria-[current]:bg-tint aria-[current]:font-semibold aria-[current]:text-accent"
            >
              <Icon name={icon} size={22} />
              {/* Quatre noms côte à côte : en très grand texte, ils cessent de grandir avant d’être coupés, et les marges aussi. */}
              <span className="max-w-full truncate max-sm:text-[min(var(--text-sm),4.5vw)]">
                {t(`launcher.${id}`)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
