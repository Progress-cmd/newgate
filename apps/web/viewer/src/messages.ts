// Messages de la page vers l'appli (D-94), à sa seule origine. Pour suivre un texte en cours
// d'écriture (D-129), `live` porte un canal où l'appli l'envoie, et `shown` dit que le texte reçu est affiché.
export type MessageType = 'live' | 'shown' | 'ready' | 'prev' | 'next' | 'close' | 'error' | 'page';
export type ErrorCode = 'password' | 'load' | 'expired';
/** Précision : la cause d'une erreur, ou le numéro de la page lue. */
export type Send = (type: MessageType, detail?: ErrorCode | number) => void;

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

/** Écrite dans la page au démarrage de l'image ; nulle, la page se tait. */
function appOriginOf(win: Window): string | null {
  const meta = win.document.querySelector<HTMLMetaElement>('meta[name="newgate-app-origin"]');
  const origin = meta?.content ?? '';
  return ORIGIN.test(origin) ? origin : null;
}

/**
 * Remet à l'appli, et à elle seule, le bout d'un canal par où elle envoie les textes à mettre en forme. La page n'écoute
 * rien d'autre : qui n'a pas ce bout ne peut pas lui parler.
 */
export function openTextChannel(
  win: Window,
  onText: (text: string) => void,
  signal: AbortSignal,
): void {
  const appOrigin = appOriginOf(win);
  if (appOrigin === null) return;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data === 'string') onText(data);
  };
  signal.addEventListener('abort', () => {
    port1.close();
  });
  const message = { source: 'newgate-viewer', type: 'live' satisfies MessageType };
  win.parent.postMessage(message, appOrigin, [port2]);
}

export function createMessenger(win: Window): Send {
  const appOrigin = appOriginOf(win);
  return (type, detail) => {
    if (appOrigin === null) return;
    const more =
      detail === undefined ? {} : typeof detail === 'number' ? { page: detail } : { code: detail };
    const message = { source: 'newgate-viewer', type, ...more };
    win.parent.postMessage(message, appOrigin);
  };
}
