// Ce que partagent les applis pour agir (D-102) : une action à la fois, son message avec de quoi la défaire, et
// le bilan de ce qui n'a pas pu être fait.
import { Alert, Toast, useAnnounce } from '@newgate/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { problemMessage } from '../lib/problems.ts';
import { useListKeys } from '../lib/use-list-keys.ts';
import { useStable } from '../lib/use-stable.ts';

/** Noms cités dans un message d'échec. */
const NAMED = 3;

export type Failures = readonly { item: { name: string }; error: unknown }[];

export interface PageActions {
  /**
   * Dit ce qui vient d'être fait, avec de quoi le défaire. `settle` part une fois, quand ce n'est plus possible :
   * bandeau fermé ou expiré, action suivante, page quittée.
   */
  notify: (message: string, undo?: () => Promise<void>, settle?: () => void) => void;
  /** Une seule action à la fois : celle-ci attend la fin de la précédente, et retire son annulation. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** Une action est en cours. */
  busy: boolean;
  /** Affiche une erreur en haut de la page ; nul l'efface, avec le bilan. */
  report: (error: unknown) => void;
  /** Dit les éléments d'un lot qui n'ont pas pu être traités ; rien s'il n'y en a pas. */
  reportFailures: (failed: Failures) => void;
}

interface Message {
  key: number;
  text: string;
  undo: (() => Promise<void>) | undefined;
}

/** `place` : où l'on est ; en changer efface les erreurs, qui ne sont plus celles qu'on voit. */
export function usePageActions(place: string): PageActions & {
  /** Erreurs, à mettre en haut de la page. */
  alerts: ReactNode;
  /** Dernier message, flottant. */
  toast: ReactNode;
} {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [error, setError] = useState<unknown>(null);
  const [failures, setFailures] = useState<Failures>([]);
  const [message, setMessage] = useState<Message | null>(null);
  const [lastUndo, setLastUndo] = useState<(() => Promise<void>) | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [running, setRunning] = useState(0);
  const busy = running > 0;
  const pending = useRef<(() => void) | undefined>(undefined);
  const settle = useStable(() => {
    const act = pending.current;
    pending.current = undefined;
    act?.();
  });
  useEffect(() => {
    globalThis.addEventListener('pagehide', settle);
    return () => {
      globalThis.removeEventListener('pagehide', settle);
      settle();
    };
  }, [settle]);

  const [shownAt, setShownAt] = useState(place);
  if (shownAt !== place) {
    setShownAt(place);
    setError(null);
    setFailures([]);
  }

  const report = useStable((caught: unknown) => {
    setError(caught);
    if (caught === null) setFailures([]);
  });
  const notify = useStable((text: string, undo?: () => Promise<void>, onSettle?: () => void) => {
    settle();
    pending.current = onSettle;
    announce(undo === undefined ? text : `${text} ${t('common.undo.hint')}`);
    setMessage((before) => ({ key: (before?.key ?? 0) + 1, text, undo }));
    setLastUndo(() => undo ?? null);
  });
  const exclusive = useStable(<T,>(task: () => Promise<T>): Promise<T> => {
    // Ce qu'on pourrait défaire n'est plus la dernière action.
    settle();
    setLastUndo(null);
    setMessage(null);
    setRunning((n) => n + 1);
    const result = queue.current.then(task);
    queue.current = result
      .catch(() => undefined)
      .then(() => {
        setRunning((n) => n - 1);
      });
    return result;
  });
  /** Retire le bandeau ; le focus qu'il avait va au titre. */
  const dropMessage = () => {
    const focused = document.activeElement?.closest('[data-toast]') != null;
    setLastUndo(null);
    setMessage(null);
    if (focused) document.querySelector<HTMLElement>('h1')?.focus();
  };
  const runUndo = () => {
    if (lastUndo === null || busy) return;
    pending.current = undefined;
    dropMessage();
    void exclusive(lastUndo).catch(setError);
  };
  useListKeys(lastUndo === null ? {} : { onUndo: runUndo });

  const [refused] = failures;
  const names = failures
    .slice(0, NAMED)
    .map((f) => f.item.name)
    .join(', ');
  return {
    notify,
    exclusive,
    busy,
    report,
    reportFailures: setFailures,
    alerts: (
      <>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {refused !== undefined && (
          <Alert tone="error">
            {t('common.batch.failed', {
              count: failures.length,
              names:
                failures.length > NAMED
                  ? t('common.batch.more', { names, count: failures.length - NAMED })
                  : names,
              reason: problemMessage(t, refused.error),
            })}
          </Alert>
        )}
      </>
    ),
    toast: message !== null && (
      <div className="fixed bottom-4 left-1/2 z-40 w-max -translate-x-1/2 max-lg:not-low:bottom-20 max-sm:not-low:bottom-36">
        <Toast
          key={message.key}
          message={message.text}
          {...(message.undo === undefined
            ? {}
            : { action: { label: t('common.undo.action'), onAction: runUndo } })}
          closeLabel={t('common.undo.close')}
          onClose={() => {
            dropMessage();
            settle();
          }}
        />
      </div>
    ),
  };
}
