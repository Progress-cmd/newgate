// Collabora dans la pile de dev (D-84, D-85) : image, réglages, clé de preuve, sondes, démarrage.
// L'image et les réglages servent aussi à la stack d'instance (tools/ops/stack).
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COMPOSE_FILE, dev, LOCAL_DIR, ROOT } from './dev-env.ts';
import type { Probe } from './stalwart.ts';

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
  // Aucun service extérieur.
  '--o:allow_update_popup=false',
  '--o:fetch_update_check=0',
  '--o:zotero.enable=false',
  '--o:document_signing.enable=false',
  // Le niveau de démarrage vaut `trace` par défaut, adresses des demandes comprises.
  '--o:logging.level=warning',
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

/**
 * Sondes de la liste blanche (D-85) : l'éditeur répond 200, le reste s'arrête au proxy (404), chemins
 * encodés ou détournés compris. `version` est l'empreinte lue dans la découverte.
 */
export function officeProbes(base: string, version: string): Probe[] {
  const files = `/browser/${version}`;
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
  return [
    ...blocked.map((path) => ({ url: `${base}${path}`, expect: 404 })),
    { url: `${base}${files}/cool.html`, expect: 200 },
    { url: `${base}${files}/cool.html?lang=fr&WOPISrc=http%3A%2F%2Fcore%2Fwopi`, expect: 200 },
    { url: `${base}${files}/images/dark/lc_ok.svg`, expect: 200 },
  ];
}

// --- Effets : appelés par office-up.ts (pnpm dev:office) et par smoke.ts. ---

/**
 * Crée la clé de preuve WOPI si elle manque ; ne l'écrase jamais. Sans elle, Collabora démarre mais ne
 * signe pas ses demandes. Le fichier est lisible par tous, car l'utilisateur du conteneur (1001) n'est
 * pas celui du poste ; le dossier, en 0700, le ferme aux autres comptes.
 */
export function ensureProofKey(file: string): boolean {
  mkdirSync(dirname(file), { recursive: true });
  chmodSync(dirname(file), 0o700);
  const existing = statSync(file, { throwIfNoEntry: false });
  if (existing !== undefined) {
    if (!existing.isFile()) throw new Error(`proof key: ${file} is not a file`);
    return false;
  }
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  writeFileSync(file, privateKey, { flag: 'wx' });
  chmodSync(file, 0o644);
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
