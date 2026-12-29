// Appels JMAP Contacts, toujours par le module mail (jeton dérivé de portée `contacts`, compte de
// l'utilisateur posé par mail). Rien ici ne choisit un compte.
import {
  CAPABILITIES,
  type JmapCallOptions,
  type MailApi,
  type MailContext,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { JsCard } from '../../domain/card.ts';

const USING = [CAPABILITIES.core, CAPABILITIES.contacts];
/** Objets lus par appel `/get` : `maxObjectsInGet` de Stalwart. */
const GET_CHUNK = 500;
/** Appels par requête : `maxCallsInRequest` de Stalwart. */
const CALLS_PER_REQUEST = 16;

type Args = Record<string, unknown>;

export interface JsAddressBook {
  id: string;
  name?: string;
  isDefault?: boolean;
}

/** Propriétés lues pour lister, chercher et exporter ; `media` ne rend que la référence de la photo. */
export const LIST_PROPERTIES = [
  'id',
  'kind',
  'name',
  'emails',
  'phones',
  'addresses',
  'organizations',
  'notes',
  'nicknames',
  'titles',
  'links',
  'anniversaries',
  'media',
  'keywords',
  'addressBookIds',
  'vCard',
];

/** Ce qu'il faut pour ranger une fiche, et reconnaître celle qui est elle-même un groupe. */
export const LABELS = ['id', 'kind', 'vCard', 'keywords'];

export interface ContactsGateway {
  addressBooks(ctx: MailContext): Promise<JsAddressBook[]>;
  /** Cartes par identifiant (toutes leurs propriétés si `properties` est absent). */
  cards(ctx: MailContext, ids: string[], properties?: string[]): Promise<JsCard[]>;
  /** Toutes les cartes du compte, au plus `limit`. */
  allCards(ctx: MailContext, limit: number, properties: string[]): Promise<JsCard[]>;
  /** Une carte, avec l'état du compte au moment de la lecture. */
  snapshot(ctx: MailContext, id: string): Promise<{ card: JsCard | undefined; state: string }>;
  /**
   * Des cartes entières, dans l'ordre demandé, avec leurs lignes `X-…`, que Stalwart ne rend que si on les
   * demande ; celles qui n'existent pas manquent.
   */
  snapshots(ctx: MailContext, ids: string[]): Promise<{ cards: JsCard[]; state: string }>;
  /** Les groupes de 500 cartes au plus, rien d'autre, avec l'état du compte. */
  labels(ctx: MailContext, ids: string[]): Promise<{ cards: JsCard[]; state: string }>;
  /** Écrit si rien n'a changé depuis cet état ; sinon `null`, et rien n'est écrit. */
  setUnchanged(ctx: MailContext, state: string, args: Args): Promise<Args | null>;
  set(ctx: MailContext, args: Args, opts?: JmapCallOptions): Promise<Args>;
  /** Cartes JSContact d'un blob vCard ; `null` s'il n'est pas lisible (notParsable). */
  parse(ctx: MailContext, blobId: string, opts?: JmapCallOptions): Promise<Args[] | null>;
}

function responseOf(methodResponses: unknown[], index: number, name: string): Args {
  const response = methodResponses[index] as [string, Args, string] | undefined;
  if (response?.[0] !== name) {
    throw new StalwartUnavailableError(`réponse ${response?.[0] ?? 'absente'} à ${name}`);
  }
  return response[1];
}

export function createContactsGateway(mail: Pick<MailApi, 'jmap'>): ContactsGateway {
  const call = async (ctx: MailContext, calls: unknown[], opts?: JmapCallOptions) =>
    (await mail.jmap(ctx, 'contacts', USING, calls, opts)).methodResponses;

  async function cards(ctx: MailContext, ids: string[], properties?: string[]) {
    const list: JsCard[] = [];
    for (let from = 0; from < ids.length; from += GET_CHUNK * CALLS_PER_REQUEST) {
      const chunks: string[][] = [];
      for (
        let i = from;
        i < Math.min(ids.length, from + GET_CHUNK * CALLS_PER_REQUEST);
        i += GET_CHUNK
      ) {
        chunks.push(ids.slice(i, i + GET_CHUNK));
      }
      const responses = await call(
        ctx,
        chunks.map((chunk, i) => [
          'ContactCard/get',
          { ids: chunk, ...(properties === undefined ? {} : { properties }) },
          `g${String(i)}`,
        ]),
      );
      chunks.forEach((_, i) => {
        list.push(...(responseOf(responses, i, 'ContactCard/get').list as JsCard[]));
      });
    }
    return list;
  }

  return {
    async addressBooks(ctx) {
      const responses = await call(ctx, [
        ['AddressBook/get', { ids: null, properties: ['id', 'name', 'isDefault'] }, 'a'],
      ]);
      return responseOf(responses, 0, 'AddressBook/get').list as JsAddressBook[];
    },

    cards,

    async allCards(ctx, limit, properties) {
      const responses = await call(ctx, [['ContactCard/query', { limit }, 'q']]);
      const ids = responseOf(responses, 0, 'ContactCard/query').ids as string[];
      return cards(ctx, ids, properties);
    },

    async snapshot(ctx, id) {
      const responses = await call(ctx, [['ContactCard/get', { ids: [id] }, 'g']]);
      const { list, state } = responseOf(responses, 0, 'ContactCard/get');
      return { card: (list as JsCard[])[0], state: String(state) };
    },

    async snapshots(ctx, ids) {
      const responses = await call(ctx, [
        ['ContactCard/get', { ids }, 'g'],
        ['ContactCard/get', { ids, properties: ['id', 'vCard'] }, 'v'],
      ]);
      const { list, state } = responseOf(responses, 0, 'ContactCard/get');
      const hidden = responseOf(responses, 1, 'ContactCard/get').list as JsCard[];
      const cards = ids.flatMap((id) => {
        const card = (list as JsCard[]).find((one) => one.id === id);
        if (card === undefined) return [];
        const vCard = hidden.find((one) => one.id === id)?.vCard;
        return [vCard == null ? card : { ...card, vCard }];
      });
      return { cards, state: String(state) };
    },

    async labels(ctx, ids) {
      const responses = await call(ctx, [['ContactCard/get', { ids, properties: LABELS }, 'g']]);
      const { list, state } = responseOf(responses, 0, 'ContactCard/get');
      return { cards: list as JsCard[], state: String(state) };
    },

    async setUnchanged(ctx, state, args) {
      const responses = await call(ctx, [['ContactCard/set', { ...args, ifInState: state }, 's']]);
      const [name, error] = responses[0] as [string, { type?: unknown }];
      if (name === 'error' && error.type === 'stateMismatch') return null;
      return responseOf(responses, 0, 'ContactCard/set');
    },

    async set(ctx, args, opts) {
      const responses = await call(ctx, [['ContactCard/set', args, 's']], opts);
      return responseOf(responses, 0, 'ContactCard/set');
    },

    async parse(ctx, blobId, opts) {
      const responses = await call(ctx, [['ContactCard/parse', { blobIds: [blobId] }, 'p']], opts);
      const args = responseOf(responses, 0, 'ContactCard/parse');
      return (args.parsed as Record<string, Args[]> | null | undefined)?.[blobId] ?? null;
    },
  };
}
