// Configuration d'une instance (D-49) : hôtes, chemins, réseau du proxy, plafonds de mémoire.
// Elle vit hors du dépôt public (ex. /srv/stacks/newgate/instance.yaml) et ne contient aucun secret :
// les secrets vont dans le fichier `paths.secretsFile` (600), produit par `pnpm ops:secrets`.
// Les erreurs nomment la clé en cause, jamais la valeur reçue.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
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
const SECRET_KEY = /password|secret|token|passphrase|key$/i;
/** Clés du schéma dont le nom évoque un secret sans en être un. */
const NOT_SECRET = new Set(['paths.secretsFile']);

function isCidr(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
  if (match === null) return false;
  const [a, b, c, d, bits] = match.slice(1).map(Number) as [number, number, number, number, number];
  return [a, b, c, d].every((n) => n <= 255) && bits <= 32;
}

const host = z.string().regex(HOST, 'nom d’hôte complet attendu (ex. app.example.org)');
const absolute = z.string().regex(/^\/[^\0]*$/, 'chemin absolu attendu');
const memory = z.string().regex(MEMORY, 'taille Docker attendue (ex. 384m, 1g)');

const schema = z.strictObject({
  profile: z.enum(PROFILES, `profil inconnu ; profils connus : ${PROFILES.join(', ')}`),
  hosts: z.strictObject({ app: host, auth: host }),
  traefik: z.strictObject({
    network: z.string().regex(NAME, 'nom de réseau Docker attendu'),
    entrypoint: z.string().regex(NAME, 'nom d’entrée Traefik attendu'),
    tlsOptions: z.string().regex(NAME, 'nom d’option TLS Traefik attendu').optional(),
    hstsSeconds: z.number().int().min(86_400, 'au moins un jour (86400)'),
  }),
  paths: z.strictObject({ data: absolute, secretsFile: absolute }),
  trustedProxies: z.array(z.string().refine(isCidr, 'bloc CIDR IPv4 attendu (ex. 172.18.0.0/16)')),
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
  sourceUrl: z.url({ protocol: /^https$/, error: 'URL https:// attendue' }),
});

export interface Instance {
  profile: (typeof PROFILES)[number];
  hosts: { app: string; auth: string };
  traefik: {
    network: string;
    entrypoint: string;
    tlsOptions?: string | undefined;
    hstsSeconds: number;
  };
  paths: { data: string; secretsFile: string };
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
        message: `secret interdit ici : à mettre dans le fichier de secrets (paths.secretsFile)`,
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
  return parseInstance(parse(readFileSync(file, 'utf8')));
}
