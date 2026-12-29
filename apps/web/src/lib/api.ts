// Client de l'API core (/api/v1), avec le jeton d'accès courant. Les réponses sont validées par le
// contrat ; les erreurs ne gardent que le statut et le type RFC 9457, jamais le détail brut.
import { z } from './zod.ts';
import type { Auth } from './auth.ts';

/** Contrat de GET /api/v1/me (modules/identity/src/http/routes.ts). */
export const meSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }),
  tenant: z.object({ id: z.uuid(), name: z.string(), kind: z.enum(['personal', 'organization']) }),
  entitlements: z.record(z.string(), z.union([z.number(), z.boolean()])),
});
export type Me = z.infer<typeof meSchema>;

/** Contrats du drive (modules/drive/src/http/routes.ts). */
const driveScanSchema = z.object({
  status: z.enum(['pending', 'clean', 'infected', 'unscannable']),
  /** `protected` : chiffré par NewGate (D-114). */
  reason: z.enum(['encrypted', 'bomb', 'limits', 'too_large', 'protected']).nullable(),
  signature: z.string().nullable(),
  released: z.boolean(),
  /** Le contenu a été déposé par cet utilisateur (D-90). */
  mine: z.boolean(),
});
export const FILE_TYPES = [
  'document',
  'spreadsheet',
  'presentation',
  'pdf',
  'image',
  'text',
  'other',
] as const;
export type FileType = (typeof FILE_TYPES)[number];
/** Ce qu'une recherche peut demander (D-130) : un type de fichier, ou les dossiers. */
export const SEARCH_TYPES = [...FILE_TYPES, 'folder'] as const;
export interface DriveSearchOptions {
  type?: (typeof SEARCH_TYPES)[number];
  /** Modifié depuis cet instant, compris. */
  since?: string;
  /** Modifié avant cet instant. */
  before?: string;
  /** `me`, `others`, ou une personne. */
  owner?: string;
  /** Sous ce dossier. */
  within?: string;
  cursor?: string;
}
const personSchema = z.object({ id: z.string(), name: z.string() });
export const driveNodeSchema = z.object({
  nodeId: z.uuid(),
  kind: z.enum(['root', 'folder', 'file']),
  parentId: z.uuid().nullable(),
  name: z.string(),
  sizeBytes: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  trashedAt: z.string().nullable(),
  /** Analyse du contenu courant d'un fichier ; nul pour un dossier. */
  scan: driveScanSchema.nullable(),
  /** Ce que la visionneuse sait afficher (D-94) ; nul sinon. La liste peut être périmée. */
  // Un aperçu que cette version ne connaît pas : un onglet resté ouvert garde sa liste.
  preview: z.enum(['image', 'pdf', 'text']).nullable().catch(null),
  /** Type d'un fichier d'après son nom ; nul pour un dossier (D-102). */
  type: z.enum(FILE_TYPES).nullable(),
  /** Dans les favoris de l'utilisateur (D-102). */
  favorite: z.boolean(),
  /** PDF ou document Office qui demande un mot de passe à l'ouverture (D-115). */
  locked: z.boolean(),
  /** Porte des macros (D-125) : un signalement, pas un refus. */
  macros: z.boolean(),
  /** Ce que la personne peut en faire (D-122). */
  access: z.enum(['viewer', 'editor', 'owner']),
  /** À qui il est ; nul : à soi. */
  owner: personSchema.nullable(),
  /** Partagé lui-même ; dit au seul propriétaire. */
  shared: z.boolean(),
  /** Qui l'a mis à la corbeille, si c'est une autre personne. */
  trashedBy: personSchema.nullable(),
});
export type DriveNode = z.infer<typeof driveNodeSchema>;
export type DriveAccess = DriveNode['access'];
/** Une personne ou un groupe de son espace ; `email` est nul pour un groupe, `name` vide pour qui a disparu. */
const memberSchema = z.object({
  type: z.enum(['user', 'group']),
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
});
export type Member = z.infer<typeof memberSchema>;
export type ShareSubject = Pick<Member, 'type' | 'id'>;
const driveShareSchema = z.object({
  subject: memberSchema,
  permission: z.enum(['viewer', 'editor']),
  /** Le dossier partagé d'où vient cet accès ; nul s'il est donné sur l'élément. */
  from: z.object({ nodeId: z.string(), name: z.string() }).nullable(),
});
export type DriveShare = z.infer<typeof driveShareSchema>;
export const driveNodeWithPathSchema = driveNodeSchema.extend({
  path: z.array(z.object({ nodeId: z.uuid(), name: z.string() })),
});
export type DriveNodeWithPath = z.infer<typeof driveNodeWithPathSchema>;
const drivePageSchema = z.object({ items: z.array(driveNodeSchema), next: z.string().nullable() });
export type DrivePage = z.infer<typeof drivePageSchema>;
/** Page d'éléments de plusieurs dossiers : chacun avec son chemin. */
const drivePathPageSchema = z.object({
  items: z.array(driveNodeWithPathSchema),
  next: z.string().nullable(),
});
export type DrivePathPage = z.infer<typeof drivePathPageSchema>;
export interface DriveListOptions {
  sort?: 'name' | 'modified' | 'size';
  order?: 'asc' | 'desc';
  type?: FileType;
}
const driveVersionSchema = z.object({
  /** null : le contenu courant. */
  versionId: z.string().nullable(),
  sizeBytes: z.number(),
  authorId: z.string(),
  authorName: z.string(),
  at: z.string(),
  scan: driveScanSchema,
});
export type DriveVersion = z.infer<typeof driveVersionSchema>;
/** Place de la boîte : messages, agendas et contacts ensemble (D-120). */
const mailSpaceSchema = z.object({ usedBytes: z.number(), limitBytes: z.number() });
export type MailSpace = z.infer<typeof mailSpaceSchema>;
export const driveUsageSchema = z.object({
  usedBytes: z.number(),
  reservedBytes: z.number(),
  limitBytes: z.number(),
  maxFileBytes: z.number(),
  /** Cette instance a un éditeur Office (D-85). */
  officeEnabled: z.boolean(),
  /** Cette instance affiche des aperçus (D-94). */
  previewEnabled: z.boolean(),
});
export type DriveUsage = z.infer<typeof driveUsageSchema>;
export const DOCUMENT_KINDS = ['document', 'spreadsheet', 'presentation'] as const;
/** Document vierge à créer : DOCX, XLSX ou PPTX. */
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
/** Fichier vide que l'instance écrit sans éditeur Office : TXT ou MD (D-129). */
export const TEXT_KINDS = ['text', 'markdown'] as const;
export type TextKind = (typeof TEXT_KINDS)[number];
const textFormatSchema = z.object({ bom: z.boolean(), lineEnding: z.enum(['lf', 'crlf', 'cr']) });
export type TextFormat = z.infer<typeof textFormatSchema>;
const driveTextSchema = z.object({
  name: z.string(),
  /** Fins de ligne « \n » ; celles du fichier sont dans `format`. */
  text: z.string(),
  format: textFormatSchema,
  /** Ancien encodage, que l'enregistrement remplace par UTF-8. */
  convertedFrom: z.enum(['utf-16le', 'utf-16be', 'windows-1252']).nullable(),
  mixedLineEndings: z.boolean(),
  /** Des octets n'ont pas pu être lus : le récrire les perdrait. */
  damaged: z.boolean(),
  contentId: z.string(),
  canWrite: z.boolean(),
  heldBy: z.object({ me: z.boolean(), name: z.string() }).nullable(),
});
export type DriveText = z.infer<typeof driveTextSchema>;
const textSessionSchema = z.object({ session: z.string(), contentId: z.string() });
const contentIdSchema = z.object({ contentId: z.string() });
const editSessionSchema = z.object({
  /** Page de l'éditeur, à remplir par formulaire : elle ne contient pas le jeton (D-86). */
  action: z.url({ protocol: /^https$/ }),
  accessToken: z.string(),
  accessTokenTtl: z.number().int(),
  /** Fin du verrou d'une session interrompue (arrêt brutal de l'éditeur) ; absent sans verrou. */
  lockedUntil: z.iso.datetime().optional(),
  /** Le dernier enregistrement du document, ouvert ailleurs, a été refusé (O6). */
  refusedSave: z.literal(true).optional(),
});
export type EditSession = z.infer<typeof editSessionSchema>;
const uploadSchema = z.object({ uploadId: z.uuid(), expiresAt: z.string() });
// URL relative de la route publique de téléchargement, rien d'autre (pas de redirection ouverte).
const downloadSchema = z.object({
  url: z.string().regex(/^\/api\/v1\/drive\/downloads\/[A-Za-z0-9._-]+$/),
  expiresAt: z.string(),
});

const archiveSchema = z.object({
  /** Nulle : aucun des fichiers choisis ne peut être téléchargé. */
  url: z
    .string()
    .regex(/^\/api\/v1\/drive\/archives\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    .nullable(),
  expiresAt: z.string().nullable(),
  /** Fichiers laissés de côté, 100 au plus. */
  skipped: z.array(
    z.object({
      nodeId: z.string(),
      name: z.string(),
      reason: z.enum(['scan-pending', 'file-infected', 'file-unscannable']),
    }),
  ),
  skippedCount: z.number().int(),
});
export type ArchiveLink = z.infer<typeof archiveSchema>;

/** Compression, extraction, copie ou mot de passe d'un document, en arrière-plan (D-113, D-115, D-124). */
const archiveJobSchema = z.object({
  jobId: z.string(),
  kind: z.enum(['compress', 'extract', 'copy', 'protect', 'unprotect']),
  state: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  /** Archive à extraire, élément à copier, ou document dont le mot de passe change. */
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  /** Archive, dossier ou document à créer ; définitif une fois le travail fini. */
  name: z.string(),
  parentId: z.string(),
  resultId: z.string().nullable(),
  doneBytes: z.number(),
  totalBytes: z.number(),
  /** Laissés de côté, 100 au plus. */
  skipped: z.array(
    z.object({
      path: z.string(),
      reason: z.enum([
        'scan-pending',
        'file-infected',
        'file-unscannable',
        'gone',
        'unreadable',
        'too-large',
        'link',
        'method',
        'name',
        'depth',
      ]),
    }),
  ),
  skippedCount: z.number(),
  /** Nul : pas demandé. */
  originalsTrashed: z.boolean().nullable(),
  error: z
    .enum([
      'not-found',
      'broken-archive',
      'unsafe-archive',
      'password-required',
      'wrong-password',
      'archive-too-large',
      'file-too-large',
      'quota-exceeded',
      'daily-upload-limit',
      'too-many-items',
      'depth-limit',
      'nothing-left',
      'scan-pending',
      'file-infected',
      'file-unscannable',
      'changed',
      'broken-document',
      'too-complex',
      'signed-document',
      'already-protected',
      'not-protected',
      'timeout',
      'failed',
    ])
    .nullable(),
  createdAt: z.string(),
});
export type ArchiveJob = z.infer<typeof archiveJobSchema>;

const previewSchema = z.object({
  kind: z.enum(['image', 'pdf', 'text']),
  /** Page de visionneuse de l'origine de contenu, ticket dans le fragment : l'appli vérifie l'origine. */
  url: z.string(),
  expiresAt: z.string(),
});
export type PreviewLink = z.infer<typeof previewSchema>;

/** Contrats de l'agenda (modules/calendar/src/http/routes.ts). */
// Couleur servie par Stalwart (posée par n'importe quel client) : seule une couleur hexadécimale
// simple passe jusqu'au style, le reste devient la couleur par défaut.
const color = z
  .string()
  .nullable()
  .transform((value) => (value !== null && /^#[0-9a-f]{3,8}$/i.test(value) ? value : null));
export const calendarInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  color,
  isDefault: z.boolean(),
});
export type CalendarInfo = z.infer<typeof calendarInfoSchema>;
export interface CalendarInput {
  name: string;
  /** `#rrggbb`. */
  color: string | null;
}
export const occurrenceSchema = z.object({
  eventId: z.string(),
  occurrenceId: z.string(),
  calendarId: z.string(),
  title: z.string(),
  /** Heure locale dans le fuseau demandé (`AAAA-MM-JJTHH:MM:SS`), ou date d'une journée entière. */
  start: z.string(),
  /** Fin exclusive, même forme que `start`. */
  end: z.string(),
  allDay: z.boolean(),
  timeZone: z.string().nullable(),
  recurring: z.boolean(),
});
export type Occurrence = z.infer<typeof occurrenceSchema>;
const occurrencePageSchema = z.object({
  items: z.array(occurrenceSchema),
  truncated: z.boolean(),
});
export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
/** Du lundi au dimanche. */
export const WEEKDAYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const recurrenceSchema = z.object({
  frequency: z.enum(FREQUENCIES),
  /** Toutes les `interval` semaines (jours, mois, ans). */
  interval: z.number().int(),
  /** Répétition par semaine : ses jours, celui du début compris. */
  weekdays: z.array(z.enum(WEEKDAYS)),
  /** Premier jour de la semaine : il compte pour une semaine sur deux ou plus. */
  firstDay: z.enum(WEEKDAYS),
  /** Nombre de fois ; jamais avec `until`. */
  count: z.number().int().nullable(),
  /** Dernier jour, inclus. */
  until: z.string().nullable(),
});
export type Recurrence = z.infer<typeof recurrenceSchema>;
/** Événement trouvé par une recherche : une série y est une fois, à sa première date. */
const foundEventSchema = occurrenceSchema.extend({
  location: z.string().nullable(),
  recurrence: recurrenceSchema.nullable(),
  past: z.boolean(),
});
export type FoundEvent = z.infer<typeof foundEventSchema>;
export const calendarEventSchema = z.object({
  id: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  title: z.string(),
  /** Heure locale dans le fuseau de l'événement, ou date d'une journée entière. */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  timeZone: z.string().nullable(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  recurring: z.boolean(),
  /** Une seule date d'une série. */
  single: z.boolean(),
  /** Nulle aussi pour une date d'une série, ou une règle que NewGate ne sait pas écrire. */
  recurrence: recurrenceSchema.nullable(),
  /** Les dates et la répétition se changent depuis un autre logiciel. */
  fixedDates: z.boolean(),
  /** Rappels, en minutes avant le début ; négatives : après. */
  alerts: z.array(z.number().int()),
  /** Rappels qu'un autre logiciel a réglés autrement : gardés, jamais changés ici. */
  otherAlerts: z.number().int(),
});
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
const ANSWERS = ['accepted', 'tentative', 'declined'] as const;
export type InvitationAnswer = (typeof ANSWERS)[number];
/** Invitation reçue, comparée à l'agenda (D-110) ; dates comme celles d'une occurrence. */
const invitationViewSchema = z.object({
  method: z.enum(['request', 'cancel', 'reply', 'publish']),
  title: z.string(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  recurring: z.boolean(),
  recurrence: calendarEventSchema.shape.recurrence,
  /** Une seule date d'une série. */
  single: z.boolean(),
  mine: z.boolean(),
  /** Organisateur lu par l'agenda, en minuscules. */
  organizer: z.string().nullable(),
  invitedAs: z.string().nullable(),
  guest: z
    .object({ name: z.string().nullable(), email: z.string(), answer: z.enum(ANSWERS).nullable() })
    .nullable(),
  existing: z
    .object({
      eventId: z.string(),
      calendarId: z.string(),
      answer: z.enum(ANSWERS).nullable(),
      state: z.enum(['current', 'newer', 'outdated', 'edited', 'other']),
    })
    .nullable(),
  conflict: z.object({ title: z.string(), start: z.string() }).nullable(),
});
export type InvitationView = z.infer<typeof invitationViewSchema>;
export interface EventTiming {
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string;
}
export interface NewEvent extends EventTiming {
  calendarId?: string;
  title: string;
  location?: string;
  description?: string;
  recurrence?: Recurrence;
  alerts?: number[];
  /** Clé d'idempotence : un double envoi ne crée qu'un événement. */
  uid?: string;
}
export type EventChanges = Partial<
  EventTiming & {
    title: string;
    location: string | null;
    description: string | null;
    recurrence: Recurrence | null;
    alerts: number[];
    /** Les dates changées ou supprimées une à une reviennent à la règle, s'il le faut. */
    resetDates: true;
  }
>;
export const importResultSchema = z.object({
  created: z.number().int(),
  skipped: z.number().int(),
  failed: z.array(z.object({ uid: z.string().optional(), reason: z.string() })),
});
export type ImportResult = z.infer<typeof importResultSchema>;

/** Contrats des contacts (modules/contacts/src/http/routes.ts). */
export const EMAIL_TYPES = ['home', 'work', 'other'] as const;
export const PHONE_TYPES = ['mobile', 'home', 'work', 'fax', 'other'] as const;
export const ADDRESS_TYPES = ['home', 'work', 'other'] as const;
const addressSchema = z.object({
  /** Entrée de la fiche, à renvoyer telle quelle. */
  key: z.string().optional(),
  type: z.enum(ADDRESS_TYPES),
  box: z.string().optional(),
  extra: z.string().optional(),
  street: z.string().optional(),
  locality: z.string().optional(),
  region: z.string().optional(),
  postcode: z.string().optional(),
  country: z.string().optional(),
});
export type ContactAddress = z.infer<typeof addressSchema>;
export const contactSchema = z.object({
  id: z.string(),
  /** Contenu lu, à renvoyer en modifiant ; absent des listes. */
  version: z.string().optional(),
  addressBookId: z.string(),
  name: z.object({ given: z.string().optional(), family: z.string().optional(), full: z.string() }),
  emails: z.array(
    z.object({ key: z.string().optional(), type: z.enum(EMAIL_TYPES), value: z.string() }),
  ),
  phones: z.array(
    z.object({ key: z.string().optional(), type: z.enum(PHONE_TYPES), value: z.string() }),
  ),
  // Une réponse d'un serveur qui n'a pas encore ces champs reste lisible.
  addresses: z.array(addressSchema).default([]),
  nickname: z.string().optional(),
  title: z.string().optional(),
  websites: z.array(z.string()).default([]),
  groups: z.array(z.string()).default([]),
  /** `1985-04-12`, ou `--04-12` sans l'année. */
  birthday: z.string().optional(),
  /** Version de la photo : elle change avec son contenu. */
  photo: z.string().optional(),
  /** La photo n'est qu'une adresse sur un autre site : jamais chargée. */
  remotePhoto: z.literal(true).optional(),
  organization: z.string().optional(),
  note: z.string().optional(),
});
export type Contact = z.infer<typeof contactSchema>;
const contactPageSchema = z.object({ items: z.array(contactSchema), next: z.string().nullable() });
export const addressBookSchema = z.object({
  id: z.string(),
  name: z.string(),
  isDefault: z.boolean(),
});
export type AddressBook = z.infer<typeof addressBookSchema>;
export interface ContactGroup {
  name: string;
  count: number;
}
const contactBirthdaySchema = z.object({
  contactId: z.string(),
  name: z.string(),
  /** `1985-04-12`, ou `--04-12` sans l'année. */
  birthday: z.string(),
});
export type ContactBirthday = z.infer<typeof contactBirthdaySchema>;
const contactBirthdaysSchema = z.object({ items: z.array(contactBirthdaySchema) });
const contactDuplicatesSchema = z.object({
  items: z.array(
    z.object({
      reasons: z.array(z.enum(['email', 'phone', 'name'])),
      contacts: z.array(contactSchema),
    }),
  ),
  total: z.number(),
});
export type ContactDuplicates = z.infer<typeof contactDuplicatesSchema>;
const mergePreviewSchema = z.object({
  contact: contactSchema,
  /** Ce que la fiche gardée a déjà, et ne peut avoir qu'une fois. */
  dropped: z.array(
    z.object({
      field: z.enum(['name', 'organization', 'title', 'birthday', 'photo', 'details']),
      value: z.string().optional(),
    }),
  ),
  version: z.string(),
});
export type MergePreview = z.infer<typeof mergePreviewSchema>;
const regroupedSchema = z.object({ changed: z.number() });
export interface ContactFields {
  name: { given?: string; family?: string; full?: string };
  emails: Contact['emails'];
  phones: Contact['phones'];
  addresses: ContactAddress[];
  nickname: string | null;
  title: string | null;
  websites: string[];
  groups: string[];
  birthday: string | null;
  organization: string | null;
  note: string | null;
}
export type NewContact = Partial<ContactFields> & {
  name: ContactFields['name'];
  addressBookId?: string;
};
export type ContactChanges = Partial<ContactFields> & { version?: string };

/** Contrats des mots de passe d'application (modules/mail/src/http/routes.ts). */
export const appPasswordProfileSchema = z.enum(['dav', 'mail']);
/** Usage d'un mot de passe d'application : agenda et contacts, ou mail (D-75). */
export type AppPasswordProfile = z.infer<typeof appPasswordProfileSchema>;
export const appPasswordSchema = z.object({
  id: z.string(),
  label: z.string(),
  profile: appPasswordProfileSchema,
  createdAt: z.string(),
});
export type AppPassword = z.infer<typeof appPasswordSchema>;
export const createdAppPasswordSchema = z.object({
  id: z.string(),
  secret: z.string(),
  username: z.string(),
  server: z.string(),
});
export type CreatedAppPassword = z.infer<typeof createdAppPasswordSchema>;
export const davSettingsSchema = z.object({ server: z.string(), username: z.string() });
export type DavSettings = z.infer<typeof davSettingsSchema>;
const mailServerSchema = z.object({ host: z.string(), port: z.number() });
export const mailSettingsSchema = z.object({
  imap: mailServerSchema,
  smtp: mailServerSchema,
  username: z.string(),
});
export type MailSettings = z.infer<typeof mailSettingsSchema>;

/** Adresses et redirections de l'utilisateur (modules/mail/src/http/routes.ts, D-105). */
const mailRedirectSchema = z.object({
  id: z.string(),
  destination: z.string(),
  /** Faux : ce qui est redirigé est classé à la corbeille. */
  keepCopy: z.boolean(),
  /** `pending` : la destination n'a pas encore confirmé, rien n'est redirigé. */
  state: z.enum(['pending', 'active']),
});
export type MailRedirect = z.infer<typeof mailRedirectSchema>;
const ownAddressBase = z.object({
  /** Null pour une adresse attribuée par le serveur : elle ne se retire pas ici. */
  id: z.string().nullable(),
  address: z.string(),
  state: z.enum(['pending', 'active', 'retired']),
});
const ownAddressSchema = ownAddressBase.extend({ redirect: mailRedirectSchema.nullable() });
export type OwnAddress = z.infer<typeof ownAddressSchema>;
const ownAddressesSchema = z.object({
  items: z.array(ownAddressSchema),
  /** Domaines où créer une adresse ; vide quand la création est fermée. */
  domains: z.array(z.string()),
});
export type OwnAddresses = z.infer<typeof ownAddressesSchema>;
export interface RedirectRequest {
  address: string;
  destination: string;
  keepCopy: boolean;
}

/** Réponse d'absence (modules/mail/src/domain/absence.ts, D-109) ; jours `AAAA-MM-JJ`, compris. */
const mailAbsenceSchema = z.object({
  state: z.enum(['off', 'planned', 'active']),
  firstDay: z.string().nullable(),
  lastDay: z.string().nullable(),
  subject: z.string(),
  text: z.string(),
  /** Fuseau où les jours ont été choisis ; null : jamais écrite. */
  timeZone: z.string().nullable(),
});
export type MailAbsence = z.infer<typeof mailAbsenceSchema>;
export interface AbsenceRequest {
  firstDay: string;
  lastDay: string | null;
  timeZone: string;
  subject: string;
  text: string;
}

/** Contrats du webmail (modules/email/src/http/routes.ts). */
const mailAddressSchema = z.object({ name: z.string().nullable(), email: z.string() });
export type MailAddress = z.infer<typeof mailAddressSchema>;
const receivedInvitationSchema = z.object({
  /** Fichier à faire lire par l'agenda, jamais lu par l'interface. */
  ics: z.string(),
  organizer: mailAddressSchema.nullable(),
  /** Mon adresse invitée ; nulle si l'on ne peut pas répondre. */
  answerAs: z.string().nullable(),
  /** Dernière réponse partie d'ici. */
  answer: z.enum(ANSWERS).nullable(),
});
export type ReceivedInvitation = z.infer<typeof receivedInvitationSchema>;
export const MAILBOX_ROLES = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'] as const;
const mailboxSchema = z.object({
  id: z.string(),
  /** Rôle standard, dont le nom est traduit par l'interface ; null : dossier de l'utilisateur. */
  role: z.enum(MAILBOX_ROLES).nullable(),
  name: z.string(),
  /** Dossier qui le contient ; null à la racine. */
  parentId: z.string().nullable(),
  total: z.number(),
  unread: z.number(),
});
export type Mailbox = z.infer<typeof mailboxSchema>;
const importViewSchema = z.object({
  id: z.string(),
  state: z.enum(['running', 'done', 'cancelling', 'cancelled']),
  createdAt: z.string(),
  imported: z.number(),
  existing: z.number(),
  refused: z.number(),
  kept: z.number(),
});
export type ImportView = z.infer<typeof importViewSchema>;
const messageSummarySchema = z.object({
  id: z.string(),
  /** Tous ses dossiers. */
  mailboxIds: z.array(z.string()),
  from: z.array(mailAddressSchema),
  to: z.array(mailAddressSchema),
  subject: z.string(),
  preview: z.string(),
  receivedAt: z.string(),
  seen: z.boolean(),
  flagged: z.boolean(),
  answered: z.boolean(),
  draft: z.boolean(),
  hasAttachment: z.boolean(),
});
export type MessageSummary = z.infer<typeof messageSummarySchema>;
/** Ce que la liste garde. */
export const MESSAGE_FILTERS = ['unread', 'flagged', 'attachment'] as const;
export type MessageFilter = (typeof MESSAGE_FILTERS)[number];
const conversationSchema = z.object({
  id: z.string(),
  count: z.number(),
  /** Il a d'autres messages, plus anciens, que ceux comptés. */
  more: z.boolean(),
  /** `me` : un message envoyé d'ici, jamais un simple nom d'expéditeur. */
  people: z.array(mailAddressSchema.extend({ me: z.boolean() })),
  hasAttachment: z.boolean(),
  /** Ses messages dans le dossier de la liste, du plus récent au plus ancien : les seuls touchés. */
  members: z.array(
    messageSummarySchema.pick({
      id: true,
      mailboxIds: true,
      seen: true,
      flagged: true,
      draft: true,
    }),
  ),
});
export type Conversation = z.infer<typeof conversationSchema>;
const listedMessageSchema = messageSummarySchema.extend({
  /** La ligne représente un échange, par son dernier message (D-108). */
  conversation: conversationSchema.optional(),
});
export type ListedMessage = z.infer<typeof listedMessageSchema>;
const conversationPageSchema = z.object({
  /** Du plus ancien au plus récent. */
  items: z.array(
    messageSummarySchema.extend({ sent: z.boolean(), senderVerified: z.boolean().nullable() }),
  ),
  older: z.string().nullable(),
});
export type ConversationPage = z.infer<typeof conversationPageSchema>;
export type ConversationMessage = ConversationPage['items'][number];
const messagePageSchema = z.object({
  items: z.array(listedMessageSchema),
  next: z.string().nullable(),
});
export type MessagePage = z.infer<typeof messagePageSchema>;
const mailAttachmentSchema = z.object({
  blobId: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number(),
});
export type MailAttachment = z.infer<typeof mailAttachmentSchema>;
const messageSchema = z.object({
  id: z.string(),
  /** Tous ses dossiers. */
  mailboxIds: z.array(z.string()),
  from: z.array(mailAddressSchema),
  /** false : l'adresse affichée n'est pas authentifiée ; null : message de la même instance. */
  senderVerified: z.boolean().nullable(),
  to: z.array(mailAddressSchema),
  cc: z.array(mailAddressSchema),
  bcc: z.array(mailAddressSchema),
  subject: z.string(),
  date: z.string(),
  seen: z.boolean(),
  flagged: z.boolean(),
  answered: z.boolean(),
  draft: z.boolean(),
  text: z.string(),
  textTruncated: z.boolean(),
  hasHtml: z.boolean(),
  /** Version HTML, sur l'origine de contenu (D-77) : valable 5 minutes. */
  html: z.object({ url: z.url(), urlWithImages: z.url().nullable() }).nullable(),
  attachments: z.array(
    mailAttachmentSchema.extend({
      inline: z.boolean(),
      url: z.url(),
      previewUrl: z.url().nullable(),
    }),
  ),
});
export type MailMessage = z.infer<typeof messageSchema>;
const mailIdentitySchema = z.object({ id: z.string(), email: z.string(), name: z.string() });
export type MailIdentity = z.infer<typeof mailIdentitySchema>;
const preparedDraftSchema = z.object({
  identityId: z.string().optional(),
  to: z.array(mailAddressSchema),
  cc: z.array(mailAddressSchema),
  bcc: z.array(mailAddressSchema),
  subject: z.string(),
  text: z.string(),
  attachments: z.array(mailAttachmentSchema),
  inReplyTo: z.string().optional(),
});
/** Réponse ou transfert prérempli, en texte brut. */
export type PreparedDraft = z.infer<typeof preparedDraftSchema>;
const savedDraftSchema = preparedDraftSchema.extend({
  from: z.string().nullable(),
  html: z.string().nullable(),
  /** Écrit ailleurs avec une mise en forme plus riche. */
  simplified: z.boolean(),
});
/** Brouillon à reprendre dans l'éditeur (D-107). */
export type SavedDraft = z.infer<typeof savedDraftSchema>;
/** Contenu d'un brouillon à enregistrer : core en tire lui-même le texte brut. */
export type MailDraft = Omit<PreparedDraft, 'text'> & { html: string };
const signatureSchema = z.object({ email: z.string(), html: z.string().nullable() });
/** Signature d'une adresse ; null : aucune. */
export type MailSignature = z.infer<typeof signatureSchema>;
const sentSchema = z.object({
  refused: z.array(z.object({ email: z.string(), reason: z.enum(['unknown', 'limit']) })),
});
export type SentResult = z.infer<typeof sentSchema>;

const PROBLEM_TYPE = /^\/problems\/[a-z0-9-]{1,64}$/;
/** Membre `reason` d'un refus : un code d'une liste fermée du serveur, jamais un texte. */
const PROBLEM_REASON = /^[a-z_-]{1,32}$/;
const REAUTHENTICATE = '/problems/reauthentication-required';

export interface ProblemDetails {
  /** Nom de qui modifie le texte. */
  holder?: string;
  /** Contenu en place, écrit par la même séance. */
  written?: string;
}

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /**
   * @param status statut HTTP (0 : le serveur n'a pas répondu).
   * @param type type RFC 9457 de core (`/problems/<slug>`), ou un type générique de ce client.
   * @param retryAfter délai d'attente annoncé par `Retry-After`, en secondes (refus 429 ou 503).
   * @param reason code du membre `reason` (aperçu indisponible, contenu non analysable).
   * @param details membres propres à la modification d'un texte (D-129).
   */
  constructor(
    readonly status: number,
    readonly type: string,
    readonly retryAfter?: number,
    readonly reason?: string,
    readonly details: ProblemDetails = {},
  ) {
    super(`API : ${type} (HTTP ${String(status)})`);
  }
}

/** Délai `Retry-After` en secondes entières (0 à 3600) ; toute autre forme est ignorée. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d{1,4}$/.test(value)) return undefined;
  const seconds = Number(value);
  return seconds <= 3600 ? seconds : undefined;
}

/** Nombre de nouveaux essais après un refus qui annonce son délai (D-51). */
export const MAX_RETRIES = 5;

/**
 * Appelle `fn` ; sur un refus 429 ou 503 qui annonce `Retry-After`, attend ce délai puis réessaie,
 * au plus `maxRetries` fois. Les autres erreurs, et la dernière, remontent telles quelles.
 */
export async function withRetryAfter<T>(
  fn: () => Promise<T>,
  options: { maxRetries?: number } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      const delay =
        error instanceof ApiError && (error.status === 429 || error.status === 503)
          ? error.retryAfter
          : undefined;
      if (delay === undefined || attempt >= maxRetries) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay * 1000));
    }
  }
}

export interface ApiClient {
  getMe: () => Promise<Me>;
  getDriveRoot: () => Promise<DriveNode>;
  getDriveNode: (nodeId: string) => Promise<DriveNodeWithPath>;
  listDriveChildren: (
    folderId: string,
    cursor?: string,
    options?: DriveListOptions,
  ) => Promise<DrivePage>;
  /** `q` peut être vide si un filtre au moins est donné. */
  searchDrive: (q: string, options?: DriveSearchOptions) => Promise<DrivePathPage>;
  listDriveRecent: () => Promise<DrivePathPage>;
  listDriveFavorites: (cursor?: string) => Promise<DrivePathPage>;
  setDriveFavorite: (nodeId: string, favorite: boolean) => Promise<void>;
  /** Ce que d'autres partagent avec soi. */
  listDriveShared: (cursor?: string) => Promise<DrivePathPage>;
  /** Qui a accès à un élément à soi. */
  listDriveShares: (nodeId: string) => Promise<DriveShare[]>;
  /** Donne un accès, ou change celui qui existe. */
  shareDriveNode: (
    nodeId: string,
    subject: ShareSubject,
    permission: DriveShare['permission'],
  ) => Promise<void>;
  unshareDriveNode: (nodeId: string, subject: ShareSubject) => Promise<void>;
  /** Membres et groupes de son espace dont le nom ou l'adresse contient ce texte, sans soi-même. */
  searchMembers: (q: string, type?: Member['type']) => Promise<Member[]>;
  createDriveFolder: (parentId: string, name: string) => Promise<DriveNode>;
  ensureDriveFolders: (
    parentId: string,
    paths: readonly string[],
  ) => Promise<Record<string, string>>;
  updateDriveNode: (
    nodeId: string,
    patch: { name?: string; parentId?: string },
  ) => Promise<DriveNode>;
  trashDriveNode: (nodeId: string) => Promise<void>;
  listDriveTrash: (cursor?: string) => Promise<DrivePage>;
  restoreDriveNode: (nodeId: string) => Promise<DriveNode>;
  emptyDriveTrash: () => Promise<{ deleted: number }>;
  getDriveUsage: () => Promise<DriveUsage>;
  startDriveUpload: (input: {
    parentId: string;
    name: string;
    sizeBytes: number;
  }) => Promise<{ uploadId: string; expiresAt: string }>;
  /** Le contenu courant du fichier, ou celui d'une de ses versions. */
  issueDriveDownload: (
    nodeId: string,
    versionId?: string,
  ) => Promise<{ url: string; expiresAt: string }>;
  /** Ces éléments et tout ce qu'ils contiennent, en un fichier ZIP. */
  issueDriveArchive: (nodeIds: readonly string[]) => Promise<ArchiveLink>;
  /** Copie un élément dans « Mes fichiers », en arrière-plan. */
  startDriveCopy: (nodeId: string) => Promise<ArchiveJob>;
  /** Extrait un ZIP dans un nouveau dossier à côté de lui, en arrière-plan. */
  startDriveExtraction: (nodeId: string, password?: string) => Promise<ArchiveJob>;
  /** Crée un ZIP à côté de ces éléments, en arrière-plan ; chiffré avec `password`. */
  startDriveCompression: (input: {
    nodeIds: readonly string[];
    password?: string;
    trashOriginals?: boolean;
  }) => Promise<ArchiveJob>;
  /** Crée, en arrière-plan, une copie `name` d'un PDF ou document Office qui demande un mot de passe. */
  startDriveProtection: (input: {
    nodeId: string;
    name: string;
    password: string;
    trashOriginal?: boolean;
  }) => Promise<ArchiveJob>;
  /** L'inverse : une copie sans mot de passe. */
  startDriveUnprotection: (input: {
    nodeId: string;
    name: string;
    password: string;
  }) => Promise<ArchiveJob>;
  listDriveArchiveJobs: () => Promise<ArchiveJob[]>;
  /** Demande l'arrêt d'un travail ; répond où il en est : il a pu finir entre-temps. */
  cancelDriveArchiveJob: (jobId: string) => Promise<ArchiveJob>;
  /** Retire de la liste un travail fini. */
  dismissDriveArchiveJob: (jobId: string) => Promise<void>;
  listDriveVersions: (nodeId: string) => Promise<DriveVersion[]>;
  restoreDriveVersion: (nodeId: string, versionId: string) => Promise<DriveNode>;
  /** Adresse de la visionneuse pour le contenu courant : ticket de 10 minutes (D-94). */
  issueDrivePreview: (nodeId: string) => Promise<PreviewLink>;
  /** Libère un contenu inanalysable pour son déposant (D-90) : le contenu courant, ou une version. */
  releaseDriveContent: (nodeId: string, versionId?: string) => Promise<DriveNode>;
  /** Le nom reçoit l'extension du format s'il ne l'a pas. */
  createDriveDocument: (
    parentId: string,
    kind: DocumentKind | TextKind,
    name: string,
  ) => Promise<DriveNode>;
  /** Ouvre une session d'édition ; le jeton ne doit aller que dans le formulaire ou un message. */
  openDriveEditor: (nodeId: string) => Promise<EditSession>;
  readDriveText: (nodeId: string) => Promise<DriveText>;
  /** Prend la main sur un texte ; `take` la reprend à sa propre séance, ouverte ailleurs (D-129). */
  beginDriveText: (nodeId: string, take: boolean) => Promise<z.infer<typeof textSessionSchema>>;
  renewDriveText: (nodeId: string, session: string) => Promise<{ contentId: string }>;
  /** `contentId` : le contenu que ce texte remplace. */
  saveDriveText: (
    nodeId: string,
    session: string,
    input: { contentId: string; text: string; format: TextFormat },
  ) => Promise<{ contentId: string }>;
  /** Survit à la page qui se ferme. */
  endDriveText: (nodeId: string, session: string) => Promise<void>;
  listCalendars: () => Promise<CalendarInfo[]>;
  createCalendar: (input: CalendarInput) => Promise<CalendarInfo>;
  updateCalendar: (calendarId: string, changes: Partial<CalendarInput>) => Promise<CalendarInfo>;
  listOccurrences: (window: {
    from: string;
    to: string;
    timeZone: string;
  }) => Promise<{ items: Occurrence[]; truncated: boolean }>;
  searchEvents: (options: {
    query: string;
    timeZone: string;
  }) => Promise<{ items: FoundEvent[]; truncated: boolean }>;
  getEvent: (eventId: string) => Promise<CalendarEvent>;
  createEvent: (input: NewEvent) => Promise<CalendarEvent>;
  updateEvent: (eventId: string, changes: EventChanges) => Promise<CalendarEvent>;
  deleteEvent: (eventId: string) => Promise<void>;
  /** Lit une invitation et la compare à l'agenda, sans rien écrire ; null si ce n'en est pas une. */
  readInvitation: (file: Blob, timeZone: string) => Promise<InvitationView | null>;
  /** Ajoute, met à jour ou retire l'événement ; aucun message ne part. 409 `invitation-not-applicable`. */
  applyInvitation: (
    file: Blob,
    options: { answer?: InvitationAnswer; calendarId?: string },
  ) => Promise<void>;
  /** L'agenda entier, en iCalendar. */
  exportCalendar: (calendarId: string) => Promise<string>;
  /** Corps envoyé tel quel (`text/calendar`), jamais lu par l'interface. */
  importCalendar: (file: Blob, calendarId?: string) => Promise<ImportResult>;
  listAddressBooks: () => Promise<AddressBook[]>;
  listContacts: (options: {
    addressBookId?: string;
    /** Nom exact d'un groupe. */
    group?: string;
    query?: string;
    cursor?: string;
    limit?: number;
  }) => Promise<{ items: Contact[]; next: string | null }>;
  getContact: (contactId: string) => Promise<Contact>;
  createContact: (input: NewContact) => Promise<Contact>;
  updateContact: (contactId: string, changes: ContactChanges) => Promise<Contact>;
  deleteContact: (contactId: string) => Promise<void>;
  /** Groupes des fiches ; un groupe vide n'existe pas. */
  listContactGroups: () => Promise<ContactGroup[]>;
  /** 500 contacts au plus. */
  setContactGroupMembers: (
    name: string,
    contactIds: string[],
    member: boolean,
  ) => Promise<{ changed: number }>;
  /** Vers un nom déjà pris, les deux groupes sont réunis. */
  renameContactGroup: (name: string, newName: string) => Promise<{ changed: number }>;
  removeContactGroup: (name: string) => Promise<void>;
  listContactBirthdays: () => Promise<ContactBirthday[]>;
  listContactDuplicates: () => Promise<ContactDuplicates>;
  /** N'écrit rien. La première fiche est celle qui reste ; 20 au plus. */
  previewContactMerge: (contactIds: string[]) => Promise<MergePreview>;
  /** 409 `contact-changed` si une fiche n'est plus celle de l'aperçu. */
  mergeContacts: (contactIds: string[], version: string) => Promise<Contact>;
  /** Photo gardée dans la fiche, en adresse `data:`. */
  readContactPhoto: (contactId: string) => Promise<string>;
  setContactPhoto: (contactId: string, photo: Blob) => Promise<Contact>;
  removeContactPhoto: (contactId: string) => Promise<Contact>;
  /** Corps envoyé tel quel (`text/vcard`), jamais lu par l'interface. */
  importContacts: (file: Blob, addressBookId?: string) => Promise<ImportResult>;
  listAppPasswords: () => Promise<AppPassword[]>;
  /** Secret rendu une seule fois ; 401 `reauthentication-required` sans connexion récente. */
  createAppPassword: (label: string, profile: AppPasswordProfile) => Promise<CreatedAppPassword>;
  revokeAppPassword: (id: string) => Promise<void>;
  revokeAllAppPasswords: () => Promise<void>;
  getDavSettings: () => Promise<DavSettings>;
  /** Réglages IMAP et SMTP, ou null pour un utilisateur sans adresse mail. */
  getMailSettings: () => Promise<MailSettings | null>;
  listOwnAddresses: () => Promise<OwnAddresses>;
  /** Crée une adresse, ou reprend une adresse retirée. */
  createOwnAddress: (address: string) => Promise<void>;
  retireOwnAddress: (id: string) => Promise<void>;
  /** Un code part vers la destination ; 401 `reauthentication-required` sans connexion récente. */
  requestRedirect: (request: RedirectRequest) => Promise<MailRedirect>;
  /** 409 `redirect-code` si le code est faux, expiré ou épuisé. */
  confirmRedirect: (id: string, code: string) => Promise<MailRedirect>;
  stopRedirect: (id: string) => Promise<void>;
  /** Octets pris par les messages, agendas et contacts (D-119). */
  getMailSpace: () => Promise<MailSpace>;
  getAbsence: () => Promise<MailAbsence>;
  /** 400 `absence-over` si le dernier jour est passé, 409 `mail-not-available` sans adresse. */
  setAbsence: (request: AbsenceRequest) => Promise<MailAbsence>;
  /** Le texte est gardé pour la prochaine fois. */
  stopAbsence: () => Promise<void>;
  listMailboxes: () => Promise<Mailbox[]>;
  /** Vide la Corbeille ou les Indésirables, définitivement. */
  emptyMailbox: (mailboxId: string) => Promise<void>;
  createMailbox: (name: string, parentId?: string) => Promise<Mailbox>;
  /** Imports de l'utilisateur, le plus récent d'abord (D-106). */
  listImports: () => Promise<ImportView[]>;
  startImport: () => Promise<ImportView>;
  importMessages: (importId: string, batch: Blob) => Promise<unknown>;
  /** Parmi ces empreintes, celles que cet import a déjà traitées. */
  knownImportMessages: (importId: string, fingerprints: string[]) => Promise<string[]>;
  finishImport: (importId: string) => Promise<ImportView>;
  /** À rappeler tant que l'état rendu est `cancelling`. */
  cancelImport: (importId: string) => Promise<ImportView>;
  renameMailbox: (mailboxId: string, name: string) => Promise<void>;
  /** Refusé (409 `mailbox-not-empty`) tant qu'il contient quelque chose. */
  deleteMailbox: (mailboxId: string) => Promise<void>;
  /** Un dossier, une recherche (partout sauf Corbeille et Indésirables), ou une recherche dans un dossier. */
  listMessages: (options: {
    mailboxId?: string;
    q?: string;
    /** Ils se cumulent, comme tout le reste. */
    filters?: readonly MessageFilter[];
    /** Expéditeur, ou destinataire (À, Cc et Cci) : un mot entier, une adresse ou un domaine. */
    from?: string;
    to?: string;
    /** Reçu depuis cet instant, compris, et avant celui-ci. */
    since?: string;
    before?: string;
    /** Une ligne par échange : un dossier entier, sans recherche ni filtre. */
    grouped?: true;
    cursor?: string;
  }) => Promise<MessagePage>;
  /**
   * Échange d'un message, envois compris : les 100 derniers et lui, ou ceux d'avant `before`. `mailboxId` : dossier
   * regardé, dont tous les messages de l'échange sont rendus.
   */
  getConversation: (
    messageId: string,
    options?: { mailboxId?: string; before?: string },
  ) => Promise<ConversationPage>;
  getMessage: (messageId: string) => Promise<MailMessage>;
  /** Invitation portée par un message ; null s'il n'en a pas, ou s'il est dans les Indésirables. */
  getInvitation: (messageId: string) => Promise<ReceivedInvitation | null>;
  /** Répond à l'organisateur ; la même réponse ne part pas deux fois de suite. */
  answerInvitation: (messageId: string, answer: InvitationAnswer) => Promise<void>;
  updateMessage: (
    messageId: string,
    changes: {
      seen?: boolean;
      flagged?: boolean;
      /** Range ici ; il quitte `from` seul, ou tous ses dossiers si `from` est absent. */
      mailboxId?: string;
      from?: string;
      /** Liste exacte de ses dossiers. */
      mailboxIds?: string[];
    },
  ) => Promise<void>;
  /** Vers la Corbeille ; définitif depuis la Corbeille. */
  /** Met à la corbeille ; `permanent` détruit un message qui y est déjà. */
  deleteMessage: (messageId: string, opts?: { permanent: boolean }) => Promise<void>;
  listMailIdentities: () => Promise<MailIdentity[]>;
  listSignatures: () => Promise<MailSignature[]>;
  /** Un contenu vide retire la signature. */
  saveSignature: (signature: { email: string; html: string }) => Promise<MailSignature>;
  prepareReply: (
    messageId: string,
    options: { all: boolean; timeZone: string },
  ) => Promise<PreparedDraft>;
  prepareForward: (messageId: string, options: { timeZone: string }) => Promise<PreparedDraft>;
  getDraft: (draftId: string) => Promise<SavedDraft>;
  createDraft: (draft: MailDraft) => Promise<MailMessage>;
  /** Le brouillon enregistré reçoit un nouvel identifiant. */
  updateDraft: (draftId: string, draft: MailDraft) => Promise<MailMessage>;
  sendDraft: (draftId: string) => Promise<SentResult>;
  uploadMailAttachment: (file: Blob) => Promise<{ blobId: string }>;
}

export interface CreateApiClientOptions {
  auth: Pick<Auth, 'current' | 'renew'>;
  fetch?: typeof globalThis.fetch;
  /**
   * L'API refuse la session : `expired` si le renouvellement a échoué, `rejected` si un jeton
   * renouvelé est encore refusé. L'interface revient à l'accueil.
   */
  onUnauthenticated: (reason: 'expired' | 'rejected') => void;
  /** Une écriture a été refusée : boîte pleine (D-120). */
  onMailboxFull?: () => void;
  baseUrl?: string;
  /** Langue de l'interface, pour les textes que l'API écrit (citation d'une réponse). */
  language?: () => string;
}

async function problemOf(response: Response): Promise<{
  type: string;
  reason?: string;
  details?: ProblemDetails;
}> {
  const unknown = { type: '/problems/unknown' };
  if (!(response.headers.get('content-type') ?? '').startsWith('application/problem+json')) {
    return unknown;
  }
  try {
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return unknown;
    const { type, reason, holder, written } = body as Record<string, unknown>;
    if (typeof type !== 'string' || !PROBLEM_TYPE.test(type)) return unknown;
    return {
      type,
      ...(typeof reason === 'string' && PROBLEM_REASON.test(reason) ? { reason } : {}),
      details: {
        ...(typeof holder === 'string' ? { holder: holder.slice(0, 200) } : {}),
        ...(typeof written === 'string' ? { written } : {}),
      },
    };
  } catch {
    return unknown;
  }
}

export function createApiClient(options: CreateApiClientOptions): ApiClient {
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const baseUrl = options.baseUrl ?? '/api/v1';

  interface Call {
    method: string;
    path: string;
    body?: unknown;
    /** Corps binaire envoyé tel quel, avec son type. */
    raw?: { type: string; body: Blob };
    /** Réponse en texte, et non en JSON. */
    text?: boolean;
    /** La requête survit à la page qui l'envoie. */
    keepalive?: boolean;
    /** Au-delà, la requête est abandonnée comme si le réseau manquait. */
    timeoutMs?: number;
  }

  async function send(call: Call, token: string | undefined): Promise<Response> {
    const headers = new Headers({ accept: call.text === true ? '*/*' : 'application/json' });
    if (options.language !== undefined) headers.set('accept-language', options.language());
    if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
    if (call.body !== undefined) headers.set('content-type', 'application/json');
    if (call.raw !== undefined) headers.set('content-type', call.raw.type);
    const body =
      call.raw?.body ?? (call.body === undefined ? undefined : JSON.stringify(call.body));
    try {
      return await fetch(`${baseUrl}${call.path}`, {
        method: call.method,
        headers,
        credentials: 'omit',
        ...(call.keepalive === true ? { keepalive: true } : {}),
        ...(body === undefined ? {} : { body }),
        ...(call.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(call.timeoutMs) }),
      });
    } catch {
      throw new ApiError(0, '/problems/network');
    }
  }

  function unauthenticated(reason: 'expired' | 'rejected'): never {
    options.onUnauthenticated(reason);
    throw new ApiError(401, '/problems/unauthenticated');
  }

  async function call<T>(c: Call, schema: z.ZodType<T>): Promise<T> {
    const sent = options.auth.current()?.accessToken;
    let response = await send(c, sent);
    if (response.status === 401 && (await problemOf(response.clone())).type === REAUTHENTICATE) {
      // Session valide mais trop ancienne pour cette action : la page demande une reconnexion.
      throw new ApiError(401, REAUTHENTICATE);
    }
    if (response.status === 401) {
      // Un seul renouvellement, une seule nouvelle tentative : jamais de boucle. Si le jeton a déjà
      // été renouvelé pendant la requête (autre appel, minuteur), il suffit de le réessayer.
      const now = options.auth.current();
      let token: string;
      if (now !== null && now.accessToken !== sent) {
        token = now.accessToken;
      } else {
        const renewed = await options.auth.renew();
        if (renewed === null) unauthenticated('expired');
        token = renewed.accessToken;
      }
      response = await send(c, token);
      if (response.status === 401) unauthenticated('rejected');
    }
    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      const { type, reason, details } = await problemOf(response);
      if (type === '/problems/mailbox-full') options.onMailboxFull?.();
      throw new ApiError(response.status, type, retryAfter, reason, details);
    }
    if (response.status === 204) return schema.parse(undefined);
    const parsed = schema.safeParse(
      await (c.text === true ? response.text() : response.json()).catch(() => undefined),
    );
    if (!parsed.success) throw new ApiError(response.status, '/problems/invalid-response');
    return parsed.data;
  }

  const get = <T>(path: string, schema: z.ZodType<T>) => call({ method: 'GET', path }, schema);
  const id = encodeURIComponent;
  /** Paramètres présents seulement ; vide sans aucun. */
  const query = (values: Record<string, string | undefined>) => {
    const present = Object.entries(values).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    return present.length === 0 ? '' : `?${new URLSearchParams(present).toString()}`;
  };
  const page = (cursor: string | undefined) =>
    cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;

  return {
    getMe: () => get('/me', meSchema),
    getDriveRoot: () => get('/drive/root', driveNodeSchema),
    getDriveNode: (nodeId) => get(`/drive/nodes/${id(nodeId)}`, driveNodeWithPathSchema),
    listDriveChildren: (folderId, cursor, options) =>
      get(`/drive/nodes/${id(folderId)}/children${query({ ...options, cursor })}`, drivePageSchema),
    searchDrive: (q, options) =>
      get(`/drive/search${query({ ...(q === '' ? {} : { q }), ...options })}`, drivePathPageSchema),
    listDriveRecent: () => get('/drive/recent', drivePathPageSchema),
    listDriveFavorites: (cursor) =>
      get(`/drive/favorites${query({ cursor })}`, drivePathPageSchema),
    setDriveFavorite: (nodeId, favorite) =>
      call(
        { method: favorite ? 'PUT' : 'DELETE', path: `/drive/nodes/${id(nodeId)}/favorite` },
        z.undefined(),
      ),
    listDriveShared: (cursor) => get(`/drive/shared${query({ cursor })}`, drivePathPageSchema),
    listDriveShares: async (nodeId) =>
      (
        await get(
          `/drive/nodes/${id(nodeId)}/shares`,
          z.object({ items: z.array(driveShareSchema) }),
        )
      ).items,
    shareDriveNode: (nodeId, { type, id: subjectId }, permission) =>
      call(
        {
          method: 'PUT',
          path: `/drive/nodes/${id(nodeId)}/shares`,
          body: { subject: { type, id: subjectId }, permission },
        },
        z.undefined(),
      ),
    unshareDriveNode: (nodeId, subject) =>
      call(
        {
          method: 'DELETE',
          path: `/drive/nodes/${id(nodeId)}/shares/${subject.type}/${id(subject.id)}`,
        },
        z.undefined(),
      ),
    searchMembers: async (q, type) =>
      (await get(`/members${query({ q, type })}`, z.object({ items: z.array(memberSchema) })))
        .items,
    createDriveFolder: (parentId, name) =>
      call({ method: 'POST', path: '/drive/folders', body: { parentId, name } }, driveNodeSchema),
    ensureDriveFolders: async (parentId, paths) =>
      (
        await call(
          { method: 'POST', path: '/drive/folders/ensure', body: { parentId, paths } },
          z.object({ folders: z.record(z.string(), z.uuid()) }),
        )
      ).folders,
    updateDriveNode: (nodeId, patch) =>
      call({ method: 'PATCH', path: `/drive/nodes/${id(nodeId)}`, body: patch }, driveNodeSchema),
    trashDriveNode: (nodeId) =>
      call({ method: 'DELETE', path: `/drive/nodes/${id(nodeId)}` }, z.undefined()),
    listDriveTrash: (cursor) => get(`/drive/trash${page(cursor)}`, drivePageSchema),
    restoreDriveNode: (nodeId) =>
      call({ method: 'POST', path: `/drive/nodes/${id(nodeId)}/restore` }, driveNodeSchema),
    emptyDriveTrash: () =>
      call({ method: 'DELETE', path: '/drive/trash' }, z.object({ deleted: z.number() })),
    getDriveUsage: () => get('/drive/usage', driveUsageSchema),
    startDriveUpload: (input) =>
      call({ method: 'POST', path: '/drive/uploads', body: input }, uploadSchema),
    issueDriveDownload: (nodeId, versionId) => {
      const version = versionId === undefined ? '' : `/versions/${id(versionId)}`;
      return call(
        { method: 'POST', path: `/drive/nodes/${id(nodeId)}${version}/download` },
        downloadSchema,
      );
    },
    issueDriveArchive: async (nodeIds) => {
      const link = await call(
        { method: 'POST', path: '/drive/archives', body: { nodeIds } },
        archiveSchema,
      );
      if (link.url === null) return link;
      // Une archive note l'heure de ses fichiers sans fuseau : celle que la personne lit à l'écran.
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      return { ...link, url: `${link.url}?timeZone=${encodeURIComponent(timeZone)}` };
    },
    startDriveExtraction: (nodeId, password) =>
      call(
        {
          method: 'POST',
          path: '/drive/extractions',
          body: { nodeId, ...(password === undefined ? {} : { password }) },
        },
        archiveJobSchema,
      ),
    startDriveCompression: (input) =>
      call(
        {
          method: 'POST',
          path: '/drive/compressions',
          body: { ...input, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        },
        archiveJobSchema,
      ),
    startDriveCopy: (nodeId) =>
      call({ method: 'POST', path: '/drive/copies', body: { nodeId } }, archiveJobSchema),
    startDriveProtection: (body) =>
      call({ method: 'POST', path: '/drive/protections', body }, archiveJobSchema),
    startDriveUnprotection: (body) =>
      call({ method: 'POST', path: '/drive/unprotections', body }, archiveJobSchema),
    listDriveArchiveJobs: async () =>
      (await get('/drive/archive-jobs', z.object({ items: z.array(archiveJobSchema) }))).items,
    cancelDriveArchiveJob: (jobId) =>
      call(
        { method: 'POST', path: `/drive/archive-jobs/${id(jobId)}/cancellation` },
        archiveJobSchema,
      ),
    dismissDriveArchiveJob: (jobId) =>
      call({ method: 'DELETE', path: `/drive/archive-jobs/${id(jobId)}` }, z.undefined()),
    listDriveVersions: async (nodeId) =>
      (
        await get(
          `/drive/nodes/${id(nodeId)}/versions`,
          z.object({ items: z.array(driveVersionSchema) }),
        )
      ).items,
    restoreDriveVersion: (nodeId, versionId) =>
      call(
        {
          method: 'POST',
          path: `/drive/nodes/${id(nodeId)}/versions/${id(versionId)}/restore`,
        },
        driveNodeSchema,
      ),
    issueDrivePreview: (nodeId) =>
      call({ method: 'POST', path: `/drive/nodes/${id(nodeId)}/preview` }, previewSchema),
    releaseDriveContent: (nodeId, versionId) =>
      call(
        {
          method: 'POST',
          path: `/drive/nodes/${id(nodeId)}/release`,
          ...(versionId === undefined ? {} : { body: { versionId } }),
        },
        driveNodeSchema,
      ),
    createDriveDocument: (parentId, kind, name) =>
      call(
        { method: 'POST', path: `/drive/nodes/${id(parentId)}/documents`, body: { kind, name } },
        driveNodeSchema,
      ),
    openDriveEditor: (nodeId) =>
      call({ method: 'POST', path: `/drive/nodes/${id(nodeId)}/edit` }, editSessionSchema),
    readDriveText: (nodeId) => get(`/drive/nodes/${id(nodeId)}/text`, driveTextSchema),
    beginDriveText: (nodeId, take) =>
      call(
        { method: 'POST', path: `/drive/nodes/${id(nodeId)}/text/session`, body: { take } },
        textSessionSchema,
      ),
    renewDriveText: (nodeId, session) =>
      call(
        { method: 'PUT', path: `/drive/nodes/${id(nodeId)}/text/session`, body: { session } },
        contentIdSchema,
      ),
    saveDriveText: (nodeId, session, input) =>
      call(
        {
          method: 'PUT',
          path: `/drive/nodes/${id(nodeId)}/text`,
          body: { session, ...input },
          // Sans fin, elle bloquerait les enregistrements suivants. 2 Mio passent en deux minutes à 150 kbit/s.
          timeoutMs: 120_000,
        },
        contentIdSchema,
      ),
    endDriveText: (nodeId, session) =>
      call(
        {
          method: 'POST',
          path: `/drive/nodes/${id(nodeId)}/text/session/end`,
          body: { session },
          keepalive: true,
        },
        z.undefined(),
      ),
    listCalendars: async () =>
      (await get('/calendar/calendars', z.object({ items: z.array(calendarInfoSchema) }))).items,
    listOccurrences: (window) =>
      get(`/calendar/occurrences?${new URLSearchParams(window).toString()}`, occurrencePageSchema),
    createCalendar: (input) =>
      call({ method: 'POST', path: '/calendar/calendars', body: input }, calendarInfoSchema),
    updateCalendar: (calendarId, changes) =>
      call(
        { method: 'PATCH', path: `/calendar/calendars/${id(calendarId)}`, body: changes },
        calendarInfoSchema,
      ),
    searchEvents: (options) =>
      get(
        `/calendar/events?${new URLSearchParams(options).toString()}`,
        z.object({ items: z.array(foundEventSchema), truncated: z.boolean() }),
      ),
    getEvent: (eventId) => get(`/calendar/events/${id(eventId)}`, calendarEventSchema),
    createEvent: (input) =>
      call({ method: 'POST', path: '/calendar/events', body: input }, calendarEventSchema),
    updateEvent: (eventId, changes) =>
      call(
        { method: 'PATCH', path: `/calendar/events/${id(eventId)}`, body: changes },
        calendarEventSchema,
      ),
    deleteEvent: (eventId) =>
      call({ method: 'DELETE', path: `/calendar/events/${id(eventId)}` }, z.undefined()),
    listAddressBooks: async () =>
      (await get('/contacts/address-books', z.object({ items: z.array(addressBookSchema) }))).items,
    listContacts: ({ query, addressBookId, group, cursor, limit }) => {
      const params = new URLSearchParams();
      if (query !== undefined && query !== '') params.set('query', query);
      if (addressBookId !== undefined) params.set('addressBookId', addressBookId);
      if (group !== undefined) params.set('group', group);
      if (cursor !== undefined) params.set('cursor', cursor);
      if (limit !== undefined) params.set('limit', String(limit));
      const search = params.toString();
      return get(`/contacts${search === '' ? '' : `?${search}`}`, contactPageSchema);
    },
    getContact: (contactId) => get(`/contacts/${id(contactId)}`, contactSchema),
    createContact: (input) =>
      call({ method: 'POST', path: '/contacts', body: input }, contactSchema),
    updateContact: (contactId, changes) =>
      call({ method: 'PATCH', path: `/contacts/${id(contactId)}`, body: changes }, contactSchema),
    deleteContact: (contactId) =>
      call(
        // Elle peut partir en quittant la page (annulation différée).
        { method: 'DELETE', path: `/contacts/${id(contactId)}`, keepalive: true },
        z.undefined(),
      ),
    listContactGroups: async () =>
      (
        await get(
          '/contact-groups',
          z.object({ items: z.array(z.object({ name: z.string(), count: z.number() })) }),
        )
      ).items,
    setContactGroupMembers: (name, contactIds, member) =>
      call(
        { method: 'POST', path: '/contact-groups/members', body: { name, contactIds, member } },
        regroupedSchema,
      ),
    renameContactGroup: (name, newName) =>
      call({ method: 'PATCH', path: '/contact-groups', body: { name, newName } }, regroupedSchema),
    removeContactGroup: (name) =>
      call(
        { method: 'DELETE', path: `/contact-groups?${new URLSearchParams({ name }).toString()}` },
        z.undefined(),
      ),
    listContactBirthdays: async () =>
      (await get('/contact-birthdays', contactBirthdaysSchema)).items,
    listContactDuplicates: () => get('/contact-duplicates', contactDuplicatesSchema),
    previewContactMerge: (contactIds) =>
      call(
        { method: 'POST', path: '/contact-merges/preview', body: { contactIds } },
        mergePreviewSchema,
      ),
    mergeContacts: (contactIds, version) =>
      call(
        { method: 'POST', path: '/contact-merges', body: { contactIds, version } },
        contactSchema,
      ),
    readContactPhoto: async (contactId) =>
      (
        await get(
          `/contacts/${id(contactId)}/photo`,
          z.object({ url: z.string().regex(/^data:image\/(?:jpeg|png|gif|webp);base64,/) }),
        )
      ).url,
    setContactPhoto: (contactId, photo) =>
      call(
        {
          method: 'PUT',
          path: `/contacts/${id(contactId)}/photo`,
          raw: { type: 'image/jpeg', body: photo },
        },
        contactSchema,
      ),
    removeContactPhoto: (contactId) =>
      call({ method: 'DELETE', path: `/contacts/${id(contactId)}/photo` }, contactSchema),
    importContacts: (file, addressBookId) =>
      call(
        {
          method: 'POST',
          path: `/contacts/imports${addressBookId === undefined ? '' : `?addressBookId=${id(addressBookId)}`}`,
          raw: { type: 'text/vcard', body: file },
        },
        importResultSchema,
      ),
    listAppPasswords: async () =>
      (await get('/app-passwords', z.object({ items: z.array(appPasswordSchema) }))).items,
    createAppPassword: (label, profile) =>
      call(
        { method: 'POST', path: '/app-passwords', body: { label, profile } },
        createdAppPasswordSchema,
      ),
    revokeAppPassword: (passwordId) =>
      call({ method: 'DELETE', path: `/app-passwords/${id(passwordId)}` }, z.undefined()),
    revokeAllAppPasswords: () => call({ method: 'DELETE', path: '/app-passwords' }, z.undefined()),
    getDavSettings: () => get('/app-passwords/dav-settings', davSettingsSchema),
    getMailSettings: async () =>
      (
        await get(
          '/app-passwords/mail-settings',
          z.object({ settings: mailSettingsSchema.nullable() }),
        )
      ).settings,
    listOwnAddresses: () => get('/mail/addresses', ownAddressesSchema),
    createOwnAddress: async (address) => {
      await call({ method: 'POST', path: '/mail/addresses', body: { address } }, ownAddressBase);
    },
    retireOwnAddress: (addressId) =>
      call({ method: 'DELETE', path: `/mail/addresses/${id(addressId)}` }, z.undefined()),
    requestRedirect: (request) =>
      call({ method: 'PUT', path: '/mail/redirects', body: request }, mailRedirectSchema),
    confirmRedirect: (redirectId, code) =>
      call(
        { method: 'POST', path: `/mail/redirects/${id(redirectId)}/confirm`, body: { code } },
        mailRedirectSchema,
      ),
    stopRedirect: (redirectId) =>
      call({ method: 'DELETE', path: `/mail/redirects/${id(redirectId)}` }, z.undefined()),
    getMailSpace: () => get('/mail/space', mailSpaceSchema),
    getAbsence: () => get('/mail/absence', mailAbsenceSchema),
    setAbsence: (request) =>
      call({ method: 'PUT', path: '/mail/absence', body: request }, mailAbsenceSchema),
    stopAbsence: () => call({ method: 'DELETE', path: '/mail/absence' }, z.undefined()),
    listMailboxes: async () =>
      (await get('/email/mailboxes', z.object({ items: z.array(mailboxSchema) }))).items,
    emptyMailbox: (mailboxId) =>
      call({ method: 'DELETE', path: `/email/mailboxes/${id(mailboxId)}/messages` }, z.undefined()),
    createMailbox: (name, parentId) =>
      call(
        {
          method: 'POST',
          path: '/email/mailboxes',
          body: { name, ...(parentId === undefined ? {} : { parentId }) },
        },
        mailboxSchema,
      ),
    listImports: async () =>
      (await get('/email/imports', z.object({ items: z.array(importViewSchema) }))).items,
    startImport: () => call({ method: 'POST', path: '/email/imports' }, importViewSchema),
    importMessages: (importId, batch) =>
      call(
        {
          method: 'POST',
          path: `/email/imports/${id(importId)}/messages`,
          raw: { body: batch, type: 'application/octet-stream' },
        },
        z.unknown(),
      ),
    knownImportMessages: async (importId, fingerprints) =>
      (
        await call(
          {
            method: 'POST',
            path: `/email/imports/${id(importId)}/known`,
            body: { fingerprints },
          },
          z.object({ known: z.array(z.string()) }),
        )
      ).known,
    finishImport: (importId) =>
      call({ method: 'POST', path: `/email/imports/${id(importId)}/finish` }, importViewSchema),
    cancelImport: (importId) =>
      call({ method: 'POST', path: `/email/imports/${id(importId)}/cancel` }, importViewSchema),
    renameMailbox: (mailboxId, name) =>
      call(
        { method: 'PATCH', path: `/email/mailboxes/${id(mailboxId)}`, body: { name } },
        z.undefined(),
      ),
    deleteMailbox: (mailboxId) =>
      call({ method: 'DELETE', path: `/email/mailboxes/${id(mailboxId)}` }, z.undefined()),
    listMessages: ({ mailboxId, filters = [], grouped, cursor, ...wanted }) => {
      const params = new URLSearchParams();
      if (mailboxId !== undefined) params.set('mailbox', mailboxId);
      for (const key of ['q', 'from', 'to', 'since', 'before'] as const) {
        const value = wanted[key];
        if (value !== undefined) params.set(key, value);
      }
      for (const filter of filters) params.append('filter', filter);
      if (grouped === true) params.set('grouped', 'true');
      if (cursor !== undefined) params.set('cursor', cursor);
      return get(`/email/messages?${params.toString()}`, messagePageSchema);
    },
    getConversation: (messageId, { mailboxId, before } = {}) => {
      const params = new URLSearchParams();
      if (mailboxId !== undefined) params.set('mailbox', mailboxId);
      if (before !== undefined) params.set('before', before);
      return get(
        `/email/messages/${id(messageId)}/conversation?${params.toString()}`,
        conversationPageSchema,
      );
    },
    getMessage: (messageId) => get(`/email/messages/${id(messageId)}`, messageSchema),
    updateMessage: (messageId, changes) =>
      call(
        { method: 'PATCH', path: `/email/messages/${id(messageId)}`, body: changes },
        z.undefined(),
      ),
    deleteMessage: (messageId, opts) =>
      call(
        {
          method: 'DELETE',
          path: `/email/messages/${id(messageId)}${opts?.permanent === true ? '?permanent=true' : ''}`,
        },
        z.undefined(),
      ),
    listMailIdentities: async () =>
      (await get('/email/identities', z.object({ items: z.array(mailIdentitySchema) }))).items,
    listSignatures: async () =>
      (await get('/email/signatures', z.object({ items: z.array(signatureSchema) }))).items,
    saveSignature: (body) =>
      call({ method: 'PUT', path: '/email/signatures', body }, signatureSchema),
    prepareReply: (messageId, body) =>
      call(
        { method: 'POST', path: `/email/messages/${id(messageId)}/reply`, body },
        preparedDraftSchema,
      ),
    prepareForward: (messageId, body) =>
      call(
        { method: 'POST', path: `/email/messages/${id(messageId)}/forward`, body },
        preparedDraftSchema,
      ),
    getDraft: (draftId) => get(`/email/drafts/${id(draftId)}`, savedDraftSchema),
    createDraft: (body) => call({ method: 'POST', path: '/email/drafts', body }, messageSchema),
    updateDraft: (draftId, body) =>
      call({ method: 'PUT', path: `/email/drafts/${id(draftId)}`, body }, messageSchema),
    sendDraft: (draftId) =>
      call({ method: 'POST', path: `/email/drafts/${id(draftId)}/send` }, sentSchema),
    uploadMailAttachment: (file) =>
      call(
        {
          method: 'POST',
          path: '/email/attachments',
          raw: { type: 'application/octet-stream', body: file },
        },
        z.object({ blobId: z.string() }),
      ),
    getInvitation: async (messageId) =>
      (
        await get(
          `/email/messages/${id(messageId)}/invitation`,
          z.object({ invitation: receivedInvitationSchema.nullable() }),
        )
      ).invitation,
    answerInvitation: (messageId, answer) =>
      call(
        {
          method: 'POST',
          path: `/email/messages/${id(messageId)}/invitation/answer`,
          body: { answer },
        },
        z.undefined(),
      ),
    readInvitation: async (file, timeZone) =>
      (
        await call(
          {
            method: 'POST',
            path: `/calendar/invitations/read?${new URLSearchParams({ timeZone }).toString()}`,
            raw: { type: 'text/calendar', body: file },
          },
          z.object({ invitation: invitationViewSchema.nullable() }),
        )
      ).invitation,
    applyInvitation: async (file, options) => {
      const query = new URLSearchParams(options).toString();
      await call(
        {
          method: 'POST',
          path: `/calendar/invitations/apply${query === '' ? '' : `?${query}`}`,
          raw: { type: 'text/calendar', body: file },
        },
        z.object({ eventId: z.string().nullable() }),
      );
    },
    exportCalendar: (calendarId) =>
      call(
        { method: 'GET', path: `/calendar/calendars/${id(calendarId)}/export`, text: true },
        z.string().startsWith('BEGIN:VCALENDAR'),
      ),
    importCalendar: (file, calendarId) =>
      call(
        {
          method: 'POST',
          path: `/calendar/imports${calendarId === undefined ? '' : `?calendarId=${id(calendarId)}`}`,
          raw: { type: 'text/calendar', body: file },
        },
        importResultSchema,
      ),
  };
}
