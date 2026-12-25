// Messages de la page vers l'appli (D-94), à sa seule origine. La page n'en reçoit aucun.
export type MessageType = 'ready' | 'prev' | 'next' | 'close' | 'error' | 'page';
export type ErrorCode = 'password' | 'load' | 'expired';
/** Précision : la cause d'une erreur, ou le numéro de la page lue. */
export type Send = (type: MessageType, detail?: ErrorCode | number) => void;

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

/** L'origine de l'appli est écrite dans la page au démarrage de l'image ; sans elle, la page se tait. */
export function createMessenger(win: Window): Send {
  const meta = win.document.querySelector<HTMLMetaElement>('meta[name="newgate-app-origin"]');
  const appOrigin = meta?.content ?? '';
  return (type, detail) => {
    if (!ORIGIN.test(appOrigin)) return;
    const more =
      detail === undefined ? {} : typeof detail === 'number' ? { page: detail } : { code: detail };
    const message = { source: 'newgate-viewer', type, ...more };
    win.parent.postMessage(message, appOrigin);
  };
}
