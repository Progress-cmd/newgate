// Messages de la page vers l'appli (D-94), à sa seule origine. La page n'en reçoit aucun.
export type MessageType = 'ready' | 'prev' | 'next' | 'close' | 'error';
export type ErrorCode = 'password' | 'load' | 'expired';
export type Send = (type: MessageType, code?: ErrorCode) => void;

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

/** L'origine de l'appli est écrite dans la page au démarrage de l'image ; sans elle, la page se tait. */
export function createMessenger(win: Window): Send {
  const meta = win.document.querySelector<HTMLMetaElement>('meta[name="newgate-app-origin"]');
  const appOrigin = meta?.content ?? '';
  return (type, code) => {
    if (!ORIGIN.test(appOrigin)) return;
    const message = { source: 'newgate-viewer', type, ...(code === undefined ? {} : { code }) };
    win.parent.postMessage(message, appOrigin);
  };
}
