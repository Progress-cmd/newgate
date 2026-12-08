// Répétition de restauration (tâche 7, pnpm ops:rehearse) : ce qui ne dépend pas de Docker.
// Instance de test (dossier temporaire au lieu de /srv, registre local, Traefik de la répétition),
// jeu de fichiers, relevé de la mémoire et lecture de verify-storage.
import { selectImages } from '../../images/images.ts';
import { parseInstance, type Instance } from '../instance.ts';
import type { NewgateImage } from '../stack/render.ts';

export const REHEARSAL_HOSTS = { app: 'newgate.rehearsal.test', auth: 'auth.rehearsal.test' };
export const REGISTRY_PORT = 25000;

/** Images que la répétition construit et publie : celles de la stack, sans la construction lente de Stalwart. */
export const REHEARSAL_IMAGES = selectImages([]).map((image) => image.name) as NewgateImage[];
export const TRAEFIK_PORT = 28443;
export const EDGE_NETWORK = 'newgate-rehearsal-edge';
const EDGE_SUBNET = '10.213.77.0/24';

export function rehearsalInstance(opts: { root: string; uid: number; gid: number }): Instance {
  const instance = parseInstance({
    profile: 'traefik',
    hosts: REHEARSAL_HOSTS,
    traefik: {
      network: EDGE_NETWORK,
      entrypoint: 'private',
      tlsOptions: 'tls13@file',
      hstsSeconds: 15552000,
    },
    paths: { data: `${opts.root}/data/newgate`, secretsDir: `${opts.root}/secrets` },
    trustedProxies: [EDGE_SUBNET],
    uid: opts.uid,
    gid: opts.gid,
    images: { registry: 'ghcr.io', owner: 'rehearsal' },
    sourceUrl: 'https://code.example.org/newgate',
  });
  // Le registre local (localhost:<port>) n'est pas un nom d'hôte complet : la validation d'une vraie
  // instance le refuse, la répétition le remplace après coup.
  return {
    ...instance,
    images: { registry: `localhost:${String(REGISTRY_PORT)}`, owner: 'rehearsal' },
  };
}

export type Owner = 'alice' | 'bob';
export interface FileSpec {
  owner: Owner;
  name: string;
  size: number;
}

const MIB = 1024 * 1024;
const NAMES = [
  (i: number) => `rapport été ${String(i)}.txt`,
  (i: number) => `日本語の資料-${String(i)}.bin`,
  (i: number) => `Ελληνικά ${String(i)}.dat`,
  (i: number) => `fête 🎉 ${String(i)}.md`,
  (i: number) => `plain-${String(i)}.txt`,
];

/** 40 fichiers : 20 pour alice (tenant A), 20 pour bob (tenant B) ; vides, de 5 Mio ou de quelques Kio. */
export const FILES: readonly FileSpec[] = Array.from({ length: 40 }, (_, i) => ({
  owner: i < 20 ? 'alice' : 'bob',
  name: NAMES[i % NAMES.length]?.(i) ?? `file-${String(i)}`,
  size: i % 3 === 0 ? 0 : i % 3 === 1 ? 5 * MIB : 4096 + i,
}));

const UNITS: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  kB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
};

/** Partie utilisée de la colonne MemUsage de docker stats (« 123.5MiB / 512MiB »), en octets. */
export function parseMemUsage(value: string): number {
  const match = /^\s*([\d.]+)\s*([A-Za-z]+)\s*\//.exec(value);
  const unit = match?.[2] === undefined ? undefined : UNITS[match[2]];
  if (match?.[1] === undefined || unit === undefined) {
    throw new Error(`MemUsage illisible : ${value}`);
  }
  return Math.round(Number(match[1]) * unit);
}

export function memorySummary(services: readonly { name: string; bytes: number }[]): string {
  const mib = (bytes: number) => `${String(Math.round(bytes / MIB))} Mio`;
  const total = services.reduce((sum, s) => sum + s.bytes, 0);
  return [...services.map((s) => `${s.name}: ${mib(s.bytes)}`), `total: ${mib(total)}`].join('\n');
}

export interface StorageIssue {
  tenantId: string;
  blobId: string;
  problem: string;
}

/** Sortie de `admin verify-storage` : écarts en JSON sur stdout, résumé en dernière ligne de stderr. */
export function parseVerifyStorage(run: {
  status: number | null;
  stdout: string;
  stderr: string;
}): {
  status: number | null;
  checked: number;
  issues: StorageIssue[];
} {
  const summary = /(\d+) contenu\(s\) vérifié\(s\), (\d+) écart\(s\)/.exec(run.stderr);
  if (summary?.[1] === undefined) {
    throw new Error(
      `verify-storage sans résumé (code ${String(run.status)}) : ${run.stderr.trim()}`,
    );
  }
  const issues = run.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as StorageIssue);
  return { status: run.status, checked: Number(summary[1]), issues };
}
