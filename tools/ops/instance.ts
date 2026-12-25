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
  'collabora',
  // Antivirus (D-88) : analyse et signatures.
  'clamd',
  'freshclam',
] as const;
export type Service = (typeof SERVICES)[number];

/**
 * Sous-réseau du réseau interne groupware (core, Stalwart, émetteur), fixé pour que Stalwart exempte
 * core de ses limites par adresse (D-66). Hors des réserves par défaut de Docker (172.17-31/16,
 * 192.168/16) ; à changer dans instance.yaml s'il chevauche un réseau du serveur.
 */
export const DEFAULT_GROUPWARE_SUBNET = '10.213.66.0/28';

/** Sous-réseau de mail-out (D-73) : Unbound en .2, Stalwart en .3, filtrés sur l'hôte. */
export const DEFAULT_MAIL_OUT_SUBNET = '10.213.79.0/28';

/** Sous-réseau de scan-out (D-88) : freshclam en .2, seul à sortir, filtré sur l'hôte (scan-host.sh). */
export const DEFAULT_SCAN_OUT_SUBNET = '10.213.80.0/28';

/** Entrées TCP de Traefik, une par port du mail : smtp publique, les autres privées (D-82). */
export const DEFAULT_MAIL_ENTRYPOINTS = {
  smtp: 'smtp',
  submissions: 'submissions',
  submission: 'submission',
  imaps: 'imaps',
};
export type MailEntrypoint = keyof typeof DEFAULT_MAIL_ENTRYPOINTS;

/** Adresse IPv4 dans un sous-réseau (CIDR) : les deux sont déjà validés. */
function inSubnet(ip: string, cidr: string): boolean {
  const toInt = (value: string) =>
    value.split('.').reduce((sum, octet) => sum * 256 + Number(octet), 0);
  const [network = '', bits = '32'] = cidr.split('/');
  const size = 2 ** (32 - Number(bits));
  return Math.floor(toInt(ip) / size) === Math.floor(toInt(network) / size);
}

/** Bloc aligné sur son masque, d'au plus /29 : la passerelle, Unbound et Stalwart y tiennent. */
function isSmallSubnet(cidr: string): boolean {
  const [ip = '', bits = ''] = cidr.split('/');
  const prefix = Number(bits);
  if (prefix < 16 || prefix > 29) return false;
  const value = ip.split('.').reduce((sum, byte) => sum * 256 + Number(byte), 0);
  return value % 2 ** (32 - prefix) === 0;
}

export const DEFAULT_MEMORY: Record<Service, string> = {
  // Mesuré : 64m ne tenait pas 48 demandes compressées à la fois sur l'interface.
  web: '128m',
  // Dont 192 Mio au plus pour l'assainissement des messages (D-77), dans un fil à part.
  core: '512m',
  worker: '256m',
  keycloak: '768m',
  postgres: '512m',
  seaweedfs: '512m',
  // Agenda et contacts (D-66) : valeur à confirmer par la mémoire au repos de la répétition.
  stalwart: '384m',
  // Éditeur Office (D-84), tmpfs compris ; sans effet sans hosts.office.
  collabora: '1536m',
  // Antivirus (D-88) : pic mesuré 1 119 Mio anonymes sur une archive de 946 Mo, rechargement non concurrent.
  clamd: '1536m',
  // Mise à jour des signatures avec TestDatabases no : pic mesuré 120 Mio.
  freshclam: '256m',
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
const entrypoint = z.string().regex(NAME, 'nom d’entrée Traefik attendu');
const memory = z.string().regex(MEMORY, 'taille Docker attendue (ex. 384m, 1g)');

const EMAIL = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}@[^@]+$/;
const KEYCLOAK_USERNAME = /^[a-z0-9][a-z0-9._@-]{0,254}$/;

// Mail (D-73, D-74) : domaines des adresses lisibles, adresses par utilisateur Keycloak, sortie.
const mailSchema = z.strictObject({
  domains: z.strictObject({
    primary: host,
    secondary: z.array(host).default([]),
  }),
  addresses: z
    .record(
      z.string().regex(KEYCLOAK_USERNAME, 'nom d’utilisateur Keycloak attendu'),
      z.array(z.string().regex(EMAIL, 'adresse électronique attendue')),
    )
    .default({}),
  // Tenants dont les membres peuvent créer des adresses dans l'appli (D-105).
  openTo: z.array(z.uuid('identifiant de tenant attendu').toLowerCase()).default([]),
  // Boîte (mail, agenda et contacts) au-delà de laquelle mail-host.sh alerte, en Go (D-119).
  spaceAlertGb: z.number().int().min(1).max(100_000).default(20),
  outbound: z
    .discriminatedUnion(
      'mode',
      [
        z.strictObject({ mode: z.literal('direct') }),
        // Relais : TLS implicite et authentification exigés (D-73) ; le mot de passe est un
        // fichier du dossier de secrets, jamais ici.
        z.strictObject({
          mode: z.literal('relay'),
          host,
          port: z.number().int().min(1).max(65_535).default(465),
          username: z.string().regex(NAME, 'identifiant du relais attendu'),
        }),
      ],
      { error: 'mode de sortie attendu : direct ou relay' },
    )
    .default({ mode: 'direct' }),
});

const schema = z
  .strictObject({
    profile: z.enum(PROFILES, `profil inconnu ; profils connus : ${PROFILES.join(', ')}`),
    // dav : CalDAV et CardDAV (D-63), sur leur propre hôte, distinct de l'appli et de Keycloak.
    hosts: z
      // content : aperçus (D-94) et messages (D-77) ; exigé avec la section mail, facultatif sinon.
      // mail : nom public du serveur (MX, PTR, EHLO, D-82), exigé de même.
      .strictObject({
        app: host,
        auth: host,
        dav: host,
        content: host.optional(),
        mail: host.optional(),
        // office : éditeur Office (D-85) ; sans lui, la stack n'a pas d'éditeur.
        office: host.optional(),
      })
      .refine((h) => h.dav !== h.app && h.dav !== h.auth, {
        path: ['dav'],
        error: 'hôte distinct de app et de auth attendu',
      })
      .refine((h) => h.content === undefined || ![h.app, h.auth, h.dav].includes(h.content), {
        path: ['content'],
        error: 'hôte distinct de app, de auth et de dav attendu',
      })
      .refine((h) => h.mail === undefined || ![h.app, h.auth, h.dav, h.content].includes(h.mail), {
        path: ['mail'],
        error: 'nom public distinct des autres hôtes attendu',
      })
      .refine(
        (h) =>
          h.office === undefined || ![h.app, h.auth, h.dav, h.content, h.mail].includes(h.office),
        { path: ['office'], error: 'hôte distinct de tous les autres attendu' },
      ),
    traefik: z
      .strictObject({
        network: z.string().regex(NAME, 'nom de réseau Docker attendu'),
        entrypoint,
        // Option TLS de Traefik qui impose TLS 1.3 (critère de la 1.2) : obligatoire.
        tlsOptions: z.string().regex(NAME, 'nom d’option TLS Traefik attendu (TLS 1.3)'),
        hstsSeconds: z.number().int().min(86_400, 'au moins un jour (86400)'),
        mailEntrypoints: z
          .strictObject({
            smtp: entrypoint.default(DEFAULT_MAIL_ENTRYPOINTS.smtp),
            submissions: entrypoint.default(DEFAULT_MAIL_ENTRYPOINTS.submissions),
            submission: entrypoint.default(DEFAULT_MAIL_ENTRYPOINTS.submission),
            imaps: entrypoint.default(DEFAULT_MAIL_ENTRYPOINTS.imaps),
          })
          .default(DEFAULT_MAIL_ENTRYPOINTS),
        // Certificats de Traefik (stockage ACME), d'où mail-host.sh exporte celui de Stalwart (D-82).
        acmeFile: absolute.optional(),
      })
      .refine((t) => new Set([t.entrypoint, ...Object.values(t.mailEntrypoints)]).size === 5, {
        path: ['mailEntrypoints'],
        error: 'entrées Traefik distinctes attendues',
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
    mailOutSubnet: z
      .string()
      .refine(
        (cidr) => isPrivateIpv4Cidr(cidr) && isSmallSubnet(cidr),
        'bloc CIDR privé (RFC 1918) de /16 à /29, aligné sur son masque, attendu',
      )
      .default(DEFAULT_MAIL_OUT_SUBNET),
    scanOutSubnet: z
      .string()
      .refine(
        (cidr) => isPrivateIpv4Cidr(cidr) && isSmallSubnet(cidr),
        'bloc CIDR privé (RFC 1918) de /16 à /29, aligné sur son masque, attendu',
      )
      .default(DEFAULT_SCAN_OUT_SUBNET),
    // Résolveur DNS amont de l'hôte, quand il n'est pas en bouclage : le seul que scan-out laisse joindre (D-88).
    scanResolver: z
      .ipv4('adresse IPv4 attendue')
      .refine(
        (ip) => !ip.startsWith('127.') && !ip.startsWith('0.'),
        'adresse hors bouclage attendue',
      )
      .optional(),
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
        collabora: memory.optional(),
        clamd: memory.optional(),
        freshclam: memory.optional(),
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
    mail: mailSchema.optional(),
  })
  .superRefine((instance, ctx) => {
    const mail = instance.mail;
    if (instance.mailOutSubnet === instance.groupwareSubnet) {
      ctx.addIssue({
        code: 'custom',
        path: ['mailOutSubnet'],
        message: 'sous-réseau distinct de groupwareSubnet attendu',
      });
    }
    if (
      instance.scanOutSubnet === instance.groupwareSubnet ||
      instance.scanOutSubnet === instance.mailOutSubnet
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['scanOutSubnet'],
        message: 'sous-réseau distinct de groupwareSubnet et de mailOutSubnet attendu',
      });
    }
    if (
      instance.scanResolver !== undefined &&
      inSubnet(instance.scanResolver, instance.scanOutSubnet)
    ) {
      // La passerelle du réseau est l'hôte : son trafic tombe sur la chaîne `input`, fermée à scan-out.
      ctx.addIssue({
        code: 'custom',
        path: ['scanResolver'],
        message: 'résolveur hors de scanOutSubnet attendu (la passerelle de ce réseau est l’hôte)',
      });
    }
    if (!mail) return;
    if (instance.hosts.content === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['hosts', 'content'],
        message: 'hôte de contenu attendu avec la section mail (D-77)',
      });
    }
    if (instance.hosts.mail === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['hosts', 'mail'],
        message: 'nom public du serveur de mail (MX) attendu avec la section mail (D-82)',
      });
    }
    if (instance.traefik.acmeFile === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['traefik', 'acmeFile'],
        message: 'stockage ACME de Traefik attendu avec la section mail (D-82)',
      });
    }
    const technical = instance.hosts.dav;
    if (mail.domains.primary === technical) {
      ctx.addIssue({
        code: 'custom',
        path: ['mail', 'domains', 'primary'],
        message: 'domaine distinct du domaine technique (hosts.dav) attendu',
      });
    }
    const seenDomains = new Set([mail.domains.primary, technical]);
    mail.domains.secondary.forEach((domain, index) => {
      if (seenDomains.has(domain)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mail', 'domains', 'secondary', index],
          message: 'domaine déjà déclaré (principal, secondaire ou technique)',
        });
      }
      seenDomains.add(domain);
    });
    const declared = new Set([mail.domains.primary, ...mail.domains.secondary]);
    const seenAddresses = new Set<string>();
    for (const [user, addresses] of Object.entries(mail.addresses)) {
      addresses.forEach((address, index) => {
        const path = ['mail', 'addresses', user, index];
        if (!EMAIL.test(address)) return; // déjà signalée par le schéma
        const normalized = address.toLowerCase();
        const domain = normalized.slice(normalized.indexOf('@') + 1);
        if (!declared.has(domain)) {
          ctx.addIssue({ code: 'custom', path, message: 'adresse hors des domaines déclarés' });
        } else if (seenAddresses.has(normalized)) {
          ctx.addIssue({ code: 'custom', path, message: 'adresse déjà attribuée sur l’instance' });
        }
        seenAddresses.add(normalized);
      });
    }
  });

export interface Instance {
  profile: (typeof PROFILES)[number];
  hosts: {
    app: string;
    auth: string;
    dav: string;
    content?: string | undefined;
    mail?: string | undefined;
    office?: string | undefined;
  };
  traefik: {
    network: string;
    entrypoint: string;
    tlsOptions: string;
    hstsSeconds: number;
    mailEntrypoints: Record<MailEntrypoint, string>;
    acmeFile?: string | undefined;
  };
  paths: { data: string; secretsDir: string };
  trustedProxies: string[];
  groupwareSubnet: string;
  mailOutSubnet: string;
  scanOutSubnet: string;
  /** Résolveur DNS amont de l'hôte (D-88), s'il n'est pas en bouclage. */
  scanResolver?: string | undefined;
  uid: number;
  gid: number;
  memory: Record<Service, string>;
  images: { registry: string; owner: string };
  sourceUrl: string;
  mail?: InstanceMail;
}

export interface InstanceMail {
  domains: { primary: string; secondary: string[] };
  /** Adresses lisibles par nom d'utilisateur Keycloak (D-74). */
  addresses: Record<string, string[]>;
  /** Tenants dont les membres peuvent créer des adresses (D-105). */
  openTo: string[];
  spaceAlertGb: number;
  outbound: { mode: 'direct' } | { mode: 'relay'; host: string; port: number; username: string };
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
  const { memory: overrides, mail, ...rest } = result.data;
  const memoryLimits = { ...DEFAULT_MEMORY };
  for (const service of SERVICES) {
    const value = overrides?.[service];
    if (value !== undefined) memoryLimits[service] = value;
  }
  return { ...rest, memory: memoryLimits, ...(mail ? { mail } : {}) };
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
