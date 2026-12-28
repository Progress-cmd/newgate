// Messages de la page vers l'appli (D-94), à sa seule origine. Elle n'en reçoit que si l'appli l'a ouverte pour suivre un
// texte en cours d'écriture (D-129) : `live` dit qu'elle écoute, `shown` qu'elle a fini avec le texte reçu.
export type MessageType = 'live' | 'shown' | 'ready' | 'prev' | 'next' | 'close' | 'error' | 'page';
export type ErrorCode = 'password' | 'load' | 'expired';
/** Précision : la cause d'une erreur, ou le numéro de la page lue. */
export type Send = (type: MessageType, detail?: ErrorCode | number) => void;

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

/** Écrite dans la page au démarrage de l'image ; nulle, la page se tait et n'écoute personne. */
function appOriginOf(win: Window): string | null {
  const meta = win.document.querySelector<HTMLMetaElement>('meta[name="newgate-app-origin"]');
  const origin = meta?.content ?? '';
  return ORIGIN.test(origin) ? origin : null;
}

/** Les textes envoyés par la fenêtre de l'appli, et par elle seule. */
export function listenForTexts(
  win: Window,
  onText: (text: string) => void,
  signal: AbortSignal,
): void {
  const appOrigin = appOriginOf(win);
  if (appOrigin === null) return;
  win.addEventListener(
    'message',
    (event) => {
      if (event.origin !== appOrigin || event.source !== win.parent) return;
      const data = event.data as { source?: unknown; type?: unknown; text?: unknown } | null;
      if (data?.source !== 'newgate-app' || data.type !== 'text') return;
      if (typeof data.text === 'string') onText(data.text);
    },
    { signal },
  );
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
