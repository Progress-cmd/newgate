// État de la connexion du navigateur (événements online et offline), partagé par les applis.
import { useSyncExternalStore } from 'react';

const onLine = {
  subscribe: (listener: () => void) => {
    window.addEventListener('online', listener);
    window.addEventListener('offline', listener);
    return () => {
      window.removeEventListener('online', listener);
      window.removeEventListener('offline', listener);
    };
  },
  get: () => navigator.onLine,
};

export function useOnline(): boolean {
  return useSyncExternalStore(onLine.subscribe, onLine.get);
}
