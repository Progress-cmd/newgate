// Ce que partagent les applis pour agir (D-102) : une action à la fois, son message avec de quoi la défaire, et
// le bilan de ce qui n'a pas pu être fait.
import { Alert, Toast, useAnnounce } from '@newgate/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { beforeLeaving } from '../lib/before-leaving.ts';
import { problemMessage } from '../lib/problems.ts';
import { useListKeys } from '../lib/use-list-keys.ts';
import { useStable } from '../lib/use-stable.ts';
import { useLeftFailure } from './left-failure.tsx';

/** Noms cités dans un message d'échec. */
const NAMED = 3;

export type Failures = readonly { item: { name: string }; error: unknown }[];

/** Façon de dire un bilan. */
export interface Told {
  label: string;
  count: number;
  reason: string;
}

type Settle = (closing: boolean) => Promise<void>;

export interface PageActions {
  /**
   * Dit ce qui vient d'être fait, avec de quoi le défaire. `settle` part une fois, quand ce n'est plus possible :
   * bandeau fermé ou expiré, action suivante, page quittée. L'action suivante attend sa fin. `closing` : l'onglet se
   * ferme, rien de ce qui n'est pas parti tout de suite ne partira.
   */
  notify: (message: string, undo?: () => Promise<void>, settle?: Settle) => void;
  /** Une seule action à la fois : celle-ci attend la fin de la précédente, et retire son annulation. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** Une action est en cours. */
  busy: boolean;
  /** Affiche une erreur en haut de la page ; nul l'efface, avec le bilan. */
  report: (error: unknown) => void;
  /**
   * Dit les éléments d'un lot qui n'ont pas pu être traités ; rien s'il n'y en a pas. `as` : une autre phrase
   * (`label`, avec `count`, `names` et `reason`), leur nombre s'ils ne sont pas tous cités, et la raison.
   */
  reportFailures: (failed: Failures, as?: Told) => void;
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
  const [told, setTold] = useState<Told | undefined>();
  const [message, setMessage] = useState<Message | null>(null);
  const [lastUndo, setLastUndo] = useState<(() => Promise<void>) | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [running, setRunning] = useState(0);
  const busy = running > 0;
  const pending = useRef<Settle | undefined>(undefined);
  /** Rend la fin de tout ce qui est en cours. */
  const settle = useStable<[closing?: boolean], Promise<unknown>>((closing = false) => {
    const act = pending.current;
    pending.current = undefined;
    if (act === undefined) return queue.current;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const sent = act(closing).catch(() => undefined);
    // Un onglet fermé pendant l'envoi en laisserait une partie : le navigateur demande confirmation.
    if (!closing) globalThis.addEventListener('beforeunload', warn);
    const before = queue.current;
    queue.current = sent
      .then(() => {
        globalThis.removeEventListener('beforeunload', warn);
      })
      .then(() => before);
    return queue.current;
  });
  useEffect(() => {
    const close = () => {
      if (pending.current === undefined) return;
      void settle(true);
      // La page peut revenir telle quelle (bouton Précédent) : il n'y a plus rien à défaire.
      setLastUndo(null);
      setMessage(null);
    };
    globalThis.addEventListener('pagehide', close);
    const forget = beforeLeaving(() => settle());
    return () => {
      globalThis.removeEventListener('pagehide', close);
      forget();
      void settle();
    };
  }, [settle]);

  const [shownAt, setShownAt] = useState(place);
  if (shownAt !== place) {
    setShownAt(place);
    setError(null);
    setFailures([]);
  }

  // Page quittée : ce qui échoue ensuite se dit sur la suivante.
  const left = useRef(false);
  const sayElsewhere = useLeftFailure();
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const failureText = (failed: Failures, as: Told | undefined): string | null => {
    const [refused] = failed;
    if (refused === undefined) return null;
    const count = as?.count ?? failed.length;
    const names = failed
      .slice(0, NAMED)
      .map((f) => f.item.name)
      .join(', ');
    return t(as?.label ?? 'common.batch.failed', {
      count,
      names: count > NAMED ? t('common.batch.more', { names, count: count - NAMED }) : names,
      reason: as?.reason ?? problemMessage(t, refused.error),
    });
  };

  const report = useStable((caught: unknown) => {
    if (left.current) {
      if (caught !== null) sayElsewhere(problemMessage(t, caught));
      return;
    }
    setError(caught);
    if (caught === null) setFailures([]);
  });
  const notify = useStable((text: string, undo?: () => Promise<void>, onSettle?: Settle) => {
    void settle();
    pending.current = onSettle;
    announce(undo === undefined ? text : `${text} ${t('common.undo.hint')}`);
    setMessage((before) => ({ key: (before?.key ?? 0) + 1, text, undo }));
    setLastUndo(() => undo ?? null);
  });
  const exclusive = useStable(<T,>(task: () => Promise<T>): Promise<T> => {
    // Ce qu'on pourrait défaire n'est plus la dernière action.
    void settle();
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

  const reportFailures = useStable((failed: Failures, as?: Told) => {
    if (left.current) {
      const text = failureText(failed, as);
      if (text !== null) sayElsewhere(text);
      return;
    }
    setFailures(failed);
    setTold(as);
  });
  const failed = failureText(failures, told);
  return {
    notify,
    exclusive,
    busy,
    report,
    reportFailures,
    alerts: (
      <>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {failed !== null && <Alert tone="error">{failed}</Alert>}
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
            void settle();
          }}
        />
      </div>
    ),
  };
}
