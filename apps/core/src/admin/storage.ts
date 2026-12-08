// admin verify-storage (D-52) : chaque ligne drive.blobs a son objet S3, de même taille et de même
// SHA-256. Lu en newgate_backup (lecture seule, tous tenants). Les écarts ne citent que des identifiants.
import { createHash } from 'node:crypto';
import { blobKey, type BlobStorage } from '@newgate/module-drive';
import type pg from 'pg';

export interface StorageIssue {
  tenantId: string;
  blobId: string;
  problem: 'missing' | 'size' | 'sha256';
}

const PAGE = 500;

function isMissing(error: unknown): boolean {
  const e = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404;
}

async function check(
  storage: Pick<BlobStorage, 'get'>,
  row: { tenant_id: string; blob_id: string; size_bytes: string; sha256: Buffer },
): Promise<StorageIssue['problem'] | null> {
  let object: Awaited<ReturnType<BlobStorage['get']>>;
  try {
    object = await storage.get(blobKey(row.tenant_id, row.blob_id));
  } catch (error) {
    if (isMissing(error)) return 'missing';
    throw error;
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of object.body) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  if (bytes !== Number(row.size_bytes)) return 'size';
  return hash.digest().equals(row.sha256) ? null : 'sha256';
}

export async function verifyStorage(
  deps: { backup: pg.Pool; storage: Pick<BlobStorage, 'get'> },
  opts: { tenantId?: string },
): Promise<{ checked: number; issues: StorageIssue[] }> {
  const issues: StorageIssue[] = [];
  let checked = 0;
  let after: [string, string] = [
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000000',
  ];
  for (;;) {
    const { rows } = await deps.backup.query<{
      tenant_id: string;
      blob_id: string;
      size_bytes: string;
      sha256: Buffer;
    }>(
      `select tenant_id, blob_id, size_bytes, sha256 from drive.blobs
        where (tenant_id, blob_id) > ($1, $2) and ($3::uuid is null or tenant_id = $3)
        order by tenant_id, blob_id limit ${String(PAGE)}`,
      [...after, opts.tenantId ?? null],
    );
    for (const row of rows) {
      checked += 1;
      const problem = await check(deps.storage, row);
      if (problem !== null) issues.push({ tenantId: row.tenant_id, blobId: row.blob_id, problem });
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < PAGE) break;
    after = [last.tenant_id, last.blob_id];
  }
  return { checked, issues };
}
