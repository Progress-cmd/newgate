// Cas d'usage des contacts (D-58) : Stalwart est la source de vérité, aucun cache ni table. La
// recherche et le tri se font dans core (sans accents, Intl.Collator) : Stalwart ne trie pas par nom.
import { createHash } from 'node:crypto';
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  refusedWrite,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import {
  type ContactChanges,
  type ContactInput,
  type ContactView,
  cardPatch,
  groupsOf,
  isGroup,
  type JsCard,
  matches,
  memberPatch,
  photoOf,
  photoPatch,
  sortContacts,
  toContactView,
  toJsCard,
} from '../domain/card.ts';
import { type Dropped, type Duplicates, duplicatesOf, mergeCards } from '../domain/merge.ts';
import {
  PHOTO_MAX_BYTES,
  PhotoTooLargeError,
  type PhotoType,
  photoType,
  UnreadablePhotoError,
} from '../domain/photo.ts';
import { createContactsGateway, LABELS, LIST_PROPERTIES } from '../infra/stalwart/contacts-jmap.ts';
import { createContactsImporter, type ImportResult } from './import.ts';

export const CONTACTS_MODULE = 'contacts';
/** Cartes lues au plus pour lister et chercher. */
export const MAX_LISTED = 5000;

/** Au plus ce qu'une fiche peut contenir chez Stalwart. */
const STORED_PHOTO_MAX_BYTES = 512 * 1024;

/** Fiches écrites par appel : `maxObjectsInSet` de Stalwart. */
const SET_CHUNK = 500;

/** Essais au plus d'une modification, quand le carnet change entre la lecture et l'écriture. */
const UPDATE_TURNS = 5;
/** Lignes des fiches d'une fusion : chacune est comparée à toutes les autres. */
const MERGED_LINES = 1000;
const isTable = (value: unknown): value is object => typeof value === 'object' && value !== null;

/** La fiche a changé ailleurs depuis que la personne l'a ouverte. */
export class ContactChangedError extends Error {
  constructor() {
    super('Fiche changée ailleurs');
    this.name = 'ContactChangedError';
  }
}

/** La fiche dépasserait la taille que Stalwart accepte (512 Kio, photo comprise). */
export class ContactTooLargeError extends Error {
  constructor() {
    super('Fiche trop lourde');
    this.name = 'ContactTooLargeError';
  }
}

const versionOf = (card: JsCard | readonly JsCard[]) =>
  createHash('sha256').update(JSON.stringify(card)).digest('base64url').slice(0, 22);

/** Fiche à modifier : la vue, avec la version de ce qui a été lu. */
const readView = (card: JsCard): ContactView => ({
  ...toContactView(card),
  version: versionOf(card),
});

/** Curseur illisible. */
export class InvalidCursorError extends Error {
  constructor() {
    super('Curseur invalide');
    this.name = 'InvalidCursorError';
  }
}

export interface AddressBookView {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface ContactGroup {
  name: string;
  count: number;
}

/** Paires ou séries de doublons rendues à la fois. */
export const MAX_DUPLICATES = 100;
/** Fiches fusionnées en une fois. */
export const MAX_MERGED = 20;

export interface MergePreview {
  contact: ContactView;
  /** Ce qui ne tient qu'une fois, et que la fiche gardée a déjà. */
  dropped: Dropped[];
  /** Fiches lues, à renvoyer pour fusionner exactement ce qui a été montré. */
  version: string;
}

export interface ContactQuery {
  query?: string;
  /** Un seul carnet ; tous si absent. */
  addressBookId?: string;
  /** Un seul groupe, par son nom exact. */
  group?: string;
  cursor?: string;
  limit: number;
  /** Langue du tri (Intl.Collator). */
  locale: string;
}

export interface ContactBirthday {
  contactId: string;
  name: string;
  /** `1985-04-12`, ou `--04-12` sans l'année. */
  birthday: string;
}

export interface ContactsApi {
  listAddressBooks(ctx: MailContext): Promise<AddressBookView[]>;
  listContacts(
    ctx: MailContext,
    q: ContactQuery,
  ): Promise<{ items: ContactView[]; next: string | null }>;
  getContact(ctx: MailContext, id: string): Promise<ContactView>;
  createContact(ctx: MailContext, input: ContactInput): Promise<ContactView>;
  updateContact(ctx: MailContext, id: string, changes: ContactChanges): Promise<ContactView>;
  deleteContact(ctx: MailContext, id: string): Promise<void>;
  /** Photo gardée dans la fiche ; NotFoundError sans photo, ou si elle n'est qu'une adresse. */
  readPhoto(ctx: MailContext, id: string): Promise<{ type: PhotoType; bytes: Uint8Array }>;
  /** JPEG ou PNG, d'au plus `PHOTO_MAX_BYTES`. */
  setPhoto(ctx: MailContext, id: string, bytes: Uint8Array): Promise<ContactView>;
  removePhoto(ctx: MailContext, id: string): Promise<ContactView>;
  importVcf(ctx: MailContext, body: Uint8Array, addressBookId?: string): Promise<ImportResult>;
  /** Groupes que portent les fiches, triés selon la langue. Un groupe vide n'existe pas. */
  listGroups(ctx: MailContext, locale: string): Promise<ContactGroup[]>;
  /** Met des contacts dans un groupe, ou les en sort ; un identifiant inconnu est ignoré. */
  setMembers(
    ctx: MailContext,
    group: string,
    ids: readonly string[],
    member: boolean,
  ): Promise<{ changed: number }>;
  /** Vers un nom déjà pris, les deux groupes n'en font plus qu'un. NotFoundError si personne n'y est. */
  renameGroup(ctx: MailContext, name: string, newName: string): Promise<{ changed: number }>;
  /** Retire le groupe des fiches, qui restent. */
  removeGroup(ctx: MailContext, name: string): Promise<{ changed: number }>;
  /** Contacts dont l'anniversaire est connu, dans l'ordre de l'année. */
  listBirthdays(ctx: MailContext): Promise<ContactBirthday[]>;
  /** Fiches qui semblent être la même personne : `MAX_DUPLICATES` séries au plus, et leur nombre total. */
  listDuplicates(ctx: MailContext, locale: string): Promise<{ items: Duplicates[]; total: number }>;
  /** Résultat d'une fusion, sans rien écrire. La première fiche est celle qui reste. */
  previewMerge(ctx: MailContext, ids: readonly string[]): Promise<MergePreview>;
  /** ContactChangedError si une fiche n'est plus celle de l'aperçu. */
  mergeContacts(ctx: MailContext, ids: readonly string[], version: string): Promise<ContactView>;
}

const encodeCursor = (offset: number) => Buffer.from(`o:${String(offset)}`).toString('base64url');

function decodeCursor(cursor: string): number {
  const match = /^o:(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (match === null) throw new InvalidCursorError();
  return Number(match[1]);
}

export function createContactsModule(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob' | 'downloadBlob'>;
}): ContactsApi {
  const gateway = createContactsGateway(deps.mail);
  const importer = createContactsImporter(deps);

  /** Une carte de l'utilisateur, hors groupes (un groupe n'est pas un contact). */
  async function load(ctx: MailContext, id: string) {
    const [card] = await gateway.cards(ctx, [id]);
    if (card === undefined || isGroup(card)) throw new NotFoundError();
    return card;
  }

  async function getContact(ctx: MailContext, id: string) {
    return readView(await load(ctx, id));
  }

  /**
   * Écrit le correctif calculé sur la fiche qui vient d'être lue, et recommence si le carnet a changé
   * entre les deux : le téléphone écrit aussi.
   */
  async function write(
    ctx: MailContext,
    id: string,
    patchOf: (card: JsCard) => Record<string, unknown>,
  ) {
    for (let turn = 0; turn < UPDATE_TURNS; turn += 1) {
      const { card, state } = await gateway.snapshot(ctx, id);
      if (card === undefined || isGroup(card)) throw new NotFoundError();
      const patch = patchOf(card);
      if (Object.keys(patch).length === 0) return readView(card);
      const result = await gateway.setUnchanged(ctx, state, { update: { [id]: patch } });
      if (result === null) continue;
      const refused = (result.notUpdated as Record<string, { type: string }> | null | undefined)?.[
        id
      ];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused?.type === 'tooLarge') {
        throw patch.media === undefined ? new ContactTooLargeError() : new PhotoTooLargeError();
      }
      if (refused !== undefined) throw refusedWrite(refused.type, 'modification refusée');
      return getContact(ctx, id);
    }
    throw new StalwartUnavailableError('carnet sans cesse modifié');
  }

  /** Fiches lues pour ranger : rien de plus que leurs groupes. */
  const labelled = async (ctx: MailContext) =>
    (await gateway.allCards(ctx, MAX_LISTED, LABELS)).filter((card) => !isGroup(card));

  /** Ces fiches, si aucune n'a changé entre la lecture et l'écriture ; sinon, tout se relit. */
  async function regroupChunk(
    ctx: MailContext,
    ids: string[],
    change: { add?: string; remove?: string },
  ): Promise<number> {
    for (let turn = 0; turn < UPDATE_TURNS; turn += 1) {
      const { cards, state } = await gateway.labels(ctx, ids);
      const patches = cards
        .filter((card) => !isGroup(card))
        .map((card) => [card.id, memberPatch(card, change)] as const)
        .filter(([, patch]) => Object.keys(patch).length > 0);
      if (patches.length === 0) return 0;
      const result = await gateway.setUnchanged(ctx, state, {
        update: Object.fromEntries(patches),
      });
      if (result === null) continue;
      const refused = Object.values(
        (result.notUpdated as Record<string, { type: string }> | null | undefined) ?? {},
      ).find(({ type }) => type !== 'notFound');
      if (refused?.type === 'tooLarge') throw new ContactTooLargeError();
      if (refused !== undefined) throw refusedWrite(refused.type, 'groupe refusé');
      return Object.keys((result.updated as object | null | undefined) ?? {}).length;
    }
    throw new StalwartUnavailableError('carnet sans cesse modifié');
  }

  /** Range par lots. Une fiche supprimée entre-temps est ignorée. */
  async function regroup(
    ctx: MailContext,
    ids: readonly string[],
    change: { add?: string; remove?: string },
  ) {
    let changed = 0;
    for (let from = 0; from < ids.length; from += SET_CHUNK) {
      changed += await regroupChunk(ctx, ids.slice(from, from + SET_CHUNK), change);
    }
    return { changed };
  }

  async function membersOf(ctx: MailContext, group: string) {
    const members = (await labelled(ctx)).filter((card) => groupsOf(card).includes(group));
    if (members.length === 0) throw new NotFoundError();
    return members.map((card) => card.id);
  }

  /** Fiches à fusionner, toutes présentes. */
  async function toMerge(ctx: MailContext, ids: readonly string[]) {
    const { cards, state } = await gateway.snapshots(ctx, [...ids]);
    const [kept, ...others] = cards;
    // Une fiche donnée deux fois serait fusionnée avec elle-même, puis supprimée.
    const distinct = new Set(ids).size === ids.length && others.length > 0;
    if (kept === undefined || !distinct || cards.length !== ids.length || cards.some(isGroup)) {
      throw new NotFoundError();
    }
    const lines = cards
      .flatMap((card) => Object.values(card))
      .reduce<number>((n, value) => n + (isTable(value) ? Object.keys(value).length : 0), 0);
    if (lines > MERGED_LINES) throw new ContactTooLargeError();
    return { kept, others, state, version: versionOf(cards) };
  }

  /** Supprime les fiches fusionnées, sauf si l'une a changé depuis sa lecture. */
  async function discard(ctx: MailContext, read: readonly JsCard[], from: string) {
    const ids = read.map((card) => card.id);
    let state = from;
    for (let turn = 0; turn < UPDATE_TURNS; turn += 1) {
      const result = await gateway.setUnchanged(ctx, state, { destroy: ids });
      if (result !== null) {
        const refused = Object.values(
          (result.notDestroyed as Record<string, { type: string }> | null | undefined) ?? {},
        ).some(({ type }) => type !== 'notFound');
        if (refused) throw new StalwartUnavailableError('suppression refusée');
        return;
      }
      const now = await gateway.snapshots(ctx, ids);
      const before = new Map(read.map((card) => [card.id, versionOf(card)]));
      if (now.cards.some((card) => before.get(card.id) !== versionOf(card))) {
        throw new ContactChangedError();
      }
      state = now.state;
    }
    throw new StalwartUnavailableError('carnet sans cesse modifié');
  }

  return {
    async listBirthdays(ctx) {
      const cards = await gateway.allCards(ctx, MAX_LISTED, LIST_PROPERTIES);
      return cards
        .filter((c) => !isGroup(c))
        .map(toContactView)
        .flatMap(({ id, name, birthday }) =>
          birthday === undefined ? [] : [{ contactId: id, name: name.full, birthday }],
        )
        .sort((a, b) => a.birthday.slice(-5).localeCompare(b.birthday.slice(-5)));
    },

    async listDuplicates(ctx, locale) {
      const cards = await gateway.allCards(ctx, MAX_LISTED, LIST_PROPERTIES);
      const sets = duplicatesOf(cards.filter((c) => !isGroup(c)).map(toContactView), locale);
      return { items: sets.slice(0, MAX_DUPLICATES), total: sets.length };
    },

    async previewMerge(ctx, ids) {
      const { kept, others, version } = await toMerge(ctx, ids);
      const { merged, dropped } = mergeCards(kept, others);
      return { contact: toContactView(merged), dropped, version };
    },

    async mergeContacts(ctx, ids, version) {
      for (let turn = 0; turn < UPDATE_TURNS; turn += 1) {
        const read = await toMerge(ctx, ids);
        if (read.version !== version) throw new ContactChangedError();
        const { patch } = mergeCards(read.kept, read.others);
        let { state } = read;
        if (Object.keys(patch).length > 0) {
          const result = await gateway.setUnchanged(ctx, state, {
            update: { [read.kept.id]: patch },
          });
          if (result === null) continue;
          const refused = Object.values(
            (result.notUpdated as Record<string, { type: string }> | null | undefined) ?? {},
          )[0];
          if (refused?.type === 'notFound') throw new NotFoundError();
          if (refused?.type === 'tooLarge') throw new ContactTooLargeError();
          if (refused !== undefined) throw refusedWrite(refused.type, 'fusion refusée');
          state = String(result.newState);
        }
        // Seulement une fois la fiche gardée écrite : une panne ici laisse un doublon, jamais un trou.
        await discard(ctx, read.others, state);
        return getContact(ctx, read.kept.id);
      }
      throw new StalwartUnavailableError('carnet sans cesse modifié');
    },

    async listGroups(ctx, locale) {
      const counts = new Map<string, number>();
      for (const card of await labelled(ctx)) {
        for (const name of groupsOf(card)) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      const collator = new Intl.Collator(locale);
      return [...counts]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1));
    },

    async setMembers(ctx, group, ids, member) {
      return regroup(ctx, [...new Set(ids)], member ? { add: group } : { remove: group });
    },

    async renameGroup(ctx, name, newName) {
      const members = await membersOf(ctx, name);
      return name === newName
        ? { changed: 0 }
        : regroup(ctx, members, { remove: name, add: newName });
    },

    removeGroup: async (ctx, name) => regroup(ctx, await membersOf(ctx, name), { remove: name }),

    async listAddressBooks(ctx) {
      return (await gateway.addressBooks(ctx)).map((b) => ({
        id: b.id,
        name: b.name ?? '',
        isDefault: b.isDefault === true,
      }));
    },

    async listContacts(ctx, q) {
      const offset = q.cursor === undefined ? 0 : decodeCursor(q.cursor);
      const cards = await gateway.allCards(ctx, MAX_LISTED, LIST_PROPERTIES);
      const views = cards
        .filter((c) => !isGroup(c))
        // Sur la fiche entière : la vue ne garde que le premier de ses carnets.
        .filter(
          (c) => q.addressBookId === undefined || c.addressBookIds?.[q.addressBookId] === true,
        )
        .filter((c) => q.group === undefined || groupsOf(c).includes(q.group))
        .map(toContactView);
      const found =
        q.query === undefined || q.query.trim() === ''
          ? views
          : views.filter((v) => matches(v, q.query ?? ''));
      const sorted = sortContacts(found, q.locale);
      const items = sorted.slice(offset, offset + q.limit);
      return {
        items,
        next: offset + q.limit < sorted.length ? encodeCursor(offset + q.limit) : null,
      };
    },

    getContact,

    async createContact(ctx, input) {
      const books = await gateway.addressBooks(ctx);
      const target =
        input.addressBookId === undefined
          ? (books.find((b) => b.isDefault === true) ?? books[0])
          : books.find((b) => b.id === input.addressBookId);
      if (target === undefined) throw new NotFoundError();
      const result = await gateway.set(ctx, {
        create: { c: { ...toJsCard(input), addressBookIds: { [target.id]: true } } },
      });
      const created = (result.created as Record<string, { id: string }> | null | undefined)?.c;
      if (created === undefined) {
        const refused = result.notCreated as Record<string, { type: string }> | null | undefined;
        if (refused?.c?.type === 'tooLarge') throw new ContactTooLargeError();
        throw refusedWrite(refused?.c?.type, 'contact refusé');
      }
      return getContact(ctx, created.id);
    },

    async updateContact(ctx, id, changes) {
      const { version, ...fields } = changes;
      return write(ctx, id, (card) => {
        if (version !== undefined && version !== versionOf(card)) throw new ContactChangedError();
        return cardPatch(card, fields);
      });
    },

    async readPhoto(ctx, id) {
      const blobId = photoOf(await load(ctx, id))?.blobId;
      if (blobId === undefined) throw new NotFoundError();
      const { body } = await deps.mail.downloadBlob(ctx, 'contacts', blobId);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.length;
        if (size > STORED_PHOTO_MAX_BYTES) throw new NotFoundError();
        chunks.push(chunk);
      }
      const bytes = new Uint8Array(Buffer.concat(chunks));
      const type = photoType(bytes);
      // Un format que le navigateur n'affiche pas (HEIC, SVG…) reste dans la fiche, sans être servi.
      if (type === undefined) throw new NotFoundError();
      return { type, bytes };
    },

    async setPhoto(ctx, id, bytes) {
      if (bytes.length > PHOTO_MAX_BYTES) throw new PhotoTooLargeError();
      const type = photoType(bytes);
      if (type !== 'image/jpeg' && type !== 'image/png') throw new UnreadablePhotoError();
      await load(ctx, id);
      const { blobId } = await deps.mail.uploadBlob(
        ctx,
        'contacts',
        new Blob([Buffer.from(bytes)]).stream(),
        type,
        PHOTO_MAX_BYTES,
      );
      return write(ctx, id, (card) => photoPatch(card, { blobId, mediaType: type }));
    },

    removePhoto: (ctx, id) => write(ctx, id, (card) => photoPatch(card, null)),

    async deleteContact(ctx, id) {
      await load(ctx, id);
      const result = await gateway.set(ctx, { destroy: [id] });
      const refused = (
        result.notDestroyed as Record<string, { type: string }> | null | undefined
      )?.[id];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw new StalwartUnavailableError('suppression refusée');
    },

    importVcf: (ctx, body, addressBookId) => importer.importVcf(ctx, body, addressBookId),
  };
}
