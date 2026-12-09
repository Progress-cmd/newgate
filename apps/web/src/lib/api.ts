// Client de l'API core (/api/v1), avec le jeton d'accès courant. Les réponses sont validées par le
// contrat ; les erreurs ne gardent que le statut et le type RFC 9457, jamais le détail brut.
import { z } from 'zod';
import type { Auth } from './auth.ts';

// Pas de compilation par `new Function` : la CSP stricte (sans unsafe-eval) la signalerait.
z.config({ jitless: true });

/** Contrat de GET /api/v1/me (modules/identity/src/http/routes.ts). */
export const meSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }),
  tenant: z.object({ id: z.uuid(), name: z.string(), kind: z.enum(['personal', 'organization']) }),
  entitlements: z.record(z.string(), z.union([z.number(), z.boolean()])),
});
export type Me = z.infer<typeof meSchema>;

/** Contrats du drive (modules/drive/src/http/routes.ts). */
export const driveNodeSchema = z.object({
  nodeId: z.uuid(),
  kind: z.enum(['root', 'folder', 'file']),
  parentId: z.uuid().nullable(),
  name: z.string(),
  sizeBytes: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  trashedAt: z.string().nullable(),
});
export type DriveNode = z.infer<typeof driveNodeSchema>;
export const driveNodeWithPathSchema = driveNodeSchema.extend({
  path: z.array(z.object({ nodeId: z.uuid(), name: z.string() })),
});
export type DriveNodeWithPath = z.infer<typeof driveNodeWithPathSchema>;
const drivePageSchema = z.object({ items: z.array(driveNodeSchema), next: z.string().nullable() });
export type DrivePage = z.infer<typeof drivePageSchema>;
export const driveUsageSchema = z.object({
  usedBytes: z.number(),
  reservedBytes: z.number(),
  limitBytes: z.number(),
  maxFileBytes: z.number(),
});
export type DriveUsage = z.infer<typeof driveUsageSchema>;
const uploadSchema = z.object({ uploadId: z.uuid(), expiresAt: z.string() });
// URL relative de la route publique de téléchargement, rien d'autre (pas de redirection ouverte).
const downloadSchema = z.object({
  url: z.string().regex(/^\/api\/v1\/drive\/downloads\/[A-Za-z0-9._-]+$/),
  expiresAt: z.string(),
});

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
});
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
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
  /** Clé d'idempotence : un double envoi ne crée qu'un événement. */
  uid?: string;
}
export type EventChanges = Partial<
  EventTiming & { title: string; location: string | null; description: string | null }
>;
export const importResultSchema = z.object({
  created: z.number().int(),
  skipped: z.number().int(),
  failed: z.array(z.object({ uid: z.string().optional(), reason: z.string() })),
});
export type ImportResult = z.infer<typeof importResultSchema>;

const PROBLEM_TYPE = /^\/problems\/[a-z0-9-]{1,64}$/;

export class ApiError extends Error {
  override readonly name = 'ApiError';
  /**
   * @param status statut HTTP (0 : le serveur n'a pas répondu).
   * @param type type RFC 9457 de core (`/problems/<slug>`), ou un type générique de ce client.
   * @param retryAfter délai d'attente annoncé par `Retry-After`, en secondes (refus 429 ou 503).
   */
  constructor(
    readonly status: number,
    readonly type: string,
    readonly retryAfter?: number,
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
  listDriveChildren: (folderId: string, cursor?: string) => Promise<DrivePage>;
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
  issueDriveDownload: (nodeId: string) => Promise<{ url: string; expiresAt: string }>;
  listCalendars: () => Promise<CalendarInfo[]>;
  listOccurrences: (window: {
    from: string;
    to: string;
    timeZone: string;
  }) => Promise<{ items: Occurrence[]; truncated: boolean }>;
  getEvent: (eventId: string) => Promise<CalendarEvent>;
  createEvent: (input: NewEvent) => Promise<CalendarEvent>;
  updateEvent: (eventId: string, changes: EventChanges) => Promise<CalendarEvent>;
  deleteEvent: (eventId: string) => Promise<void>;
  /** Corps envoyé tel quel (`text/calendar`), jamais lu par l'interface. */
  importCalendar: (file: Blob, calendarId?: string) => Promise<ImportResult>;
}

export interface CreateApiClientOptions {
  auth: Pick<Auth, 'current' | 'renew'>;
  fetch?: typeof globalThis.fetch;
  /**
   * L'API refuse la session : `expired` si le renouvellement a échoué, `rejected` si un jeton
   * renouvelé est encore refusé. L'interface revient à l'accueil.
   */
  onUnauthenticated: (reason: 'expired' | 'rejected') => void;
  baseUrl?: string;
}

async function problemType(response: Response): Promise<string> {
  if (!(response.headers.get('content-type') ?? '').startsWith('application/problem+json')) {
    return '/problems/unknown';
  }
  try {
    const body: unknown = await response.json();
    const type =
      typeof body === 'object' && body !== null ? (body as { type?: unknown }).type : null;
    return typeof type === 'string' && PROBLEM_TYPE.test(type) ? type : '/problems/unknown';
  } catch {
    return '/problems/unknown';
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
  }

  async function send(call: Call, token: string | undefined): Promise<Response> {
    const headers = new Headers({ accept: 'application/json' });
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
        ...(body === undefined ? {} : { body }),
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
      throw new ApiError(response.status, await problemType(response), retryAfter);
    }
    if (response.status === 204) return schema.parse(undefined);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new ApiError(response.status, '/problems/invalid-response');
    return parsed.data;
  }

  const get = <T>(path: string, schema: z.ZodType<T>) => call({ method: 'GET', path }, schema);
  const id = encodeURIComponent;
  const page = (cursor: string | undefined) =>
    cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;

  return {
    getMe: () => get('/me', meSchema),
    getDriveRoot: () => get('/drive/root', driveNodeSchema),
    getDriveNode: (nodeId) => get(`/drive/nodes/${id(nodeId)}`, driveNodeWithPathSchema),
    listDriveChildren: (folderId, cursor) =>
      get(`/drive/nodes/${id(folderId)}/children${page(cursor)}`, drivePageSchema),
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
    issueDriveDownload: (nodeId) =>
      call({ method: 'POST', path: `/drive/nodes/${id(nodeId)}/download` }, downloadSchema),
    listCalendars: async () =>
      (await get('/calendar/calendars', z.object({ items: z.array(calendarInfoSchema) }))).items,
    listOccurrences: (window) =>
      get(`/calendar/occurrences?${new URLSearchParams(window).toString()}`, occurrencePageSchema),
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
