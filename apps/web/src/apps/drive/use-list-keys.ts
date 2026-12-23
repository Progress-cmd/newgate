import { useEffect, useEffectEvent } from 'react';
import { isTyping } from '../../lib/is-typing.ts';

export interface ListKeys {
  onSelectAll?: () => void;
  onClear?: () => void;
  onDelete?: () => void;
  onRename?: () => void;
  onUndo?: () => void;
}

/** Touches d'une liste de fichiers, muettes dans un champ, un dialogue ou un menu. */
export function useListKeys(keys: ListKeys): void {
  const run = useEffectEvent((event: KeyboardEvent) => {
    if (isTyping(event)) return;
    // Touche maintenue : une action ne part qu'une fois.
    if (event.repeat) return;
    const mod = event.ctrlKey || event.metaKey;
    const plain = !mod && !event.altKey && !event.shiftKey;
    const letter = mod && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : '';
    const action =
      letter === 'a'
        ? keys.onSelectAll
        : letter === 'z'
          ? keys.onUndo
          : plain && event.key === 'Escape'
            ? keys.onClear
            : plain && event.key === 'Delete'
              ? keys.onDelete
              : plain && event.key === 'F2'
                ? keys.onRename
                : undefined;
    if (action === undefined) return;
    event.preventDefault();
    action();
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      run(event);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
