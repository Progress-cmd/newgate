// Routes HTTP du module drive, montées sous /api/v1 par apps/core (D-42, D-46).
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId, type TenantId } from '@newgate/platform';
import {
  type AnyFastifyInstance,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { DOWNLOAD_SECURITY_HEADERS, type DriveActor } from '../application/access.ts';
import {
  fitsDocument,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  typable,
} from '../application/archive-jobs.ts';
import { ARCHIVE_MAX_ENTRIES } from '../application/archives.ts';
import { type DriveApi, type DriveNode, MAX_CURSOR_LENGTH } from '../application/drive.ts';
import type { OfficeApi } from '../application/office.ts';
import { TEXT_KINDS, type TextApi, type TextHolder } from '../application/text.ts';
import { NotFoundError, TextInUseError } from '../domain/errors.ts';
import { FILE_TYPES, SEARCH_TYPES } from '../domain/file-type.ts';
import { MAX_SEARCH_LENGTH } from '../domain/search.ts';
import { LINE_ENDINGS, MAX_TEXT_BYTES } from '../domain/text-content.ts';
import { DOCUMENT_KINDS } from '../office/templates.ts';
import { toProblem } from './problems.ts';
import {
  acquireTransfer as acquireFrom,
  createTransferGate,
  meteredDownload,
  minimumRate,
  type TransferGate,
} from './transfers.ts';

const scan = z.object({
  status: z.enum(['pending', 'clean', 'infected', 'unscannable']),
  /** `protected` : chiffré par NewGate (D-114). */
  reason: z.enum(['encrypted', 'bomb', 'limits', 'too_large', 'protected']).nullable(),
  signature: z.string().nullable(),
  released: z.boolean(),
  /** L'acteur est le déposant de ce contenu (D-90) : il décide de ce que l'interface propose. */
  mine: z.boolean(),
});
const person = z.object({ id: z.uuid(), name: z.string() });
const node = z.object({
  nodeId: z.uuid(),
  kind: z.enum(['root', 'folder', 'file']),
  parentId: z.uuid().nullable(),
  name: z.string(),
  sizeBytes: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  trashedAt: z.string().nullable(),
  /** Analyse du contenu courant d'un fichier ; nul pour un dossier. */
  scan: scan.nullable(),
  /** Ce que la visionneuse sait montrer de ce contenu (D-94). */
  preview: z.enum(['image', 'pdf', 'text']).nullable(),
  locked: z.boolean(),
  /** Porte des macros, reconnues à l'analyse (D-125) : un signalement. */
  macros: z.boolean(),
  /** Type d'un fichier d'après son nom ; nul pour un dossier (D-102). */
  type: z.enum(FILE_TYPES).nullable(),
  /** Dans les favoris de l'utilisateur (D-102). */
  favorite: z.boolean(),
  /** Ce que l'utilisateur peut en faire (D-122). */
  access: z.enum(['viewer', 'editor', 'owner']),
  /** Propriétaire ; nul si c'est l'utilisateur. */
  owner: person.nullable(),
  /** Partagé lui-même avec quelqu'un ; toujours faux pour qui n'en est pas propriétaire. */
  shared: z.boolean(),
  /** Qui l'a mis à la corbeille, si c'est quelqu'un d'autre. */
  trashedBy: person.nullable(),
});
const nodeWithPath = node.extend({
  path: z.array(z.object({ nodeId: z.uuid(), name: z.string() })),
});
const page = z.object({ items: z.array(node), next: z.string().nullable() });
const pageQuery = z
  .object({
    cursor: z.string().max(MAX_CURSOR_LENGTH).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();
const listQuery = pageQuery.extend({
  sort: z.enum(['name', 'modified', 'size']).default('name'),
  order: z.enum(['asc', 'desc']).default('asc'),
  type: z.enum(FILE_TYPES).optional(),
});
const searchQuery = pageQuery.extend({
  q: z.string().min(1).max(MAX_SEARCH_LENGTH).optional(),
  type: z.enum(SEARCH_TYPES).optional(),
  since: z.iso.datetime({ offset: true }).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  /** `me`, `others` (partagé avec soi), ou une personne. */
  owner: z.union([z.enum(['me', 'others']), z.uuid()]).optional(),
  within: z.uuid().optional(),
});
const recentQuery = z
  .object({ limit: z.coerce.number().int().min(1).max(50).default(50) })
  .strict();
const pageWithPaths = z.object({ items: z.array(nodeWithPath), next: z.string().nullable() });
const nodeParams = z.object({ nodeId: z.uuid() });
const versionParams = nodeParams.extend({ versionId: z.uuid() });
const version = z.object({
  versionId: z.uuid().nullable(),
  sizeBytes: z.number().int(),
  authorId: z.uuid(),
  authorName: z.string(),
  at: z.string(),
  scan,
});
const subject = z.object({ type: z.enum(['user', 'group']), id: z.uuid() }).strict();
const permission = z.enum(['viewer', 'editor']);
const share = z.object({
  /** `email` est nul pour un groupe ; `name` est vide pour un compte ou un groupe disparu. */
  subject: subject.extend({ name: z.string(), email: z.string().nullable() }),
  permission,
  /** Le dossier partagé d'où vient cet accès ; nul s'il est donné ici. */
  from: z.object({ nodeId: z.uuid(), name: z.string() }).nullable(),
});
const textFormat = z.object({ bom: z.boolean(), lineEnding: z.enum(LINE_ENDINGS) }).strict();
const textSession = z.string().max(200);
const withSession = z.object({ session: textSession }).strict();
/** Un caractère peut s'écrire en deux dans le JSON (fin de ligne, guillemet) ; plus le reste de la demande. */
const TEXT_BODY_LIMIT = 2 * MAX_TEXT_BYTES + 65_536;
const downloadLink = z.object({ url: z.string(), expiresAt: z.string() });
const previewLink = downloadLink.extend({ kind: z.enum(['image', 'pdf', 'text']) });
const archiveLink = z.object({
  url: z.string().nullable(),
  expiresAt: z.string().nullable(),
  skipped: z.array(
    z.object({
      nodeId: z.uuid(),
      name: z.string(),
      reason: z.enum(['scan-pending', 'file-infected', 'file-unscannable']),
    }),
  ),
  skippedCount: z.number().int(),
});
/** Compression, extraction, copie ou mot de passe d'un document, en arrière-plan (D-113, D-115, D-124). Le mot de passe n'y figure jamais. */
const archiveJob = z.object({
  jobId: z.uuid(),
  kind: z.enum(['compress', 'extract', 'copy', 'protect', 'unprotect']),
  state: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  sourceId: z.uuid().nullable(),
  sourceName: z.string().nullable(),
  name: z.string(),
  parentId: z.uuid(),
  resultId: z.uuid().nullable(),
  doneBytes: z.number().int(),
  totalBytes: z.number().int(),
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
  skippedCount: z.number().int(),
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
const uploadParams = z.object({ uploadId: z.uuid() });

/** Limites des routes du drive (D-51). */
export interface DriveLimits {
  /** Ouvertures de téléversement par utilisateur et par minute. */
  uploadsPerMinute: number;
  /** Émissions de tickets de téléchargement par utilisateur et par minute. */
  ticketsPerMinute: number;
  /** Lots `folders/ensure` par utilisateur et par minute. */
  ensureFoldersPerMinute: number;
  /** Ouvertures dans l'éditeur par utilisateur et par minute : chacune laisse un jeton de 8 h (D-86). */
  editsPerMinute: number;
  /** Libérations de contenu par utilisateur et par minute (D-90) : confirmées, rares, journalisées. */
  releasesPerMinute: number;
  /** Partages donnés, changés ou retirés, par utilisateur et par minute (D-122). */
  sharesPerMinute: number;
  /** Recherches par utilisateur et par minute (D-102) : chacune parcourt les noms de son arbre. */
  searchesPerMinute: number;
  /** Lectures des récents, des favoris et des éléments partagés avec soi, ensemble, par utilisateur et par minute (D-102). */
  viewsPerMinute: number;
  /** Demandes d'archive ZIP par utilisateur et par minute : chacune parcourt tout ce qu'elle contiendra. */
  archivesPerMinute: number;
  /** Extractions, compressions et mots de passe de documents lancés, ensemble, par utilisateur et par minute (D-113). */
  archiveJobsPerMinute: number;
  /** Lectures de l'avancement de ces travaux, par utilisateur et par minute : l'interface le suit. */
  jobListsPerMinute: number;
  /** Lectures de texte, et séances commencées, chacune à part, par utilisateur et par minute (D-129). */
  textsPerMinute: number;
  /** Enregistrements de texte ; la page en fait un toutes les 5 secondes au plus. */
  textSavesPerMinute: number;
  /** Séances prolongées ou finies : sans lire de texte. */
  textRenewalsPerMinute: number;
  /** Transferts de contenu simultanés sur l'instance (503 au-delà). */
  transfersGlobal: number;
  /** Transferts de contenu simultanés par utilisateur, ou par IP pour les tickets (429 au-delà). */
  transfersPerUser: number;
  /** Débit minimal d'un téléversement : sinon 408 et session libérée. */
  minimumRate: { bytes: number; windowMs: number };
}

export const DEFAULT_DRIVE_LIMITS: DriveLimits = {
  uploadsPerMinute: 600,
  ticketsPerMinute: 300,
  ensureFoldersPerMinute: 60,
  editsPerMinute: 60,
  releasesPerMinute: 30,
  sharesPerMinute: 60,
  searchesPerMinute: 60,
  viewsPerMinute: 120,
  archivesPerMinute: 20,
  archiveJobsPerMinute: 20,
  jobListsPerMinute: 120,
  textsPerMinute: 30,
  textSavesPerMinute: 30,
  textRenewalsPerMinute: 120,
  transfersGlobal: 64,
  transfersPerUser: 8,
  minimumRate: { bytes: 64 * 1024, windowMs: 60_000 },
};

/**
 * Chemins des routes publiques de téléchargement (fichier, archive) : le ticket n'apparaît jamais dans un journal. De même sous `/d/`,
 * qui ne répond pas : un ticket d'aperçu placé là par erreur n'est pas écrit.
 */
export const DOWNLOAD_PATH = /\/drive\/(downloads|archives)\/[^/?#]*/;
export const redactDownloadTicket = (url: string): string =>
  url.replace(DOWNLOAD_PATH, '/drive/$1/[ticket]').replace(/^\/d\/.*$/, '/d/[ticket]');

export function registerDriveRoutes(
  app: AnyFastifyInstance,
  deps: {
    drive: DriveApi;
    identity: Pick<IdentityApi, 'ensureUser' | 'getUsers' | 'listGroups'>;
    tenancy: Pick<TenancyApi, 'getTenant'>;
    limits?: Partial<DriveLimits>;
    /** Absent : pas d'éditeur configuré. */
    office?: Pick<OfficeApi, 'open' | 'create'>;
    texts: TextApi;
    /** Vrai si l'origine de contenu est configurée (D-94) : annoncé à l'interface. */
    previewEnabled?: boolean;
    /** Places de transfert, à partager avec les routes WOPI ; propres à ces routes par défaut. */
    transfers?: TransferGate;
  },
): void {
  const { drive, texts } = deps;
  const limits = { ...DEFAULT_DRIVE_LIMITS, ...deps.limits };
  const api = app.withTypeProvider<ZodTypeProvider>();
  const perUser = (name: string, perMinute: number) => userRateLimit(app, { name, perMinute });
  const transfers =
    deps.transfers ??
    createTransferGate({ global: limits.transfersGlobal, perUser: limits.transfersPerUser });
  const acquireTransfer = (key: string) => acquireFrom(transfers, key);

  /** Tenant et acteur de la requête ; 403 pour un compte désactivé, sur toutes les routes. */
  async function who(request: FastifyRequest): Promise<{ t: TenantId; a: DriveActor }> {
    const t = parseTenantId(requireAuth(request).tenantId);
    const { user } = await resolveAccount(request, deps);
    return { t, a: { userId: user.userId } };
  }

  /** Exécute un appel au module en traduisant ses refus en problèmes. */
  async function run<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      throw toProblem(error);
    }
  }

  /** Sans les paramètres absents : le module refuse une clé à `undefined` (exactOptionalPropertyTypes). */
  const present = <Q extends object>(query: Q) =>
    Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)) as {
      [K in keyof Q]: Exclude<Q[K], undefined>;
    };

  /** Les noms des autres personnes que ces éléments désignent ; de soi, rien à dire. */
  async function named<N extends DriveNode>(t: TenantId, a: DriveActor, nodes: readonly N[]) {
    const ids = nodes.flatMap((n) => [n.ownerId, ...(n.trashedBy === null ? [] : [n.trashedBy])]);
    const names = await namesOf(t, new Set(ids.filter((id) => id !== a.userId)));
    const other = (id: string | null) =>
      id === null || id === a.userId ? null : { id, name: names.get(id) ?? '' };
    return nodes.map((n) => ({ ...n, owner: other(n.ownerId), trashedBy: other(n.trashedBy) }));
  }

  const namesOf = async (t: TenantId, ids: ReadonlySet<string>) =>
    new Map((await deps.identity.getUsers(t, [...ids])).map((u) => [u.userId, u.displayName]));

  /** Un élément rendu par le module, avec ces noms. */
  async function one<N extends DriveNode>(t: TenantId, a: DriveActor, fn: () => Promise<N>) {
    const [found] = await named(t, a, [await run(fn)]);
    if (found === undefined) throw new Error('nœud sans résultat');
    return found;
  }

  /** Une page d'éléments, avec ces noms. */
  async function several<N extends DriveNode>(
    t: TenantId,
    a: DriveActor,
    fn: () => Promise<{ items: N[]; next: string | null }>,
  ) {
    const { items, next } = await run(fn);
    return { items: await named(t, a, items), next };
  }

  const views = perUser('drive-views', limits.viewsPerMinute);

  const tags = ['drive'];

  api.get(
    '/drive/root',
    {
      schema: {
        tags,
        operationId: 'getDriveRoot',
        summary: 'Racine de l’utilisateur',
        response: { 200: node },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return one(t, a, () => drive.getRoot(t, a));
    },
  );

  api.get(
    '/drive/usage',
    {
      schema: {
        tags,
        operationId: 'getDriveUsage',
        summary: 'Espace utilisé, réservé et disponible du tenant',
        response: {
          200: z.object({
            usedBytes: z.number().int(),
            reservedBytes: z.number().int(),
            limitBytes: z.number().int(),
            maxFileBytes: z.number().int(),
            officeEnabled: z.boolean(),
            previewEnabled: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const { t } = await who(request);
      const usage = await run(() => drive.getUsage(t));
      return {
        ...usage,
        officeEnabled: deps.office !== undefined,
        previewEnabled: deps.previewEnabled === true,
      };
    },
  );

  api.get(
    '/drive/nodes/:nodeId',
    {
      schema: {
        tags,
        operationId: 'getDriveNode',
        summary: 'Élément et son chemin depuis la racine',
        params: nodeParams,
        response: { 200: nodeWithPath },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return one(t, a, () => drive.getNode(t, a, request.params.nodeId));
    },
  );

  api.get(
    '/drive/nodes/:nodeId/children',
    {
      schema: {
        tags,
        operationId: 'listDriveChildren',
        summary: 'Contenu d’un dossier : dossiers d’abord, trié et filtré',
        params: nodeParams,
        querystring: listQuery,
        response: { 200: page },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return several(t, a, () =>
        drive.listChildren(t, a, request.params.nodeId, present(request.query)),
      );
    },
  );

  api.get(
    '/drive/search',
    {
      preHandler: perUser('drive-search', limits.searchesPerMinute),
      schema: {
        tags,
        operationId: 'searchDrive',
        summary:
          'Chercher parmi ses fichiers et dossiers et ceux partagés avec soi, par nom et par filtres',
        querystring: searchQuery,
        response: { 200: pageWithPaths },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return several(t, a, () => drive.search(t, a, present(request.query)));
    },
  );

  api.get(
    '/drive/recent',
    {
      preHandler: views,
      schema: {
        tags,
        operationId: 'listDriveRecent',
        summary: 'Derniers fichiers modifiés',
        querystring: recentQuery,
        response: { 200: pageWithPaths },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return several(t, a, () => drive.listRecent(t, a, request.query));
    },
  );

  api.get(
    '/drive/favorites',
    {
      preHandler: views,
      schema: {
        tags,
        operationId: 'listDriveFavorites',
        summary: 'Favoris de l’utilisateur : dossiers d’abord, par nom',
        querystring: pageQuery,
        response: { 200: pageWithPaths },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return several(t, a, () => drive.listFavorites(t, a, present(request.query)));
    },
  );

  for (const [method, favorite] of [
    ['PUT', true],
    ['DELETE', false],
  ] as const) {
    api.route({
      method,
      url: '/drive/nodes/:nodeId/favorite',
      schema: {
        tags,
        operationId: favorite ? 'addDriveFavorite' : 'removeDriveFavorite',
        summary: favorite ? 'Ajouter aux favoris (répétable)' : 'Retirer des favoris (répétable)',
        params: nodeParams,
      },
      handler: async (request, reply) => {
        const { t, a } = await who(request);
        await run(() => drive.setFavorite(t, a, request.params.nodeId, favorite));
        return reply.status(204).send();
      },
    });
  }

  api.get(
    '/drive/shared',
    {
      preHandler: views,
      schema: {
        tags,
        operationId: 'listDriveShared',
        summary: 'Partagés avec moi : dossiers d’abord, par nom',
        querystring: pageQuery,
        response: { 200: pageWithPaths },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return several(t, a, () => drive.listShared(t, a, present(request.query)));
    },
  );

  api.get(
    '/drive/nodes/:nodeId/shares',
    {
      schema: {
        tags,
        operationId: 'listDriveShares',
        summary: 'Qui a accès à cet élément, et par quel dossier ; propriétaire seul',
        params: nodeParams,
        response: { 200: z.object({ items: z.array(share) }) },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const shares = await run(() => drive.listShares(t, a, request.params.nodeId));
      const ids = (type: 'user' | 'group') => [
        ...new Set(shares.filter((s) => s.subject.type === type).map((s) => s.subject.id)),
      ];
      // Un partage par dossier, 100 au plus sur chacun : la liste des personnes se lit par lots.
      const users = new Map<string, { name: string; email: string }>();
      const people = ids('user');
      for (let i = 0; i < people.length; i += 1000) {
        for (const u of await deps.identity.getUsers(t, people.slice(i, i + 1000))) {
          users.set(u.userId, { name: u.displayName, email: u.email });
        }
      }
      const groups = new Map(
        ids('group').length === 0
          ? []
          : (await deps.identity.listGroups(t)).map((g) => [g.groupId, g.name]),
      );
      return {
        items: shares.map((s) => ({
          ...s,
          subject: {
            ...s.subject,
            ...(s.subject.type === 'group'
              ? { name: groups.get(s.subject.id) ?? '', email: null }
              : (users.get(s.subject.id) ?? { name: '', email: null })),
          },
        })),
      };
    },
  );

  const sharing = perUser('drive-shares', limits.sharesPerMinute);
  /** Trace d'un changement d'accès : identifiants seulement, ni nom de fichier ni adresse. */
  const logShare = (
    request: FastifyRequest,
    { t, a }: { t: TenantId; a: DriveActor },
    nodeId: string,
    { type, id }: z.infer<typeof subject>,
    given: z.infer<typeof permission> | null,
  ) => {
    request.log.info(
      {
        tenantId: t,
        userId: a.userId,
        nodeId,
        subjectType: type,
        subjectId: id,
        permission: given,
      },
      'partage modifié',
    );
  };

  api.put(
    '/drive/nodes/:nodeId/shares',
    {
      preHandler: sharing,
      schema: {
        tags,
        operationId: 'shareDriveNode',
        summary: 'Partager avec un membre ou un groupe, ou changer son accès ; propriétaire seul',
        params: nodeParams,
        body: z.object({ subject, permission }).strict(),
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { nodeId } = request.params;
      await run(() => drive.share(t, a, nodeId, request.body));
      logShare(request, { t, a }, nodeId, request.body.subject, request.body.permission);
      return reply.status(204).send();
    },
  );

  api.delete(
    '/drive/nodes/:nodeId/shares/:type/:id',
    {
      preHandler: sharing,
      schema: {
        tags,
        operationId: 'unshareDriveNode',
        summary: 'Retirer un accès donné sur cet élément (répétable) ; propriétaire seul',
        params: nodeParams.extend(subject.shape),
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { nodeId, type, id } = request.params;
      await run(() => drive.unshare(t, a, nodeId, { type, id }));
      logShare(request, { t, a }, nodeId, { type, id }, null);
      return reply.status(204).send();
    },
  );

  api.post(
    '/drive/folders',
    {
      schema: {
        tags,
        operationId: 'createDriveFolder',
        summary: 'Créer un dossier',
        body: z.object({ parentId: z.uuid(), name: z.string().max(1024) }).strict(),
        response: { 201: node },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { parentId, name } = request.body;
      const created = await one(t, a, () => drive.createFolder(t, a, parentId, name));
      return reply.status(201).send(created);
    },
  );

  api.post(
    '/drive/folders/ensure',
    {
      preHandler: perUser('drive-ensure', limits.ensureFoldersPerMinute),
      schema: {
        tags,
        operationId: 'ensureDriveFolders',
        summary: 'Créer les dossiers manquants de chemins relatifs (idempotent)',
        body: z
          .object({ parentId: z.uuid(), paths: z.array(z.string().max(8192)).min(1).max(500) })
          .strict(),
        response: { 200: z.object({ folders: z.record(z.string(), z.uuid()) }) },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const { parentId, paths } = request.body;
      return { folders: await run(() => drive.ensureFolders(t, a, parentId, paths)) };
    },
  );

  api.patch(
    '/drive/nodes/:nodeId',
    {
      schema: {
        tags,
        operationId: 'updateDriveNode',
        summary: 'Renommer ou déplacer',
        params: nodeParams,
        body: z
          .object({ name: z.string().max(1024).optional(), parentId: z.uuid().optional() })
          .strict(),
        response: { 200: node },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const { name, parentId } = request.body;
      return one(t, a, () =>
        drive.updateNode(t, a, request.params.nodeId, {
          ...(name === undefined ? {} : { name }),
          ...(parentId === undefined ? {} : { parentId }),
        }),
      );
    },
  );

  api.delete(
    '/drive/nodes/:nodeId',
    {
      schema: {
        tags,
        operationId: 'trashDriveNode',
        summary: 'Mettre à la corbeille',
        params: nodeParams,
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      await run(() => drive.trash(t, a, request.params.nodeId));
      return reply.status(204).send();
    },
  );

  api.get(
    '/drive/trash',
    {
      schema: {
        tags,
        operationId: 'listDriveTrash',
        summary: 'Corbeille, du plus récent au plus ancien',
        querystring: pageQuery,
        response: { 200: page },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const { cursor, limit } = request.query;
      return several(t, a, () =>
        drive.listTrash(t, a, { limit, ...(cursor === undefined ? {} : { cursor }) }),
      );
    },
  );

  api.post(
    '/drive/nodes/:nodeId/restore',
    {
      schema: {
        tags,
        operationId: 'restoreDriveNode',
        summary: 'Restaurer depuis la corbeille',
        params: nodeParams,
        response: { 200: node },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return one(t, a, () => drive.restore(t, a, request.params.nodeId));
    },
  );

  api.delete(
    '/drive/trash',
    {
      schema: {
        tags,
        operationId: 'emptyDriveTrash',
        summary: 'Vider la corbeille',
        response: { 200: z.object({ deleted: z.number().int() }) },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return run(() => drive.emptyTrash(t, a));
    },
  );

  api.post(
    '/drive/uploads',
    {
      preHandler: perUser('drive-uploads', limits.uploadsPerMinute),
      schema: {
        tags,
        operationId: 'startDriveUpload',
        summary: 'Ouvrir un téléversement : nom, taille et quota vérifiés, espace réservé',
        body: z
          .object({
            parentId: z.uuid(),
            name: z.string().max(1024),
            sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
          })
          .strict(),
        response: { 201: z.object({ uploadId: z.uuid(), expiresAt: z.string() }) },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const session = await run(() => drive.startUpload(t, a, request.body));
      return reply.status(201).send(session);
    },
  );

  // Seule route qui accepte un corps binaire : l'analyseur n'existe que dans ce contexte (415 ailleurs).
  app.register((scope, _opts, done) => {
    scope.addContentTypeParser('application/octet-stream', (_request, payload, next) => {
      next(null, payload);
    });
    scope.withTypeProvider<ZodTypeProvider>().put(
      '/drive/uploads/:uploadId/content',
      {
        schema: {
          tags,
          operationId: 'sendDriveUploadContent',
          summary: 'Envoyer le contenu (application/octet-stream, Content-Length exigé)',
          params: uploadParams,
          response: { 201: node },
        },
      },
      async (request, reply) => {
        const claims = requireAuth(request);
        const release = acquireTransfer(`${claims.tenantId}:${claims.subject}`);
        try {
          return await receive(request, reply);
        } finally {
          release();
        }
      },
    );
    done();
  });

  async function receive(
    request: FastifyRequest<{ Params: { uploadId: string } }>,
    reply: FastifyReply,
  ) {
    const { t, a } = await who(request);
    if (request.headers['content-length'] === undefined) {
      throw new ProblemError({
        status: 411,
        slug: 'length-required',
        title: 'Longueur exigée',
      });
    }
    if (!(request.body instanceof Readable)) {
      throw new ProblemError({
        status: 415,
        slug: 'unsupported-media-type',
        title: 'Type de contenu non pris en charge',
      });
    }
    // Débit minimal : un client trop lent est coupé et sa réservation libérée (D-51).
    const meter = minimumRate(limits.minimumRate);
    const source = request.body;
    source.on('error', (error) => meter.destroy(error));
    const body = Readable.toWeb(source.pipe(meter)) as ReadableStream<Uint8Array>;
    try {
      const created = await one(t, a, () =>
        drive.receiveUpload(t, a, request.params.uploadId, body),
      );
      return await reply.status(201).send(created);
    } catch (error) {
      if (!meter.tooSlow) throw error;
      source.destroy();
      throw new ProblemError({
        status: 408,
        slug: 'transfer-too-slow',
        title: 'Transfert trop lent',
        headers: { connection: 'close' },
      });
    }
  }

  api.delete(
    '/drive/uploads/:uploadId',
    {
      schema: {
        tags,
        operationId: 'cancelDriveUpload',
        summary: 'Annuler un téléversement qui n’a pas commencé',
        params: uploadParams,
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      await run(() => drive.cancelUpload(t, a, request.params.uploadId));
      return reply.status(204).send();
    },
  );

  api.post(
    '/drive/nodes/:nodeId/download',
    {
      preHandler: perUser('drive-tickets', limits.ticketsPerMinute),
      schema: {
        tags,
        operationId: 'issueDriveDownload',
        summary: 'Obtenir une URL de téléchargement valable 5 minutes',
        params: nodeParams,
        response: { 200: downloadLink },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return run(() => drive.issueDownload(t, a, request.params.nodeId));
    },
  );

  api.post(
    '/drive/nodes/:nodeId/preview',
    {
      preHandler: perUser('drive-tickets', limits.ticketsPerMinute),
      schema: {
        tags,
        operationId: 'issueDrivePreview',
        summary:
          'Obtenir l’adresse de la page de visionneuse d’une image ou d’un PDF, valable 10 minutes',
        params: nodeParams,
        body: z.object({ versionId: z.uuid().optional() }).strict().nullish(),
        response: { 200: previewLink },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return run(() => drive.issuePreview(t, a, request.params.nodeId, request.body?.versionId));
    },
  );

  api.post(
    '/drive/nodes/:nodeId/edit',
    {
      preHandler: perUser('drive-edits', limits.editsPerMinute),
      schema: {
        tags,
        operationId: 'openDriveEditor',
        summary: 'Ouvrir dans l’éditeur : page à afficher, jeton à lui remettre par formulaire',
        params: nodeParams,
        response: {
          200: z.object({
            action: z.string(),
            accessToken: z.string(),
            // Date d'expiration en millisecondes : c'est la convention de WOPI.
            accessTokenTtl: z.number().int(),
            // Fin du verrou d'une session interrompue ; absent si le fichier n'en porte pas.
            lockedUntil: z.iso.datetime().optional(),
            // Présent si le dernier enregistrement du document ouvert ailleurs a été refusé.
            refusedSave: z.literal(true).optional(),
          }),
        },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return run(async () => {
        if (deps.office === undefined) throw new NotFoundError();
        const opened = await deps.office.open(t, a, request.params.nodeId);
        const { action, accessToken, expiresAt, lockedUntil, refusedSave } = opened;
        return {
          action,
          accessToken,
          accessTokenTtl: Date.parse(expiresAt),
          ...(lockedUntil === undefined ? {} : { lockedUntil }),
          ...(refusedSave === undefined ? {} : { refusedSave }),
        };
      });
    },
  );

  api.post(
    '/drive/nodes/:nodeId/release',
    {
      preHandler: perUser('drive-release', limits.releasesPerMinute),
      schema: {
        tags,
        operationId: 'releaseDriveContent',
        summary:
          'Libérer un contenu inanalysable (archive chiffrée ou piégée, limites atteintes) : il se télécharge ensuite, par son déposant seul',
        params: nodeParams,
        body: z.object({ versionId: z.uuid().optional() }).strict().nullish(),
        response: { 200: node },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const versionId = request.body?.versionId;
      const { node: released, blobId } = await run(() =>
        drive.release(t, a, request.params.nodeId, versionId),
      );
      // Identifiants seulement : ni nom de fichier ni signature (D-90).
      request.log.info(
        { tenantId: t, userId: a.userId, nodeId: released.nodeId, blobId },
        'contenu libéré',
      );
      return one(t, a, () => Promise.resolve(released));
    },
  );

  api.post(
    '/drive/nodes/:nodeId/documents',
    {
      // Un document vierge est un envoi de contenu : même plafond que l'ouverture d'un téléversement.
      preHandler: perUser('drive-documents', limits.uploadsPerMinute),
      schema: {
        tags,
        operationId: 'createDriveDocument',
        summary:
          'Créer un document, un tableur, une présentation ou un texte vierge dans un dossier',
        params: nodeParams,
        body: z
          .object({
            kind: z.enum([...DOCUMENT_KINDS, ...TEXT_KINDS]),
            name: z.string().max(1024),
          })
          .strict(),
        response: { 201: node },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { kind, name } = request.body;
      const parentId = request.params.nodeId;
      const created = await one(t, a, () => {
        if (kind === 'text' || kind === 'markdown') {
          return texts.create(t, a, parentId, { kind, name });
        }
        if (deps.office === undefined) throw new NotFoundError();
        return deps.office.create(t, a, parentId, { kind, name });
      });
      return reply.status(201).send(created);
    },
  );

  /** Le nom de qui écrit ; `me` : la même personne, ailleurs. */
  async function holder(t: TenantId, a: DriveActor, { userId }: TextHolder) {
    const names = await namesOf(t, new Set(userId === null ? [] : [userId]));
    return { me: userId === a.userId, name: names.get(userId ?? '') ?? '' };
  }

  /**
   * Comme `run`, en nommant qui écrit déjà. `loads` : un texte passe en entier par la mémoire et prend une place, celle
   * des éditeurs, que les envois en cours n'occupent pas.
   */
  async function onText<R>(
    request: FastifyRequest,
    fn: (t: TenantId, a: DriveActor) => Promise<R>,
    { loads = true } = {},
  ): Promise<R> {
    const { t, a } = await who(request);
    const release = loads
      ? acquireFrom(transfers, `${t}:${requireAuth(request).subject}`, 'editor')
      : () => undefined;
    try {
      return await fn(t, a);
    } catch (error) {
      if (!(error instanceof TextInUseError)) throw toProblem(error);
      const { me, name } = await holder(t, a, { userId: error.holderId });
      throw new ProblemError({
        status: 409,
        slug: me ? 'text-open-elsewhere' : 'text-in-use',
        title: me ? 'Texte ouvert ailleurs par vous' : 'Texte en cours de modification',
        extensions: { holder: name },
      });
    } finally {
      release();
    }
  }

  const textRenewals = perUser('drive-text-renewals', limits.textRenewalsPerMinute);

  api.get(
    '/drive/nodes/:nodeId/text',
    {
      preHandler: perUser('drive-text-reads', limits.textsPerMinute),
      schema: {
        tags,
        operationId: 'readDriveText',
        summary: 'Texte d’un fichier, à lire ou à modifier (2 Mio au plus)',
        params: nodeParams,
        response: {
          200: z.object({
            name: z.string(),
            /** Lignes séparées par `\n`, quelles que soient celles du fichier. */
            text: z.string(),
            format: textFormat,
            /** Encodage que l'enregistrement remplacera par UTF-8. */
            convertedFrom: z.enum(['utf-16le', 'utf-16be', 'windows-1252']).nullable(),
            mixedLineEndings: z.boolean(),
            /** Illisible par endroits : ne se modifie pas. */
            damaged: z.boolean(),
            contentId: z.uuid(),
            canWrite: z.boolean(),
            heldBy: z.object({ me: z.boolean(), name: z.string() }).nullable(),
          }),
        },
      },
    },
    async (request) =>
      onText(request, async (t, a) => {
        const { heldBy, ...file } = await texts.read(t, a, request.params.nodeId);
        return { ...file, heldBy: heldBy === null ? null : await holder(t, a, heldBy) };
      }),
  );

  api.put(
    '/drive/nodes/:nodeId/text',
    {
      bodyLimit: TEXT_BODY_LIMIT,
      preHandler: perUser('drive-text-saves', limits.textSavesPerMinute),
      schema: {
        tags,
        operationId: 'saveDriveText',
        summary: 'Enregistrer le texte, si le fichier a encore le contenu lu',
        params: nodeParams,
        body: withSession.extend({
          contentId: z.uuid(),
          text: z.string(),
          format: textFormat,
        }),
        response: { 200: z.object({ contentId: z.uuid(), at: z.string() }) },
      },
    },
    async (request) =>
      onText(request, (t, a) => {
        const { session, ...input } = request.body;
        return texts.save(t, a, request.params.nodeId, session, input);
      }),
  );

  api.post(
    '/drive/nodes/:nodeId/text/session',
    {
      preHandler: perUser('drive-text-sessions', limits.textsPerMinute),
      schema: {
        tags,
        operationId: 'beginDriveText',
        summary: 'Commencer à écrire : une personne à la fois ; `take` reprend sa propre séance',
        params: nodeParams,
        body: z.object({ take: z.boolean().optional() }).strict(),
        response: {
          200: z.object({ session: z.string(), expiresAt: z.string(), contentId: z.uuid() }),
        },
      },
    },
    async (request) =>
      onText(request, (t, a) =>
        texts.begin(t, a, request.params.nodeId, { take: request.body.take ?? false }),
      ),
  );

  api.put(
    '/drive/nodes/:nodeId/text/session',
    {
      preHandler: textRenewals,
      schema: {
        tags,
        operationId: 'renewDriveText',
        summary: 'Garder le fichier encore deux minutes',
        params: nodeParams,
        body: withSession,
        response: { 200: z.object({ contentId: z.uuid() }) },
      },
    },
    async (request) =>
      onText(request, (t, a) => texts.renew(t, a, request.params.nodeId, request.body.session), {
        loads: false,
      }),
  );

  api.post(
    '/drive/nodes/:nodeId/text/session/end',
    {
      preHandler: textRenewals,
      schema: {
        tags,
        operationId: 'endDriveText',
        summary: 'Finir d’écrire : le fichier est libre',
        params: nodeParams,
        body: withSession,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await onText(
        request,
        (t, a) => texts.end(t, a, request.params.nodeId, request.body.session),
        { loads: false },
      );
      return reply.status(204).send(null);
    },
  );

  api.get(
    '/drive/nodes/:nodeId/versions',
    {
      schema: {
        tags,
        operationId: 'listDriveVersions',
        summary: 'Contenu courant (versionId nul), puis versions, la plus récente d’abord',
        params: nodeParams,
        response: { 200: z.object({ items: z.array(version) }) },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const items = await run(() => drive.listVersions(t, a, request.params.nodeId));
      const names = await namesOf(t, new Set(items.map((v) => v.authorId)));
      return { items: items.map((v) => ({ ...v, authorName: names.get(v.authorId) ?? '' })) };
    },
  );

  api.post(
    '/drive/nodes/:nodeId/versions/:versionId/download',
    {
      preHandler: perUser('drive-tickets', limits.ticketsPerMinute),
      schema: {
        tags,
        operationId: 'issueDriveVersionDownload',
        summary: 'Obtenir l’URL de téléchargement d’une version, valable 5 minutes',
        params: versionParams,
        response: { 200: downloadLink },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const { nodeId, versionId } = request.params;
      return run(() => drive.issueDownload(t, a, nodeId, versionId));
    },
  );

  api.post(
    '/drive/nodes/:nodeId/versions/:versionId/restore',
    {
      schema: {
        tags,
        operationId: 'restoreDriveVersion',
        summary: 'Restaurer une version ; le contenu remplacé reste dans les versions',
        params: versionParams,
        response: { 200: node },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      const { nodeId, versionId } = request.params;
      return one(t, a, () => drive.restoreVersion(t, a, nodeId, versionId));
    },
  );

  api.post(
    '/drive/archives',
    {
      preHandler: perUser('drive-archives', limits.archivesPerMinute),
      schema: {
        tags,
        operationId: 'issueDriveArchive',
        summary: 'Obtenir l’URL d’une archive ZIP de plusieurs éléments, valable 5 minutes',
        body: z.object({ nodeIds: z.array(z.uuid()).min(1).max(ARCHIVE_MAX_ENTRIES) }).strict(),
        response: { 200: archiveLink },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      // Une archive est-elle déjà en cours ? Dit ici, où l'interface peut l'expliquer.
      acquireFrom(transfers, `${t}:${a.userId}`, 'archive')();
      return run(() => drive.issueArchive(t, a, request.body.nodeIds));
    },
  );

  const archiveJobs = perUser('drive-archive-jobs', limits.archiveJobsPerMinute);

  api.post(
    '/drive/extractions',
    {
      preHandler: archiveJobs,
      schema: {
        tags,
        operationId: 'startDriveExtraction',
        summary: 'Extraire une archive ZIP dans un nouveau dossier, en arrière-plan',
        body: z
          .object({
            nodeId: z.uuid(),
            password: z.string().min(1).max(MAX_PASSWORD_LENGTH).optional(),
          })
          .strict(),
        response: { 202: archiveJob },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { nodeId, ...opts } = request.body;
      const job = await run(() => drive.startExtraction(t, a, nodeId, present(opts)));
      return reply.code(202).send(job);
    },
  );

  api.post(
    '/drive/compressions',
    {
      preHandler: archiveJobs,
      schema: {
        tags,
        operationId: 'startDriveCompression',
        summary: 'Compresser des éléments en une archive ZIP, chiffrée ou non, en arrière-plan',
        body: z
          .object({
            nodeIds: z.array(z.uuid()).min(1).max(ARCHIVE_MAX_ENTRIES),
            password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH).optional(),
            timeZone: z.string().max(64).optional(),
            trashOriginals: z.boolean().optional(),
          })
          .strict(),
        response: { 202: archiveJob },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const job = await run(() => drive.startCompression(t, a, present(request.body)));
      return reply.code(202).send(job);
    },
  );

  api.post(
    '/drive/copies',
    {
      preHandler: archiveJobs,
      schema: {
        tags,
        operationId: 'startDriveCopy',
        summary: 'Copier un élément à la racine de l’utilisateur, en arrière-plan',
        body: z.object({ nodeId: z.uuid() }).strict(),
        response: { 202: archiveJob },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      return reply.code(202).send(await run(() => drive.startCopy(t, a, request.body.nodeId)));
    },
  );

  api.post(
    '/drive/protections',
    {
      preHandler: archiveJobs,
      schema: {
        tags,
        operationId: 'startDriveProtection',
        summary:
          'Créer une copie d’un PDF ou d’un document Office qui demande un mot de passe à l’ouverture, en arrière-plan',
        body: z
          .object({
            nodeId: z.uuid(),
            /** Nom de la copie, de même extension. */
            name: z.string(),
            /** 127 octets au plus : un PDF ignorerait la suite. */
            password: z.string().min(MIN_PASSWORD_LENGTH).refine(fitsDocument).refine(typable),
            trashOriginal: z.boolean().optional(),
          })
          .strict(),
        response: { 202: archiveJob },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { nodeId, ...input } = request.body;
      const job = await run(() => drive.startProtection(t, a, nodeId, present(input)));
      return reply.code(202).send(job);
    },
  );

  api.post(
    '/drive/unprotections',
    {
      preHandler: archiveJobs,
      schema: {
        tags,
        operationId: 'startDriveUnprotection',
        summary:
          'Créer une copie sans mot de passe d’un PDF ou d’un document Office protégé, en arrière-plan',
        body: z
          .object({
            nodeId: z.uuid(),
            name: z.string(),
            password: z.string().min(1).max(MAX_PASSWORD_LENGTH).refine(typable),
          })
          .strict(),
        response: { 202: archiveJob },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      const { nodeId, ...input } = request.body;
      const job = await run(() => drive.startUnprotection(t, a, nodeId, input));
      return reply.code(202).send(job);
    },
  );

  api.get(
    '/drive/archive-jobs',
    {
      preHandler: perUser('drive-job-lists', limits.jobListsPerMinute),
      schema: {
        tags,
        operationId: 'listDriveArchiveJobs',
        summary:
          'Travaux de l’utilisateur (compression, extraction, copie, mot de passe), en cours ou finis depuis peu',
        response: { 200: z.object({ items: z.array(archiveJob) }) },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return { items: drive.listArchiveJobs(t, a) };
    },
  );

  api.post(
    '/drive/archive-jobs/:jobId/cancellation',
    {
      schema: {
        tags,
        operationId: 'cancelDriveArchiveJob',
        summary: 'Annuler un de ces travaux ; répond où il en est, fini ou non',
        params: z.object({ jobId: z.uuid() }),
        response: { 200: archiveJob },
      },
    },
    async (request) => {
      const { t, a } = await who(request);
      return run(() =>
        Promise.resolve().then(() => drive.cancelArchiveJob(t, a, request.params.jobId)),
      );
    },
  );

  api.delete(
    '/drive/archive-jobs/:jobId',
    {
      schema: {
        tags,
        operationId: 'dismissDriveArchiveJob',
        summary: 'Retirer de la liste un travail fini ; en cours, l’annuler',
        params: z.object({ jobId: z.uuid() }),
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { t, a } = await who(request);
      await run(async () => {
        drive.dismissArchiveJob(t, a, request.params.jobId);
        await Promise.resolve();
      });
      return reply.code(204).send(null);
    },
  );

  // Route publique (exception à D-35, docs/securite/api-core.md) : le ticket fait office de droit.
  // Le corps d'une 404 reste un problème JSON ; les autres en-têtes de sécurité s'appliquent.
  const problemHeaders = Object.fromEntries(
    Object.entries(DOWNLOAD_SECURITY_HEADERS).filter(([name]) => name !== 'content-type'),
  );
  api.get(
    '/drive/downloads/:ticket',
    {
      config: { public: true },
      // Pas de HEAD automatique : Fastify lirait l'objet S3 entier pour le jeter, et consommerait
      // un usage du ticket.
      exposeHeadRoute: false,
      schema: {
        tags,
        operationId: 'downloadDriveFile',
        summary: 'Télécharger par ticket (sans jeton), une seule plage d’octets au plus',
        security: [],
        params: z.object({ ticket: z.string().max(128) }),
      },
    },
    async (request, reply) => {
      // Place de transfert prise avant d'utiliser le ticket, rendue à la fermeture de la réponse.
      const release = acquireTransfer(`ip:${request.ip}`);
      reply.raw.once('close', release);
      try {
        return await download(request, reply);
      } catch (error) {
        release();
        throw error;
      }
    },
  );

  const notFound = () =>
    new ProblemError({
      status: 404,
      slug: 'not-found',
      title: 'Ressource introuvable',
      headers: problemHeaders,
    });

  // Publique, comme la précédente.
  api.get(
    '/drive/archives/:ticket',
    {
      config: { public: true },
      exposeHeadRoute: false,
      schema: {
        tags,
        operationId: 'downloadDriveArchive',
        summary: 'Télécharger une archive ZIP par ticket (sans jeton), en entier',
        security: [],
        params: z.object({ ticket: z.string().max(128) }),
        // Fuseau des dates dans l'archive ; inconnu du serveur, il est ignoré.
        querystring: z.object({ timeZone: z.string().max(64).optional() }),
      },
    },
    async (request, reply) => {
      // Une place par adresse avant toute lecture ; celle de l'archive, par utilisateur, la remplace dès qu'on sait
      // de qui elle est.
      let release = acquireTransfer(`ip:${request.ip}`);
      reply.raw.once('close', () => {
        release();
      });
      try {
        const res = await run(() =>
          drive.openArchive(request.params.ticket, {
            ...(request.query.timeZone === undefined ? {} : { timeZone: request.query.timeZone }),
            admit: (userKey) => {
              const archive = acquireFrom(transfers, userKey, 'archive');
              release();
              release = archive;
            },
          }),
        );
        if (res === null) throw notFound();
        // Client parti pendant la vérification : rien ne lira ni ne fermera ce flux.
        if (reply.raw.destroyed) {
          await res.body.cancel();
          throw notFound();
        }
        const body = meteredDownload(Readable.fromWeb(res.body as never), limits.minimumRate);
        // Pas de XSS : mêmes en-têtes qu'un fichier (DOWNLOAD_SECURITY_HEADERS, D-46).
        // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
        return await reply.status(200).headers(res.headers).send(body);
      } catch (error) {
        release();
        throw error;
      }
    },
  );

  async function download(
    request: FastifyRequest<{ Params: { ticket: string } }>,
    reply: FastifyReply,
  ) {
    const range = request.headers.range;
    const ifRange = request.headers['if-range'];
    if (Array.isArray(ifRange))
      throw new ProblemError({ status: 400, slug: 'bad-request', title: 'Requête invalide' });
    const res = await drive.openDownload(request.params.ticket, {
      ...(range === undefined ? {} : { range }),
      ...(ifRange === undefined ? {} : { ifRange }),
    });
    if (res === null) throw notFound();
    reply.status(res.status).headers(res.headers);
    // Débit minimal aussi au retrait : un lecteur lent ne garde pas sa place indéfiniment (D-51).
    const body =
      res.body === null
        ? ''
        : meteredDownload(Readable.fromWeb(res.body as never), limits.minimumRate);
    // Pas de XSS : contenu en application/octet-stream, nosniff, attachment et CSP sandbox
    // (DOWNLOAD_SECURITY_HEADERS, D-46), jamais interprété par le navigateur.
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
    return reply.send(body);
  }
}
