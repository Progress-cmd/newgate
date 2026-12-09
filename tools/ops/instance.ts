// Configuration d'une instance (D-49) : hôtes, chemins, réseau du proxy, plafonds de mémoire.
// Elle vit hors du dépôt public (ex. /srv/stacks/newgate/instance.yaml) et ne contient aucun secret :
// les secrets vont dans `paths.secretsDir`, un fichier (600) par service, tirés sur le serveur par le
// `secrets.sh` de la stack rendue (tools/ops/stack/secrets.ts).
// Les erreurs nomment la clé en cause, jamais la valeur reçue.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parse, YAMLParseError } from 'yaml';
import { z } from 'zod';
import { isPrivateIpv4Cidr } from '@newgate/platform';

export const PROFILES = ['traefik'] as const;
export const SERVICES = [
  'web',
  'core',
  'worker',
  'keycloak',
  'postgres',
  'seaweedfs',
  'stalwart',
] as const;
export type Service = (typeof SERVICES)[number];

/**
 * Sous-réseau du réseau interne groupware (core, Stalwart, émetteur), fixé pour que Stalwart exempte
 * core de ses limites par adresse (D-66). Hors des réserves par défaut de Docker (172.17-31/16,
 * 192.168/16) ; à changer dans instance.yaml s'il chevauche un réseau du serveur.
 */
export const DEFAULT_GROUPWARE_SUBNET = '10.213.66.0/28';

export const DEFAULT_MEMORY: Record<Service, string> = {
  web: '64m',
  core: '384m',
  worker: '256m',
  keycloak: '768m',
  postgres: '512m',
  seaweedfs: '512m',
  // Agenda et contacts (D-66) : valeur à confirmer par la mémoire au repos de la répétition.
  stalwart: '384m',
};

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/;
const MEMORY = /^[1-9][0-9]*[mg]$/;
const SECRET_KEY = /pass|pwd|secret|token|key$|credential|private|dsn|cookie|auth/i;
/** Clés du schéma dont le nom évoque un secret sans en être un. */
const NOT_SECRET = new Set(['hosts.auth', 'paths.secretsDir']);

/** Chemin absolu déjà normalisé, autre que la racine. */
function isSafeAbsolute(value: string): boolean {
  return (
    // Recopié dans des scripts lancés en root et dans des montages Docker : ni guillemet, ni $,
    // ni espace, ni saut de ligne, ni `:`.
    /^\/[A-Za-z0-9._/-]+$/.test(value) &&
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
  .refine(
    isSafeAbsolute,
    'chemin absolu normalisé attendu (lettres, chiffres, . _ - / ; ni /, ni .., ni / final)',
  );
const memory = z.string().regex(MEMORY, 'taille Docker attendue (ex. 384m, 1g)');

const schema = z.strictObject({
  profile: z.enum(PROFILES, `profil inconnu ; profils connus : ${PROFILES.join(', ')}`),
  // dav : CalDAV et CardDAV (D-63), sur leur propre hôte, distinct de l'appli et de Keycloak.
  hosts: z
    .strictObject({ app: host, auth: host, dav: host })
    .refine((h) => h.dav !== h.app && h.dav !== h.auth, {
      path: ['dav'],
      error: 'hôte distinct de app et de auth attendu',
    }),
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
  // Adresse fixe de Traefik sur le réseau proxy (D-71) : un sous-réseau ferait croire web, son voisin.
  trustedProxies: z
    .array(
      z
        .string()
        .refine(
          (cidr) => cidr.endsWith('/32') && isPrivateIpv4Cidr(cidr),
          'adresse privée (RFC 1918) de Traefik en /32 attendue (D-71)',
        ),
    )
    .min(1, 'adresse fixe de Traefik en /32 attendue (D-71)'),
  groupwareSubnet: z
    .string()
    .refine(isPrivateIpv4Cidr, 'bloc CIDR privé (RFC 1918) d’au plus /8 attendu')
    .default(DEFAULT_GROUPWARE_SUBNET),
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
      stalwart: memory.optional(),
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
  hosts: { app: string; auth: string; dav: string };
  traefik: { network: string; entrypoint: string; tlsOptions: string; hstsSeconds: number };
  paths: { data: string; secretsDir: string };
  trustedProxies: string[];
  groupwareSubnet: string;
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
