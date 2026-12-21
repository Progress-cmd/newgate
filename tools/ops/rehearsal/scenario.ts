// Répétition de restauration (tâche 7, pnpm ops:rehearse) : ce qui ne dépend pas de Docker.
// Instance de test (dossier temporaire au lieu de /srv, registre local, Traefik de la répétition),
// jeux de fichiers, d'événements et de contacts, empreintes des listes, relevé de la mémoire et lecture
// de verify-storage.
import { createHash } from 'node:crypto';
import { selectImages } from '../../images/images.ts';
import { parseInstance, type Instance } from '../instance.ts';
import type { NewgateImage } from '../stack/render.ts';
import { MAIL_DOMAIN } from './mail.ts';

export const REHEARSAL_HOSTS = {
  app: 'newgate.rehearsal.test',
  auth: 'auth.rehearsal.test',
  dav: 'dav.rehearsal.test',
  content: 'content.rehearsal.test',
  mail: 'mail.rehearsal.test',
  office: 'office.rehearsal.test',
};
export const REGISTRY_PORT = 25000;

/** Images que la répétition construit et publie : celles de la stack, sans la construction lente de Stalwart. */
export const REHEARSAL_IMAGES = selectImages([]).map((image) => image.name) as NewgateImage[];
export const TRAEFIK_PORT = 28443;
/** Réseau partagé du serveur : Traefik et les autres stacks, jamais NewGate (D-71). */
export const EDGE_NETWORK = 'newgate-rehearsal-edge';
/** Réseau dédié Traefik ↔ NewGate, interne (D-71), où Traefik a une adresse fixe. */
export const PROXY_NETWORK = 'newgate-rehearsal-proxy';
export const TRAEFIK_PROXY_IP = '10.213.78.2';

export function rehearsalInstance(opts: { root: string; uid: number; gid: number }): Instance {
  const instance = parseInstance({
    profile: 'traefik',
    hosts: REHEARSAL_HOSTS,
    traefik: {
      network: PROXY_NETWORK,
      entrypoint: 'private',
      tlsOptions: 'tls13@file',
      hstsSeconds: 15552000,
      acmeFile: `${opts.root}/acme.json`,
    },
    paths: { data: `${opts.root}/data/newgate`, secretsDir: `${opts.root}/secrets` },
    trustedProxies: [`${TRAEFIK_PROXY_IP}/32`],
    uid: opts.uid,
    gid: opts.gid,
    images: { registry: 'ghcr.io', owner: 'rehearsal' },
    sourceUrl: 'https://code.example.org/newgate',
    mail: {
      domains: { primary: MAIL_DOMAIN },
      addresses: { carol: [`carol@${MAIL_DOMAIN}`] },
    },
  });
  // Le registre local (localhost:<port>) n'est pas un nom d'hôte complet : la validation d'une vraie
  // instance le refuse, la répétition le remplace après coup.
  return {
    ...instance,
    images: { registry: `localhost:${String(REGISTRY_PORT)}`, owner: 'rehearsal' },
  };
}

export interface ProbeTarget {
  name: string;
  url: string;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Script sh d'un conteneur voisin, sur le réseau partagé (T21, D-71) : « control » s'il joint Traefik
 * (preuve que la sonde fonctionne), puis « reached <nom> » pour chaque service NewGate joint.
 */
export function neighbourProbe(targets: readonly ProbeTarget[], control: string): string {
  const lines = [`curl -sk -m 3 -o /dev/null ${shellQuote(control)} && echo control`];
  for (const t of targets) {
    lines.push(
      `curl -s -m 3 -o /dev/null ${shellQuote(t.url)} && echo ${shellQuote(`reached ${t.name}`)}`,
    );
  }
  return [...lines, 'true'].join('\n');
}

export function parseNeighbourProbe(output: string): { controlOk: boolean; reached: string[] } {
  const lines = output.split('\n').map((l) => l.trim());
  return {
    controlOk: lines.includes('control'),
    reached: lines.filter((l) => l.startsWith('reached ')).map((l) => l.slice('reached '.length)),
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

export interface EventSpec {
  owner: Owner;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

/** Période lue par la répétition (`GET /calendar/occurrences`, 62 jours au plus) : tous les événements y sont. */
export const EVENT_WINDOW = {
  from: '2027-03-01T00:00:00',
  to: '2027-04-01T00:00:00',
  timeZone: 'Europe/Paris',
} as const;

const TITLES = [
  (i: number) => `Réunion d'équipe ${String(i)}`,
  (i: number) => `会議 ${String(i)}`,
  (i: number) => `Συνάντηση ${String(i)}`,
  (i: number) => `Fête 🎉 ${String(i)}`,
  (i: number) => `Point hebdo ${String(i)}`,
];
// Du 1er au 20 mars : la journée entière du 20 finit le 21, dans la période.
const day = (i: number) => String(1 + (i % 20)).padStart(2, '0');
const nextDay = (i: number) => String(2 + (i % 20)).padStart(2, '0');

/** 40 événements : 20 pour alice, 20 pour bob, en mars 2027 ; un sur cinq sur la journée entière. */
export const EVENTS: readonly EventSpec[] = Array.from({ length: 40 }, (_, i) => {
  const allDay = i % 5 === 4;
  return {
    owner: i < 20 ? 'alice' : 'bob',
    title: TITLES[i % TITLES.length]?.(i) ?? `event-${String(i)}`,
    start: allDay ? `2027-03-${day(i)}` : `2027-03-${day(i)}T09:30:00`,
    end: allDay ? `2027-03-${nextDay(i)}` : `2027-03-${day(i)}T10:45:00`,
    allDay,
  };
});

export interface ContactSpec {
  owner: Owner;
  given: string;
  family: string;
  full: string;
  email: string;
}

const PEOPLE = [
  ['Zoé', 'Lefèvre'],
  ['Ἀλέξανδρος', 'Παπαδόπουλος'],
  ['Hana', '山田'],
  ['Ömer', 'Çelik'],
  ['Jean', 'Dupont'],
] as const;

/** 40 contacts : 20 pour alice, 20 pour bob. */
export const CONTACTS: readonly ContactSpec[] = Array.from({ length: 40 }, (_, i) => {
  const [given, family] = PEOPLE[i % PEOPLE.length] ?? ['Contact', 'Inconnu'];
  return {
    owner: i < 20 ? 'alice' : 'bob',
    given,
    family: `${family} ${String(i)}`,
    full: `${given} ${family} ${String(i)}`,
    email: `contact-${String(i)}@example.org`,
  };
});

/** Empreinte d'une liste, indépendante de l'ordre de ses lignes. */
export function fingerprint(lines: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([...lines].sort()))
    .digest('hex');
}

/** Ce qui manque à la liste restaurée, et ce qu'elle a en trop. */
export function compareListings(
  before: readonly string[],
  after: readonly string[],
): { missing: string[]; extra: string[] } {
  const kept = new Set(after);
  const known = new Set(before);
  return {
    missing: before.filter((line) => !kept.has(line)),
    extra: after.filter((line) => !known.has(line)),
  };
}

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

/**
 * Relevé `stat -c '%a %u:%g %n'` de l'étape 3 de docs/ops/restauration.md : ce qui n'a pas le mode et
 * le propriétaire attendus. Dossiers de données en 700, secrets en 600, sauf la clé de l'éditeur,
 * lue par Collabora seul (400, 1001).
 */
export function unexpectedModes(stat: string, owners: { data: string; secrets: string }): string[] {
  const lines = stat.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) return ['aucun fichier relevé'];
  const expected = (path: string) =>
    path.endsWith('/newgate-office-proof.pem')
      ? '400 1001:1001'
      : /\/data\/[^/]+\/(postgres|seaweedfs)$/.test(path)
        ? `700 ${owners.data}`
        : `600 ${owners.secrets}`;
  const wrong = lines.flatMap((line) => {
    const [mode = '', owner = '', path = ''] = line.split(' ');
    const want = expected(path);
    return `${mode} ${owner}` === want ? [] : [`${line} (attendu : ${want})`];
  });
  if (!lines.some((line) => line.endsWith('/newgate-office-proof.pem'))) {
    wrong.push('newgate-office-proof.pem absente');
  }
  return wrong;
}
