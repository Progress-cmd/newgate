// Antivirus dans la répétition de restauration (D-88 à D-96) : ce qui ne dépend pas de Docker. La répétition ne
// télécharge jamais les signatures officielles : elle écrit celles de test dans le volume de `clamd` (D-96).
import { eicar } from '@newgate/testing';
import type { Owner } from './scenario.ts';

export interface ScanSample {
  owner: Owner;
  name: string;
  kind: 'eicar' | 'clean';
}

/**
 * Fichiers déposés pour le verdict : un EICAR (refusé au téléchargement, avant comme après la restauration) et des
 * fichiers sains. Le préfixe `analyse-` les écarte de `deleteOneBlob` (le contenu effacé directement dans S3).
 */
export const SCAN_SAMPLES: readonly ScanSample[] = [
  { owner: 'alice', name: 'analyse-eicar.txt', kind: 'eicar' },
  { owner: 'alice', name: 'analyse-sain-alice.txt', kind: 'clean' },
  { owner: 'bob', name: 'analyse-sain-bob.txt', kind: 'clean' },
];

/** Contenus « d'avant l'antivirus » : sans date de mise en file ni événement, que `deploy.sh` rattrape (D-93). */
export const LEGACY_NAMES: readonly string[] = [
  'analyse-ancien-1.txt',
  'analyse-ancien-2.txt',
  'analyse-ancien-3.txt',
];
/** Déposé pendant que `clamd` est arrêté : reste `pending`, sans entrée dans la file des échecs. */
export const OUTAGE_NAME = 'analyse-clamd-arrete.txt';
/** Vidé de la corbeille entre le vidage de la base et la copie de S3 (D-92). */
export const TRASH_NAME = 'analyse-corbeille.txt';

/** Nom de signature de test que le gestionnaire d'analyse écrit pour l'EICAR (avec ou sans `.UNOFFICIAL`). */
export const EXPECTED_SIGNATURE = /^NewGate\.Test\.EICAR(\.UNOFFICIAL)?$/;

/** Octets d'un fichier d'essai : l'EICAR de @newgate/testing, ou un texte qu'aucun antivirus ne signale. */
export function sampleBytes(sample: Pick<ScanSample, 'name' | 'kind'>): Buffer {
  return sample.kind === 'eicar'
    ? eicar()
    : Buffer.from(`Contenu sain de la répétition : ${sample.name}\n`.repeat(8));
}

interface ScannedItem {
  nodeId: string;
  scan: { status: string } | null;
}

/** Une ligne par fichier, triée : identifiant et statut d'analyse (`-` pour un dossier). */
export function scanLines(items: readonly ScannedItem[]): string[] {
  return items.map((item) => `${item.nodeId}\t${item.scan?.status ?? '-'}`).sort();
}

/** Fichiers qui n'ont pas encore de verdict. */
export const waitingScans = (items: readonly ScannedItem[]): number =>
  items.filter((item) => item.scan?.status === 'pending').length;

/** Refus d'un téléchargement : 409 et le type `/problems/file-infected` (RFC 9457). */
export function isInfectedProblem(status: number, body: string): boolean {
  if (status !== 409) return false;
  try {
    const { type } = JSON.parse(body) as { type?: unknown };
    return typeof type === 'string' && type.endsWith('/problems/file-infected');
  } catch {
    return false;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuids(ids: readonly string[]): string {
  if (ids.length === 0) throw new Error('aucun contenu');
  for (const id of ids) if (!UUID.test(id)) throw new Error(`pas un UUID : ${id.slice(0, 40)}`);
  return ids.map((id) => `'${id}'`).join(', ');
}

/**
 * Ramène des contenus à l'état d'avant l'antivirus (D-93) : `pending` sans date de mise en file ni événement, et le
 * rattrapage oublié pour tous les tenants. Lancé en superutilisateur de la répétition (RLS ignorée), worker arrêté.
 */
export function legacySql(blobIds: readonly string[]): string {
  const list = uuids(blobIds);
  return [
    `update drive.blobs set scan_queued_at = null where blob_id in (${list});`,
    `delete from drive.outbox where type in ('drive.blob.stored', 'drive.blob.rescan') and payload->>'blobId' in (${list});`,
    `delete from newgate_admin.data_migrations where module = 'drive' and name = 'scan-backfill';`,
  ].join('\n');
}

/** Horloge « injectée » : le contenu est en file depuis `minutes` minutes, pour l'alerte des 10 minutes. */
export function agedQueueSql(blobId: string, minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0)
    throw new Error(`minutes invalides : ${String(minutes)}`);
  return `update drive.blobs set scan_queued_at = now() - make_interval(mins => ${String(minutes)}) where blob_id in (${uuids([blobId])});`;
}

/**
 * Coupe un fichier de signatures au milieu de sa première ligne, comme un téléchargement interrompu : `clamd` ne sait
 * pas le relire (un fichier vide, lui, serait valide). Fait 3 de docs/notes/clamav-pdfjs-1.3.md.
 */
export function cutSignature(content: string): string {
  const line = content.split('\n')[0] ?? '';
  if (line.length < 8) throw new Error('fichier de signatures trop court pour être coupé');
  return line.slice(0, Math.floor(line.length / 2));
}

/**
 * `freshclam.conf` de la répétition : le miroir ne se résout jamais. Le service rendu démarre (réseau, utilisateur,
 * pare-feu : tout ce qu'on contrôle) mais ne télécharge rien : les signatures officielles ne sont jamais récupérées
 * par la CI (D-96), et un démarrage de `freshclam` les téléchargerait aussitôt.
 */
export function freshclamOffline(conf: string): string {
  if (!/^DatabaseMirror .+$/m.test(conf)) {
    throw new Error('freshclam.conf sans ligne DatabaseMirror : la répétition téléchargerait');
  }
  return conf.replace(/^DatabaseMirror .+$/m, 'DatabaseMirror rehearsal-offline.invalid');
}

/**
 * Seconde passe de `scan-host.sh health`, après la réparation. La répétition la lance sans root, en CI comme
 * ailleurs : `nft list table inet newgate_scan` y échoue (CAP_NET_ADMIN), et c'est le seul problème attendu, car le
 * pare-feu est vérifié à part (`sudo scan-host.sh check`). Rend ce qui s'écarte de cela, ou `undefined`. Un code 0
 * est refusé aussi : sans root, il voudrait dire que le contrôle du pare-feu ne contrôle plus rien.
 */
export function calmHealthMismatch(result: {
  status: number | null;
  stderr: string;
}): string | undefined {
  if (result.status !== 1) return `code ${String(result.status)} au lieu de 1`;
  if (/redémarrage/.test(result.stderr)) return 'nouveau redémarrage de clamd';
  // Ancrée : « 11 problème(s) » ou une autre ligne qui cite « 1 problème(s) » ne doit pas passer.
  if (!/^scan-host\.sh : 1 problème\(s\)/m.test(result.stderr))
    return 'autre chose que « 1 problème(s) »';
  if (!result.stderr.includes('pare-feu')) return 'le problème n’est pas celui du pare-feu';
  return undefined;
}

/** Ligne du résumé : mémoire de `clamd` et `freshclam`, dite basse parce que les signatures sont celles de test. */
export function scanMemoryNote(services: readonly { name: string; bytes: number }[]): string {
  const mib = (name: string): string => {
    const found = services.find((s) => s.name === `newgate-${name}`);
    return found === undefined
      ? `${name} absent`
      : `${name} ${String(Math.round(found.bytes / 1024 ** 2))} Mio`;
  };
  return `antivirus au repos : ${mib('clamd')}, ${mib('freshclam')} ; avec les signatures de test (quelques lignes) : valeur basse, sans rapport avec la mémoire des signatures officielles, à relever sur l'instance`;
}

/**
 * Script node (conteneur voisin de `clamd`, dans son espace réseau) : passe `PAYLOAD_B64` à `clamd` par `INSTREAM` et
 * imprime sa réponse. Même protocole que le worker : nINSTREAM, morceaux préfixés par leur longueur, morceau nul.
 */
export const INSTREAM_PROBE = `
const net = require('node:net');
const payload = Buffer.from(process.env.PAYLOAD_B64, 'base64');
const socket = net.connect({ host: process.env.CLAMD_HOST, port: Number(process.env.CLAMD_PORT), timeout: 15000 });
let reply = '';
socket.on('data', (chunk) => { reply += chunk.toString('latin1'); });
socket.on('error', () => { console.log(''); process.exit(0); });
socket.on('timeout', () => { socket.destroy(); });
socket.on('close', () => { console.log(reply); });
socket.on('connect', () => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(payload.length);
  socket.write(Buffer.concat([Buffer.from('nINSTREAM\\n'), head, payload, Buffer.alloc(4)]));
});
`;

/** Réponse de `clamd` lue sur la sortie du script : sans octet nul ni fin de ligne. */
export const parseInstreamReply = (output: string): string => output.replaceAll('\0', '').trim();
