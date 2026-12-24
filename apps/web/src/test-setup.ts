// Préparation des tests (jsdom, ou node pour csp.test.ts et build.test.ts).
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

// findBy… et waitFor attendent 1 s par défaut : trop court en CI, où pnpm check fait tourner tous les
// paquets à la fois (tests Testcontainers compris) ; 5 s n'ont pas suffi non plus depuis la 2.1 (page
// « Fichiers » chargée à la demande). Un test réussi n'en est pas ralenti.
configure({ asyncUtilTimeout: 15_000 });

if (typeof Element !== 'undefined') {
  // jsdom n'implémente pas ces API, utilisées par Radix pour positionner les menus.
  class NoopResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  if (!('ResizeObserver' in globalThis)) {
    Object.assign(globalThis, { ResizeObserver: NoopResizeObserver });
  }
  const missing: Record<string, () => unknown> = {
    scrollIntoView: () => undefined,
    hasPointerCapture: () => false,
    releasePointerCapture: () => undefined,
  };
  for (const [name, impl] of Object.entries(missing)) {
    if (!(name in Element.prototype)) Object.assign(Element.prototype, { [name]: impl });
  }
  // Ni la place d'une sélection de texte, que l'éditeur lit pour la garder à l'écran.
  if (!('getClientRects' in Range.prototype)) {
    Object.assign(Range.prototype, {
      getClientRects: () => [],
      getBoundingClientRect: () => new DOMRect(),
    });
  }
  // jsdom n'implémente pas les méthodes modales de <dialog> : version minimale.
  if (!('showModal' in HTMLDialogElement.prototype)) {
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement) {
        if (!this.hasAttribute('open')) return;
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      },
    });
  }
}

// jsdom n'a pas matchMedia : fenêtre d'une largeur quelconque, qui ne change pas.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
    });
}
