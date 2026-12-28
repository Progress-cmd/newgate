// Le Markdown mis en forme à côté du texte (D-129), dans la page de l'origine de contenu : ce qu'il contient n'entre
// jamais dans l'appli.
import { Button, Spinner } from '@newgate/ui';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { PreviewFeed } from './preview-feed.ts';
import { messageOf, VIEWER_SANDBOX } from './viewer-frame.ts';

export function MarkdownPreview({
  origin,
  name,
  feed,
  active,
}: {
  origin: string;
  name: string;
  feed: PreviewFeed;
  /** Faux : caché derrière l'autre onglet. */
  active: boolean;
}) {
  const { t, i18n } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  /** Remis par le cadre à l'appli seule : le texte ne passe que par là, jamais par un message ouvert à d'autres. */
  const channel = useRef<MessagePort>(null);
  const [attempt, setAttempt] = useState(1);
  const state = useSyncExternalStore(feed.subscribe, feed.getState);
  // La page ne sait pas changer de langue en route.
  const [lang] = useState(i18n.language.startsWith('fr') ? 'fr' : 'en');

  const onMessage = useEffectEvent((event: MessageEvent) => {
    const message = messageOf(event, frame.current);
    if (message === null) return;
    if (message.type === 'live') {
      const port = event.ports[0];
      if (port === undefined) return;
      channel.current = port;
    }
    feed.heard(message.type);
  });
  useEffect(() => {
    window.addEventListener('message', onMessage);
    feed.attach((text) => {
      channel.current?.postMessage(text);
    });
    return () => {
      window.removeEventListener('message', onMessage);
      feed.detach();
    };
  }, [feed]);
  useEffect(() => {
    feed.setActive(active);
  }, [feed, active]);

  useEffect(() => {
    // Le bouton qui l'a rouvert vient de disparaître.
    if (attempt > 1) frame.current?.focus();
  }, [attempt]);

  return (
    <div className="relative flex h-full flex-col">
      {state === 'lost' && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface px-2 py-1 text-sm"
        >
          <p className="min-w-0 flex-[1_1_16rem]">{t('drive.text.preview.lost')}</p>
          <Button
            variant="secondary"
            className="px-2 py-1 text-sm"
            onClick={() => {
              feed.restart();
              setAttempt(attempt + 1);
            }}
          >
            {t('drive.text.preview.retry')}
          </Button>
        </div>
      )}
      <iframe
        key={attempt}
        ref={frame}
        src={`${origin}/v/text.html#live=1&lang=${lang}`}
        sandbox={VIEWER_SANDBOX}
        title={t('drive.text.preview.title', { name })}
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 border-0"
      />
      {state === 'waiting' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner label={t('drive.text.preview.opening')} />
        </div>
      )}
    </div>
  );
}
