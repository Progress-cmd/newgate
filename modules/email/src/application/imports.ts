// Import d'anciennes boîtes (D-106). Chaque message est noté avant d'être demandé à Stalwart : après une
// panne entre les deux, on le retrouve par sa date et sa marque au lieu de le créer une deuxième fois.
import { createHash } from 'node:crypto';
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  StalwartResponseTooLargeError,
} from '@newgate/module-mail';
import { type ModuleDatabase, newId } from '@newgate/platform';
import {
  ImportClosedError,
  ImportOpenError,
  ImportQuotaError,
  ImportSettlingError,
  InvalidBatchError,
  MessageTooLargeError,
} from '../domain/errors.ts';
import {
  type BatchItem,
  createByteReader,
  type ImportOutcome,
  type ImportState,
  jmapDate,
  MAX_IMPORT_MESSAGE_BYTES,
  messageIdOf,
  readBatchHeader,
} from '../domain/import.ts';
import { IMPORT_HEADER, importMark, readImportMark } from '../domain/import-mark.ts';
import { type JmapEmail, type JmapMailbox, mailboxesOf } from '../domain/views.ts';
import { createByteBudget } from '../infra/budget.ts';
import { type Args, createEmailGateway, refusal, succeeded } from '../infra/email-jmap.ts';
import { createGate } from '../infra/gate.ts';
import * as table from '../infra/imports.ts';

/** Octets importés par personne et par heure : la moitié d'un disque lent, bien plus qu'une boîte. */
export const IMPORT_BYTES_PER_HOUR = 5 * 2 ** 30;
/** Lots traités à la fois dans core : chacun tient un message entier (49 Mo) en mémoire. */
const SLOTS = 3;
/** Délai de lecture d'un lot : une connexion lente ne garde pas sa place sans fin. */
const READ_TIMEOUT_MS = 5 * 60_000;
const WRITE_OPTIONS = { timeoutMs: 30_000 };
/** Après un échec, Stalwart peut encore finir : attendre avant de conclure qu'un message manque. */
const SETTLE_MS = 60_000;
/** Durée d'une étape d'annulation ; l'interface rappelle tant que ce n'est pas fini. */
const CANCEL_STEP_MS = 8_000;
const CHUNK = 500;
/** Le courrier arrivé depuis est relu au plus à ce rythme. */
const REFRESH_MS = 60_000;
/** Marge sur l'heure d'arrivée, entre l'horloge de core et celle de Stalwart. */
const CLOCK_MARGIN_MS = 5 * 60_000;
/** Imports dont les identifiants connus restent en mémoire. */
const MAX_KNOWN = 20;

export interface ImportContext extends MailContext {
  /** Droit d'usage `mailMaxMessageMb`, en octets. */
  maxMessageBytes: number;
  /** Droit d'usage `mailImportMb`, en octets, tous imports confondus. */
  maxImportBytes: number;
}

export interface ImportView {
  id: string;
  state: ImportState;
  createdAt: string;
  finishedAt: string | null;
  /** Messages créés et toujours là, ceux gardés après une annulation compris. */
  imported: number;
  existing: number;
  refused: number;
  /** Après une annulation : messages déplacés depuis, donc laissés. */
  kept: number;
}

export interface ImportsApi {
  listImports(ctx: ImportContext): Promise<ImportView[]>;
  getImport(ctx: ImportContext, id: string): Promise<ImportView>;
  /** Ouvre un import ; ImportOpenError s'il y en a déjà un. */
  startImport(ctx: ImportContext): Promise<ImportView>;
  /** Parmi ces empreintes, celles dont le sort est déjà connu : inutile de les renvoyer. */
  knownMessages(ctx: ImportContext, id: string, fingerprints: string[]): Promise<string[]>;
  /** Importe un lot ; le renvoyer rend les mêmes réponses et ne crée rien de plus. */
  importBatch(
    ctx: ImportContext,
    id: string,
    body: ReadableStream<Uint8Array>,
  ): Promise<ImportOutcome[]>;
  finishImport(ctx: ImportContext, id: string): Promise<ImportView>;
  /**
   * Retire ce que l'import a ajouté et qui n'a pas changé de dossier depuis. Travaille quelques secondes :
   * à rappeler tant que l'état est `cancelling`.
   */
  cancelImport(ctx: ImportContext, id: string): Promise<ImportView>;
}

/** Empreinte d'un message brut, tel qu'il est dans le fichier de l'utilisateur. */
export const fingerprintOf = (raw: Uint8Array): string =>
  createHash('sha256').update(raw).digest('hex');

const digest = (id: string) => createHash('sha256').update(id).digest('base64url').slice(0, 22);
const sameSet = (a: readonly string[], b: readonly string[]) =>
  new Set(a).size === new Set(b).size && a.every((value) => b.includes(value));
function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

export function createEmailImports(deps: {
  db: Pick<ModuleDatabase, 'withTenant'>;
  mail: Pick<MailApi, 'jmap' | 'uploadBlob'>;
  settleMs?: number;
  cancelStepMs?: number;
  bytesPerHour?: number;
}): ImportsApi {
  const { db, mail } = deps;
  const settleMs = deps.settleMs ?? SETTLE_MS;
  const cancelStepMs = deps.cancelStepMs ?? CANCEL_STEP_MS;
  const gateway = createEmailGateway(mail);
  const gate = createGate({ slots: SLOTS, perUser: 1 });
  const budget = createByteBudget(deps.bytesPerHour ?? IMPORT_BYTES_PER_HOUR);
  /** Identifiants (`Message-ID`) des messages que cet import n'a pas créés. */
  const known = new Map<string, { ids: Set<string>; readAt: number }>();

  const keyOf = (ctx: MailContext) => `${ctx.tenantId}:${ctx.userId}`;
  /** Une seule écriture à la fois par personne : un lot renvoyé trop tôt attend son tour ailleurs. */
  const exclusively = <T>(ctx: MailContext, task: () => Promise<T>) => gate.run(keyOf(ctx), task);
  const within = <T>(ctx: MailContext, fn: Parameters<typeof db.withTenant<T>>[1]) =>
    db.withTenant(ctx.tenantId, fn);

  async function find(ctx: MailContext, id: string): Promise<ImportView> {
    const [row] = await within(ctx, (tx) => table.listImports(tx, ctx.userId, { id, limit: 1 }));
    if (row === undefined) throw new NotFoundError();
    return row;
  }

  async function running(ctx: MailContext, id: string): Promise<void> {
    if ((await find(ctx, id)).state !== 'running') throw new ImportClosedError();
  }

  /** Marque et `Message-ID` de messages, relus par moitiés tant que la réponse est trop grosse. */
  async function readIds(ctx: MailContext, ids: readonly string[]): Promise<JmapEmail[]> {
    if (ids.length === 0) return [];
    try {
      const result = await gateway.call(ctx, [
        ['Email/get', { ids, properties: ['id', 'messageId', IMPORT_HEADER] }, 'g'],
      ]);
      return succeeded(result('g')).list as JmapEmail[];
    } catch (error) {
      if (!(error instanceof StalwartResponseTooLargeError)) throw error;
      // Un message aux en-têtes démesurés : il ne sera pas reconnu, les autres le seront.
      if (ids.length === 1) return [];
      const half = Math.ceil(ids.length / 2);
      return [
        ...(await readIds(ctx, ids.slice(0, half))),
        ...(await readIds(ctx, ids.slice(half))),
      ];
    }
  }

  /** Tous les messages d'un filtre, par pages. */
  async function* pages(ctx: MailContext, filter: Args): AsyncGenerator<string[]> {
    for (let position = 0; ; position += CHUNK) {
      const result = await gateway.call(ctx, [
        [
          'Email/query',
          {
            filter,
            sort: [{ property: 'receivedAt', isAscending: false }],
            position,
            limit: CHUNK,
          },
          'q',
        ],
      ]);
      const ids = succeeded(result('q')).ids as string[];
      if (ids.length > 0) yield ids;
      if (ids.length < CHUNK) return;
    }
  }

  /** Messages déjà là, hors ceux de cet import : lus une fois, puis complétés par ce qui arrive. */
  async function present(ctx: MailContext, importId: string): Promise<Set<string>> {
    const entry = known.get(importId);
    const now = Date.now();
    if (entry !== undefined && now - entry.readAt < REFRESH_MS) return entry.ids;
    const ids = entry?.ids ?? new Set<string>();
    const filter =
      entry === undefined ? {} : { after: jmapDate(new Date(entry.readAt - CLOCK_MARGIN_MS)) };
    for await (const page of pages(ctx, filter)) {
      for (const email of await readIds(ctx, page)) {
        const [id] = email.messageId ?? [];
        if (id === undefined || readImportMark(email[IMPORT_HEADER])?.importId === importId) {
          continue;
        }
        ids.add(digest(id));
      }
    }
    const [oldest] = known.keys();
    if (oldest !== undefined && known.size >= MAX_KNOWN) known.delete(oldest);
    known.set(importId, { ids, readAt: now });
    return ids;
  }

  /**
   * Tranche le sort des messages demandés sans réponse notée (panne de core, délai dépassé) : trouvés
   * dans Stalwart, ils sont importés ; sinon ils sont oubliés, et le lot renvoyé les recrée.
   */
  async function reconcile(ctx: MailContext, importId: string): Promise<void> {
    for (;;) {
      const pending = await within(ctx, (tx) => table.pendingItems(tx, importId, settleMs));
      if (pending.length === 0) return;
      if (pending.some((item) => item.settling)) throw new ImportSettlingError();
      const wanted = new Set(pending.map((item) => item.fingerprint));
      const found = new Map<string, string>();
      const dates = [...new Set(pending.map((item) => item.receivedAt))];
      for (const date of dates) {
        const next = jmapDate(new Date(Date.parse(date) + 1000));
        for await (const page of pages(ctx, { after: date, before: next })) {
          for (const email of await readIds(ctx, page)) {
            const mark = readImportMark(email[IMPORT_HEADER]);
            if (mark?.importId === importId && wanted.has(mark.fingerprint)) {
              found.set(mark.fingerprint, email.id);
            }
          }
        }
      }
      await within(ctx, async (tx) => {
        await table.markImported(
          tx,
          importId,
          [...found].map(([fingerprint, emailId]) => ({ fingerprint, emailId })),
        );
        await table.dropItems(
          tx,
          importId,
          [...wanted].filter((fingerprint) => !found.has(fingerprint)),
        );
      });
    }
  }

  /** Empreintes d'un autre import dont le message est toujours dans la boîte. */
  async function stillThere(
    ctx: MailContext,
    importId: string,
    fingerprints: readonly string[],
  ): Promise<Set<string>> {
    const before = await within(ctx, (tx) =>
      table.importedBefore(tx, ctx.userId, importId, fingerprints),
    );
    const alive = new Set<string>();
    for (const part of chunks(before, CHUNK)) {
      const result = await gateway.call(ctx, [
        ['Email/get', { ids: part.map((item) => item.emailId), properties: ['id'] }, 'g'],
      ]);
      for (const { id } of succeeded(result('g')).list as JmapEmail[]) alive.add(id);
    }
    return new Set(before.filter((b) => alive.has(b.emailId)).map((b) => b.fingerprint));
  }

  async function readItem(
    ctx: ImportContext,
    importId: string,
    item: BatchItem,
    raw: Uint8Array,
    here: ReadonlySet<string>,
  ) {
    const fingerprint = fingerprintOf(raw);
    const messageId = messageIdOf(raw);
    const row = { ...item, fingerprint };
    const settled = await within(ctx, (tx) => table.settledItems(tx, importId, [fingerprint]));
    if (settled.has(fingerprint)) return { row, blobId: null, isNew: false };
    if (
      (messageId !== null && here.has(digest(messageId))) ||
      (await stillThere(ctx, importId, [fingerprint])).size > 0
    ) {
      return { row, blobId: null, isNew: true };
    }
    budget.take(keyOf(ctx), raw.byteLength);
    const mark = new TextEncoder().encode(importMark(importId, fingerprint));
    const { blobId } = await mail.uploadBlob(
      ctx,
      'mail',
      new ReadableStream({
        start(controller) {
          controller.enqueue(mark);
          controller.enqueue(raw);
          controller.close();
        },
      }),
      'message/rfc822',
      mark.byteLength + raw.byteLength,
      WRITE_OPTIONS,
    );
    return { row, blobId, isNew: true };
  }

  type Ready = Awaited<ReturnType<typeof readItem>>;

  async function create(ctx: MailContext, importId: string, ready: readonly Ready[]) {
    const result = await gateway.call(
      ctx,
      [
        [
          'Email/import',
          {
            emails: Object.fromEntries(
              ready.map(({ row, blobId }) => [
                row.fingerprint,
                {
                  blobId,
                  mailboxIds: Object.fromEntries(row.mailboxIds.map((id) => [id, true])),
                  keywords: {
                    ...(row.seen ? { $seen: true } : {}),
                    ...(row.flagged ? { $flagged: true } : {}),
                    ...(row.answered ? { $answered: true } : {}),
                    ...(row.draft ? { $draft: true } : {}),
                  },
                  receivedAt: row.receivedAt,
                },
              ]),
            ),
          },
          'i',
        ],
      ],
      WRITE_OPTIONS,
    );
    const args = succeeded(result('i'));
    const created = (args.created ?? {}) as Record<string, { id: string }>;
    const all = ready.map(({ row }) => row.fingerprint);
    const missing = all.filter((fingerprint) => created[fingerprint] === undefined);
    const full = missing.filter((f) => refusal(args, 'notCreated', f)?.type === 'overQuota');
    await within(ctx, async (tx) => {
      await table.markImported(
        tx,
        importId,
        Object.entries(created).map(([fingerprint, { id }]) => ({ fingerprint, emailId: id })),
      );
      await table.markRefused(
        tx,
        importId,
        missing.filter((fingerprint) => !full.includes(fingerprint)),
      );
      // Boîte pleine : ce n'est pas le message qui est en cause, il pourra revenir.
      await table.dropItems(tx, importId, full);
    });
    if (full.length > 0) throw new ImportQuotaError();
  }

  /**
   * Dossiers du compte, comparés à ceux du lot : un dossier d'un autre compte est introuvable. Stalwart
   * détruit après 30 jours tout message de la Corbeille ou des Indésirables, même rangé aussi ailleurs
   * (fait 49) : ces dossiers-là ne se partagent pas.
   */
  async function checkMailboxes(ctx: MailContext, items: readonly BatchItem[]): Promise<void> {
    const result = await gateway.call(ctx, [
      ['Mailbox/get', { ids: null, properties: ['id', 'role'] }, 'm'],
    ]);
    const boxes = succeeded(result('m')).list as JmapMailbox[];
    const mine = new Set(boxes.map((box) => box.id));
    const purged = new Set(
      boxes.filter((box) => box.role === 'trash' || box.role === 'junk').map((box) => box.id),
    );
    if (items.some((item) => item.mailboxIds.some((id) => !mine.has(id)))) {
      throw new NotFoundError();
    }
    const shared = ({ mailboxIds }: BatchItem) =>
      new Set(mailboxIds).size > 1 && mailboxIds.some((id) => purged.has(id));
    if (items.some(shared)) throw new InvalidBatchError();
  }

  /** Une étape de l'annulation ; vrai s'il ne reste rien à reprendre. */
  async function takeBack(ctx: MailContext, importId: string): Promise<boolean> {
    const items = await within(ctx, (tx) => table.addedItems(tx, importId, CHUNK));
    if (items.length === 0) return true;
    const result = await gateway.call(ctx, [
      [
        'Email/get',
        { ids: items.map((item) => item.emailId), properties: ['id', 'mailboxIds'] },
        'g',
      ],
    ]);
    const now = new Map(
      (succeeded(result('g')).list as JmapEmail[]).map((email) => [email.id, mailboxesOf(email)]),
    );
    const moved = items.filter((item) => {
      const boxes = now.get(item.emailId);
      return boxes !== undefined && !sameSet(boxes, item.mailboxIds);
    });
    const gone = items.filter((item) => !moved.includes(item));
    const present = gone.filter((item) => now.has(item.emailId)).map((item) => item.emailId);
    if (present.length > 0) {
      const destroyed = succeeded(
        (await gateway.call(ctx, [['Email/set', { destroy: present }, 'd']], WRITE_OPTIONS))('d'),
      );
      for (const id of present) {
        const refused = refusal(destroyed, 'notDestroyed', id);
        if (refused !== undefined && refused.type !== 'notFound') {
          throw new ImportSettlingError();
        }
      }
    }
    await within(ctx, async (tx) => {
      await table.markKept(
        tx,
        importId,
        moved.map((item) => item.fingerprint),
      );
      await table.dropItems(
        tx,
        importId,
        gone.map((item) => item.fingerprint),
      );
    });
    return items.length < CHUNK;
  }

  return {
    listImports: (ctx) => within(ctx, (tx) => table.listImports(tx, ctx.userId, { limit: 20 })),
    getImport: find,

    async startImport(ctx) {
      const id = newId();
      const opened = await within(ctx, (tx) =>
        table.openImport(tx, { tenantId: ctx.tenantId, userId: ctx.userId, id }),
      );
      if (!opened) throw new ImportOpenError();
      return find(ctx, id);
    },

    async knownMessages(ctx, id, fingerprints) {
      await find(ctx, id);
      return [...(await within(ctx, (tx) => table.settledItems(tx, id, fingerprints))).keys()];
    },

    async importBatch(ctx, id, body) {
      return exclusively(ctx, async () => {
        await running(ctx, id);
        const reader = createByteReader(body);
        const slow = setTimeout(() => void reader.cancel(), READ_TIMEOUT_MS);
        try {
          const items = await readBatchHeader(reader);
          const limit = Math.min(ctx.maxMessageBytes, MAX_IMPORT_MESSAGE_BYTES);
          if (items.some((item) => item.size > limit)) throw new MessageTooLargeError();
          await checkMailboxes(ctx, items);
          await reconcile(ctx, id);
          const here = await present(ctx, id);
          const order: string[] = [];
          const ready = new Map<string, Ready>();
          for (const item of items) {
            const entry = await readItem(ctx, id, item, await reader.read(item.size), here);
            order.push(entry.row.fingerprint);
            // Deux copies identiques dans un lot : un seul message.
            if (!ready.has(entry.row.fingerprint)) ready.set(entry.row.fingerprint, entry);
          }
          await reader.end();
          const fresh = [...ready.values()].filter((entry) => entry.isNew);
          const toCreate = fresh.filter((entry) => entry.blobId !== null);
          const owner = { tenantId: ctx.tenantId, importId: id };
          await within(ctx, async (tx) => {
            const added = toCreate.reduce((sum, { row }) => sum + row.size, 0);
            if (
              added > 0 &&
              (await table.importedBytes(tx, ctx.userId)) + added > ctx.maxImportBytes
            ) {
              throw new ImportQuotaError();
            }
            await table.addItems(
              tx,
              owner,
              toCreate.map(({ row }) => row),
              'pending',
            );
            await table.addItems(
              tx,
              owner,
              fresh.filter((entry) => entry.blobId === null).map(({ row }) => row),
              'existing',
            );
          });
          if (toCreate.length > 0) await create(ctx, id, toCreate);
          const settled = await within(ctx, (tx) => table.settledItems(tx, id, order));
          return order.map((fingerprint) => {
            const outcome = settled.get(fingerprint);
            if (outcome === undefined) throw new InvalidBatchError();
            return outcome;
          });
        } finally {
          clearTimeout(slow);
          await reader.cancel();
        }
      });
    },

    async finishImport(ctx, id) {
      return exclusively(ctx, async () => {
        const current = await find(ctx, id);
        if (current.state === 'done') return current;
        await running(ctx, id);
        await reconcile(ctx, id);
        await within(ctx, (tx) => table.moveImport(tx, ctx.userId, id, ['running'], 'done'));
        known.delete(id);
        return find(ctx, id);
      });
    },

    async cancelImport(ctx, id) {
      return exclusively(ctx, async () => {
        const current = await find(ctx, id);
        if (current.state === 'cancelled') return current;
        known.delete(id);
        const open = ['running', 'done', 'cancelling'] as const;
        const moved = await within(ctx, (tx) =>
          table.moveImport(tx, ctx.userId, id, open, 'cancelling'),
        );
        if (!moved) throw new ImportOpenError();
        const deadline = Date.now() + cancelStepMs;
        await reconcile(ctx, id);
        for (;;) {
          if (await takeBack(ctx, id)) {
            await within(ctx, (tx) =>
              table.moveImport(tx, ctx.userId, id, ['cancelling'], 'cancelled'),
            );
            break;
          }
          if (Date.now() >= deadline) break;
        }
        return find(ctx, id);
      });
    },
  };
}
