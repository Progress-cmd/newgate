// Ce que les onglets se disent d'un même document. Collabora garde en mémoire un texte que `core` a
// refusé : un onglet ouvert ensuite, ou le même rechargé, l'affiche et reçoit « non modifié ». Celui
// qui sait le dit donc aux autres. Un message reçu ne peut que lever un doute, jamais en retirer un.

export interface EditorPeers {
  /** Le document vient de s'afficher : quelqu'un sait-il son texte non enregistré ? */
  opened: () => void;
  /** Le texte affiché est refusé. */
  refused: () => void;
  /** Retient pour cet onglet, même rechargé, qu'un texte n'est pas enregistré. Aucun jeton, aucun nom. */
  remember: (unsaved: boolean) => void;
  close: () => void;
}

export function joinPeers(
  fileId: string,
  on: { unsaved: () => void; isUnsaved: () => boolean },
): EditorPeers {
  const key = `newgate-office-${fileId}`;
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(key);
  if (channel !== null) {
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === 'unsaved') on.unsaved();
      else if (event.data === 'opened' && on.isUnsaved()) channel.postMessage('unsaved');
    };
  }
  return {
    opened() {
      channel?.postMessage('opened');
      if (sessionStorage.getItem(key) !== null) on.unsaved();
    },
    refused: () => channel?.postMessage('unsaved'),
    remember(unsaved) {
      if (unsaved) sessionStorage.setItem(key, '1');
      else sessionStorage.removeItem(key);
    },
    close: () => channel?.close(),
  };
}
