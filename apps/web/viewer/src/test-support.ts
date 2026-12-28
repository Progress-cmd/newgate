// Monte une page de visionneuse dans jsdom : le HTML réel, un cadre simulé et le fragment de l'appli.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Mock, vi } from 'vitest';

export const APP_ORIGIN = 'https://app.example.test';
export const TICKET = `0190f000-0000-7000-8000-000000000001.${'A'.repeat(43)}`;

export function mountPage(
  page: 'image' | 'pdf' | 'text',
  opts: { hash?: string; framed?: boolean; appOrigin?: string } = {},
): { postMessage: Mock; sent: () => Record<string, string>[] } {
  const html = readFileSync(join(import.meta.dirname, '..', `${page}.html`), 'utf8').replaceAll(
    '__NEWGATE_APP_ORIGIN__',
    opts.appOrigin ?? APP_ORIGIN,
  );
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  history.replaceState(null, '', `/v/${page}.html${opts.hash ?? `#t=${TICKET}&lang=fr`}`);
  const postMessage = vi.fn();
  const parent = { postMessage };
  Object.defineProperty(window, 'parent', {
    configurable: true,
    get: () => (opts.framed === false ? window : parent),
  });
  const sent = () => postMessage.mock.calls.map(([message]) => message as Record<string, string>);
  return { postMessage, sent };
}

export const byId = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`#${id} absent`);
  return element;
};

export const press = (key: string, init: KeyboardEventInit = {}, target?: Element) =>
  (target ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  );
