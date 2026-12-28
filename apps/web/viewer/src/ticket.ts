// Fragment donné par l'appli : `#t=<ticket>&lang=<fr|en>&page=<n>&md=1`, ou `#live=1&lang=<fr|en>`. Lu contre des listes fermées, puis retiré en
// entier de l'adresse : le ticket ne vit plus que dans la mémoire de la page (D-94).
import type { Lang } from './texts.ts';

/** `<tenant>.<32 octets en base64url>`, tel que l'émet le drive. */
const TICKET = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;

const PAGE = /^[1-9][0-9]{0,5}$/;

const isLang = (value: string): value is Lang => value === 'fr' || value === 'en';

export function readFragment(win: Window): {
  ticket: string | null;
  lang: Lang;
  /** Page d'un PDF où reprendre la lecture. */
  page: number;
  /** Texte à mettre en forme : l'appli le dit d'après le nom, que la page ne connaît pas. */
  markdown: boolean;
  /** Pas de fichier : l'appli envoie le texte qu'on écrit (D-129). */
  live: boolean;
} {
  const fragment = new URLSearchParams(win.location.hash.slice(1));
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  const [ticket = '', ...others] = fragment.getAll('t');
  const page = fragment.get('page') ?? '';
  const asked = [
    fragment.get('lang') ?? '',
    ...win.navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase()),
  ];
  return {
    ticket: others.length === 0 && TICKET.test(ticket) ? ticket : null,
    lang: asked.find(isLang) ?? 'en',
    page: PAGE.test(page) ? Number(page) : 1,
    markdown: fragment.get('md') === '1',
    live: fragment.get('live') === '1' && ticket === '',
  };
}
