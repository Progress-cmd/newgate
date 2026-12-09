// Import `.ics` (D-64, US-2.1.6) : blob JMAP, CalendarEvent/parse, puis /set par lots, toujours sans
// message de planification. Un UID déjà présent est ignoré, jamais écrasé ; aucune URL n'est suivie.
import { createHash } from 'node:crypto';
import { type MailApi, type MailContext, NotFoundError } from '@newgate/module-mail';
import { createCalendarGateway } from '../infra/stalwart/calendar-jmap.ts';

/** Taille maximale d'un fichier importé (D-64). */
export const IMPORT_MAX_BYTES = 10 * 2 ** 20;
/** Objets (événements, tâches…) au plus par fichier (D-64). */
export const IMPORT_MAX_EVENTS = 5000;
/** Créations par appel `/set` : `maxObjectsInSet` de Stalwart. */
export const IMPORT_BATCH = 500;
/** Refus détaillés au plus dans le bilan. */
export const IMPORT_MAX_FAILURES = 100;
/** Délai d'un appel de l'import (D-60). */
const IMPORT_TIMEOUT_MS = 30_000;
/** Réponse de `parse` : bien plus grosse que le fichier (JSON de chaque événement). */
const PARSE_MAX_RESPONSE_BYTES = 64 * 2 ** 20;

/** Plus de IMPORT_MAX_EVENTS objets : rien n'est importé. */
export class ImportTooLargeError extends Error {
  constructor() {
    super('Fichier à importer trop volumineux');
    this.name = 'ImportTooLargeError';
  }
}

/** Fichier illisible ou événement sans début : rien n'est importé. */
export class MalformedImportError extends Error {
  constructor() {
    super('Fichier iCalendar illisible');
    this.name = 'MalformedImportError';
  }
}

export interface ImportResult {
  created: number;
  /** Déjà présents (même UID) ou non pris en charge (VTODO…). */
  skipped: number;
  failed: { uid?: string; reason: string }[];
}

export interface CalendarImporter {
  importIcs(ctx: MailContext, body: Uint8Array, calendarId?: string): Promise<ImportResult>;
}

type Obj = Record<string, unknown>;

/** JSON aux clés triées : même contenu, même texte. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Obj)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Raison d'un refus de Stalwart, sans son texte. */
function reasonOf(error: { type?: unknown; properties?: unknown }): string {
  const properties = Array.isArray(error.properties) ? (error.properties as unknown[]) : [];
  if (properties.includes('participants')) return 'maxAttendees';
  return typeof error.type === 'string' ? error.type : 'refused';
}

/** Refus d'un UID déjà présent (fait 6) : ignoré, rien n'est écrasé. */
function isDuplicate(error: { type?: unknown; properties?: unknown; description?: unknown }) {
  return (
    error.type === 'invalidProperties' &&
    Array.isArray(error.properties) &&
    error.properties.length === 1 &&
    error.properties[0] === 'uid' &&
    typeof error.description === 'string' &&
    /already exists/i.test(error.description)
  );
}

export function createCalendarImporter(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob'>;
}): CalendarImporter {
  const { mail } = deps;
  const gateway = createCalendarGateway(mail);
  const opts = { timeoutMs: IMPORT_TIMEOUT_MS };

  return {
    async importIcs(ctx, body, calendarId) {
      if (body.byteLength > IMPORT_MAX_BYTES) throw new ImportTooLargeError();
      const calendars = await gateway.calendars(ctx);
      const target =
        calendarId === undefined
          ? (calendars.find((c) => c.isDefault === true) ?? calendars[0])
          : calendars.find((c) => c.id === calendarId);
      if (target === undefined) throw new NotFoundError();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(body);
          controller.close();
        },
      });
      const { blobId } = await mail.uploadBlob(
        ctx,
        'calendars',
        stream,
        'text/calendar',
        IMPORT_MAX_BYTES,
        opts,
      );
      const parsed = await gateway.parse(ctx, blobId, {
        ...opts,
        maxResponseBytes: PARSE_MAX_RESPONSE_BYTES,
      });
      if (parsed === null || parsed.length === 0) throw new MalformedImportError();
      if (parsed.length > IMPORT_MAX_EVENTS) throw new ImportTooLargeError();

      const events = parsed.filter((o) => o['@type'] === 'Event');
      let skipped = parsed.length - events.length;
      // Un événement sans début vient d'une ligne illisible : tout le fichier est refusé, rien n'est écrit.
      if (events.some((e) => typeof e.start !== 'string')) throw new MalformedImportError();

      const prepared = events.map((event) => {
        // `method` (METHOD:PUBLISH ou REQUEST) est immuable pour /set (fait 5) ; l'import ne
        // planifie rien. Sans UID, un UID stable tiré du contenu rend le second import idempotent.
        const rest = Object.fromEntries(
          Object.entries(event).filter(([key, value]) => key !== 'method' && value !== null),
        );
        const uid =
          typeof rest.uid === 'string'
            ? rest.uid
            : `import-${createHash('sha256').update(canonical(rest)).digest('hex')}@newgate`;
        return { ...rest, uid, calendarIds: { [target.id]: true } };
      });

      let created = 0;
      const failed: ImportResult['failed'] = [];
      for (let from = 0; from < prepared.length; from += IMPORT_BATCH) {
        const batch = prepared.slice(from, from + IMPORT_BATCH);
        const create = Object.fromEntries(batch.map((e, i) => [`e${String(i)}`, e]));
        const result = await gateway.set(ctx, { create }, opts);
        created += Object.keys((result.created as Obj | null | undefined) ?? {}).length;
        const refused = (result.notCreated as Record<string, Obj> | null | undefined) ?? {};
        for (const [key, error] of Object.entries(refused)) {
          if (isDuplicate(error)) {
            skipped += 1;
            continue;
          }
          if (failed.length < IMPORT_MAX_FAILURES) {
            const uid = batch[Number(key.slice(1))]?.uid;
            failed.push({ ...(uid === undefined ? {} : { uid }), reason: reasonOf(error) });
          }
        }
      }
      return { created, skipped, failed };
    },
  };
}
