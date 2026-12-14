// Ce que les onglets se disent d'un même document. Collabora garde en mémoire un texte que `core` a
// refusé : un onglet ouvert ensuite, ou le même rechargé, l'affiche et reçoit « non modifié ». Celui
// qui sait le dit donc aux autres. Un message reçu ne peut que lever un doute, jamais en retirer un.
// C'est un service en plus : un navigateur qui refuse ces moyens ne doit rien casser.
import { browserStorage } from '../../lib/storage.ts';

export interface EditorPeers {
  /** Le document vient de s'afficher : quelqu'un sait-il son texte non enregistré ? */
  opened: () => void;
  /** Le texte affiché est refusé. */
  refused: () => void;
  /** Retient pour cet onglet, même rechargé, qu'un texte n'est pas enregistré. Aucun jeton, aucun nom. */
  remember: (unsaved: boolean) => void;
  close: () => void;
}

function openChannel(name: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

export function joinPeers(
  fileId: string,
  on: { unsaved: () => void; isUnsaved: () => boolean },
): EditorPeers {
  const key = `newgate-office-${fileId}`;
  const channel = openChannel(key);
  const storage = browserStorage('sessionStorage');
  if (channel !== null) {
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === 'unsaved') on.unsaved();
      else if (event.data === 'opened' && on.isUnsaved()) channel.postMessage('unsaved');
    };
  }
  return {
    opened() {
      channel?.postMessage('opened');
      // Le stockage de repli rend « undefined », pas « null », pour une clé absente.
      if (storage.getItem(key) === '1') on.unsaved();
    },
    refused: () => channel?.postMessage('unsaved'),
    remember(unsaved) {
      try {
        if (unsaved) storage.setItem(key, '1');
        else storage.removeItem(key);
      } catch {
        // Stockage plein ou retiré en cours de route : seul l'onglet rechargé l'ignorera.
      }
    },
    close: () => channel?.close(),
  };
}
