// Aperçu d'un Markdown pendant qu'on l'écrit (D-129) : l'appli envoie le texte, la page le met en forme avec les règles
// de D-127 et dit quand elle a fini. Rien n'est lu au serveur.
import { MAX_FORMATTED_BYTES } from './markdown-limits.ts';
import { listenForTexts } from './messages.ts';
import { byId, type Page } from './page.ts';
import type { TextKey } from './texts.ts';

/** Moins que pour un fichier : l'appli et la page peuvent partager leur fil, et la frappe attendrait avec elle. */
const MAX_MS = 1000;
/**
 * Un texte abandonné pour sa durée n'est retenté que raccourci d'un dixième, ou une fois après ce délai sans frappe :
 * l'ordinateur était peut-être occupé.
 */
export const RETRY_MS = 10_000;

export function followText(win: Window, page: Page): void {
  const doc = win.document;
  const formatted = byId(doc, 'formatted');
  const note = byId(doc, 'raw-only');
  let format: ((source: string) => boolean) | undefined;
  let abandoned = Infinity;
  let again: ReturnType<typeof setTimeout> | undefined;
  let said: TextKey | null = null;

  const say = (key: TextKey | null) => {
    formatted.hidden = key !== null;
    note.hidden = key === null;
    byId(doc, 'controls').hidden = key === null;
    if (key === said) return;
    said = key;
    const text = key === null ? '' : page.text(key);
    note.textContent = text;
    page.announce(text);
  };
  const attempt = (text: string): boolean => {
    if (text.length > MAX_FORMATTED_BYTES) return false;
    if (text.length > abandoned * 0.9) return false;
    const start = performance.now();
    const done = format?.(text) === true;
    abandoned = !done && performance.now() - start >= MAX_MS ? text.length : Infinity;
    return done;
  };
  const show = (latest: string) => {
    const done = attempt(latest);
    page.ready('');
    say(latest.trim() === '' ? 'liveEmpty' : done ? null : 'liveTooHeavy');
  };
  const receive = (text: string) => {
    clearTimeout(again);
    show(text);
    page.send('shown');
    if (abandoned === Infinity) return;
    again = setTimeout(() => {
      abandoned = Infinity;
      show(text);
    }, RETRY_MS);
  };
  page.signal.addEventListener('abort', () => {
    clearTimeout(again);
  });

  win.addEventListener(
    'keydown',
    (event) => {
      // Le texte s'enregistre seul : le navigateur n'a pas à proposer d'enregistrer cette page.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
      }
    },
    { signal: page.signal },
  );
  import('./markdown.tsx').then(
    ({ markdownWriter }) => {
      if (page.signal.aborted) return;
      format = markdownWriter(formatted, page.text, MAX_MS);
      listenForTexts(win, receive, page.signal);
      page.send('live');
    },
    () => {
      page.fail('load');
    },
  );
}
