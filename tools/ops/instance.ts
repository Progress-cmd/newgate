// Configuration d'une instance (D-49) : hôtes, chemins, réseau du proxy, plafonds de mémoire.
// Elle vit hors du dépôt public (ex. /srv/stacks/newgate/instance.yaml) et ne contient aucun secret :
// les secrets vont dans `paths.secretsDir`, un fichier `newgate-<rôle>.env` (600) par rôle, produits par
// `pnpm ops:secrets`.
// Les erreurs nomment la clé en cause, jamais la valeur reçue.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';

export const PROFILES = ['traefik'] as const;
export const SERVICES = ['web', 'core', 'worker', 'keycloak', 'postgres', 'seaweedfs'] as const;
export type Service = (typeof SERVICES)[number];

export const DEFAULT_MEMORY: Record<Service, string> = {
  web: '64m',
  core: '384m',
  worker: '256m',
  keycloak: '768m',
  postgres: '512m',
  seaweedfs: '256m',
};

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/;
const MEMORY = /^[1-9][0-9]*[mg]$/;
const SECRET_KEY = /pass|pwd|secret|token|key$|credential|private|dsn|cookie|auth/i;
/** Clés du schéma dont le nom évoque un secret sans en être un. */
const NOT_SECRET = new Set(['hosts.auth', 'paths.secretsDir']);
/** Plages privées (RFC 1918) : seules sources de confiance pour X-Forwarded-For. */
const PRIVATE_RANGES: readonly [number, number][] = [
  [0x0a000000, 8],
  [0xac100000, 12],
  [0xc0a80000, 16],
];

/** Bloc CIDR IPv4 privé, d'au plus /8, inclus dans une plage RFC 1918. */
function isPrivateCidr(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
  if (match === null) return false;
  const [a, b, c, d, bits] = match.slice(1).map(Number) as [number, number, number, number, number];
  if (![a, b, c, d].every((n) => n <= 255) || bits < 8 || bits > 32) return false;
  const address = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  return PRIVATE_RANGES.some(([base, prefix]) => {
    if (bits < prefix) return false;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (address & mask) >>> 0 === base;
  });
}

/** Chemin absolu déjà normalisé, autre que la racine. */
function isSafeAbsolute(value: string): boolean {
  return (
    value.startsWith('/') &&
    value !== '/' &&
    !value.includes('\0') &&
    posix.normalize(value) === value.replace(/\/+$/, '') &&
    !value.endsWith('/')
  );
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

const host = z.string().regex(HOST, 'nom d’hôte complet attendu (ex. app.example.org)');
const absolute = z
  .string()
  .refine(isSafeAbsolute, 'chemin absolu normalisé attendu (ni /, ni .., ni / final)');
const memory = z.string().regex(MEMORY, 'taille Docker attendue (ex. 384m, 1g)');

const schema = z.strictObject({
  profile: z.enum(PROFILES, `profil inconnu ; profils connus : ${PROFILES.join(', ')}`),
  hosts: z.strictObject({ app: host, auth: host }),
  traefik: z.strictObject({
    network: z.string().regex(NAME, 'nom de réseau Docker attendu'),
    entrypoint: z.string().regex(NAME, 'nom d’entrée Traefik attendu'),
    // Option TLS de Traefik qui impose TLS 1.3 (critère de la 1.2) : obligatoire.
    tlsOptions: z.string().regex(NAME, 'nom d’option TLS Traefik attendu (TLS 1.3)'),
    hstsSeconds: z.number().int().min(86_400, 'au moins un jour (86400)'),
  }),
  paths: z
    .strictObject({ data: absolute, secretsDir: absolute })
    .refine((p) => !isInside(p.secretsDir, p.data) && !isInside(p.data, p.secretsDir), {
      path: ['secretsDir'],
      error: 'les secrets ne doivent ni contenir ni être dans le dossier de données',
    }),
  trustedProxies: z.array(
    z.string().refine(isPrivateCidr, 'bloc CIDR privé (RFC 1918) d’au plus /8 attendu'),
  ),
  uid: z.number().int().min(1, 'utilisateur non-root attendu'),
  gid: z.number().int().min(1, 'groupe non-root attendu'),
  memory: z
    .strictObject({
      web: memory.optional(),
      core: memory.optional(),
      worker: memory.optional(),
      keycloak: memory.optional(),
      postgres: memory.optional(),
      seaweedfs: memory.optional(),
    })
    .optional(),
  images: z.strictObject({
    registry: host,
    owner: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'propriétaire en minuscules attendu'),
  }),
  sourceUrl: z.url({ protocol: /^https$/, error: 'URL https:// attendue' }).refine((u) => {
    const url = new URL(u);
    return url.username === '' && url.password === '';
  }, 'URL sans identifiants attendue'),
});

export interface Instance {
  profile: (typeof PROFILES)[number];
  hosts: { app: string; auth: string };
  traefik: { network: string; entrypoint: string; tlsOptions: string; hstsSeconds: number };
  paths: { data: string; secretsDir: string };
  trustedProxies: string[];
  uid: number;
  gid: number;
  memory: Record<Service, string>;
  images: { registry: string; owner: string };
  sourceUrl: string;
}

export interface InstanceIssue {
  path: string;
  message: string;
}

export class InstanceError extends Error {
  readonly issues: InstanceIssue[];

  constructor(issues: InstanceIssue[]) {
    super(
      `configuration d'instance invalide :\n${issues.map((i) => `- ${i.path} : ${i.message}`).join('\n')}`,
    );
    this.name = 'InstanceError';
    this.issues = issues;
  }
}

/** Clés qui ressemblent à un secret, à n'importe quelle profondeur. */
function secretKeys(value: unknown, prefix: string[] = []): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = [...prefix, key];
    const name = path.join('.');
    return SECRET_KEY.test(key) && !NOT_SECRET.has(name) ? [name] : secretKeys(child, path);
  });
}

export function parseInstance(raw: unknown): Instance {
  const secrets = secretKeys(raw);
  if (secrets.length > 0) {
    throw new InstanceError(
      secrets.map((path) => ({
        path,
        message: 'secret interdit ici : à mettre dans le dossier de secrets (paths.secretsDir)',
      })),
    );
  }
  const result = schema.safeParse(raw, { reportInput: false });
  if (!result.success) {
    throw new InstanceError(
      result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.') || '(racine)',
        message: issue.message,
      })),
    );
  }
  const { memory: overrides, ...rest } = result.data;
  const memoryLimits = { ...DEFAULT_MEMORY };
  for (const service of SERVICES) {
    const value = overrides?.[service];
    if (value !== undefined) memoryLimits[service] = value;
  }
  return { ...rest, memory: memoryLimits };
}

export function loadInstance(file: string): Instance {
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, 'utf8'), { prettyErrors: false });
  } catch (error) {
    // Le message de `yaml` recopie la ligne fautive, qui peut contenir une valeur : on n'en garde
    // que la position.
    if (error instanceof YAMLParseError) {
      const [line, column] = error.linePos?.[0]
        ? [error.linePos[0].line, error.linePos[0].col]
        : [0, 0];
      throw new InstanceError([
        {
          path: '(fichier)',
          message: `YAML invalide (${error.code}), ligne ${String(line)}, colonne ${String(column)}`,
        },
      ]);
    }
    throw error;
  }
  return parseInstance(raw);
}
