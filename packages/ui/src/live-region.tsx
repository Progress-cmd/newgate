import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

const AnnounceContext = createContext<(message: string) => void>(() => undefined);

/**
 * Région live polie et sa fonction d'annonce. Pour un dialogue modal, qui rend inerte la région de
 * l'application : placer `region` dans le dialogue, où elle doit être montée vide.
 */
export function useLiveRegion(): { region: ReactNode; announce: (message: string) => void } {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const announce = useCallback((next: string) => {
    // Vider puis remplir : un même message répété est annoncé de nouveau.
    setMessage('');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setMessage(next);
    }, 50);
  }, []);
  const region = (
    <div aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
  return { region, announce };
}

/**
 * Région live unique (polie), montée vide au chargement et partagée : les pages annoncent par
 * `useAnnounce()` les changements d'état, jamais une progression continue. Les erreurs bloquantes
 * passent par `<Alert tone="error">`.
 */
export function LiveRegionProvider({ children }: { children: ReactNode }) {
  const { region, announce } = useLiveRegion();
  return (
    <AnnounceContext value={announce}>
      {children}
      {region}
    </AnnounceContext>
  );
}

export function useAnnounce(): (message: string) => void {
  return useContext(AnnounceContext);
}
