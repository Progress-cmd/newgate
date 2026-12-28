// Touches de la page (maquettes, § 5.2). Échap et les flèches demandent à l'appli de fermer ou de changer de
// fichier ; un contenu qui défile sur le côté garde ses flèches, même au bord.
import type { Send } from './messages.ts';

export type Zoom = 'in' | 'out' | 'fit';

const ZOOM_KEYS: Readonly<Record<string, Zoom>> = { '+': 'in', '-': 'out', '0': 'fit' };

export function bindKeys(
  win: Window,
  opts: {
    send: Send;
    /** Zone de défilement du contenu. */
    region: HTMLElement;
    signal: AbortSignal;
    /** Vrai : la page a consommé Échap (saisie effacée). */
    onEscape?: () => boolean;
    zoom?: (zoom: Zoom) => void;
  },
): void {
  win.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const { key, target } = event;
      const zoom = ZOOM_KEYS[key];
      // `+` demande souvent Maj : le zoom ne l'exclut pas.
      if (zoom !== undefined && opts.zoom !== undefined && target === opts.region) {
        event.preventDefault();
        opts.zoom(zoom);
        return;
      }
      if (event.repeat || event.shiftKey) return;
      if (key === 'Escape') {
        event.preventDefault();
        if (opts.onEscape?.() !== true) opts.send('close');
        return;
      }
      if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
      if (target instanceof Element && target.closest('input, button, [role="group"]') !== null)
        return;
      // Un code ou un tableau qui défile seul garde ses flèches, comme la zone entière.
      const box = target instanceof Element ? target.closest('[tabindex="0"]') : null;
      if (box !== null && opts.region.contains(box) && box.scrollWidth > box.clientWidth + 1)
        return;
      if (opts.region.scrollWidth > opts.region.clientWidth + 1) return;
      const back = (key === 'ArrowLeft') !== (win.document.documentElement.dir === 'rtl');
      opts.send(back ? 'prev' : 'next');
    },
    { signal: opts.signal },
  );
}
