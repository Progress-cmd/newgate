import { useSyncExternalStore } from 'react';
import type { PreferenceName, PreferenceValue } from './preferences.ts';
import { useServices } from './services.ts';

/** Valeur d'une préférence et de quoi la changer. */
export function usePreference<N extends PreferenceName>(
  name: N,
): [PreferenceValue<N>, (value: PreferenceValue<N>) => void] {
  const { preferences } = useServices();
  const value = useSyncExternalStore(preferences.subscribe, () => preferences.get(name));
  return [
    value,
    (next) => {
      preferences.set(name, next);
    },
  ];
}
