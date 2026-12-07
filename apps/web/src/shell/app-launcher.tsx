import { Button } from '@newgate/ui';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Lanceur d'applications (vide en phase 0) : bouton de divulgation et panneau. */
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
        <p className="text-muted">{t('launcher.empty')}</p>
      </div>
    </div>
  );
}
