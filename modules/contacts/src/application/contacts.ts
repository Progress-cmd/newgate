// Cas d'usage des contacts (D-58) : Stalwart est la source de vérité, aucun cache ni table. La
// recherche et le tri se font dans core (sans accents, Intl.Collator) : Stalwart ne trie pas par nom.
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
  isGroup,
  matches,
  sortContacts,
  toContactView,
  toJsCard,
} from '../domain/card.ts';
import { createContactsGateway, LIST_PROPERTIES } from '../infra/stalwart/contacts-jmap.ts';
import { createContactsImporter, type ImportResult } from './import.ts';

export const CONTACTS_MODULE = 'contacts';
/** Cartes lues au plus pour lister et chercher. */
export const MAX_LISTED = 5000;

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

export interface ContactQuery {
  query?: string;
  /** Un seul carnet ; tous si absent. */
  addressBookId?: string;
  cursor?: string;
  limit: number;
  /** Langue du tri (Intl.Collator). */
  locale: string;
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
  importVcf(ctx: MailContext, body: Uint8Array, addressBookId?: string): Promise<ImportResult>;
}

const encodeCursor = (offset: number) => Buffer.from(`o:${String(offset)}`).toString('base64url');

function decodeCursor(cursor: string): number {
  const match = /^o:(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (match === null) throw new InvalidCursorError();
  return Number(match[1]);
}

export function createContactsModule(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob'>;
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
    return toContactView(await load(ctx, id));
  }

  return {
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
        throw refusedWrite(refused?.c?.type, 'contact refusé');
      }
      return getContact(ctx, created.id);
    },

    async updateContact(ctx, id, changes) {
      const card = await load(ctx, id);
      const patch = cardPatch(card, changes);
      if (Object.keys(patch).length === 0) return toContactView(card);
      const result = await gateway.set(ctx, { update: { [id]: patch } });
      const refused = (result.notUpdated as Record<string, { type: string }> | null | undefined)?.[
        id
      ];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw refusedWrite(refused.type, 'modification refusée');
      return getContact(ctx, id);
    },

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
