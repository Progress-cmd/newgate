import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOfficeDiscovery, OfficeDiscoveryError } from './discovery.ts';

// Découverte réelle de Collabora CODE 26.04.6.2, réduite à quelques formats (voir fixtures/).
const REAL = readFileSync(new URL('./fixtures/discovery.xml', import.meta.url), 'utf8');

const BASE_URL = 'http://office.internal.test:9980';
const ACTION = 'https://office.example.org/browser/38e5d6ebeb/cool.html?';

function xmlResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, { status: 200, ...init });
}

function modulusB64(bits: number): string {
  const { n } = generateKeyPairSync('rsa', { modulusLength: bits }).publicKey.export({
    format: 'jwk',
  });
  return Buffer.from(n ?? '', 'base64url').toString('base64');
}

const MODULUS = modulusB64(2048);

/** Découverte minimale : une action `edit` et une clé de preuve de 2048 bits. */
function discovery(parts: { actions?: string; proofKey?: string } = {}): string {
  const proofKey = parts.proofKey ?? `<proof-key modulus="${MODULUS}" exponent="AQAB"/>`;
  const actions =
    parts.actions ?? `<action default="true" ext="docx" name="edit" urlsrc="${ACTION}"/>`;
  return `<wopi-discovery><net-zone name="x"><app name="writer">${actions}</app></net-zone>${proofKey}</wopi-discovery>`;
}

/** Premier appel du faux `fetch` : adresse et options. */
function firstCall(f: ReturnType<typeof fetchOf>): { url: string; init: RequestInit } {
  const [input, init] = f.mock.calls[0] ?? [];
  return { url: typeof input === 'string' ? input : '', init: init ?? {} };
}

function signalOf(init: RequestInit | undefined): AbortSignal {
  if (init?.signal == null) throw new Error('signal attendu');
  return init.signal;
}

function build(fetchImpl: typeof fetch, now?: () => number) {
  return createOfficeDiscovery({ baseUrl: BASE_URL, fetch: fetchImpl, ...(now ? { now } : {}) });
}

function fetchOf(body: string) {
  return vi.fn<typeof fetch>(() => Promise.resolve(xmlResponse(body)));
}

describe('editPath', () => {
  it("rend le chemin de l'action edit, sans l'hôte annoncé", async () => {
    const d = build(fetchOf(REAL));
    for (const ext of ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']) {
      await expect(d.editPath(ext)).resolves.toBe('/browser/38e5d6ebeb/cool.html');
    }
  });

  it('ignore la casse de l’extension, mais pas un point de tête', async () => {
    const d = build(fetchOf(REAL));
    await expect(d.editPath('DOCX')).resolves.toBe('/browser/38e5d6ebeb/cool.html');
    await expect(d.editPath('.docx')).resolves.toBeNull();
  });

  it("n'accorde jamais l'hôte, même étranger", async () => {
    const urlsrc = 'https://evil.example.net:8443/browser/abc123/cool.html?';
    const d = build(
      fetchOf(discovery({ actions: `<action ext="docx" name="edit" urlsrc="${urlsrc}"/>` })),
    );
    await expect(d.editPath('docx')).resolves.toBe('/browser/abc123/cool.html');
  });

  it('rend null pour une extension sans action edit (vue seule, ou inconnue)', async () => {
    const d = build(fetchOf(REAL));
    await expect(d.editPath('sxw')).resolves.toBeNull(); // view seulement
    await expect(d.editPath('zip')).resolves.toBeNull();
    await expect(d.editPath('')).resolves.toBeNull();
    await expect(d.editPath('../docx')).resolves.toBeNull();
    await expect(d.editPath('doc x')).resolves.toBeNull();
  });

  it('ignore les actions placées dans un commentaire XML', async () => {
    const xml = discovery({
      actions: `<!-- <action ext="odf" name="edit" urlsrc="${ACTION}"/> -->`,
    });
    await expect(build(fetchOf(xml)).editPath('odf')).resolves.toBeNull();
  });

  it('ne retient que l’action nommée exactement edit', async () => {
    const xml = discovery({
      actions: `<action ext="docx" name="editnew" urlsrc="${ACTION}"/>
        <action ext="docx" name="view" urlsrc="${ACTION}"/>
        <action ext="docx" name="edit2" urlsrc="${ACTION}"/>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).resolves.toBeNull();
  });

  it('lit les attributs dans n’importe quel ordre, entre guillemets simples ou doubles', async () => {
    const xml = discovery({
      actions: `<action urlsrc='${ACTION}' name='edit' ext='docx'></action>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).resolves.toBe(
      '/browser/38e5d6ebeb/cool.html',
    );
  });

  it('garde la requête de l’adresse annoncée, entités décodées', async () => {
    const xml = discovery({
      actions: `<action ext="docx" name="edit" urlsrc="https://h.example/browser/ab12cd/cool.html?lang=fr&amp;x=1"/>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).resolves.toBe(
      '/browser/ab12cd/cool.html?lang=fr&x=1',
    );
  });

  it('retient la première action quand il y en a plusieurs', async () => {
    const xml = discovery({
      actions: `<action ext="docx" name="edit" urlsrc="https://h.example/browser/aaaa11/cool.html?"/>
        <action ext="docx" name="edit" urlsrc="https://h.example/browser/bbbb22/cool.html?"/>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).resolves.toBe('/browser/aaaa11/cool.html');
  });

  it.each([
    ['page autre que cool.html', 'https://h.example/browser/ab12/admin.html?'],
    ['hors de /browser', 'https://h.example/hosting/discovery'],
    ['empreinte non hexadécimale', 'https://h.example/browser/xyz/cool.html?'],
    ['empreinte vide', 'https://h.example/browser//cool.html?'],
    ['segment en plus', 'https://h.example/browser/ab12/x/cool.html?'],
    ['suite au nom', 'https://h.example/browser/ab12/cool.html/extra?'],
    ['remontée de dossier', 'https://h.example/browser/ab12/../../hosting/x/cool.html?'],
    ['adresse encodée', 'https://h.example/browser/%61b12/cool.html?'],
    ['fragment', 'https://h.example/browser/ab12/cool.html?x=1#y'],
    ['requête avec chevron', 'https://h.example/browser/ab12/cool.html?x=%3Cscript%3E'],
    ['requête avec espace', 'https://h.example/browser/ab12/cool.html?x=a b'],
    ['schéma javascript', 'javascript:alert(1)'],
    ['schéma file', 'file:///browser/ab12/cool.html'],
    ['adresse relative', '/browser/ab12/cool.html?'],
    ['vide', ''],
  ])('refuse une adresse qui n’a pas la forme attendue : %s', async (_label, urlsrc) => {
    const xml = discovery({
      actions: `<action ext="docx" name="edit" urlsrc="${urlsrc}"/>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).rejects.toThrow(OfficeDiscoveryError);
  });

  it('refuse une empreinte démesurée', async () => {
    const xml = discovery({
      actions: `<action ext="docx" name="edit" urlsrc="https://h.example/browser/${'a'.repeat(200)}/cool.html?"/>`,
    });
    await expect(build(fetchOf(xml)).editPath('docx')).rejects.toThrow(OfficeDiscoveryError);
  });
});

describe('proofKeys', () => {
  it('construit les clés RSA depuis la découverte réelle', async () => {
    const keys = await build(fetchOf(REAL)).proofKeys();
    for (const key of [keys.current, keys.old]) {
      expect(key.type).toBe('public');
      expect(key.asymmetricKeyType).toBe('rsa');
      expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
    }
  });

  it('ancienne clé absente : elle vaut la courante', async () => {
    const keys = await build(fetchOf(discovery())).proofKeys();
    expect(keys.old).toBe(keys.current);
  });

  it('ancienne clé distincte : rendue telle quelle', async () => {
    const a = modulusB64(2048);
    const b = modulusB64(2048);
    const xml = discovery({
      proofKey: `<proof-key modulus="${a}" exponent="AQAB" oldmodulus="${b}" oldexponent="AQAB"/>`,
    });
    const keys = await build(fetchOf(xml)).proofKeys();
    expect(keys.old).not.toBe(keys.current);
    const n = (k: KeyObject) => k.export({ format: 'jwk' }).n;
    expect(n(keys.current)).toBe(Buffer.from(a, 'base64').toString('base64url'));
    expect(n(keys.old)).toBe(Buffer.from(b, 'base64').toString('base64url'));
  });

  it('découverte sans proof-key : erreur explicite, pour les clés comme pour les chemins', async () => {
    const xml = discovery({ proofKey: '' });
    const d = build(fetchOf(xml));
    await expect(d.proofKeys()).rejects.toThrow(/proof-key/);
    await expect(d.editPath('docx')).rejects.toThrow(/proof-key/);
  });

  it.each([
    ['sans modulus', '<proof-key exponent="AQAB"/>'],
    ['sans exponent', `<proof-key modulus="${modulusB64(2048)}"/>`],
    ['modulus vide', '<proof-key modulus="" exponent="AQAB"/>'],
    ['modulus non base64', '<proof-key modulus="!!!" exponent="AQAB"/>'],
    ['exponent non base64', `<proof-key modulus="${modulusB64(2048)}" exponent="é"/>`],
    ['modulus de 1024 bits', `<proof-key modulus="${modulusB64(1024)}" exponent="AQAB"/>`],
    ['exponent pair', `<proof-key modulus="${modulusB64(2048)}" exponent="Ag=="/>`],
    ['exponent de 1', `<proof-key modulus="${modulusB64(2048)}" exponent="AQ=="/>`],
    [
      'ancienne clé mal formée',
      `<proof-key modulus="${modulusB64(2048)}" exponent="AQAB" oldmodulus="!!" oldexponent="AQAB"/>`,
    ],
    [
      'ancienne clé incomplète',
      `<proof-key modulus="${modulusB64(2048)}" exponent="AQAB" oldmodulus="${modulusB64(2048)}"/>`,
    ],
  ])('clé inutilisable : %s', async (_label, proofKey) => {
    await expect(build(fetchOf(discovery({ proofKey }))).proofKeys()).rejects.toThrow(
      OfficeDiscoveryError,
    );
  });

  it('refuse un modulus démesuré', async () => {
    const huge = Buffer.alloc(5000, 0xff).toString('base64');
    const xml = discovery({ proofKey: `<proof-key modulus="${huge}" exponent="AQAB"/>` });
    await expect(build(fetchOf(xml)).proofKeys()).rejects.toThrow(OfficeDiscoveryError);
  });
});

describe('réponse non fiable', () => {
  it.each([
    ['sans racine', '<html></html>'],
    ['vide', ''],
    ['texte', 'hello'],
    ['DOCTYPE', `<!DOCTYPE wopi-discovery [<!ENTITY a "b">]>${discovery()}`],
  ])('refuse une découverte %s', async (_label, body) => {
    await expect(build(fetchOf(body)).proofKeys()).rejects.toThrow(OfficeDiscoveryError);
  });

  it('refuse un statut autre que 200', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(new Response('x', { status: 503 })));
    await expect(build(f).proofKeys()).rejects.toThrow(/503/);
  });

  it('refuse une redirection (fetch en mode error)', async () => {
    const f = fetchOf(discovery());
    await build(f).proofKeys();
    expect(firstCall(f).init).toMatchObject({ redirect: 'error' });
  });

  it('refuse une réponse de plus de 2 Mio annoncée par Content-Length', async () => {
    const f = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(discovery(), {
          status: 200,
          headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
        }),
      ),
    );
    await expect(build(f).proofKeys()).rejects.toThrow(/2 Mio/);
  });

  it('refuse une réponse de plus de 2 Mio sans Content-Length, sans la lire en entier', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(512 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const f = vi.fn<typeof fetch>(() => Promise.resolve(new Response(body, { status: 200 })));
    await expect(build(f).proofKeys()).rejects.toThrow(/2 Mio/);
    expect(pulled).toBeLessThan(10);
  });

  it('accepte une réponse juste sous la limite', async () => {
    const pad = ' '.repeat(2 * 1024 * 1024 - discovery().length - 1000);
    const xml = discovery().replace('<net-zone', `<!--${pad}--><net-zone`);
    await expect(build(fetchOf(xml)).proofKeys()).resolves.toBeDefined();
  });

  it('refuse un trop grand nombre de balises action', async () => {
    const many = '<action ext="a" name="view" urlsrc="x"/>'.repeat(5000);
    await expect(build(fetchOf(discovery({ actions: many }))).proofKeys()).rejects.toThrow(
      OfficeDiscoveryError,
    );
  });

  it('une erreur réseau devient OfficeDiscoveryError, sans l’adresse ni la cause en clair', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));
    const error = await build(f)
      .proofKeys()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OfficeDiscoveryError);
    expect((error as Error).message).not.toContain('office.internal.test');
  });
});

describe('entrées pathologiques : refus rapide, sans bloquer la boucle d’événements', () => {
  // Presque 2 Mio, la limite de lecture. Un traitement quadratique y dure des minutes.
  const SIZE = 2_000_000;
  const LIMIT_MS = 1_000;

  const wrap = (inner: string) => `<wopi-discovery>${inner}</wopi-discovery>`;

  it.each([
    ['commentaires jamais fermés', () => wrap('<!--'.repeat(SIZE / 4))],
    ['un seul commentaire jamais fermé', () => wrap(`<!--${' '.repeat(SIZE)}`)],
    ['<action suivi d’espaces sans fin', () => wrap(`<action${' '.repeat(SIZE)}`)],
    ['<action et attributs sans fin', () => wrap(`<action${' a="b"'.repeat(SIZE / 6)}`)],
    ['<action répétés', () => wrap('<action '.repeat(SIZE / 8))],
    ['<proof-key suivi d’espaces sans fin', () => wrap(`<proof-key${' '.repeat(SIZE)}`)],
    ['<proof-key et attributs sans fin', () => wrap(`<proof-key${' a="b"'.repeat(SIZE / 6)}`)],
    ['<proof-key répétés', () => wrap('<proof-key '.repeat(SIZE / 11))],
    ['espaces seuls', () => ' '.repeat(SIZE)],
  ])('%s', async (_label, body) => {
    const xml = body();
    expect(xml.length).toBeLessThan(2 * 1024 * 1024);
    const started = performance.now();
    await expect(build(fetchOf(xml)).proofKeys()).rejects.toThrow(OfficeDiscoveryError);
    expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  });

  it('refuse un commentaire jamais fermé placé après des commentaires fermés', async () => {
    const xml = discovery().replace('<net-zone', '<!-- a --><!-- b --><!-- c <net-zone');
    await expect(build(fetchOf(xml)).proofKeys()).rejects.toThrow(/commentaire/);
  });
});

describe('délai', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('abandonne après 5 s', async () => {
    const f = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signalOf(init).addEventListener('abort', () => {
            reject(new DOMException('x', 'AbortError'));
          });
        }),
    );
    const d = build(f);
    const result = d.proofKeys().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    const error = await result;
    expect(error).toBeInstanceOf(OfficeDiscoveryError);
    expect((error as Error).message).toMatch(/délai/);
  });

  it('couvre aussi la lecture du corps', async () => {
    const f = vi.fn<typeof fetch>((_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signalOf(init).addEventListener('abort', () => {
            controller.error(new Error('aborted'));
          });
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    const result = build(f)
      .proofKeys()
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_001);
    await expect(result).resolves.toBeInstanceOf(OfficeDiscoveryError);
  });
});

describe('adresse et cache', () => {
  it('lit /hosting/discovery sur l’adresse configurée, barre finale comprise', async () => {
    const f = fetchOf(discovery());
    await createOfficeDiscovery({ baseUrl: `${BASE_URL}/`, fetch: f }).proofKeys();
    expect(firstCall(f).url).toBe(`${BASE_URL}/hosting/discovery`);
  });

  it('garde la découverte une heure, pour les chemins comme pour les clés', async () => {
    let t = 1_000;
    const f = fetchOf(discovery());
    const d = build(f, () => t);
    await d.proofKeys();
    await d.editPath('docx');
    t += 60 * 60 * 1000 - 1;
    await d.proofKeys();
    expect(f).toHaveBeenCalledTimes(1);
    t += 1;
    await d.proofKeys();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('refresh relit la découverte', async () => {
    const f = fetchOf(discovery());
    const d = build(f);
    await d.proofKeys();
    await d.proofKeys({ refresh: true });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('les lectures simultanées partagent une seule requête', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = vi.fn<typeof fetch>(async () => {
      await gate;
      return xmlResponse(discovery());
    });
    const d = build(f);
    const all = Promise.all([d.proofKeys(), d.editPath('docx'), d.proofKeys({ refresh: true })]);
    release();
    await all;
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('un échec n’est pas mis en cache, y compris celui d’une lecture partagée', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('down'))
      .mockImplementation(() => Promise.resolve(xmlResponse(discovery())));
    const d = build(f);
    const [a, b] = await Promise.allSettled([d.proofKeys(), d.proofKeys()]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('rejected');
    expect(f).toHaveBeenCalledTimes(1);
    await expect(d.proofKeys()).resolves.toBeDefined();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('un refresh qui échoue ne détruit pas la découverte déjà connue', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => Promise.resolve(xmlResponse(discovery())))
      .mockRejectedValueOnce(new TypeError('down'));
    const d = build(f);
    const keys = await d.proofKeys();
    await expect(d.proofKeys({ refresh: true })).rejects.toThrow(OfficeDiscoveryError);
    await expect(d.proofKeys()).resolves.toBe(keys);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('une réponse invalide n’est pas mise en cache', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => Promise.resolve(xmlResponse(discovery({ proofKey: '' }))))
      .mockImplementation(() => Promise.resolve(xmlResponse(discovery())));
    const d = build(f);
    await expect(d.proofKeys()).rejects.toThrow(/proof-key/);
    await expect(d.proofKeys()).resolves.toBeDefined();
  });
});
