// Préparation des tests de composants (jsdom).
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

// findBy… et waitFor attendent 1 s par défaut : trop court en CI, où pnpm check fait tourner tous les
// paquets à la fois (tests Testcontainers compris). Un test réussi n'en est pas ralenti.
configure({ asyncUtilTimeout: 5_000 });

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

// jsdom n'implémente pas les méthodes modales de <dialog> : version minimale (ouverture, fermeture).
if (typeof HTMLDialogElement !== 'undefined' && !('showModal' in HTMLDialogElement.prototype)) {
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

// jsdom ne sait pas où est une sélection de texte : l'éditeur le lit pour la garder à l'écran.
if (typeof Range !== 'undefined' && !('getClientRects' in Range.prototype)) {
  Object.assign(Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  });
}
