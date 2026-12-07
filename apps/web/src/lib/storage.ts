// Stockage du navigateur avec repli en mémoire : quand les données de site sont bloquées, le simple
// accès à localStorage ou sessionStorage lève une SecurityError, et l'interface ne doit pas s'arrêter
// (l'accueil et le lien « Code source » restent affichés).
import { InMemoryWebStorage } from 'oidc-client-ts';

export function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage {
  try {
    const storage = globalThis[kind];
    const probe = 'newgate.probe';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    return new InMemoryWebStorage();
  }
}
