// Un échec arrivé après que sa page a été quittée (D-102 : l'action ne part qu'à ce moment-là) se dit sur la suivante.
import { Alert, Icon, VisuallyHidden } from '@newgate/ui';
import { createContext, type ReactNode, use, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServices, useSession } from '../lib/services.ts';
import { MAIN_ID } from './page-layout.tsx';

export const LeftFailureContext = createContext<(text: string) => void>(() => undefined);

/** Dit un échec dont la page n'est plus là. */
export const useLeftFailure = () => use(LeftFailureContext);

/** Autour de toutes les pages : le message reste d'une page à l'autre, jusqu'à ce qu'on le ferme. */
export function LeftFailureProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [texts, setTexts] = useState<readonly string[]>([]);
  const { session } = useServices();
  // Ces textes nomment des fichiers ou des gens : ils partent avec la session.
  const open = useSession().status === 'authenticated';
  if (!open && texts.length > 0) setTexts([]);
  const say = useMemo(
    () => (text: string) => {
      if (session.getState().status !== 'authenticated') return;
      setTexts((before) => (before.includes(text) ? before : [...before, text]));
    },
    [session],
  );
  return (
    <LeftFailureContext value={say}>
      {texts.length > 0 && (
        <div className="fixed inset-x-2 top-16 z-40 mx-auto max-h-[50dvh] max-w-xl overflow-y-auto rounded-md bg-bg shadow-lg">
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
