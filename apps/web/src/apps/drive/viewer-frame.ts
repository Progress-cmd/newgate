// Le cadre des pages de l'origine de contenu (D-94) : ce qu'il a le droit de faire, et à quoi on reconnaît ce qu'il dit.

/** Origine opaque (D-94) : jamais `allow-same-origin`. */
export const VIEWER_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

export interface ViewerMessage {
  type?: unknown;
  code?: unknown;
  page?: unknown;
}

/** Nul : le message ne vient pas de ce cadre. */
export function messageOf(
  event: MessageEvent,
  frame: HTMLIFrameElement | null,
): ViewerMessage | null {
  // Origine opaque : « null » ne désigne personne, c'est la source qui identifie l'iframe.
  const source = frame?.contentWindow;
  if (event.origin !== 'null' || !source || event.source !== source) return null;
  const data = event.data as (ViewerMessage & { source?: unknown }) | null;
  return data?.source === 'newgate-viewer' ? data : null;
}
