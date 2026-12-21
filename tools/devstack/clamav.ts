// ClamAV dans la pile de dev (tâche 5 du plan 1.3, D-88, D-96) : `clamd` avec les signatures de test du dépôt.
// Les signatures officielles ne servent qu'au poste (pnpm dev:clamav:signatures, pnpm test:antivirus:corpus) :
// la CI ne les télécharge jamais.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLAMAV_IMAGE,
  CLAMD_SETTINGS,
  eicar,
  scanBuffer,
  writeTestSignatures,
} from '@newgate/testing';
import { LOCAL_DIR, ROOT } from './dev-env.ts';

export { CLAMAV_IMAGE, CLAMD_SETTINGS };

export const DEV_CLAMAV = {
  /** Port publié sur 127.0.0.1 (le réseau interne `scan` des instances n'a pas d'équivalent en dev). */
  port: 13310,
  url: 'tcp://127.0.0.1:13310',
  /** Signatures de test lues par `clamd` (recréées par pnpm dev:infra), hors Git. */
  signaturesDir: join(LOCAL_DIR, 'clamav-test-signatures'),
  /** Même dossier, vu depuis `infra/compose/dev.yml`. */
  signaturesCompose: './.local/clamav-test-signatures',
  /** Signatures officielles téléchargées par `freshclam` sur le poste, hors Git. */
  officialDir: join(LOCAL_DIR, 'clamav-db'),
} as const;

/** Lit un `clamd.conf` : une ligne `Clé valeur` par réglage, `#` pour les commentaires. */
export function parseClamdConf(text: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const space = trimmed.indexOf(' ');
    if (space === -1) throw new Error(`clamd.conf : réglage sans valeur : ${trimmed}`);
    settings[trimmed.slice(0, space)] = trimmed.slice(space + 1).trim();
  }
  return settings;
}

/** Écrit les signatures de test lues par `clamd` dans la pile (EICAR généré, signature maison). */
export function prepareClamavSignatures(dir: string = DEV_CLAMAV.signaturesDir): void {
  writeTestSignatures(dir);
}

/** `clamd` de la pile détecte EICAR sous le nom de test, sinon la pile n'est pas saine. */
export async function clamdProbe(url: string = DEV_CLAMAV.url): Promise<void> {
  const reply = await scanBuffer(url, eicar(), 15_000);
  if (!/^stream: NewGate\.Test\.EICAR(\.UNOFFICIAL)? FOUND$/.test(reply)) {
    throw new Error(`clamd ne détecte pas EICAR : ${reply}`);
  }
}

/** Arguments de `docker run` de l'actualisation ponctuelle des signatures officielles (poste seulement). */
export function freshclamDockerArgs(user: { uid: number; gid: number }): string[] {
  return [
    'run',
    '--rm',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--user',
    `${String(user.uid)}:${String(user.gid)}`,
    '--entrypoint',
    'freshclam',
    '-v',
    `${DEV_CLAMAV.officialDir}:/var/lib/clamav`,
    '-v',
    `${join(ROOT, 'infra', 'services', 'clamav', 'freshclam.conf')}:/etc/clamav/freshclam.conf:ro`,
    CLAMAV_IMAGE,
    '--config-file=/etc/clamav/freshclam.conf',
  ];
}

/** `freshclam` une fois, vers `infra/compose/.local/clamav-db`. Retourne le code de sortie. */
export function updateOfficialSignatures(): number {
  mkdirSync(DEV_CLAMAV.officialDir, { recursive: true });
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  return spawnSync('docker', freshclamDockerArgs({ uid, gid }), { stdio: 'inherit' }).status ?? 1;
}
