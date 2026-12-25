// Contrôles des images, sur les sorties de `docker inspect` et `docker run` (fonctions pures).
import { createHash } from 'node:crypto';

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

function result(name: string, problems: string[]): CheckResult {
  return { name, ok: problems.length === 0, detail: problems.join(', ') };
}

/** L'utilisateur de l'image (`Config.User`) n'est ni vide ni root. */
export function checkNonRoot(user: string): CheckResult {
  const name = user.split(':')[0] ?? '';
  const root = name === '' || name === 'root' || name === '0';
  return result('utilisateur non-root', root ? [`utilisateur « ${user || '(vide)'} »`] : []);
}

/** Interdits partout : secrets, historique git, données de la pile de dev (CA locale). */
const FORBIDDEN_ANYWHERE: readonly RegExp[] = [
  /(^|\/)\.env(\..*)?$/,
  /(^|\/)\.git(\/|$)/,
  /\/infra\/services\/caddy\/data\//,
];

/** Outillage de dev : jamais parmi les dépendances installées. */
const FORBIDDEN_DEPENDENCIES: readonly RegExp[] = [
  /\/node_modules\/\.pnpm\/(vitest|typescript|tsx|eslint|prettier|@playwright\+test)@/,
];

/** Interdits dans notre code (hors node_modules : les paquets tiers livrent parfois leurs tests). */
const FORBIDDEN_OWN: readonly RegExp[] = [
  /\.test\.tsx?$/,
  /\/(__)?fixtures(__)?\//,
  /(^|\/)vitest\.config\.ts$/,
  /\/packages\/testing\//,
  /(^|\/)e2e\//,
  /\.(pem|key)$/,
];

function forbidden(path: string): boolean {
  if (FORBIDDEN_ANYWHERE.some((rule) => rule.test(path))) return true;
  if (FORBIDDEN_DEPENDENCIES.some((rule) => rule.test(path))) return true;
  return !path.includes('/node_modules/') && FORBIDDEN_OWN.some((rule) => rule.test(path));
}

/** Aucun chemin de la liste (sortie de `find`) n'est interdit. */
export function checkForbiddenPaths(paths: readonly string[]): CheckResult {
  return result('chemins interdits', paths.filter(forbidden).slice(0, 10));
}

/** Documents vierges lus par core à l'exécution (modules/drive/src/office/templates) : jamais omis. */
const OFFICE_TEMPLATES = ['docx', 'xlsx', 'pptx'].map((ext) => `blank.${ext}`);
const OFFICE_TEMPLATES_DIR = '/modules/drive/src/office/templates/';

/** `paths` : les fichiers non vides de l'image (un modèle de 0 octet est un modèle absent). */
export function checkOfficeTemplates(paths: readonly string[]): CheckResult {
  const missing = OFFICE_TEMPLATES.filter(
    (name) => !paths.some((path) => path.endsWith(`${OFFICE_TEMPLATES_DIR}${name}`)),
  );
  return result('modèles de documents vierges', missing);
}

/**
 * Lancé dans l'image `core` : un PDF reçoit un mot de passe (D-115), puis le perd. Couvre `qpdf`, le shell et les
 * limites qu'ils posent, qui ne sont pas ceux des tests.
 */
export const PDF_ROUND_TRIP = `
const { runCipher } = await import('/app/modules/drive/src/infra/document-cipher.ts');
const objects = ['<</Type/Catalog/Pages 2 0 R/Lang(fr-FR)>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
  '<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Resources<<>>>>'];
let text = '%PDF-1.7\\n';
const rows = objects.map((object, i) => {
  const at = String(text.length).padStart(10, '0');
  text += (i + 1) + ' 0 obj\\n' + object + '\\nendobj\\n';
  return at + ' 00000 n \\n';
});
text += 'xref\\n0 4\\n0000000000 65535 f \\n' + rows.join('') +
  'trailer\\n<</Size 4/Root 1 0 R>>\\nstartxref\\n' + text.length + '\\n%%EOF\\n';
const change = async (action, bytes) => Buffer.from(await runCipher(
  { action, kind: 'pdf', bytes: Uint8Array.from(bytes), password: 'une phrase été longue' }));
const locked = await change('protect', Buffer.from(text));
const plain = await change('unprotect', locked);
console.log('clair avec mot de passe :', locked.includes('fr-FR'), '; sans :', plain.includes('fr-FR'));
`;
const ROUND_TRIP_DONE = 'clair avec mot de passe : false ; sans : true';

export function checkPdfPassword(run: { status: number | null; output: string }): CheckResult {
  const works = run.status === 0 && run.output.trim() === ROUND_TRIP_DONE;
  return result(
    'mot de passe d’un PDF',
    works ? [] : [run.output.slice(0, 300) || 'aucune sortie'],
  );
}

/**
 * Lancée sans configuration, l'app charge tout son code puis s'arrête avec le code 1
 * et le journal « configuration invalide » : preuve que le démarrage par Node fonctionne.
 */
export function checkConfigErrorExit(run: { status: number | null; output: string }): CheckResult {
  const problems: string[] = [];
  if (run.status !== 1) problems.push(`code de sortie ${String(run.status)} au lieu de 1`);
  if (!run.output.includes('"msg":"configuration invalide"')) {
    problems.push(`journal « configuration invalide » absent : ${run.output.slice(0, 300)}`);
  }
  return result('démarrage sans configuration', problems);
}

/** En-têtes de production de l'image web, la CSP identique à celle de apps/web/csp.ts. */
const REQUIRED_WEB_HEADERS = [
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'cross-origin-opener-policy',
  'permissions-policy',
] as const;

export function checkWebHeaders(
  headers: Readonly<Record<string, string | undefined>>,
  expectedCsp: string,
): CheckResult {
  const problems: string[] = [];
  if (headers['content-security-policy'] !== expectedCsp) {
    problems.push(
      `content-security-policy différente : ${JSON.stringify(headers['content-security-policy'])}`,
    );
  }
  for (const name of REQUIRED_WEB_HEADERS) {
    if (headers[name] === undefined || headers[name] === '') problems.push(`${name} absent`);
  }
  if (
    headers['x-content-type-options'] !== undefined &&
    headers['x-content-type-options'] !== 'nosniff'
  ) {
    problems.push('x-content-type-options différent de nosniff');
  }
  // D-94 : seulement sur les pages de visionneuse, l'éditeur Office en souffre.
  if (headers['origin-agent-cluster'] !== undefined) {
    problems.push('origin-agent-cluster présent sur l’appli');
  }
  if (headers.server !== undefined) problems.push(`server présent (${headers.server})`);
  return result('en-têtes de sécurité', problems);
}

export function checkStatus(name: string, actual: number, expected: number): CheckResult {
  return result(
    name,
    actual === expected ? [] : [`statut ${String(actual)} au lieu de ${String(expected)}`],
  );
}

/**
 * Une ressource absente sous /assets : 404, mêmes en-têtes de sécurité que le reste, et jamais
 * mise en cache longue durée (pendant un déploiement, la 404 resterait collée un an).
 */
export function checkMissingAsset(
  status: number,
  headers: Readonly<Record<string, string | undefined>>,
  expectedCsp: string,
): CheckResult {
  const problems: string[] = [];
  if (status !== 404) problems.push(`statut ${String(status)} au lieu de 404`);
  const secure = checkWebHeaders(headers, expectedCsp);
  if (!secure.ok) problems.push(secure.detail);
  if (headers['cache-control']?.includes('immutable') === true) {
    problems.push(`cache-control ${headers['cache-control']} : une 404 ne doit pas être immutable`);
  }
  return result('ressource /assets absente', problems);
}

/**
 * En-têtes du site de l'éditeur (D-85) : HSTS et pas de `server` sur la page comme sur un refus, et
 * l'interface pour seule page qui encadre l'éditeur.
 */
export function checkOfficeSite(
  page: Readonly<Record<string, string | undefined>>,
  refused: Readonly<Record<string, string | undefined>>,
  appOrigin: string,
): CheckResult {
  const problems: string[] = [];
  for (const [name, headers] of Object.entries({ page, refus: refused })) {
    if ((headers['strict-transport-security'] ?? '') === '') problems.push(`${name} : pas de HSTS`);
    if (headers['x-content-type-options'] !== 'nosniff') problems.push(`${name} : pas de nosniff`);
    if (headers.server !== undefined) problems.push(`${name} : server présent`);
  }
  if (page['content-security-policy']?.includes(`frame-ancestors ${appOrigin}`) !== true) {
    problems.push(`page : CSP ${String(page['content-security-policy'])}`);
  }
  return result('éditeur : en-têtes de sécurité', problems);
}

/** Le conteneur web refuse de démarrer (code 1) et nomme la variable en cause (D-50). */
export function checkRefusedStart(
  name: string,
  run: { status: number | null; output: string },
  variable: string,
): CheckResult {
  const problems: string[] = [];
  if (run.status !== 1) problems.push(`code de sortie ${String(run.status)} au lieu de 1`);
  if (!run.output.includes(variable)) {
    problems.push(`message sans ${variable} : ${run.output.slice(0, 300)}`);
  }
  return result(name, problems);
}

/** /config.json : le JSON attendu, en application/json, jamais en cache (D-50). */
export function checkRuntimeConfig(
  status: number,
  headers: Readonly<Record<string, string | undefined>>,
  body: unknown,
  expected: Readonly<Record<string, string | boolean>>,
): CheckResult {
  const problems: string[] = [];
  if (status !== 200) problems.push(`statut ${String(status)} au lieu de 200`);
  if (headers['cache-control'] !== 'no-store') {
    problems.push(`cache-control ${String(headers['cache-control'])} au lieu de no-store`);
  }
  if (headers['content-type']?.startsWith('application/json') !== true) {
    problems.push(`content-type ${String(headers['content-type'])}`);
  }
  if (JSON.stringify(body) !== JSON.stringify(expected)) {
    problems.push(`contenu inattendu : ${JSON.stringify(body)}`);
  }
  return result('configuration /config.json', problems);
}

/** Traces du code de licence Enterprise (SEL), qui n'existent que sous la fonction `enterprise`. */
const ENTERPRISE_MARKERS = [
  'license.stalw.art/api/license',
  'Attempting to renew Enterprise license',
] as const;

/** Le binaire Stalwart ne contient pas le code de licence Enterprise (D-59). */
export function checkNoEnterpriseCode(binary: string): CheckResult {
  const found = ENTERPRISE_MARKERS.filter((marker) => binary.includes(marker));
  return {
    name: 'code Enterprise absent',
    ok: found.length === 0,
    detail: found.length === 0 ? 'aucune trace' : `traces : ${found.join(', ')}`,
  };
}

/** Règles antispam de l'image (F24) : présentes, et d'empreinte épinglée (`SPAM_RULES_SHA256`). */
export function checkSpamRules(file: Buffer | null, sha256: string): CheckResult {
  if (file === null) {
    return { name: 'règles antispam', ok: false, detail: 'fichier absent' };
  }
  const actual = createHash('sha256').update(file).digest('hex');
  return {
    name: 'règles antispam',
    ok: actual === sha256,
    detail: actual === sha256 ? sha256.slice(0, 12) : `attendu ${sha256}, obtenu ${actual}`,
  };
}

/** `stalwart --version` répond la version épinglée. */
export function checkStalwartVersion(
  run: { status: number | null; output: string },
  tag: string,
): CheckResult {
  const expected = tag.replace(/^v/, '');
  const ok =
    run.status === 0 && new RegExp(`\\b${expected.replaceAll('.', '\\.')}\\b`).test(run.output);
  return {
    name: 'version de Stalwart',
    ok,
    detail: ok ? expected : `attendu ${expected}, obtenu ${JSON.stringify(run.output.trim())}`,
  };
}

/** En-têtes de toute réponse de /v/, erreurs comprises (D-95) ; la CSP est comparée au caractère près. */
const VIEWER_HEADERS = {
  'referrer-policy': 'no-referrer',
  'origin-agent-cluster': '?1',
  'access-control-allow-origin': '*',
  'x-content-type-options': 'nosniff',
} as const;

export function checkViewerResponse(
  name: string,
  response: { status: number; headers: Readonly<Record<string, string | undefined>> },
  expectedStatus: number,
  expectedCsp: string,
): CheckResult {
  const { status, headers } = response;
  const problems: string[] = [];
  if (status !== expectedStatus) {
    problems.push(`statut ${String(status)} au lieu de ${String(expectedStatus)}`);
  }
  if (headers['content-security-policy'] !== expectedCsp) {
    problems.push(
      `content-security-policy : ${JSON.stringify(headers['content-security-policy'])}`,
    );
  }
  for (const [header, value] of Object.entries(VIEWER_HEADERS)) {
    if (headers[header] !== value) problems.push(`${header} : ${String(headers[header])}`);
  }
  for (const header of ['access-control-allow-credentials', 'set-cookie', 'server']) {
    if (headers[header] !== undefined) problems.push(`${header} présent`);
  }
  return result(`visionneuse : ${name}`, problems);
}

/** Adresse du script d'entrée de l'appli. Un script pris au hasard peut passer sous les 512 octets que Caddy exige. */
export function mainScript(files: readonly string[]): string | undefined {
  return files.find((file) => /^\/srv\/assets\/main-[^/]+\.js$/.test(file))?.slice('/srv'.length);
}

/** En-têtes qui changent légitimement avec la compression. */
const ENCODING_HEADERS = new Set([
  ...['content-encoding', 'content-length', 'transfer-encoding', 'accept-ranges'],
  ...['etag', 'vary', 'date'],
]);

/**
 * Réponse compressée d'un fichier : gzip seulement (zstd coûte trop de mémoire à web, plafonné à 128 Mio),
 * `Vary` et `ETag` présents, et aucun en-tête de la réponse simple perdu ni changé (CSP, cache…).
 */
export function checkCompressed(
  name: string,
  plain: Readonly<Record<string, string | undefined>>,
  compressed: Readonly<Record<string, string | undefined>>,
): CheckResult {
  const problems: string[] = [];
  if (compressed['content-encoding'] !== 'gzip') {
    problems.push(`content-encoding : ${String(compressed['content-encoding'])}`);
  }
  if (!/accept-encoding/i.test(compressed.vary ?? '')) problems.push('vary sans Accept-Encoding');
  if (!compressed.etag) problems.push('etag absent');
  for (const [header, value] of Object.entries(plain)) {
    if (!ENCODING_HEADERS.has(header) && compressed[header] !== value) {
      problems.push(`${header} différent de la réponse simple`);
    }
  }
  return result(`compression : ${name}`, problems);
}

/** Port 8082 (D-95) : aucun journal des demandes, qui porterait ce que l'adresse ou les en-têtes disent. */
export function checkNoRequestLog(logs: string, marker: string): CheckResult {
  return result(
    'visionneuse : aucune demande dans le journal',
    logs.includes(marker) ? [`« ${marker} » est dans le journal du conteneur`] : [],
  );
}
