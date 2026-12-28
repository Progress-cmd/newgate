// Assemblage des modules du socle : un pool par module (D-26), API des couches inférieures injectées.
import { AUTHZ_MIGRATIONS_DIR, type AuthzApi, createAuthzModule } from '@newgate/module-authz';
import {
  type CalendarApi,
  createCalendarModule,
  registerCalendarRoutes,
} from '@newgate/module-calendar';
import {
  type ContactsApi,
  createContactsModule,
  registerContactsRoutes,
} from '@newgate/module-contacts';
import {
  type EditorRelay,
  type EditorRelayLimits,
  registerEditorRelay,
  createDriveModule,
  createTextModule,
  createOfficeDiscovery,
  createOfficeModule,
  DRIVE_MIGRATIONS_DIR,
  type DriveApi,
  type DriveDeps,
  type DriveLimits,
  type EditableFormats,
  type OfficeApi,
  type OfficeConfig,
  type OfficeDiscovery,
  registerDriveContentRoutes,
  registerDriveRoutes,
  registerWopiRoutes,
  type S3BlobStorage,
  type TransferGate,
  type WopiLimits,
  type TextApi,
} from '@newgate/module-drive';
import {
  createEmailImports,
  createEmailModule,
  createEmailSignatures,
  EMAIL_MIGRATIONS_DIR,
  type EmailApi,
  type EmailConfig,
  type ImportsApi,
  registerEmailContentRoutes,
  registerEmailRoutes,
  type SignaturesApi,
} from '@newgate/module-email';
import {
  createIdentityModule,
  IDENTITY_MIGRATIONS_DIR,
  type IdentityApi,
  registerIdentityRoutes,
} from '@newgate/module-identity';
import {
  createTenancyModule,
  TENANCY_MIGRATIONS_DIR,
  type TenancyApi,
  mailboxBytes,
} from '@newgate/module-tenancy';
import {
  createCalendarCollections,
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
  type MailApi,
  type MailConfig,
  registerMailRoutes,
} from '@newgate/module-mail';
import type { ModuleDatabase } from '@newgate/platform';
import type { AnyFastifyInstance } from '@newgate/platform/http';

/** Modules que core sait monter, dans l'ordre des couches. */
export const CORE_MODULE_NAMES: readonly string[] = [
  'tenancy',
  'identity',
  'authz',
  'drive',
  'mail',
  'calendar',
  'contacts',
  'email',
];

/**
 * Modules activés sans NEWGATE_MODULES. mail en est absent tant que la stack de production n'a pas
 * Stalwart (tâche 13 du plan 2.1) ; sa table est pourtant migrée partout (CORE_MIGRATIONS).
 */
export const DEFAULT_CORE_MODULES: readonly string[] = ['tenancy', 'identity', 'authz', 'drive'];

/** Modules sans table ni base (D-58) : ni URL de base, ni rôle, ni outbox. */
export const MODULES_WITHOUT_DATABASE: readonly string[] = ['calendar', 'contacts'];

/** Migrations de chaque module, dans l'ordre des couches (admin migrate). */
export const CORE_MIGRATIONS: readonly { module: string; migrationsDir: string }[] = [
  { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
  { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
  { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
  { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
  { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
  { module: 'email', migrationsDir: EMAIL_MIGRATIONS_DIR },
];

/** Dépendances entre modules d'un même processus (API injectée, pas d'appel réseau). */
export const MODULE_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = {
  identity: ['tenancy'],
  drive: ['tenancy', 'identity', 'authz'],
  // mail ne reçoit que le contexte (tenant, utilisateur) résolu par ses appelants, et la place d'une boîte.
  mail: ['tenancy'],
  // calendar n'a pas de table en 2.1 (D-58) : pas de base, seulement l'API de mail.
  calendar: ['tenancy', 'identity', 'mail'],
  contacts: ['tenancy', 'identity', 'mail'],
  email: ['tenancy', 'identity', 'mail'],
};

export interface CoreModules {
  tenancy?: TenancyApi;
  identity?: IdentityApi;
  authz?: AuthzApi;
  drive?: DriveApi;
  /** Fichiers texte du drive (D-129), toujours avec lui. */
  texts?: TextApi;
  /** Origine de contenu des aperçus du drive ; absente : pas d'aperçu (D-94). */
  previewUrl?: string;
  /** Éditeur Office ; absent s'il n'est pas configuré (D-85). */
  office?: { api: OfficeApi; discovery: OfficeDiscovery; config: OfficeConfig };
  mail?: MailApi;
  calendar?: CalendarApi;
  contacts?: ContactsApi;
  email?: EmailApi & { config: EmailConfig; imports: ImportsApi; signatures: SignaturesApi };
  /** Bases ouvertes, à fermer à l'arrêt et à sonder pour /health/ready. */
  databases: readonly ModuleDatabase[];
  /** Autres dépendances sondées par /health/ready (bucket S3). */
  probes: readonly (() => Promise<void>)[];
}

/** Ressources du drive, fournies par la configuration (D-42, D-47). */
export interface DriveResources {
  storage: S3BlobStorage;
  /** Plafond de déploiement d'un fichier (NEWGATE_DRIVE_MAX_UPLOAD_BYTES). */
  maxUploadBytes: number;
  /** Origine de contenu (NEWGATE_CONTENT_URL) : avec elle, les aperçus. */
  contentUrl?: string;
  /** Échec imprévu d'une compression ou d'une extraction, à journaliser (D-113). */
  onJobError?: (error: unknown) => void;
  office?: {
    config: OfficeConfig;
    /** Dans les tests seulement : éditeur fictif et extension du validateur WOPI. */
    discovery?: OfficeDiscovery;
    formats?: EditableFormats;
  };
}

export function composeModules(
  enabled: readonly string[],
  openDatabase: (module: string) => ModuleDatabase,
  drive?: DriveResources,
  mail?: MailConfig,
  email?: EmailConfig,
): CoreModules {
  const databases: ModuleDatabase[] = [];
  const open = (module: string): ModuleDatabase => {
    const db = openDatabase(module);
    databases.push(db);
    return db;
  };
  const probes: (() => Promise<void>)[] = [];
  const modules: CoreModules = { databases, probes };
  if (enabled.includes('tenancy')) modules.tenancy = createTenancyModule({ db: open('tenancy') });
  if (enabled.includes('identity')) {
    if (modules.tenancy === undefined) throw new Error('identity requiert tenancy');
    modules.identity = createIdentityModule({ db: open('identity'), tenancy: modules.tenancy });
  }
  if (enabled.includes('authz')) modules.authz = createAuthzModule({ db: open('authz') });
  if (enabled.includes('drive')) {
    const { tenancy, identity, authz } = modules;
    if (tenancy === undefined || identity === undefined || authz === undefined) {
      throw new Error('drive requiert tenancy, identity et authz');
    }
    if (drive === undefined) throw new Error('drive requiert un stockage S3');
    const deps: DriveDeps = {
      db: open('drive'),
      authz,
      tenancy,
      identity: {
        isActive: async (t, userId) => (await identity.getUser(t, userId))?.status === 'active',
        hasGroup: async (t, groupId) =>
          (await identity.listGroups(t)).some((g) => g.groupId === groupId),
      },
      storage: drive.storage,
      maxUploadBytes: drive.maxUploadBytes,
      ...(drive.contentUrl === undefined ? {} : { contentUrl: drive.contentUrl }),
      ...(drive.onJobError === undefined ? {} : { onJobError: drive.onJobError }),
    };
    if (drive.contentUrl !== undefined) modules.previewUrl = drive.contentUrl;
    modules.drive = createDriveModule(deps);
    modules.texts = createTextModule(deps);
    if (drive.office !== undefined) {
      const { config, formats } = drive.office;
      const discovery =
        drive.office.discovery ?? createOfficeDiscovery({ baseUrl: config.internalUrl });
      const api = createOfficeModule({
        ...deps,
        discovery,
        editorUrl: config.publicUrl,
        wopiUrl: config.wopiUrl,
        ...(formats === undefined ? {} : { formats }),
      });
      modules.office = { api, discovery, config };
    }
    probes.push(() => drive.storage.ping());
  }
  if (enabled.includes('mail')) {
    if (mail === undefined) throw new Error('mail requiert la configuration de Stalwart');
    const { tenancy } = modules;
    if (tenancy === undefined) throw new Error('mail requiert tenancy');
    // Stalwart n'entre pas dans /health/ready : son absence ne doit pas couper le reste de l'API.
    modules.mail = createMailModule({
      db: open('mail'),
      tokens: createTokenIssuer({
        issuerUrl: mail.issuerUrl,
        accountDomain: mail.accountDomain,
        privateKey: mail.privateKey,
      }),
      jmap: createJmapClient({ baseUrl: mail.jmapUrl }),
      calendars: createCalendarCollections({ baseUrl: mail.jmapUrl }),
      accountDomain: mail.accountDomain,
      davUrl: mail.davUrl,
      mailDomains: mail.mailDomains,
      addressesOpenTo: mail.addressesOpenTo,
      managedAddresses: mail.managedAddresses,
      mailboxBytes: async (tenantId) => mailboxBytes(await tenancy.getEntitlements(tenantId)),
    });
  }
  if (enabled.includes('calendar')) {
    if (modules.mail === undefined) throw new Error('calendar requiert mail');
    modules.calendar = createCalendarModule({ mail: modules.mail });
  }
  if (enabled.includes('contacts')) {
    if (modules.mail === undefined) throw new Error('contacts requiert mail');
    modules.contacts = createContactsModule({ mail: modules.mail });
  }
  if (enabled.includes('email')) {
    const { identity, mail: api } = modules;
    if (api === undefined || identity === undefined) {
      throw new Error('email requiert identity et mail');
    }
    if (email === undefined) throw new Error('email requiert une origine de contenu');
    const webmail = createEmailModule({
      mail: api,
      contentUrl: email.contentUrl,
      isActive: async ({ tenantId, userId }) =>
        (await identity.getUser(tenantId, userId))?.status === 'active',
    });
    const db = open('email');
    modules.email = {
      ...webmail,
      config: email,
      imports: createEmailImports({ db, mail: api }),
      signatures: createEmailSignatures({
        db,
        mail: api,
        compose: (html) => webmail.compose(html),
      }),
    };
  }
  return modules;
}

/** Monte les routes HTTP des modules activés (dans le contexte authentifié /api/v1). */
export function registerModuleRoutes(
  api: AnyFastifyInstance,
  modules: CoreModules,
  transfers: TransferGate,
  driveLimits?: Partial<DriveLimits>,
): void {
  if (modules.identity !== undefined && modules.tenancy !== undefined) {
    registerIdentityRoutes(api, { identity: modules.identity, tenancy: modules.tenancy });
  }
  if (
    modules.drive !== undefined &&
    modules.texts !== undefined &&
    modules.identity !== undefined &&
    modules.tenancy !== undefined
  ) {
    registerDriveRoutes(api, {
      drive: modules.drive,
      texts: modules.texts,
      identity: modules.identity,
      tenancy: modules.tenancy,
      transfers,
      previewEnabled: modules.previewUrl !== undefined,
      ...(modules.office === undefined ? {} : { office: modules.office.api }),
      ...(driveLimits === undefined ? {} : { limits: driveLimits }),
    });
  }
  if (
    modules.mail !== undefined &&
    modules.identity !== undefined &&
    modules.tenancy !== undefined
  ) {
    registerMailRoutes(api, {
      mail: modules.mail,
      identity: modules.identity,
      tenancy: modules.tenancy,
    });
  }
  if (
    modules.calendar !== undefined &&
    modules.identity !== undefined &&
    modules.tenancy !== undefined
  ) {
    registerCalendarRoutes(api, {
      calendar: modules.calendar,
      identity: modules.identity,
      tenancy: modules.tenancy,
    });
  }
  if (
    modules.contacts !== undefined &&
    modules.identity !== undefined &&
    modules.tenancy !== undefined
  ) {
    registerContactsRoutes(api, {
      contacts: modules.contacts,
      identity: modules.identity,
      tenancy: modules.tenancy,
    });
  }
  if (
    modules.email !== undefined &&
    modules.identity !== undefined &&
    modules.tenancy !== undefined
  ) {
    registerEmailRoutes(api, {
      email: modules.email,
      imports: modules.email.imports,
      signatures: modules.email.signatures,
      identity: modules.identity,
      tenancy: modules.tenancy,
    });
  }
}

/** Routes hors de l'API, à la racine : l'origine de contenu du webmail (D-77) et des aperçus (D-94). */
export function registerContentRoutes(
  app: AnyFastifyInstance,
  modules: CoreModules,
  transfers: TransferGate,
  driveLimits?: Partial<DriveLimits>,
): void {
  if (modules.email !== undefined) {
    registerEmailContentRoutes(app, { email: modules.email, ...modules.email.config });
  }
  if (modules.drive !== undefined && modules.previewUrl !== undefined) {
    registerDriveContentRoutes(app, {
      drive: modules.drive,
      contentUrl: modules.previewUrl,
      transfers,
      ...(driveLimits === undefined ? {} : { limits: driveLimits }),
    });
  }
}

/** Hôte WOPI, jamais publié (D-85), et connexion de l'éditeur (D-128) : à la racine, hors de l'API. */
export function registerOfficeRoutes(
  app: AnyFastifyInstance,
  modules: CoreModules,
  transfers: TransferGate,
  limits?: Partial<WopiLimits>,
  relayLimits?: Partial<EditorRelayLimits>,
): EditorRelay | null {
  if (modules.office === undefined || modules.identity === undefined) return null;
  const { api, discovery, config } = modules.office;
  const relay = registerEditorRelay(app, {
    office: api,
    editorUrl: config.internalUrl,
    wopiUrl: config.wopiUrl,
    ...(relayLimits === undefined ? {} : { limits: relayLimits }),
  });
  registerWopiRoutes(app, {
    office: api,
    discovery,
    identity: modules.identity,
    wopiUrl: config.wopiUrl,
    appOrigin: config.appUrl,
    transfers,
    ...(limits === undefined ? {} : { limits }),
  });
  return relay;
}
