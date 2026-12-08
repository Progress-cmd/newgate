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
    <div className="relative">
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
        className="absolute right-0 z-40 mt-2 w-64 rounded-md border border-border bg-bg p-4 shadow-lg"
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
        </ul>
      </div>
    </div>
  );
}
