// Un échec arrivé après que sa page a été quittée (D-102 : l'action ne part qu'à ce moment-là) se dit sur la suivante.
import { Alert, Icon, VisuallyHidden } from '@newgate/ui';
import { createContext, type ReactNode, use, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAIN_ID } from './page-layout.tsx';

const LeftFailureContext = createContext<(text: string) => void>(() => undefined);

/** Dit un échec dont la page n'est plus là. */
export const useLeftFailure = () => use(LeftFailureContext);

/** Autour de toutes les pages : le message reste d'une page à l'autre, jusqu'à ce qu'on le ferme. */
export function LeftFailureProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [texts, setTexts] = useState<readonly string[]>([]);
  const say = useMemo(
    () => (text: string) => {
      setTexts((before) => (before.includes(text) ? before : [...before, text]));
    },
    [],
  );
  return (
    <LeftFailureContext value={say}>
      {texts.length > 0 && (
        <div className="sticky top-0 z-40 bg-bg p-2">
          <Alert tone="error">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {texts.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </div>
              <button
                type="button"
                className="grid size-9 shrink-0 place-items-center rounded-sm"
                onClick={() => {
                  setTexts([]);
                  // Le bouton disparaît : le focus va au contenu, comme par le lien d'évitement.
                  const main = document.getElementById(MAIN_ID);
                  main?.setAttribute('tabindex', '-1');
                  main?.focus();
                }}
              >
                <Icon name="close" size={18} />
                <VisuallyHidden>{t('common.undo.close')}</VisuallyHidden>
              </button>
            </div>
          </Alert>
        </div>
      )}
      {children}
    </LeftFailureContext>
  );
}
