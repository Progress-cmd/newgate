// Routes HTTP des contacts, montées sous /api/v1 par apps/core (D-58, D-60, D-64). Le compte vient
// du jeton ; un identifiant d'un autre compte donne 404, comme un identifiant inconnu.
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import {
  AccountConflictError,
  AccountDisabledError,
  MailboxFullError,
  BlobTooLargeError,
  type MailContext,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import {
  type AnyFastifyInstance,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z, ZodError } from 'zod';
import {
  ContactChangedError,
  type ContactsApi,
  ContactTooLargeError,
  InvalidCursorError,
  MAX_MERGED,
} from '../application/contacts.ts';
import {
  IMPORT_MAX_BYTES,
  ImportTooLargeError,
  MalformedImportError,
} from '../application/import.ts';
import {
  ADDRESS_TYPES,
  contactChanges,
  contactInput,
  EMAIL_TYPES,
  groupName,
  newGroupName,
  PHONE_TYPES,
} from '../domain/card.ts';
import { DROPPED_FIELDS, DUPLICATE_REASONS } from '../domain/merge.ts';
import { PHOTO_MAX_BYTES, PhotoTooLargeError, UnreadablePhotoError } from '../domain/photo.ts';

/** Écritures par utilisateur et par minute (D-51, contraintes globales du plan 2.1). */
export const CONTACTS_WRITES_PER_MINUTE = 300;
/** Imports par utilisateur et par heure (D-64). */
export const CONTACTS_IMPORTS_PER_HOUR = 10;

function toProblem(error: unknown): unknown {
  const problem = (status: number, slug: string, title: string) =>
    new ProblemError({ status, slug, title });
  if (error instanceof NotFoundError) return problem(404, 'not-found', 'Ressource introuvable');
  if (error instanceof MailboxFullError) return problem(507, 'mailbox-full', 'Boîte pleine');
  if (error instanceof InvalidCursorError)
    return problem(400, 'invalid-cursor', 'Curseur invalide');
  if (
    error instanceof ImportTooLargeError ||
    error instanceof BlobTooLargeError ||
    error instanceof StalwartResponseTooLargeError
  ) {
    return problem(
      413,
      'import-too-large',
      'Fichier trop volumineux (10 Mio et 5 000 contacts au plus)',
    );
  }
  if (error instanceof ContactChangedError)
    return problem(409, 'contact-changed', 'Fiche changée ailleurs depuis sa lecture');
  if (error instanceof ContactTooLargeError)
    return problem(413, 'contact-too-large', 'Fiche trop lourde (512 Kio, photo comprise)');
  if (error instanceof PhotoTooLargeError)
    return problem(413, 'photo-too-large', 'Photo trop lourde (256 Kio au plus)');
  if (error instanceof UnreadablePhotoError)
    return problem(422, 'unreadable-photo', 'Photo illisible (JPEG ou PNG)');
  if (error instanceof MalformedImportError)
    return problem(422, 'malformed-file', 'Fichier illisible');
  if (error instanceof AccountDisabledError || error instanceof AccountConflictError) {
    return problem(403, 'account-disabled', 'Agenda et contacts désactivés pour ce compte');
  }
  if (error instanceof StalwartUnavailableError) {
    return new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément indisponible',
      headers: { 'retry-after': '5' },
    });
  }
  if (error instanceof ZodError) return problem(400, 'bad-request', 'Requête invalide');
  return error;
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const addressBook = z.object({ id: z.string(), name: z.string(), isDefault: z.boolean() });
const contact = z.object({
  id: z.string(),
  version: z.string().optional(),
  addressBookId: z.string(),
  name: z.object({ given: z.string().optional(), family: z.string().optional(), full: z.string() }),
  emails: z.array(
    z.object({ key: z.string().optional(), type: z.enum(EMAIL_TYPES), value: z.string() }),
  ),
  phones: z.array(
    z.object({ key: z.string().optional(), type: z.enum(PHONE_TYPES), value: z.string() }),
  ),
  addresses: z.array(
    z.object({
      key: z.string().optional(),
      type: z.enum(ADDRESS_TYPES),
      box: z.string().optional(),
      extra: z.string().optional(),
      street: z.string().optional(),
      locality: z.string().optional(),
      region: z.string().optional(),
      postcode: z.string().optional(),
      country: z.string().optional(),
    }),
  ),
  nickname: z.string().optional(),
  title: z.string().optional(),
  websites: z.array(z.string()),
  groups: z.array(z.string()),
  birthday: z.string().optional(),
  photo: z.string().optional(),
  remotePhoto: z.literal(true).optional(),
  organization: z.string().optional(),
  note: z.string().optional(),
});
const importResult = z.object({
  created: z.number().int(),
  skipped: z.number().int(),
  failed: z.array(z.object({ uid: z.string().optional(), reason: z.string() })),
});

const mergedIds = z
  .array(id)
  .min(2)
  .max(MAX_MERGED)
  .refine((ids) => new Set(ids).size === ids.length, 'ids');
const regrouped = z.object({ changed: z.number().int() });

/** Langue du tri : la première de `Accept-Language` que Intl connaît, sinon le français. */
function localeOf(request: FastifyRequest): string {
  const header = request.headers['accept-language'];
  const wanted = (typeof header === 'string' ? header : '')
    .split(',')
    .map((part) => part.split(';')[0]?.trim() ?? '')
    .filter((tag) => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag));
  try {
    return Intl.Collator.supportedLocalesOf(wanted)[0] ?? 'fr';
  } catch {
    return 'fr';
  }
}

export function registerContactsRoutes(
  app: AnyFastifyInstance,
  deps: {
    contacts: ContactsApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant'>;
  },
): void {
  const { contacts } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['contacts'];
  const writes = userRateLimit(app, {
    name: 'contacts-writes',
    perMinute: CONTACTS_WRITES_PER_MINUTE,
  });

  async function who(request: FastifyRequest): Promise<MailContext> {
    const tenantId = parseTenantId(requireAuth(request).tenantId);
    const { user } = await resolveAccount(request, deps);
    return { tenantId, userId: user.userId };
  }

  async function run<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      throw toProblem(error);
    }
  }

  api.get(
    '/contacts/address-books',
    {
      schema: {
        tags,
        operationId: 'listAddressBooks',
        summary: 'Carnets d’adresses de l’utilisateur',
        response: { 200: z.object({ items: z.array(addressBook) }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return { items: await run(() => contacts.listAddressBooks(ctx)) };
    },
  );

  api.get(
    '/contacts',
    {
      schema: {
        tags,
        operationId: 'listContacts',
        summary: 'Contacts triés selon la langue, recherche sans accents',
        querystring: z
          .object({
            query: z.string().max(200).optional(),
            addressBookId: id.optional(),
            group: groupName.optional(),
            cursor: z.string().max(64).optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
          })
          .strict(),
        response: { 200: z.object({ items: z.array(contact), next: z.string().nullable() }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { query, addressBookId, group, cursor, limit } = request.query;
      return run(() =>
        contacts.listContacts(ctx, {
          limit,
          locale: localeOf(request),
          ...(query === undefined ? {} : { query }),
          ...(addressBookId === undefined ? {} : { addressBookId }),
          ...(group === undefined ? {} : { group }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    },
  );

  api.get(
    '/contact-birthdays',
    {
      schema: {
        tags,
        operationId: 'listContactBirthdays',
        summary: 'Anniversaires des contacts, pour l’agenda',
        response: {
          200: z.object({
            items: z.array(
              z.object({
                contactId: z.string(),
                name: z.string(),
                /** `1985-04-12`, ou `--04-12` sans l'année. */
                birthday: z.string(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(async () => ({ items: await contacts.listBirthdays(ctx) }));
    },
  );

  api.get(
    '/contact-duplicates',
    {
      schema: {
        tags,
        operationId: 'listContactDuplicates',
        summary: 'Fiches qui semblent être la même personne',
        response: {
          200: z.object({
            items: z.array(
              z.object({
                reasons: z.array(z.enum(DUPLICATE_REASONS)),
                contacts: z.array(contact),
              }),
            ),
            total: z.number().int(),
          }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.listDuplicates(ctx, localeOf(request)));
    },
  );

  api.post(
    '/contact-merges/preview',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'previewContactMerge',
        summary: 'Résultat d’une fusion, sans rien écrire ; la première fiche reste',
        body: z.object({ contactIds: mergedIds }).strict(),
        response: {
          200: z.object({
            contact,
            dropped: z.array(
              z.object({ field: z.enum(DROPPED_FIELDS), value: z.string().optional() }),
            ),
            version: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.previewMerge(ctx, request.body.contactIds));
    },
  );

  api.post(
    '/contact-merges',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'mergeContacts',
        summary: 'Fusionner des fiches : la première reçoit le reste, les autres sont supprimées',
        body: z.object({ contactIds: mergedIds, version: z.string().max(64) }).strict(),
        response: { 200: contact },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.mergeContacts(ctx, request.body.contactIds, request.body.version));
    },
  );

  api.get(
    '/contact-groups',
    {
      schema: {
        tags,
        operationId: 'listContactGroups',
        summary: 'Groupes de contacts, avec leur nombre de fiches',
        response: {
          200: z.object({
            items: z.array(z.object({ name: z.string(), count: z.number().int() })),
          }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return { items: await run(() => contacts.listGroups(ctx, localeOf(request))) };
    },
  );

  api.post(
    '/contact-groups/members',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'setContactGroupMembers',
        summary: 'Mettre des contacts dans un groupe, ou les en sortir',
        body: z
          .object({
            name: groupName,
            contactIds: z.array(id).min(1).max(500),
            member: z.boolean(),
          })
          .strict(),
        response: { 200: regrouped },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { name, contactIds, member } = request.body;
      return run(() => contacts.setMembers(ctx, name, contactIds, member));
    },
  );

  api.patch(
    '/contact-groups',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'renameContactGroup',
        summary: 'Renommer un groupe ; vers un nom déjà pris, les deux sont réunis',
        body: z.object({ name: groupName, newName: newGroupName }).strict(),
        response: { 200: regrouped },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { name, newName } = request.body;
      return run(() => contacts.renameGroup(ctx, name, newName));
    },
  );

  api.delete(
    '/contact-groups',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'removeContactGroup',
        summary: 'Retirer un groupe ; ses contacts restent',
        querystring: z.object({ name: groupName }).strict(),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => contacts.removeGroup(ctx, request.query.name));
      return reply.status(204).send();
    },
  );

  api.get(
    '/contacts/:id',
    {
      schema: {
        tags,
        operationId: 'getContact',
        summary: 'Contact',
        params: z.object({ id }),
        response: { 200: contact },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.getContact(ctx, request.params.id));
    },
  );

  api.post(
    '/contacts',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'createContact',
        summary: 'Créer un contact (N et FN écrits)',
        body: contactInput,
        response: { 201: contact },
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      const created = await run(() => contacts.createContact(ctx, request.body));
      return reply.status(201).send(created);
    },
  );

  api.patch(
    '/contacts/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'updateContact',
        summary: 'Modifier un contact (photo, étiquettes et X-* gardés)',
        params: z.object({ id }),
        body: contactChanges,
        response: { 200: contact },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.updateContact(ctx, request.params.id, request.body));
    },
  );

  api.delete(
    '/contacts/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'deleteContact',
        summary: 'Supprimer un contact',
        params: z.object({ id }),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => contacts.deleteContact(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  api.get(
    '/contacts/:id/photo',
    {
      schema: {
        tags,
        operationId: 'getContactPhoto',
        summary:
          'Photo gardée dans la fiche, en données (jamais un fichier servi sur cette origine)',
        params: z.object({ id }),
        response: { 200: z.object({ url: z.string() }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { type, bytes } = await run(() => contacts.readPhoto(ctx, request.params.id));
      return { url: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` };
    },
  );

  api.delete(
    '/contacts/:id/photo',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'removeContactPhoto',
        summary: 'Retirer la photo',
        params: z.object({ id }),
        response: { 200: contact },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => contacts.removePhoto(ctx, request.params.id));
    },
  );

  // Seule route des contacts à corps image : l'analyseur n'existe que dans ce contexte.
  app.register((scope, _opts, done) => {
    scope.addContentTypeParser(
      ['image/jpeg', 'image/png'],
      { parseAs: 'buffer', bodyLimit: PHOTO_MAX_BYTES },
      (_request, body, next) => {
        next(null, body);
      },
    );
    scope.withTypeProvider<ZodTypeProvider>().put(
      '/contacts/:id/photo',
      {
        preHandler: writes,
        bodyLimit: PHOTO_MAX_BYTES,
        schema: {
          tags,
          operationId: 'setContactPhoto',
          summary: 'Ajouter ou remplacer la photo (JPEG ou PNG, 256 Kio au plus)',
          params: z.object({ id }),
          response: { 200: contact },
        },
      },
      async (request) => {
        const ctx = await who(request);
        if (!Buffer.isBuffer(request.body)) {
          throw new ProblemError({
            status: 415,
            slug: 'unsupported-media-type',
            title: 'Type de contenu non pris en charge',
          });
        }
        const body = new Uint8Array(request.body);
        return run(() => contacts.setPhoto(ctx, request.params.id, body));
      },
    );
    done();
  });

  // Seule route des contacts à corps vCard : l'analyseur n'existe que dans ce contexte (415 ailleurs).
  app.register((scope, _opts, done) => {
    for (const type of ['text/vcard', 'text/x-vcard', 'text/directory']) {
      scope.addContentTypeParser(
        type,
        { parseAs: 'buffer', bodyLimit: IMPORT_MAX_BYTES },
        (_request, body, next) => {
          next(null, body);
        },
      );
    }
    scope.withTypeProvider<ZodTypeProvider>().post(
      '/contacts/imports',
      {
        preHandler: userRateLimit(app, {
          name: 'contacts-imports',
          perHour: CONTACTS_IMPORTS_PER_HOUR,
        }),
        bodyLimit: IMPORT_MAX_BYTES,
        schema: {
          tags,
          operationId: 'importContacts',
          summary: 'Importer un fichier .vcf (vCard 2.1, 3.0 ou 4.0) sans doublon',
          querystring: z.object({ addressBookId: id.optional() }).strict(),
          response: { 200: importResult },
        },
      },
      async (request) => {
        const ctx = await who(request);
        if (!Buffer.isBuffer(request.body)) {
          throw new ProblemError({
            status: 415,
            slug: 'unsupported-media-type',
            title: 'Type de contenu non pris en charge',
          });
        }
        const body = new Uint8Array(request.body);
        return run(() => contacts.importVcf(ctx, body, request.query.addressBookId));
      },
    );
    done();
  });
}
