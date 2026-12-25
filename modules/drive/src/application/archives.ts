// Télécharger plusieurs éléments en une archive ZIP, écrite en flux. Deux temps, comme pour un fichier (D-46) : un
// ticket, puis le retrait sans jeton. Le droit et le statut d'analyse de chaque fichier sont relus juste avant de
// l'écrire (D-90) : une archive peut durer des heures.
import { parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import { contentDisposition } from '@newgate/platform/http';
import { z } from 'zod';
import { type ArchiveEntry, archiveEntries, archiveName, freeName } from '../domain/archive.ts';
import { ArchiveTooLargeError, NotFoundError } from '../domain/errors.ts';
import { type ScanRefusal, scanAccess } from '../domain/scan.ts';
import * as archives from '../infra/archives.ts';
import { boundView } from '../infra/browse.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, BlobNotFoundError } from '../infra/s3/blob-storage.ts';
import * as scans from '../infra/scans.ts';
import { countIssued } from '../infra/stats.ts';
import * as tickets from '../infra/tickets.ts';
import { type ZipInput, zipStream } from '../infra/zip.ts';
import {
  type createDriveAccess,
  type DriveActor,
  type DriveDeps,
  DOWNLOAD_SECURITY_HEADERS,
  newTicket,
  parseActor,
  tenantOfSecret,
  TICKET_TTL_SECONDS,
  ticketHash,
  uuid,
} from './access.ts';
import { isDepositor, scanRefusal } from './scan-access.ts';

/** Éléments au plus dans une archive, dossiers compris. */
export const ARCHIVE_MAX_ENTRIES = 10_000;
/** Octets au plus dans une archive : 20 Gio. */
export const ARCHIVE_MAX_BYTES = 20 * 2 ** 30;
/** Requêtes au plus par ticket : chacune relit tout ; assez pour qu'un navigateur réessaie. */
export const ARCHIVE_MAX_TICKET_USES = 3;
/** Dossiers d'origine différents au plus (choix fait dans une recherche) : un contrôle de droit pour chacun. */
const MAX_PARENTS = 200;
/** Fichiers refusés nommés dans la réponse ; tous le sont dans l'archive. */
const MAX_NAMED = 100;

export interface ArchiveSkipped {
  nodeId: string;
  name: string;
  reason: ScanRefusal;
}

export interface ArchiveLink {
  /** Nul : aucun des fichiers choisis ne peut être téléchargé. */
  url: string | null;
  expiresAt: string | null;
  /** Fichiers laissés de côté, 100 au plus. */
  skipped: ArchiveSkipped[];
  skippedCount: number;
}

export interface ArchiveApi {
  /**
   * Ticket d'archive de ces éléments et de tout ce qu'ils contiennent, valable 5 minutes. 404 si l'un d'eux n'est pas
   * lisible par l'acteur ; `ArchiveTooLargeError` au-delà des limites.
   */
  issueArchive(
    tenantId: TenantId,
    actor: DriveActor,
    nodeIds: readonly string[],
  ): Promise<ArchiveLink>;
  /**
   * Retrait d'un ticket d'archive, sans jeton. null s'il ne donne pas (ou plus) accès (404 identique). `admit` prend la
   * place de transfert ; s'il lève, la requête n'est pas décomptée du ticket. Le corps échoue (jamais de fin normale)
   * si le stockage casse ou si le compte est désactivé en route. `timeZone` : fuseau des dates écrites dans l'archive.
   */
  openArchive(
    ticket: string,
    opts?: { admit?: (userKey: string) => void; timeZone?: string },
  ): Promise<{ headers: Record<string, string>; body: ReadableStream<Uint8Array> } | null>;
}

/** Pourquoi un fichier choisi n'entre pas dans l'archive. */
export type Missing = ScanRefusal | 'gone' | 'unreadable' | 'too-large';

const NOTE_NAME = 'Fichiers absents - Missing files.txt';
const WHY: Record<Missing, string> = {
  'scan-pending': 'analyse antivirus en cours / antivirus scan in progress',
  'file-infected': 'fichier infecté / infected file',
  'file-unscannable': "impossible à analyser par l'antivirus / the antivirus could not scan it",
  gone: 'supprimé ou déplacé entre-temps / deleted or moved in the meantime',
  unreadable: 'contenu introuvable / content not found',
  'too-large': 'archive trop grosse / archive too large',
};

function note(missing: readonly { path: string; reason: Missing }[]): Buffer {
  const lines = missing.map(({ path, reason }) => `${path} : ${WHY[reason]}`);
  const intro = [
    "Ces fichiers n'ont pas été ajoutés à l'archive.",
    'These files were not added to the archive.',
    '',
  ];
  return Buffer.from([...intro, ...lines, ''].join('\r\n'));
}

const idsSchema = z.array(z.string()).min(1).max(ARCHIVE_MAX_ENTRIES);

/** Ce qui entre dans une archive, téléchargée (D-104) ou gardée dans Fichiers (D-113). */
export function createArchiveReader(
  { db, identity }: Pick<DriveDeps, 'db' | 'identity'>,
  { authorize }: Pick<ReturnType<typeof createDriveAccess>, 'authorize'>,
) {
  /** Ces éléments, vivants, par dossier d'origine. */
  function byParent(nodes: readonly (NodeRow | undefined)[]): Map<string, NodeRow[]> {
    const inside = new Map<string, NodeRow[]>();
    for (const node of nodes) {
      if (node === undefined || node.parentId === null || node.trashedAt !== null) {
        throw new NotFoundError();
      }
      const siblings = inside.get(node.parentId);
      if (siblings === undefined) inside.set(node.parentId, [node]);
      else siblings.push(node);
    }
    if (inside.size > MAX_PARENTS) throw new ArchiveTooLargeError();
    return inside;
  }

  /**
   * La chaîne de chacun de ces dossiers ; nulle si l'acteur ne le voit pas : ce qu'il a choisi lui est alors partagé
   * lui-même, et le droit se lit sur chaque élément. `NotFoundError` si l'un d'eux ne lui est pas ouvert.
   */
  async function readableParents(
    tx: TenantDb,
    id: TenantId,
    actor: DriveActor,
    inside: ReadonlyMap<string, readonly NodeRow[]>,
  ): Promise<Map<string, NodeRow[] | null>> {
    const chains = new Map<string, NodeRow[] | null>();
    let asked = 0;
    for (const [parentId, nodes] of inside) {
      const chain = await authorize(tx, id, actor, parentId, 'viewer').catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      });
      if (chain === null) {
        asked += nodes.length;
        if (asked > MAX_PARENTS) throw new ArchiveTooLargeError();
        for (const { nodeId } of nodes) await authorize(tx, id, actor, nodeId, 'viewer');
      }
      chains.set(parentId, chain);
    }
    return chains;
  }

  /** Ce que contiendra l'archive, si l'acteur peut lire chacun des éléments choisis. */
  async function plan(tx: TenantDb, id: TenantId, actor: DriveActor, nodeIds: readonly string[]) {
    const wanted = [...new Set(nodeIds)];
    if (!wanted.every((n) => uuid.safeParse(n).success)) throw new NotFoundError();
    await boundView(tx);
    const found = new Map((await archives.nodesByIds(tx, wanted)).map((n) => [n.nodeId, n]));
    // Droit et corbeille se lisent sur le dossier d'origine : ils valent pour tout ce qu'il contient, et une
    // sélection en vient presque toujours d'un seul.
    const inside = byParent(wanted.map((nodeId) => found.get(nodeId)));
    const nested = new Set<string>();
    let from: string | null = null;
    let hiddenParent = false;
    for (const [parentId, chain] of await readableParents(tx, id, actor, inside)) {
      const nodes = inside.get(parentId) ?? [];
      if (chain === null) {
        hiddenParent = true;
        continue;
      }
      if (chain.some((n) => found.has(n.nodeId))) for (const n of nodes) nested.add(n.nodeId);
      if (inside.size === 1 && chain[0]?.kind === 'folder') from = chain[0].name;
    }
    // Un élément choisi avec le dossier qui le contient n'est écrit qu'une fois.
    const selected = wanted.filter((n) => !nested.has(n));
    const nodes = await archives.subtrees(tx, selected, ARCHIVE_MAX_ENTRIES + 1);
    const bytes = nodes.reduce((sum, n) => sum + n.sizeBytes, 0);
    if (nodes.length > ARCHIVE_MAX_ENTRIES || bytes > ARCHIVE_MAX_BYTES) {
      throw new ArchiveTooLargeError();
    }
    const entries = archiveEntries(
      selected,
      nodes.map((n) => ({
        ...n,
        kind: n.kind === 'file' ? ('file' as const) : ('folder' as const),
      })),
    );
    const names = selected.map((n) => found.get(n)?.name ?? '');
    // Le dossier d'où tout vient, s'il n'y en a qu'un et que l'acteur le voit.
    const parentId = inside.size === 1 && !hiddenParent ? ([...inside.keys()][0] ?? null) : null;
    return { selected, entries, name: archiveName(names, from), parentId };
  }

  /** `NotFoundError` si l'acteur ne peut plus lire l'un de ces éléments. Les siens ne se retirent pas. */
  async function stillReadable(
    tx: TenantDb,
    id: TenantId,
    actor: DriveActor,
    nodeIds: readonly string[],
  ): Promise<void> {
    const nodes = await archives.nodesByIds(tx, nodeIds);
    await readableParents(tx, id, actor, byParent(nodes.filter((n) => n.ownerId !== actor.userId)));
  }

  /** Le contenu courant de ce fichier s'il peut être servi maintenant, sinon pourquoi. */
  async function current(
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    use: 'archive' | 'compress' = 'archive',
  ): Promise<{ blobId: string; sizeBytes: number } | Missing> {
    try {
      return await db.withTenant(id, async (tx) => {
        if (!(await identity.isActive(id, actor.userId))) throw new Error('compte désactivé');
        const node = (await authorize(tx, id, actor, nodeId, 'viewer'))[0];
        const blobId = await tickets.currentBlob(tx, nodeId);
        if (node === undefined || blobId === null) return 'gone';
        const refused = await scanRefusal(
          tx,
          { blobId, fileOwnerId: node.ownerId },
          actor.userId,
          use,
        );
        if (refused !== null) return refused.refusal;
        return (await tickets.fileContent(tx, nodeId, blobId)) ?? 'gone';
      });
    } catch (error) {
      if (error instanceof NotFoundError) return 'gone';
      throw error;
    }
  }

  return { plan, stillReadable, current };
}

export function createArchives(
  deps: DriveDeps,
  access: Pick<ReturnType<typeof createDriveAccess>, 'authorize'>,
): ArchiveApi {
  const { db, identity, storage } = deps;
  const { plan, current } = createArchiveReader(deps, access);
  type Entry = Awaited<ReturnType<typeof plan>>['entries'][number];

  async function* contents(
    id: TenantId,
    actor: DriveActor,
    entries: readonly ArchiveEntry<Entry>[],
    left: AbortSignal,
  ): AsyncGenerator<ZipInput> {
    const missing: { path: string; reason: Missing }[] = [];
    let bytes = 0;
    for (const { nodeId, kind, path, updatedAt } of entries) {
      if (kind === 'folder') {
        yield { path, modifiedAt: updatedAt };
        continue;
      }
      // Une suite de fichiers refusés ne produit rien : sans ce contrôle, elle continuerait sans lecteur.
      if (left.aborted) return;
      const content = await current(id, actor, nodeId);
      if (typeof content === 'string') {
        missing.push({ path, reason: content });
        continue;
      }
      if (bytes + content.sizeBytes > ARCHIVE_MAX_BYTES) {
        missing.push({ path, reason: 'too-large' });
        continue;
      }
      let body;
      try {
        ({ body } = await storage.get(blobKey(id, content.blobId)));
      } catch (error) {
        if (!(error instanceof BlobNotFoundError)) throw error;
        missing.push({ path, reason: 'unreadable' });
        continue;
      }
      bytes += content.sizeBytes;
      yield { path, modifiedAt: updatedAt, body, size: content.sizeBytes };
    }
    if (missing.length === 0) return;
    // Une archive se garde et se transmet : ce qui manque est dit dedans.
    const text = note(missing);
    yield {
      path: freeName(
        NOTE_NAME,
        entries.map((e) => e.path),
      ),
      modifiedAt: new Date(),
      body: new Blob([new Uint8Array(text)]).stream(),
      size: text.length,
    };
  }

  return {
    async issueArchive(tenantId, actor, nodeIds) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const ids = idsSchema.parse(nodeIds);
      return db.withTenant(id, async (tx) => {
        const { selected, entries } = await plan(tx, id, a, ids);
        const files = entries.filter((e) => e.kind === 'file');
        const states = await scans.scansOfNodes(
          tx,
          files.map((e) => e.nodeId),
        );
        const skipped = files.flatMap(({ nodeId, name, ownerId }): ArchiveSkipped[] => {
          const state = states.get(nodeId);
          if (state === undefined) return [];
          const mine = isDepositor(state.depositorId, ownerId, a.userId);
          const verdict = scanAccess(state.facts.scan, 'archive', mine);
          return verdict.ok ? [] : [{ nodeId, name, reason: verdict.refusal }];
        });
        const told = { skipped: skipped.slice(0, MAX_NAMED), skippedCount: skipped.length };
        if (files.length > 0 && skipped.length === files.length) {
          return { url: null, expiresAt: null, ...told };
        }
        const ticket = newTicket(id);
        const expiresAt = await archives.insertArchiveTicket(tx, id, {
          hash: ticketHash(ticket),
          userId: a.userId,
          nodeIds: selected,
          ttlSeconds: TICKET_TTL_SECONDS,
        });
        await countIssued(tx, id, 'downloads');
        return {
          url: `/api/v1/drive/archives/${ticket}`,
          expiresAt: expiresAt.toISOString(),
          ...told,
        };
      });
    },

    async openArchive(ticket, opts = {}) {
      const id = tenantOfSecret(ticket);
      if (id === null) return null;
      let found;
      try {
        const use = await db.withTenant(id, async (tx) => {
          const use = await archives.useArchiveTicket(
            tx,
            ticketHash(ticket),
            ARCHIVE_MAX_TICKET_USES,
          );
          if (use === null || !(await identity.isActive(id, use.userId))) return null;
          // Avant tout parcours, pour qu'un refus ne coûte rien ; dans la transaction, pour qu'il annule le décompte.
          opts.admit?.(`${id}:${use.userId}`);
          return use;
        });
        if (use === null) return null;
        const actor = { userId: use.userId };
        // Transaction à part : la première tient la ligne du ticket, que d'autres requêtes peuvent attendre.
        found = {
          actor,
          ...(await db.withTenant(id, (tx) => plan(tx, id, actor, use.nodeIds))),
        };
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
      return {
        headers: {
          ...DOWNLOAD_SECURITY_HEADERS,
          'accept-ranges': 'none',
          'content-disposition': contentDisposition(found.name),
        },
        body: zipStream((left) => contents(id, found.actor, found.entries, left), opts.timeZone),
      };
    },
  };
}
