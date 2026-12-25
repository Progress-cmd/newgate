// Création, nom, couleur et lecture entière des agendas par CalDAV (D-103). JMAP demanderait la permission
// `jmapCalendarUpdate`, qui ouvre aussi le partage (`shareWith`) ; en CalDAV, le partage passe par
// la méthode ACL, que le rôle `user` n'a pas (D-59, T3 de docs/securite/agenda-contacts.md).
import { randomUUID } from 'node:crypto';
import {
  DuplicateCalendarError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';
import { DEFAULT_TIMEOUT_MS, MAX_RESPONSE_BYTES, readLimited } from './jmap-client.ts';

/** Nom et couleur (`#rrggbb`) d'un agenda. */
export interface CalendarProps {
  name: string;
  color: string | null;
}

export interface CalendarCollections {
  create(token: string, accountName: string, props: CalendarProps): Promise<void>;
  /**
   * Change l'agenda qui porte aujourd'hui ce nom et cette couleur : Stalwart ne donne pas le lien
   * entre un identifiant JMAP et une adresse CalDAV. DuplicateCalendarError s'il y en a deux.
   */
  update(
    token: string,
    accountName: string,
    current: CalendarProps,
    changes: Partial<CalendarProps>,
  ): Promise<void>;
  /** Tous les objets iCalendar de cet agenda, tels que Stalwart les garde ; choisi comme dans `update`. */
  read(token: string, accountName: string, current: CalendarProps): Promise<string[]>;
}

/** Lecture d'un agenda entier : bien plus long qu'un appel ordinaire. */
const READ_TIMEOUT_MS = 30_000;
/** Environ 30 000 événements ; au-delà, `core` manquerait de mémoire. */
const READ_MAX_BYTES = 32 * 2 ** 20;

const NAMESPACES =
  'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:I="http://apple.com/ns/ical/"';
const PROLOG = '<?xml version="1.0" encoding="utf-8"?>';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const codePoint = (n: number) => (n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD');
const unescapeXml = (text: string) =>
  text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,
    (all, hex?: string, dec?: string, name = '') =>
      hex !== undefined
        ? codePoint(parseInt(hex, 16))
        : dec !== undefined
          ? codePoint(Number(dec))
          : (ENTITIES[name as string] ?? all),
  );

/** Stalwart écrit `#RRGGBBAA` en CalDAV et `#rrggbb` en JMAP. */
const colorKey = (color: string | null) => (color ?? '').toLowerCase().slice(0, 7);
const same = (a: CalendarProps, b: CalendarProps) =>
  a.name === b.name && colorKey(a.color) === colorKey(b.color);

/** Dernier morceau d'une adresse, décodé ; `null` s'il est illisible ou remonterait hors du compte. */
function slugOf(href: string): string | null {
  try {
    const slug = decodeURIComponent(href.replace(/\/$/, '').split('/').at(-1) ?? '');
    return ['', '.', '..'].includes(slug) ? null : slug;
  } catch {
    return null;
  }
}

/** Texte d'une propriété. Un `<` y est toujours échappé : pas besoin d'un lecteur XML complet. */
function textOf(xml: string, tag: string): string | null {
  const found = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([^<]*)</`).exec(xml)?.[1];
  return found === undefined ? null : unescapeXml(found);
}

/** Un 207 peut cacher le refus d'une propriété ou d'un objet. */
const refused = (xml: string) => /HTTP\/1\.1 (?!2\d\d)/.test(xml);

/** Contenu d'un élément, sections CDATA comprises. */
const dataOf = (xml: string) =>
  xml
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : unescapeXml(part)))
    .join('');

function setProps(props: Partial<CalendarProps>): string {
  const { name, color } = props;
  return [
    name === undefined ? '' : `<D:displayname>${escapeXml(name)}</D:displayname>`,
    typeof color === 'string' ? `<I:calendar-color>${escapeXml(color)}</I:calendar-color>` : '',
  ].join('');
}

export function createCalendarCollections(opts: {
  baseUrl: string;
  fetch?: typeof fetch;
}): CalendarCollections {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, '');
  const home = (accountName: string) => `${base}/dav/cal/${encodeURIComponent(accountName)}/`;

  async function request(
    token: string,
    method: string,
    url: string,
    body: string,
    { maxBytes = MAX_RESPONSE_BYTES, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
  ) {
    let response: Response;
    let text: string;
    try {
      response = await doFetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/xml; charset=utf-8',
          depth: ['PROPFIND', 'REPORT'].includes(method) ? '1' : '0',
        },
        body: PROLOG + body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const bytes =
        response.body === null
          ? new Uint8Array()
          : await readLimited(response.body, maxBytes, () => new StalwartResponseTooLargeError());
      text = new TextDecoder().decode(bytes);
    } catch (error) {
      if (error instanceof StalwartResponseTooLargeError) throw error;
      throw new StalwartUnavailableError('requête impossible', { cause: error });
    }
    if (!response.ok) throw new StalwartUnavailableError(`HTTP ${String(response.status)}`);
    return text;
  }

  async function write(token: string, method: string, url: string, body: string) {
    const text = await request(token, method, url, body);
    if (refused(text)) throw new StalwartUnavailableError('propriété refusée');
  }

  async function list(token: string, accountName: string) {
    const text = await request(
      token,
      'PROPFIND',
      home(accountName),
      `<D:propfind ${NAMESPACES}><D:prop><D:displayname/><I:calendar-color/></D:prop></D:propfind>`,
    );
    const root = new URL(home(accountName)).pathname;
    return text
      .split(/<(?:\w+:)?response>/)
      .slice(1)
      .flatMap((xml) => {
        const href = textOf(xml, 'href') ?? '';
        if (href === root) return [];
        // Seul le dernier morceau de l'adresse sert : on reste dans le compte.
        const slug = slugOf(href);
        if (slug === null) return [];
        return [
          {
            url: `${home(accountName)}${encodeURIComponent(slug)}/`,
            name: textOf(xml, 'displayname') ?? '',
            color: textOf(xml, 'calendar-color'),
          },
        ];
      });
  }

  /** Une écriture à la fois par compte : sans cela, deux créations égales passent ensemble. */
  const queues = new Map<string, Promise<void>>();
  function inTurn(accountName: string, task: () => Promise<void>): Promise<void> {
    const turn = (queues.get(accountName) ?? Promise.resolve()).then(task);
    const settled = turn
      .catch(() => undefined)
      .then(() => {
        if (queues.get(accountName) === settled) queues.delete(accountName);
      });
    queues.set(accountName, settled);
    return turn;
  }

  return {
    create: (token, accountName, props) =>
      inTurn(accountName, async () => {
        if ((await list(token, accountName)).some((c) => same(c, props))) {
          throw new DuplicateCalendarError();
        }
        await write(
          token,
          'MKCALENDAR',
          `${home(accountName)}${randomUUID()}/`,
          `<C:mkcalendar ${NAMESPACES}><D:set><D:prop>${setProps(props)}</D:prop></D:set></C:mkcalendar>`,
        );
      }),

    update: (token, accountName, current, changes) =>
      inTurn(accountName, async () => {
        const all = await list(token, accountName);
        const [target, twin] = all.filter((c) => same(c, current));
        if (target === undefined) throw new StalwartUnavailableError('agenda absent en CalDAV');
        const next = { ...current, ...changes };
        if (twin !== undefined || all.some((c) => c !== target && same(c, next))) {
          throw new DuplicateCalendarError();
        }
        const set = setProps(changes);
        const body = [
          set === '' ? '' : `<D:set><D:prop>${set}</D:prop></D:set>`,
          changes.color === null ? '<D:remove><D:prop><I:calendar-color/></D:prop></D:remove>' : '',
        ].join('');
        if (body === '') return;
        await write(
          token,
          'PROPPATCH',
          target.url,
          `<D:propertyupdate ${NAMESPACES}>${body}</D:propertyupdate>`,
        );
      }),

    async read(token, accountName, current) {
      const [target, twin] = (await list(token, accountName)).filter((c) => same(c, current));
      if (target === undefined) throw new StalwartUnavailableError('agenda absent en CalDAV');
      if (twin !== undefined) throw new DuplicateCalendarError();
      const text = await request(
        token,
        'REPORT',
        target.url,
        `<C:calendar-query ${NAMESPACES}><D:prop><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter></C:calendar-query>`,
        { maxBytes: READ_MAX_BYTES, timeoutMs: READ_TIMEOUT_MS },
      );
      return text
        .split(/<(?:\w+:)?response>/)
        .slice(1)
        .map((xml) => {
          const data =
            /<(?:\w+:)?calendar-data(?:\s[^>]*)?>([\s\S]*)<\/(?:\w+:)?calendar-data>/.exec(xml);
          // Un agenda incomplet passerait pour une sauvegarde : plutôt rien.
          if (data?.[1] === undefined || refused(xml.replace(data[0], ''))) {
            throw new StalwartUnavailableError('objet illisible en CalDAV');
          }
          return dataOf(data[1]);
        });
    },
  };
}
