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

/** Un moyen refusé par le navigateur ne doit jamais arrêter celui qui s'en sert. */
function attempt<T>(step: () => T): T | undefined {
  try {
    return step();
  } catch {
    return undefined;
  }
}

export function joinPeers(
  fileId: string,
  on: { unsaved: () => void; isUnsaved: () => boolean },
): EditorPeers {
  const key = `newgate-office-${fileId}`;
  const channel = openChannel(key);
  const storage = browserStorage('sessionStorage');
  const post = (message: string) => attempt(() => channel?.postMessage(message));
  if (channel !== null) {
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === 'unsaved') on.unsaved();
      else if (event.data === 'opened' && on.isUnsaved()) post('unsaved');
    };
  }
  return {
    opened() {
      post('opened');
      // Le stockage de repli rend « undefined », pas « null », pour une clé absente.
      if (attempt(() => storage.getItem(key)) === '1') on.unsaved();
    },
    refused: () => {
      post('unsaved');
    },
    remember(unsaved) {
      // Stockage plein ou retiré en cours de route : seul l'onglet rechargé l'ignorera.
      attempt(() => {
        if (unsaved) storage.setItem(key, '1');
        else storage.removeItem(key);
      });
    },
    close: () => {
      channel?.close();
    },
  };
}
