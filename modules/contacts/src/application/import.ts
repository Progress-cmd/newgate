// Import `.vcf` (D-64, US-2.1.9) : blob JMAP, ContactCard/parse (vCard 2.1, 3.0 et 4.0, y compris
// QUOTED-PRINTABLE et CHARSET), puis /set par lots. Un UID déjà présent est ignoré ; une carte sans
// UID reçoit un UID tiré de son contenu ; aucune URL n'est suivie ; une photo de plus de 1 Mio est refusée.
import { createHash } from 'node:crypto';
import { type MailApi, type MailContext, NotFoundError } from '@newgate/module-mail';
import { createContactsGateway } from '../infra/stalwart/contacts-jmap.ts';

/** Taille maximale d'un fichier importé (D-64). */
export const IMPORT_MAX_BYTES = 10 * 2 ** 20;
/** Cartes au plus par fichier (D-64). */
export const IMPORT_MAX_CARDS = 5000;
/** Photo intégrée au plus (US-2.1.9). */
export const IMPORT_MAX_PHOTO_BYTES = 2 ** 20;
/** Créations par appel `/set` : `maxObjectsInSet` de Stalwart. */
const IMPORT_BATCH = 500;
const IMPORT_MAX_FAILURES = 100;
const IMPORT_TIMEOUT_MS = 30_000;
const PARSE_MAX_RESPONSE_BYTES = 64 * 2 ** 20;

/** Plus de IMPORT_MAX_CARDS cartes : rien n'est importé. */
export class ImportTooLargeError extends Error {
  constructor() {
    super('Fichier à importer trop volumineux');
    this.name = 'ImportTooLargeError';
  }
}

/** Fichier illisible : rien n'est importé. */
export class MalformedImportError extends Error {
  constructor() {
    super('Fichier vCard illisible');
    this.name = 'MalformedImportError';
  }
}

export interface ImportResult {
  created: number;
  /** Déjà présentes (même UID ou même contenu sans UID). */
  skipped: number;
  failed: { uid?: string; reason: string }[];
}

type Obj = Record<string, unknown>;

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

/** Octets d'une photo intégrée (`data:…;base64,`), 0 pour une URL. */
function embeddedBytes(uri: unknown): number {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) return 0;
  const comma = uri.indexOf(',');
  const payload = uri.slice(comma + 1);
  return uri.slice(0, comma).endsWith(';base64')
    ? Math.floor((payload.replace(/=+$/, '').length * 3) / 4)
    : payload.length;
}

const tooBigPhoto = (card: Obj) =>
  Object.values((card.media as Record<string, Obj> | null | undefined) ?? {}).some(
    (m) => embeddedBytes(m.uri) > IMPORT_MAX_PHOTO_BYTES,
  );

export function createContactsImporter(deps: { mail: Pick<MailApi, 'jmap' | 'uploadBlob'> }) {
  const { mail } = deps;
  const gateway = createContactsGateway(mail);
  const opts = { timeoutMs: IMPORT_TIMEOUT_MS };

  return {
    async importVcf(
      ctx: MailContext,
      body: Uint8Array,
      addressBookId?: string,
    ): Promise<ImportResult> {
      if (body.byteLength > IMPORT_MAX_BYTES) throw new ImportTooLargeError();
      const books = await gateway.addressBooks(ctx);
      const target =
        addressBookId === undefined
          ? (books.find((b) => b.isDefault === true) ?? books[0])
          : books.find((b) => b.id === addressBookId);
      if (target === undefined) throw new NotFoundError();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(body);
          controller.close();
        },
      });
      const { blobId } = await mail.uploadBlob(
        ctx,
        'contacts',
        stream,
        'text/vcard',
        IMPORT_MAX_BYTES,
        opts,
      );
      const parsed = await gateway.parse(ctx, blobId, {
        ...opts,
        maxResponseBytes: PARSE_MAX_RESPONSE_BYTES,
      });
      if (parsed === null || parsed.length === 0) throw new MalformedImportError();
      if (parsed.length > IMPORT_MAX_CARDS) throw new ImportTooLargeError();

      const failed: ImportResult['failed'] = [];
      const fail = (uid: unknown, reason: string) => {
        if (failed.length < IMPORT_MAX_FAILURES) {
          failed.push({ ...(typeof uid === 'string' ? { uid } : {}), reason });
        }
      };
      const prepared: Obj[] = [];
      for (const card of parsed) {
        if (tooBigPhoto(card)) {
          fail(card.uid, 'photoTooLarge');
          continue;
        }
        const rest = Object.fromEntries(Object.entries(card).filter(([, v]) => v !== null));
        const uid =
          typeof rest.uid === 'string'
            ? rest.uid
            : `import-${createHash('sha256').update(canonical(rest)).digest('hex')}@newgate`;
        prepared.push({ ...rest, uid, addressBookIds: { [target.id]: true } });
      }

      let created = 0;
      let skipped = 0;
      for (let from = 0; from < prepared.length; from += IMPORT_BATCH) {
        const batch = prepared.slice(from, from + IMPORT_BATCH);
        const create = Object.fromEntries(batch.map((c, i) => [`c${String(i)}`, c]));
        const result = await gateway.set(ctx, { create }, opts);
        created += Object.keys((result.created as Obj | null | undefined) ?? {}).length;
        for (const [key, error] of Object.entries(
          (result.notCreated as Record<string, Obj> | null | undefined) ?? {},
        )) {
          if (isDuplicate(error)) skipped += 1;
          else
            fail(
              batch[Number(key.slice(1))]?.uid,
              typeof error.type === 'string' ? error.type : 'refused',
            );
        }
      }
      return { created, skipped, failed };
    },
  };
}
