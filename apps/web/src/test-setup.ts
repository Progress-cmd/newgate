// Préparation des tests (jsdom, ou node pour csp.test.ts et build.test.ts).
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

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
