import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Fonction d'identité constante qui appelle toujours la dernière version de `fn` : une longue liste mémoïsée
 * ne se redessine pas parce que son parent a changé. À n'appeler que depuis un événement, jamais au rendu.
 */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
