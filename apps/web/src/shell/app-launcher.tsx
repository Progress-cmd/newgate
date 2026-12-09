import { Button } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Lanceur d'applications : bouton de divulgation et panneau de liens. */
export function AppLauncher() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="sm:relative">
      <Button
        variant="ghost"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        {t('launcher.button')}
      </Button>
      <div
        id={panelId}
        hidden={!open}
        // Sur petit écran, le panneau s'ancre sous l'en-tête, sur toute sa largeur (moins les marges),
        // au lieu de sortir de l'écran ; au-dessus, sous le bouton.
        className="absolute inset-x-4 top-full z-40 mt-1 rounded-md border border-border bg-bg p-4 shadow-lg sm:inset-x-auto sm:end-0 sm:top-auto sm:mt-2 sm:w-64"
      >
        <ul className="flex flex-col gap-1">
          <li>
            <Link
              to="/drive"
              className="block rounded-md px-3 py-2 text-accent hover:bg-surface"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('launcher.files')}
            </Link>
          </li>
          <li>
            <Link
              to="/calendar"
              className="block rounded-md px-3 py-2 text-accent hover:bg-surface"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('launcher.calendar')}
            </Link>
          </li>
          <li>
            <Link
              to="/contacts"
              className="block rounded-md px-3 py-2 text-accent hover:bg-surface"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('launcher.contacts')}
            </Link>
          </li>
        </ul>
      </div>
    </div>
  );
}
