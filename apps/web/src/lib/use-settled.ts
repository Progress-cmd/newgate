import { useEffect, useState } from 'react';

/** Attente après la frappe avant de chercher. */
const DELAY_MS = 250;

/** La valeur tapée, une fois que la frappe s'arrête. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [value]);
  return settled;
}
