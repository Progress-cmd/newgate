// Import d'anciennes boîtes (D-106). Chaque message est noté avant d'être demandé à Stalwart : après une
// panne entre les deux, on le retrouve par sa date et sa marque au lieu de le créer une deuxième fois.
import { createHash } from 'node:crypto';
import {
  type MailApi,
  type MailContext,
  MailboxFullError,
  NotFoundError,
  StalwartResponseTooLargeError,
} from '@newgate/module-mail';
import { type ModuleDatabase, newId } from '@newgate/platform';
import {
  BusyError,
  ImportClosedError,
  ImportOpenError,
  ImportQuotaError,
  ImportsBusyError,
  ImportSettlingError,
  InvalidBatchError,
  MessageTooLargeError,
} from '../domain/errors.ts';
import {
  type BatchItem,
  type ByteReader,
  createByteReader,
  type ImportOutcome,
  type ImportState,
  jmapDate,
  MAX_IMPORT_MESSAGE_BYTES,
  messageIdsOf,
  type MinimumRate,
  readBatchHeader,
} from '../domain/import.ts';
import { IMPORT_HEADER, importMark, readImportMark } from '../domain/import-mark.ts';
import { type JmapEmail, type JmapMailbox, mailboxesOf } from '../domain/views.ts';
import { createByteBudget } from '../infra/budget.ts';
import { type Args, createEmailGateway, refusal, succeeded } from '../infra/email-jmap.ts';
import * as table from '../infra/imports.ts';

/** Octets importés par personne et par heure : la moitié d'un disque lent, bien plus qu'une boîte. */
export const IMPORT_BYTES_PER_HOUR = 5 * 2 ** 30;
/** Lots traités à la fois dans core : chacun tient un message entier (49 Mo) en mémoire. */
const SLOTS = 3;
/** Une connexion lente ne garde pas sa place sans fin : 512 kbit/s au moins, après 15 s. */
const MINIMUM_RATE: MinimumRate = { graceMs: 15_000, bytesPerSecond: 64 * 1024 };
/** Ce que compte au moins un message, créé ou non : une ligne en base, et 8 Kio dans Stalwart. */
const MIN_ITEM_BYTES = 4096;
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

/** `Message-ID` présents ; `purged` : seulement dans la Corbeille ou les Indésirables, que Stalwart vide. */
interface Present {
  lasting: Set<string>;
  purged: Set<string>;
}

const digest = (id: string) => createHash('sha256').update(id).digest('base64url').slice(0, 22);
const sameSet = (a: readonly string[], b: readonly string[]) =>
  new Set(a).size === new Set(b).size && a.every((value) => b.includes(value));
/** Dans la Corbeille ou les Indésirables, et nulle part ailleurs. */
const isPurged = (email: JmapEmail, purged: ReadonlySet<string>) =>
  mailboxesOf(email).every((id) => purged.has(id));
const keyOfItem = (item: { importId: string; fingerprint: string }) =>
  `${item.importId} ${item.fingerprint}`;

export function createEmailImports(deps: {
  db: Pick<ModuleDatabase, 'withTenant'>;
  mail: Pick<MailApi, 'jmap' | 'uploadBlob'>;
  settleMs?: number;
  cancelStepMs?: number;
  bytesPerHour?: number;
  minimumRate?: MinimumRate;
}): ImportsApi {
  const { db, mail } = deps;
  const settleMs = deps.settleMs ?? SETTLE_MS;
  const cancelStepMs = deps.cancelStepMs ?? CANCEL_STEP_MS;
  const gateway = createEmailGateway(mail);
  const rate = deps.minimumRate ?? MINIMUM_RATE;
  const busy = new Set<string>();
  let reading = 0;
  const budget = createByteBudget(deps.bytesPerHour ?? IMPORT_BYTES_PER_HOUR);
  /** Identifiants (`Message-ID`) des messages que cet import n'a pas créés. */
  const known = new Map<string, Present & { readAt: number }>();

  const keyOf = (ctx: MailContext) => `${ctx.tenantId}:${ctx.userId}`;
  /** Une seule écriture à la fois par personne ; BusyError pour un lot renvoyé trop tôt. */
  async function exclusively<T>(ctx: MailContext, task: () => Promise<T>): Promise<T> {
    const key = keyOf(ctx);
    if (busy.has(key)) throw new BusyError();
    busy.add(key);
    try {
      return await task();
    } finally {
      busy.delete(key);
    }
  }
  /** Une place de lecture, ou ImportsBusyError : personne n'attend derrière un envoi lent. */
  async function inSlot<T>(task: () => Promise<T>): Promise<T> {
    if (reading >= SLOTS) throw new ImportsBusyError();
    reading += 1;
    try {
      return await task();
    } finally {
      reading -= 1;
    }
  }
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

  /** Marque, dossiers et `Message-ID` de messages, relus par moitiés tant que la réponse est trop grosse. */
  async function readIds(ctx: MailContext, ids: readonly string[]): Promise<JmapEmail[]> {
    if (ids.length === 0) return [];
    try {
      const result = await gateway.call(ctx, [
        ['Email/get', { ids, properties: ['id', 'messageId', 'mailboxIds', IMPORT_HEADER] }, 'g'],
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
  async function present(
    ctx: MailContext,
    importId: string,
    purged: ReadonlySet<string>,
  ): Promise<Present> {
    const entry = known.get(importId);
    const now = Date.now();
    if (entry !== undefined && now - entry.readAt < REFRESH_MS) return entry;
    const found: Present = entry ?? { lasting: new Set(), purged: new Set() };
    const filter =
      entry === undefined ? {} : { after: jmapDate(new Date(entry.readAt - CLOCK_MARGIN_MS)) };
    for await (const page of pages(ctx, filter)) {
      for (const email of await readIds(ctx, page)) {
        if (readImportMark(email[IMPORT_HEADER])?.importId === importId) continue;
        const set = isPurged(email, purged) ? found.purged : found.lasting;
        for (const id of email.messageId ?? []) set.add(digest(id));
      }
    }
    const [oldest] = known.keys();
    if (oldest !== undefined && known.size >= MAX_KNOWN) known.delete(oldest);
    known.set(importId, { ...found, readAt: now });
    return found;
  }

  /** Messages retrouvés par leur date et leur marque, sans leur identifiant. */
  async function findMarked(
    ctx: MailContext,
    items: readonly { importId: string; fingerprint: string; receivedAt: string }[],
  ): Promise<Map<string, JmapEmail>> {
    const wanted = new Set(items.map(keyOfItem));
    const found = new Map<string, JmapEmail>();
    for (const date of new Set(items.map((item) => item.receivedAt))) {
      const next = jmapDate(new Date(Date.parse(date) + 1000));
      for await (const page of pages(ctx, { after: date, before: next })) {
        for (const email of await readIds(ctx, page)) {
          const mark = readImportMark(email[IMPORT_HEADER]);
          if (mark !== null && wanted.has(keyOfItem(mark))) found.set(keyOfItem(mark), email);
        }
      }
    }
    return found;
  }

  /**
   * Où sont ces messages. Un identifiant inconnu ne veut pas dire détruit : Stalwart le change quand deux
   * fils de discussion n'en font plus qu'un (fait 50). `state` date d'avant toute recherche.
   */
  async function locate(ctx: MailContext, items: readonly table.CreatedItem[]) {
    const result = await gateway.call(ctx, [
      [
        'Email/get',
        { ids: items.map((item) => item.emailId), properties: ['id', 'mailboxIds'] },
        'g',
      ],
    ]);
    const { list, state } = succeeded(result('g')) as { list: JmapEmail[]; state: string };
    const byId = new Map(list.map((email) => [email.id, email]));
    const lost = await findMarked(
      ctx,
      items.filter((item) => !byId.has(item.emailId)),
    );
    const emailOf = (item: table.CreatedItem): JmapEmail | undefined =>
      byId.get(item.emailId) ?? lost.get(keyOfItem(item));
    return { emailOf, state };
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
      const found = await findMarked(
        ctx,
        pending.map((item) => ({ ...item, importId })),
      );
      const emailOf = ({ fingerprint }: { fingerprint: string }) =>
        found.get(keyOfItem({ importId, fingerprint }));
      await within(ctx, async (tx) => {
        await table.markImported(
          tx,
          importId,
          pending.flatMap((item) => {
            const email = emailOf(item);
            return email === undefined
              ? []
              : [{ fingerprint: item.fingerprint, emailId: email.id }];
          }),
        );
        await table.dropItems(
          tx,
          importId,
          pending.filter((item) => emailOf(item) === undefined).map((item) => item.fingerprint),
        );
      });
    }
  }

  /** Vrai si un autre import a créé ce message et qu'il est toujours là. */
  async function stillThere(
    ctx: MailContext,
    importId: string,
    fingerprint: string,
    counts: (email: JmapEmail) => boolean,
  ): Promise<boolean> {
    const before = await within(ctx, (tx) =>
      table.importedBefore(tx, ctx.userId, importId, [fingerprint]),
    );
    if (before.length === 0) return false;
    const { emailOf } = await locate(ctx, before);
    return before.some((item) => {
      const email = emailOf(item);
      return email !== undefined && counts(email);
    });
  }

  async function readItem(
    ctx: ImportContext,
    importId: string,
    item: BatchItem,
    raw: Uint8Array,
    account: { here: Present; purged: ReadonlySet<string>; volume: { left: number } },
  ) {
    const fingerprint = fingerprintOf(raw);
    const row = { ...item, fingerprint };
    const settled = await within(ctx, (tx) => table.settledItems(tx, importId, [fingerprint]));
    if (settled.has(fingerprint)) return { row, blobId: null, isNew: false };
    const { here, purged, volume } = account;
    // Une copie dans la Corbeille ne vaut que pour un message qui y va aussi.
    const toPurged = item.mailboxIds.some((id) => purged.has(id));
    const present = messageIdsOf(raw)
      .map(digest)
      .some((id) => here.lasting.has(id) || (toPurged && here.purged.has(id)));
    const existing =
      present ||
      (await stillThere(
        ctx,
        importId,
        fingerprint,
        (email) => toPurged || !isPurged(email, purged),
      ));
    const cost = existing ? MIN_ITEM_BYTES : Math.max(raw.byteLength, MIN_ITEM_BYTES);
    if (cost > volume.left) throw new ImportQuotaError();
    budget.take(keyOf(ctx), cost);
    volume.left -= cost;
    if (existing) return { row, blobId: null, isNew: true };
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
    const fingerprints = ready.map(({ row }) => row.fingerprint);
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
    const missing = fingerprints.filter((fingerprint) => created[fingerprint] === undefined);
    const full = missing.filter((f) => refusal(args, 'notCreated', f)?.type === 'overQuota');
    // Un dossier supprimé entre-temps ne met pas le message en cause.
    const lost = await checkMailboxes(
      ctx,
      ready.filter(({ row }) => missing.includes(row.fingerprint)).map(({ row }) => row),
    ).then(
      () => null,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    const comeBack = lost === null ? full : missing;
    await within(ctx, async (tx) => {
      await table.markImported(
        tx,
        importId,
        Object.entries(created).map(([fingerprint, { id }]) => ({ fingerprint, emailId: id })),
      );
      await table.markRefused(
        tx,
        importId,
        missing.filter((fingerprint) => !comeBack.includes(fingerprint)),
      );
      // Boîte pleine ou dossier disparu : ces messages pourront revenir.
      await table.dropItems(tx, importId, comeBack);
    });
    if (lost !== null) throw lost;
    if (full.length > 0) throw new MailboxFullError();
  }

  /**
   * Dossiers du compte, comparés à ceux du lot : un dossier d'un autre compte est introuvable. Stalwart
   * détruit après 30 jours tout message de la Corbeille ou des Indésirables, même rangé aussi ailleurs
   * (fait 49) : ces dossiers-là ne se partagent pas.
   */
  async function checkMailboxes(
    ctx: MailContext,
    items: readonly BatchItem[],
  ): Promise<ReadonlySet<string>> {
    if (items.length === 0) return new Set();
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
    return purged;
  }

  /** Une étape de l'annulation ; vrai s'il ne reste rien à reprendre. */
  async function takeBack(ctx: MailContext, importId: string): Promise<boolean> {
    const items = await within(ctx, (tx) => table.addedItems(tx, ctx.userId, importId, CHUNK));
    if (items.length === 0) return true;
    const { emailOf, state } = await locate(ctx, items);
    const moved = items.filter((item) => {
      const email = emailOf(item);
      return email !== undefined && (item.claimed || !sameSet(mailboxesOf(email), item.mailboxIds));
    });
    const gone = items.filter((item) => !moved.includes(item));
    const present = gone.flatMap((item) => emailOf(item)?.id ?? []);
    if (present.length > 0) {
      // `ifInState` : un message déplacé depuis la lecture n'est pas détruit, l'étape recommence.
      const destroyed = (
        await gateway.call(
          ctx,
          [['Email/set', { destroy: present, ifInState: state }, 'd']],
          WRITE_OPTIONS,
        )
      )('d');
      if (destroyed.error === 'stateMismatch') return false;
      succeeded(destroyed);
      for (const id of present) {
        // `notFound` compris : l'identifiant a pu changer, l'étape suivante le dira.
        if (refusal(destroyed, 'notDestroyed', id) !== undefined) throw new ImportSettlingError();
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

  async function readBatch(
    ctx: ImportContext,
    id: string,
    reader: ByteReader,
  ): Promise<ImportOutcome[]> {
    const items = await readBatchHeader(reader);
    const limit = Math.min(ctx.maxMessageBytes, MAX_IMPORT_MESSAGE_BYTES);
    if (items.some((item) => item.size > limit)) throw new MessageTooLargeError();
    const purged = await checkMailboxes(ctx, items);
    await reconcile(ctx, id);
    const here = await present(ctx, id, purged);
    // Contrôlé avant chaque dépôt dans Stalwart. Une seule écriture à la fois par personne : rien ne le dépasse.
    const used = await within(ctx, (tx) => table.importedBytes(tx, ctx.userId, MIN_ITEM_BYTES));
    const account = { here, purged, volume: { left: ctx.maxImportBytes - used } };
    const order: string[] = [];
    const ready = new Map<string, Ready>();
    for (const item of items) {
      const raw = await reader.read(item.size);
      const twin = ready.get(fingerprintOf(raw));
      if (twin === undefined) {
        const entry = await readItem(ctx, id, item, raw, account);
        ready.set(entry.row.fingerprint, entry);
        order.push(entry.row.fingerprint);
      } else {
        // Deux copies identiques dans un lot : un seul message, rangé dans les dossiers des deux.
        const all = [...new Set([...twin.row.mailboxIds, ...item.mailboxIds])];
        const lasting = all.filter((box) => !purged.has(box));
        twin.row.mailboxIds = lasting.length > 0 ? lasting : all.slice(0, 1);
        order.push(twin.row.fingerprint);
      }
    }
    await reader.end();
    const fresh = [...ready.values()].filter((entry) => entry.isNew);
    const toCreate = fresh.filter((entry) => entry.blobId !== null);
    const owner = { tenantId: ctx.tenantId, importId: id };
    await within(ctx, async (tx) => {
      const rows = (entries: readonly Ready[]) => entries.map(({ row }) => row);
      await table.addItems(tx, owner, rows(toCreate), 'pending');
      const known = fresh.filter((entry) => entry.blobId === null);
      await table.addItems(tx, owner, rows(known), 'existing');
    });
    if (toCreate.length > 0) await create(ctx, id, toCreate);
    const settled = await within(ctx, (tx) => table.settledItems(tx, id, order));
    return order.map((fingerprint) => {
      const outcome = settled.get(fingerprint);
      if (outcome === undefined) throw new InvalidBatchError();
      return outcome;
    });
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
        return inSlot(async () => {
          const reader = createByteReader(body, rate);
          try {
            return await readBatch(ctx, id, reader);
          } finally {
            reader.release();
          }
        });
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
