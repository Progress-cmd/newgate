import { useEffect, useEffectEvent } from 'react';
import { isTyping } from '../../lib/is-typing.ts';
import { usePreference } from '../../lib/use-preference.ts';

/** Commandes d'une seule touche ; l'utilisateur peut toutes les couper (WCAG 2.1.4). */
export const MAIL_KEYS = {
  next: 'j',
  previous: 'k',
  archive: 'e',
  reply: 'r',
  replyAll: 'a',
  forward: 'f',
  follow: 's',
  unread: 'u',
  compose: 'c',
} as const;

export type MailCommand = keyof typeof MAIL_KEYS;

export function useMailKeys(run: Partial<Record<MailCommand, () => void>>): void {
  const [shortcuts] = usePreference('shortcuts');
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (shortcuts !== 'on' || event.repeat || isTyping(event)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const found = (Object.entries(MAIL_KEYS) as [MailCommand, string][]).find(
      ([, key]) => key === event.key,
    );
    const action = found === undefined ? undefined : run[found[0]];
    if (action === undefined) return;
    event.preventDefault();
    action();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      onKey(event);
    };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
    };
  }, []);
}

/** Attributs d'un bouton qui a sa touche : elle est montrée au survol et dite aux lecteurs d'écran. */
export function useKeyHint(): (
  command: MailCommand,
  label: string,
) => { title: string; 'aria-keyshortcuts'?: string } {
  const [shortcuts] = usePreference('shortcuts');
  return (command, label) =>
    shortcuts === 'on'
      ? { title: `${label} (${MAIL_KEYS[command]})`, 'aria-keyshortcuts': MAIL_KEYS[command] }
      : { title: label };
}
