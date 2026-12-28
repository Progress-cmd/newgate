// Collabora dans la pile de dev (D-84, D-85) : image, réglages, clé de preuve, sondes, démarrage.
// L'image et les réglages servent aussi à la stack d'instance (tools/ops/stack).
import { execFileSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { ClientRequest, RequestOptions } from 'node:http';
import { dirname, join } from 'node:path';
import { COMPOSE_FILE, dev, LOCAL_DIR, ROOT } from './dev-env.ts';

/** Collabora CODE 26.04.6.2, épinglée par empreinte (même valeur dans infra/compose/dev.yml). */
export const COLLABORA_IMAGE =
  'collabora/code@sha256:a2f5d4e88addd46033d8440f7a13b82f7e6fe444bf8c6b5a3eadc789f0b5342b';

/** Chemins ouverts au navigateur, importés par le Caddy de dev et par celui de l'image web. */
export const ALLOWLIST_FILE = join(ROOT, 'infra', 'services', 'office', 'allowlist.caddy');

/**
 * Réglages communs au dev et aux instances. Noms vérifiés dans le coolwsd.xml de l'image ; une clé
 * inconnue est ignorée sans erreur : les revérifier à chaque changement d'image.
 */
export const COLLABORA_PARAMS: readonly string[] = [
  // TLS porté par Caddy ; Collabora annonce quand même https et wss.
  '--o:ssl.enable=false',
  '--o:ssl.termination=true',
  // Avec `all`, l'écoute sur la boucle locale se limite à ::1.
  '--o:net.proto=IPv4',
  // Sans privilège, pas de montage : chaque document est isolé par Landlock et seccomp.
  '--o:mount_jail_tree=false',
  '--o:admin_console.enable=false',
  '--o:security.enable_macros_execution=false',
  // Aucune fenêtre d'accueil ni demande d'avis (D-84). Dans l'image CODE, `welcome.enable` est sans
  // effet : seul ce mode les retire. Il limite Collabora à 10 documents et 20 connexions à la fois.
  '--o:home_mode.enable=true',
  // `core` relaie l'éditeur (D-128) : son arrêt ferme tous les documents, et Collabora les abandonne
  // après ce nombre d'enregistrements refusés, un toutes les 1,25 s (mesuré). Par défaut 5, soit 10 s :
  // un redémarrage plus long perdait le texte. 120 laissent environ 2 min 30.
  '--o:per_document.limit_store_failures=120',
  // Aucun service extérieur.
  '--o:allow_update_popup=false',
  '--o:fetch_update_check=0',
  '--o:zotero.enable=false',
  '--o:document_signing.enable=false',
  // Dès `error`, un refus de l'hôte WOPI écrit l'adresse de la demande, jeton compris ; dès `warning`,
  // le nom du fichier aussi. Un navigateur peut demander un autre niveau, jusqu'à cette borne
  // (`notice` par défaut).
  '--o:logging.level=fatal',
  '--o:logging.most_verbose_level_settable_from_client=fatal',
  // Au démarrage, aucun document n'est ouvert : les erreurs restent lisibles. `trace` par défaut.
  '--o:logging.level_startup=warning',
  '--o:logging.anonymize.anonymize_user_data=true',
  // Seul l'hôte WOPI nommé par collaboraParams ; par défaut, le premier venu serait adopté.
  '--o:storage.wopi.alias_groups[@mode]=groups',
];

/** Ce qui change entre le dev et une instance. */
export interface CollaboraSite {
  /** Origine de l'appli, seule admise à encadrer l'éditeur. */
  appOrigin: string;
  /** Nom public de l'éditeur, avec son port s'il n'est pas 443. */
  publicHost: string;
  /** Adresse de core vue de Collabora. */
  wopiUrl: string;
  listen: 'any' | 'loopback';
}

/** Arguments complets du conteneur Collabora. */
export function collaboraParams(site: CollaboraSite): string[] {
  const host = 'storage.wopi.alias_groups.group[0].host';
  return [
    ...COLLABORA_PARAMS,
    `--o:net.listen=${site.listen}`,
    `--o:server_name=${site.publicHost}`,
    `--o:net.content_security_policy=frame-ancestors ${site.appOrigin}`,
    `--o:${host}=${site.wopiUrl}`,
    // Sans cet attribut, l'hôte est lu comme interdit.
    `--o:${host}[@allow]=true`,
  ];
}

export const DEV_OFFICE = {
  /** Écoute de Collabora sur l'hôte ; Caddy la publie sur l'hôte office. */
  internalUrl: 'http://127.0.0.1:9980',
  site: {
    appOrigin: `https://newgate.localhost:${dev.httpsPort}`,
    publicHost: `office.newgate.localhost:${dev.httpsPort}`,
    wopiUrl: 'http://127.0.0.1:3000',
    listen: 'loopback',
  },
  proofKeyFile: join(LOCAL_DIR, 'office', 'proof_key'),
} as const;

/** Plus grande image insérée, ou plus grand contenu collé (allowlist.caddy). */
export const MAX_INSERT_BYTES = 20 * 1024 * 1024;

export interface OfficeProbe {
  method: string;
  path: string;
  headers?: Record<string, string>;
  /** Taille du corps envoyé, en octets. */
  bodyBytes?: number;
  /** 403 : WebSocket que core refuse, faute de jeton (D-128) ; 400 : copie, collage ou image pour un document qu'il n'a pas ouvert. */
  expect: 200 | 400 | 403 | 404 | 413;
}

/**
 * En-têtes d'ouverture d'une WebSocket. Collabora refuse (403) une autre origine que la sienne, sauf
 * si l'adresse porte un jeton. La clé est celle de l'exemple de la RFC 6455.
 */
export const websocketHeaders = (origin: string) => ({
  origin,
  connection: 'keep-alive, Upgrade',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
});

/** Ce que le serveur de fichiers de Collabora traite avant de chercher un fichier, en GET et en POST. */
const FILE_SERVER_COMMANDS = [
  'fetch-settings-file',
  'fetch-settings-config',
  'upload-settings',
  'delete-settings-config',
  'fetch-models',
  'browser-logging',
] as const;

/**
 * Sondes de la liste blanche (D-85) : l'éditeur répond, le reste s'arrête au proxy (404), chemins
 * encodés ou détournés compris. `version` est l'empreinte lue dans la découverte,
 * `origin` celle de l'éditeur.
 */
export function officeProbes(version: string, origin: string): OfficeProbe[] {
  const files = `/browser/${version}`;
  const page = `${files}/cool.html`;
  const hex = (text: string) => Buffer.from(text).toString('hex');
  const blocked = [
    '/',
    '/robots.txt',
    '/hosting/discovery',
    '/hosting/capabilities',
    '/cool/convert-to',
    '/cool/convert-to/pdf',
    '/cool/getMetrics',
    '/cool/adminws',
    '/cool/adminws/',
    '/cool/media',
    '/cool/clipboard',
    '/cool/preview',
    '/cool/render-search-result',
    '/cool/',
    '/cool/ws/',
    '/cool/wsx',
    '/coolws/forkit',
    '/co/collab',
    '/settings/upload',
    '/wopi/files/x',
    '/browser/',
    files,
    `${files}/`,
    '/browser/dist/cool.html',
    '/browser/dist/admin/',
    '/browser/dist/admin/admin.html',
    `${files}/admin/`,
    `${files}/admin/admin.html`,
    `${files}/admin-bundle.js`,
    `${files}/adminIntegratorSettings.html`,
    // Autres pages : rien ne s'affiche hors de cool.html.
    `${files}/cool-preview.html`,
    `${files}/extensions/gas-wrapper.html`,
    `${files}/welcome/welcome.html`,
    // Fichiers sans usage dans l'éditeur, et relais vers un serveur distant.
    `${files}/strict.tsbuildinfo`,
    `${files}/remote/static/x.svg`,
    `${files}/x.js?x=/remote/static/x.svg`,
    // Commandes du serveur de fichiers, avec ou sans extension ajoutée.
    ...FILE_SERVER_COMMANDS.map((name) => `${files}/${name}`),
    `${files}/x.js/fetch-settings-file`,
    // Collabora décode cool/0x<hexa>/ où qu'il soit dans l'adresse, avant de choisir sa route.
    `/cool/0x${hex('x')}/ws`,
    `${files}/cool/0x${hex('../../hosting/discovery')}/x.js`,
    `${files}/cool/0x${hex('/fetch-settings-file?')}/x.js`,
    `${files}/cool/0X${hex('x')}/x.js`,
    `${files}/x.js?x=cool/0x${hex('x')}/`,
    // Chemins détournés : lettre encodée, encodage double, barres doubles, remontées, casse.
    `${files}/%61dminIntegratorSettings.html`,
    `${files}/%2561dminIntegratorSettings.html`,
    `${files}/ADMIN/admin.html`,
    `${files}//admin/admin.html`,
    `${files}//cool.html`,
    `${files}/./cool.html`,
    `${files}/../../hosting/discovery`,
    `${files}/%2e%2e/%2e%2e/hosting/discovery`,
    `${files}/..%2f..%2fhosting/discovery`,
    `${files}/%252e%252e/%252e%252e/hosting/discovery`,
    `${files}/..;/..;/hosting/discovery`,
    `${files}\\..\\..\\hosting\\discovery`,
    '//hosting/discovery',
    '/%68osting/discovery',
    '/cool//ws',
    '/cool/%77s',
    '/cool/ws/../adminws',
    '/cool/ws%2f..%2fadminws',
    '/cool/ws/..%2fgetMetrics',
    '//cool/convert-to',
    '/COOL/convert-to',
  ];
  // Copie du document ouvert : l'identifiant rendu par Collabora, et rien d'autre.
  const encoded =
    'http%3A%2F%2F127.0.0.1%3A3000%2Fwopi%2Ffiles%2F00000000-0000-7000-8000-000000000000';
  const copyId = `0x${'aB3'.repeat(20)}Zz`;
  const copyQuery = `?WOPISrc=${encoded}&compat=/ws`;
  const copy = `/cool/${encoded}/download/${copyId}`;
  const blockedCopies = [
    copy,
    `${copy}${copyQuery}&attachment=0`,
    `${copy}${copyQuery}&x=/0x41/`,
    `${copy}/x${copyQuery}`,
    `${copy.slice(0, -1)}${copyQuery}`,
    `${copy}a${copyQuery}`,
    `/cool/${encoded}/insertfile/${copyId}${copyQuery}`,
    `/cool/${encoded}/DOWNLOAD/${copyId}${copyQuery}`,
    `/cool/${encoded}/download/${copyId.slice(0, -2)}..${copyQuery}`,
    `/cool/0x${hex('x')}/download/${copyId}${copyQuery}`,
    `/cool/${encoded.replace('%2Ffiles%2F', '%2Fsettings%2F')}/download/${copyId}${copyQuery}`,
    `/cool/${encoded.replace('http', 'file')}/download/${copyId}${copyQuery}`,
    `/cool/${encoded}%3Fx/download/${copyId}${copyQuery}`,
    `/cool/download/${copyId}`,
    `/cool/convert-to/download/${copyId}${copyQuery}`,
  ];
  // Presse-papiers et image insérée : le document ouvert et sa clé, et rien d'autre.
  const clipboard = `/cool/clipboard?WOPISrc=${encoded}&ServerId=A0B1C2D3&ViewId=4`;
  const key = '&Tag=0123456789ABCDEF';
  const copied = '&MimeType=text/html,text/plain;charset=utf-8';
  const insert = `/cool/${encoded}/insertfile${copyQuery}`;
  const uploads = [
    `${clipboard}${key}&x=1`,
    `${clipboard}${key}${copied}`,
    `${clipboard}&Tag=0123`,
    `${clipboard.replace('ServerId', 'RouteToken')}${key}`,
    `${clipboard.replace('clipboard', 'clipboard/x')}${key}`,
    `${insert}&x=1`,
    `${insert}/../convert-to/pdf`,
    `/cool/insertfile${copyQuery}`,
    `/cool/${encoded}/renderfile${copyQuery}`,
    `/cool/convert-to/insertfile${copyQuery}`,
    `/cool/${encoded.replace('http', 'file')}/insertfile${copyQuery}`,
  ];
  const open = websocketHeaders(origin);
  const ws = '/cool/ws?WOPISrc=http%3A%2F%2Finconnu%2Fwopi%2Ffiles%2Fx';
  return [
    ...blocked.map((path): OfficeProbe => ({ method: 'GET', path, expect: 404 })),
    ...FILE_SERVER_COMMANDS.map((name): OfficeProbe => ({
      method: 'POST',
      path: `${files}/${name}`,
      expect: 404,
    })),
    ...blockedCopies.map((path): OfficeProbe => ({ method: 'GET', path, expect: 404 })),
    { method: 'POST', path: `${copy}${copyQuery}`, expect: 404 },
    { method: 'GET', path: `${copy}${copyQuery}`, bodyBytes: 100, expect: 404 },
    { method: 'GET', path: `${copy}${copyQuery}`, expect: 400 },
    ...uploads.map((path): OfficeProbe => ({ method: 'POST', path, bodyBytes: 100, expect: 404 })),
    { method: 'GET', path: `${clipboard}${key}&MimeType=text/html`, expect: 404 },
    { method: 'GET', path: `${clipboard}${key}${copied}`, bodyBytes: 100, expect: 404 },
    { method: 'PUT', path: `${clipboard}${key}`, bodyBytes: 100, expect: 404 },
    { method: 'GET', path: insert, expect: 404 },
    { method: 'PUT', path: insert, bodyBytes: 100, expect: 404 },
    { method: 'GET', path: `${clipboard}${key}${copied}`, expect: 400 },
    { method: 'GET', path: `${clipboard}${key}`, expect: 400 },
    ...[`${clipboard}${key}`, insert].flatMap((path): OfficeProbe[] => [
      { method: 'POST', path, bodyBytes: 100, expect: 400 },
      { method: 'POST', path, bodyBytes: MAX_INSERT_BYTES + 1, expect: 413 },
    ]),
    // Aide et raccourcis clavier : page sans script, lue par l'éditeur.
    { method: 'GET', path: `${files}/cool-help.html`, expect: 200 },
    { method: 'POST', path: `${files}/cool-help.html`, expect: 404 },
    { method: 'GET', path: `${files}/x/cool-help.html`, expect: 404 },
    { method: 'GET', path: `${files}/cool-help.html?x=1`, expect: 404 },
    { method: 'GET', path: page, expect: 200 },
    { method: 'GET', path: `${page}?lang=fr&WOPISrc=http%3A%2F%2Fcore%2Fwopi`, expect: 200 },
    { method: 'GET', path: `${files}/images/dark/lc_ok.svg`, expect: 200 },
    { method: 'GET', path: `${files}/global.js`, expect: 200 },
    // Un corps n'est admis que sur la page, sous 64 Kio : c'est le formulaire du jeton.
    { method: 'POST', path: page, bodyBytes: 100, expect: 200 },
    { method: 'POST', path: page, bodyBytes: 65_537, expect: 413 },
    { method: 'PUT', path: page, expect: 404 },
    { method: 'POST', path: `${files}/global.js`, expect: 404 },
    { method: 'GET', path: `${files}/global.js`, bodyBytes: 100, expect: 404 },
    // La WebSocket n'admet que son ouverture. Collabora garderait tout autre corps en mémoire.
    // Par core, qui refuse ce fichier et ce jeton absents (D-128).
    { method: 'GET', path: ws, headers: open, expect: 403 },
    { method: 'GET', path: ws, expect: 404 },
    { method: 'POST', path: ws, bodyBytes: 100, expect: 404 },
    { method: 'PUT', path: ws, bodyBytes: 100, expect: 404 },
    { method: 'POST', path: ws, headers: open, expect: 404 },
    { method: 'GET', path: ws, headers: { ...open, upgrade: 'h2c' }, expect: 404 },
    { method: 'GET', path: ws, headers: open, bodyBytes: 100, expect: 404 },
    {
      method: 'GET',
      path: ws,
      headers: { ...open, 'transfer-encoding': 'chunked' },
      bodyBytes: 100,
      expect: 404,
    },
  ];
}

/**
 * Statut d'une sonde, envoyée avec son chemin tel quel : `fetch` et `URL` normalisent `..` et
 * `%2e%2e`, ce qui masquerait un contournement. `send` vient de node:http ou de node:https.
 */
export function sendOfficeProbe(
  send: (options: RequestOptions) => ClientRequest,
  target: RequestOptions,
  probe: OfficeProbe,
): Promise<number> {
  const { method, path, headers = {}, bodyBytes = 0 } = probe;
  const length =
    bodyBytes === 0 || 'transfer-encoding' in headers ? {} : { 'content-length': bodyBytes };
  return new Promise((resolve, reject) => {
    const req = send({ ...target, method, path, headers: { ...headers, ...length } });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
    });
    // Après une réponse, le serveur peut couper l'envoi du corps : l'erreur ne compte plus.
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`${method} ${path} : délai dépassé`)));
    req.end(Buffer.alloc(bodyBytes, 'a'));
  });
}

/**
 * Sondes en échec contre un faux éditeur qui répond 200 à tout : un refus ne peut venir que de la liste
 * blanche. 400 et 403 ne viennent que du vrai éditeur et de core : smoke.ts les contrôle.
 */
export async function failedOfficeProbes(
  send: (options: RequestOptions) => ClientRequest,
  target: RequestOptions,
  probes: readonly OfficeProbe[],
): Promise<string[]> {
  const failed: string[] = [];
  for (const probe of probes) {
    const status = await sendOfficeProbe(send, target, probe);
    const expected = [400, 403].includes(probe.expect) ? 200 : probe.expect;
    if (status !== expected) failed.push(`${probe.method} ${probe.path} → ${String(status)}`);
  }
  return failed;
}

// --- Effets : appelés par office-up.ts (pnpm dev:office) et par smoke.ts. ---

/**
 * Crée la clé de preuve WOPI si elle manque ; n'écrase jamais un fichier présent. Sans clé valable,
 * Collabora démarre mais ne signe pas ses demandes : un fichier vide ou tronqué est donc refusé. La
 * clé est lisible par tous, car l'utilisateur du conteneur (1001) n'est pas celui du poste ; le
 * dossier, en 0700, la ferme aux autres comptes.
 */
export function ensureProofKey(file: string): boolean {
  mkdirSync(dirname(file), { recursive: true });
  chmodSync(dirname(file), 0o700);
  if (existsSync(file)) {
    try {
      createPrivateKey(readFileSync(file));
    } catch (error) {
      throw new Error(`proof key: ${file} is not a valid private key, remove it`, { cause: error });
    }
    return false;
  }
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  // Écrit à côté puis renommé : une interruption ne laisse jamais une clé tronquée.
  const partial = `${file}.${String(process.pid)}`;
  writeFileSync(partial, privateKey);
  chmodSync(partial, 0o644);
  renameSync(partial, file);
  return true;
}

const compose = (args: string[], stdio: 'inherit' | 'pipe') =>
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, '--profile', 'office', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', stdio, 'inherit'],
  });

/** Démarre Collabora et attend qu'il soit sain. Sans effet sur les autres services. */
export function startOffice(): void {
  compose(['up', '-d', '--wait', 'collabora'], 'inherit');
}

/** Vrai dès que le conteneur existe : un éditeur démarré puis tombé doit être signalé, pas ignoré. */
export function officeStarted(): boolean {
  return compose(['ps', '-a', '-q', 'collabora'], 'pipe').trim() !== '';
}
