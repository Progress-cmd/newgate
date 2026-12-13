// Découverte WOPI de l'éditeur (Collabora, D-84) : adresse de la page d'édition par format, et clés
// publiques qui signent ses demandes. La réponse vient d'un service interne mais n'est pas crue pour
// autant : taille et délai bornés, forme vérifiée, et seul le chemin de l'éditeur est retenu, jamais
// l'hôte qu'il annonce (docs/securite/office.md).
import { createPublicKey } from 'node:crypto';
import type { ProofKeys } from './proof.ts';

export type { ProofKeys } from './proof.ts';

export interface OfficeDiscovery {
  /**
   * Chemin de la page d'édition du format `ext` (`/browser/<empreinte>/cool.html`), suivi de la
   * requête annoncée s'il y en a une ; l'appelant la prolonge par `?` ou `&`. Jamais l'hôte annoncé.
   * `null` si ce format n'a pas d'action `edit`.
   */
  editPath(ext: string): Promise<string | null>;
  /** Clés publiques de Collabora. `refresh` relit la découverte au lieu d'utiliser le cache. */
  proofKeys(opts?: { refresh?: boolean }): Promise<ProofKeys>;
  /** Clés déjà en mémoire et encore valables ; null sinon. Ne demande rien à Collabora. */
  cachedProofKeys(): ProofKeys | null;
}

export interface OfficeDiscoveryDeps {
  /** Adresse interne de Collabora, sans le chemin `/hosting/discovery`. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Horloge en millisecondes, pour le cache. */
  now?: () => number;
}

/** Réponse de découverte absente, trop grosse, trop lente ou de forme inattendue. */
export class OfficeDiscoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfficeDiscoveryError';
  }
}

const CACHE_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
/** La découverte réelle compte environ 300 actions. */
const MAX_ACTIONS = 2_000;

const ATTRIBUTE_PAIR = String.raw`\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*')`;
const ACTION_TAG = new RegExp(String.raw`<action((?:${ATTRIBUTE_PAIR})*)\s*/?>`, 'g');
const PROOF_KEY_TAG = new RegExp(String.raw`<proof-key((?:${ATTRIBUTE_PAIR})*)\s*/?>`);
const ATTRIBUTE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
const ROOT = /^\s*(?:<\?xml[^>]*\?>\s*)?<wopi-discovery[\s>]/;

/** Adresse d'édition annoncée : l'hôte est ignoré, le chemin et la requête sont contraints. */
const EDIT_URL =
  /^https?:\/\/[^/?#\s@\\]+(\/browser\/[0-9a-f]{4,64}\/cool\.html)(\?[A-Za-z0-9=&._~-]*)?$/;
const EXTENSION = /^[a-z0-9]{1,16}$/;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MIN_MODULUS_BITS = 2048;
const MAX_MODULUS_BYTES = 1024;
const MAX_EXPONENT_BYTES = 8;

interface Parsed {
  /** Adresse annoncée de la première action `edit` de chaque extension, avant validation. */
  editUrls: Map<string, string>;
  keys: ProofKeys;
}

const ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function attributes(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, double, single] of source.matchAll(ATTRIBUTE)) {
    if (name === undefined || found.has(name)) continue;
    const raw = double ?? single ?? '';
    found.set(
      name,
      raw.replace(/&(amp|lt|gt|quot|apos);/g, (m, e: string) => ENTITIES.get(e) ?? m),
    );
  }
  return found;
}

function bytesOfBase64(name: string, value: string | undefined): Buffer {
  if (value === undefined || !BASE64.test(value) || value.length > MAX_MODULUS_BYTES * 2) {
    throw new OfficeDiscoveryError(`Clé de preuve de l'éditeur illisible (${name})`);
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0) {
    throw new OfficeDiscoveryError(`Clé de preuve de l'éditeur illisible (${name})`);
  }
  // Les zéros de tête n'ont pas de sens pour un entier : le JWK n'en veut pas.
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  return bytes.subarray(start);
}

function publicKey(attrs: Map<string, string>, prefix: '' | 'old') {
  const label = prefix === '' ? 'courante' : 'ancienne';
  const modulus = bytesOfBase64(`${prefix}modulus`, attrs.get(`${prefix}modulus`));
  const exponent = bytesOfBase64(`${prefix}exponent`, attrs.get(`${prefix}exponent`));
  const bits = (modulus.length - 1) * 8 + (32 - Math.clz32(modulus.readUInt8(0)));
  if (modulus.length > MAX_MODULUS_BYTES || bits < MIN_MODULUS_BITS) {
    throw new OfficeDiscoveryError(`Clé de preuve ${label} de l'éditeur trop faible ou démesurée`);
  }
  const odd = (exponent.readUInt8(exponent.length - 1) & 1) === 1;
  const small = exponent.length === 1 && exponent.readUInt8(0) < 3;
  if (exponent.length > MAX_EXPONENT_BYTES || !odd || small) {
    throw new OfficeDiscoveryError(`Exposant de la clé de preuve ${label} de l'éditeur refusé`);
  }
  try {
    return createPublicKey({
      key: { kty: 'RSA', n: modulus.toString('base64url'), e: exponent.toString('base64url') },
      format: 'jwk',
    });
  } catch {
    throw new OfficeDiscoveryError(`Clé de preuve ${label} de l'éditeur refusée`);
  }
}

/**
 * Retire les commentaires XML. Une boucle sur `indexOf` : l'expression `<!--[\s\S]*?-->` est
 * quadratique sur des `<!--` jamais fermés (1 Mio = 55 s, boucle d'événements bloquée). Un
 * commentaire non fermé est une erreur.
 */
function stripComments(xml: string): string {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const open = xml.indexOf('<!--', from);
    if (open === -1) {
      parts.push(xml.slice(from));
      return parts.join('');
    }
    const close = xml.indexOf('-->', open + 4);
    if (close === -1) {
      throw new OfficeDiscoveryError("Découverte de l'éditeur : commentaire XML non fermé");
    }
    parts.push(xml.slice(from, open));
    from = close + 3;
  }
}

function parse(xml: string): Parsed {
  if (/<!doctype|<!entity|<!\[cdata\[/i.test(xml)) {
    throw new OfficeDiscoveryError("Découverte de l'éditeur : DOCTYPE et CDATA refusés");
  }
  const text = stripComments(xml);
  if (text.includes('<!--') || !ROOT.test(text)) {
    throw new OfficeDiscoveryError("Réponse de l'éditeur : ce n'est pas une découverte WOPI");
  }
  if ((text.match(/<action\b/g) ?? []).length > MAX_ACTIONS) {
    throw new OfficeDiscoveryError("Découverte de l'éditeur : trop d'actions");
  }

  const editUrls = new Map<string, string>();
  for (const match of text.matchAll(ACTION_TAG)) {
    const attrs = attributes(match[1] ?? '');
    const ext = attrs.get('ext');
    if (attrs.get('name') !== 'edit' || ext === undefined || editUrls.has(ext.toLowerCase())) {
      continue;
    }
    editUrls.set(ext.toLowerCase(), attrs.get('urlsrc') ?? '');
  }

  const tag = PROOF_KEY_TAG.exec(text);
  if (tag === null) {
    throw new OfficeDiscoveryError(
      "Découverte de l'éditeur sans proof-key : ses demandes ne seraient pas signées",
    );
  }
  const attrs = attributes(tag[1] ?? '');
  const current = publicKey(attrs, '');
  const hasOld = attrs.has('oldmodulus') || attrs.has('oldexponent');
  return { editUrls, keys: { current, old: hasOld ? publicKey(attrs, 'old') : current } };
}

/** Lit le corps en s'arrêtant dès que MAX_BYTES est dépassé. */
async function readBounded(response: Response): Promise<string> {
  const announced = Number(response.headers.get('content-length'));
  if (Number.isFinite(announced) && announced > MAX_BYTES) {
    await response.body?.cancel();
    throw new OfficeDiscoveryError("Réponse de l'éditeur de plus de 2 Mio");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  while (reader !== undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new OfficeDiscoveryError("Réponse de l'éditeur de plus de 2 Mio");
    }
    chunks.push(value);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new OfficeDiscoveryError("Réponse de l'éditeur : UTF-8 invalide");
  }
}

export function createOfficeDiscovery(deps: OfficeDiscoveryDeps): OfficeDiscovery {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const url = `${deps.baseUrl.replace(/\/+$/, '')}/hosting/discovery`;

  let cached: { value: Parsed; expiresAt: number } | null = null;
  let inflight: Promise<Parsed> | null = null;

  async function download(): Promise<Parsed> {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
    }, TIMEOUT_MS);
    try {
      const response = await doFetch(url, {
        signal: abort.signal,
        redirect: 'error',
        headers: { accept: 'application/xml, text/xml' },
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new OfficeDiscoveryError(
          `Découverte de l'éditeur : statut ${String(response.status)}`,
        );
      }
      return parse(await readBounded(response));
    } catch (error) {
      if (error instanceof OfficeDiscoveryError) throw error;
      if (abort.signal.aborted) {
        throw new OfficeDiscoveryError("Découverte de l'éditeur : délai de 5 s dépassé");
      }
      const code = (error as { cause?: { code?: unknown } }).cause?.code;
      throw new OfficeDiscoveryError(
        `Découverte de l'éditeur injoignable${typeof code === 'string' ? ` (${code})` : ''}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function load(refresh: boolean): Promise<Parsed> {
    if (!refresh && cached !== null && now() < cached.expiresAt) {
      return Promise.resolve(cached.value);
    }
    // Les lectures simultanées, refresh compris, partagent la requête en cours.
    inflight ??= download()
      .then((value) => {
        cached = { value, expiresAt: now() + CACHE_MS };
        return value;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return {
    async editPath(ext) {
      const key = ext.toLowerCase();
      if (!EXTENSION.test(key)) return null;
      const parsed = await load(false);
      const urlsrc = parsed.editUrls.get(key);
      if (urlsrc === undefined) return null;
      const [, path, query = ''] = EDIT_URL.exec(urlsrc) ?? [];
      if (path === undefined) {
        throw new OfficeDiscoveryError("Adresse d'édition annoncée par l'éditeur inattendue");
      }
      return query.length > 1 ? `${path}${query}` : path;
    },
    async proofKeys(opts) {
      return (await load(opts?.refresh === true)).keys;
    },
    cachedProofKeys: () => (cached !== null && now() < cached.expiresAt ? cached.value.keys : null),
  };
}
