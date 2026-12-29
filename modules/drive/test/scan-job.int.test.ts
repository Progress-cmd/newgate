// Gestionnaire d'analyse (D-89) : vrai clamd (signatures de test), vrai S3, vraie base, connecté en `ngw_drive`.
import { randomBytes, randomUUID } from 'node:crypto';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { PDFDocument } from '@cantoo/pdf-lib';
import {
  createModuleDatabase,
  type ModuleDatabase,
  newId,
  type OutboxEvent,
  scanRole,
  type TenantId,
} from '@newgate/platform';
import { scanPassword } from '@newgate/platform/testing';
import { type ClamdTestServer, eicar, MARKER_BYTES, startClamdTestServer } from '@newgate/testing';
import { sql } from 'drizzle-orm';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClamdScanner, type ClamdResult, type Scanner } from '../src/infra/clamav/clamd.ts';
import { BLOB_RESCAN, BLOB_STORED, blobKey, type BlobStorage } from '../src/index.ts';
import { createDriveScanHandlers } from '../src/jobs/scan-blob.ts';
import { craftGzip, craftTar, mistaken } from './crafted-tar.ts';
import { blindSpots, buried, craftZip } from './crafted-zip.ts';
import { BUCKET, type DriveFixture, startDriveFixture, uploadFile } from './support.ts';

let f: DriveFixture;
let clamd: ClamdTestServer;
let scanDb: ModuleDatabase;

beforeAll(async () => {
  [f, clamd] = await Promise.all([startDriveFixture(), startClamdTestServer()]);
  scanDb = createModuleDatabase({
    module: 'drive',
    connectionString: f.mdb.env.db.urlFor(scanRole('drive'), scanPassword('drive')),
  });
}, 300_000);

afterAll(async () => {
  await scanDb.close();
  await Promise.all([f.close(), clamd.stop()]);
});

const q = async <T extends object>(query: string, params: unknown[] = []): Promise<T[]> =>
  (await f.mdb.env.superuser.query(query, params)).rows as T[];

interface BlobState {
  blob_id: string;
  scan_status: string;
  scan_reason: string | null;
  scan_signature: string | null;
  scan_engine: string | null;
  media_type: string | null;
  media_pixels: string | null;
  locked: boolean | null;
  macros: boolean | null;
  read_through: boolean;
  released_at: Date | null;
  released_by: string | null;
  scan_seq: string;
  scanned_seq: string | null;
  scanned_at: Date | null;
}

const stateOf = async (t: string, blobId: string): Promise<BlobState> => {
  const [row] = await q<BlobState>(
    `select blob_id::text, scan_status, scan_reason, scan_signature, scan_engine, media_type,
            media_pixels::text, locked, macros, read_through, released_at, released_by::text, scan_seq::text, scanned_seq::text, scanned_at
       from drive.blobs where tenant_id = $1 and blob_id = $2`,
    [t, blobId],
  );
  if (row === undefined) throw new Error('contenu introuvable');
  return row;
};

const liveScanner = (): Scanner => createClamdScanner({ url: clamd.url });
const deadScanner = (): Scanner =>
  createClamdScanner({ url: 'tcp://127.0.0.1:1', connectTimeoutMs: 500 });

interface Spy extends Scanner {
  calls: number;
  results: ClamdResult[];
}
const spy = (inner: Scanner): Spy => {
  const s: Spy = {
    calls: 0,
    results: [],
    async scan(body, size, signal) {
      s.calls += 1;
      const result = await inner.scan(body, size, signal);
      s.results.push(result);
      return result;
    },
    version: () => inner.version(),
  };
  return s;
};

const logs: string[] = [];
const errors: string[] = [];
const logger = {
  info: (...a: unknown[]) => logs.push(JSON.stringify(a)),
  warn: (...a: unknown[]) => logs.push(JSON.stringify(a)),
  error: (...a: unknown[]) => {
    errors.push(JSON.stringify(a));
    logs.push(JSON.stringify(a));
  },
  debug: (...a: unknown[]) => logs.push(JSON.stringify(a)),
};

function handlerOf(opts: { scanner?: Scanner; storage?: BlobStorage; maxBytes?: number } = {}) {
  const { handlers, lane } = createDriveScanHandlers({
    db: scanDb,
    storage: opts.storage ?? f.storage,
    scanner: opts.scanner ?? liveScanner(),
    maxBytes: opts.maxBytes ?? 1024 ** 3,
    logger,
  });
  const run = async (t: string, blobId: string, seq: number, type = BLOB_STORED) => {
    const event: OutboxEvent = {
      id: newId(),
      tenantId: t,
      type,
      payload: { blobId, seq },
      createdAt: new Date().toISOString(),
      attempts: 1,
    };
    for (const handler of handlers[type] ?? []) await handler(event);
  };
  return { run, lane, handlers };
}

/** Dépose un contenu et rend son identifiant, avec le tenant et l'acteur. */
async function deposit(bytes: Uint8Array, name = 'fichier.bin') {
  const tenant = await f.tenant();
  const node = await uploadFile(f.drive, tenant.t, tenant.actor, tenant.root, name, bytes);
  const [row] = await q<{ blob_id: string }>(
    `select blob_id::text from drive.nodes where tenant_id = $1 and node_id = $2`,
    [tenant.t, node.nodeId],
  );
  if (row === undefined) throw new Error('nœud introuvable');
  return { ...tenant, blobId: row.blob_id };
}

function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(
    Array.from({ length: height }, () => Buffer.concat([Buffer.of(0), randomBytes(width * 3)])),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ZIP minimal à une entrée marquée chiffrée (drapeau 1) : `Heuristics.Encrypted.Zip`. */
function encryptedZip(): Buffer {
  const name = Buffer.from('secret.bin');
  const data = randomBytes(24);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(1, 6);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(1, 8);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const localPart = Buffer.concat([local, name, data]);
  const centralPart = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

const stub = (result: ClamdResult): Scanner => ({
  scan: async (body) => {
    await body.cancel();
    return result;
  },
  version: () => Promise.resolve('ClamAV 0.0.0/1/Mon Jan 1 00:00:00 2026'),
});

describe('la voie d’analyse', () => {
  it('prend les deux événements, dépôts avant rattrapage, un à la fois, bail de 900 s', () => {
    const { lane, handlers } = handlerOf();
    expect(lane).toMatchObject({
      name: 'scan',
      batchSize: 1,
      leaseSeconds: 900,
      filter: { types: [BLOB_STORED, BLOB_RESCAN], priorityTypes: [BLOB_STORED] },
    });
    expect(Object.keys(handlers).sort()).toEqual([BLOB_RESCAN, BLOB_STORED].sort());
  });
});

describe('verdicts avec le vrai clamd', () => {
  it('EICAR : infected, avec la signature, sans type de média', async () => {
    const d = await deposit(eicar());
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      scan_signature: 'NewGate.Test.EICAR.UNOFFICIAL',
      scan_reason: null,
      scanned_seq: '1',
      media_type: null,
      media_pixels: null,
    });
    const state = await stateOf(d.t, d.blobId);
    expect(state.scanned_at).toBeInstanceOf(Date);
    expect(state.scan_engine).toMatch(/^ClamAV /);
  });

  it('marqueur de test dans un fichier : infected', async () => {
    const d = await deposit(Buffer.concat([Buffer.from('avant '), MARKER_BYTES()]));
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      scan_signature: expect.stringContaining('NewGate.Test.Marker') as unknown,
    });
  });

  it('PNG sain : clean, avec le type et les dimensions', async () => {
    const d = await deposit(png(30, 20));
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'clean',
      scan_signature: null,
      media_type: 'image/png',
      media_pixels: '600',
      scanned_seq: '1',
    });
  });

  it('PDF sain : clean, type PDF, sans dimensions', async () => {
    const d = await deposit(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'clean',
      media_type: 'application/pdf',
      media_pixels: null,
    });
  });

  it('reconnaît un PDF ou un document Office protégé par mot de passe', async () => {
    const template = await readFile(new URL('../src/office/templates/blank.docx', import.meta.url));
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const open = await pdf.save();
    pdf.encrypt({ userPassword: 'secret', ownerPassword: 'secret' });
    const cases: [Uint8Array, boolean][] = [
      [template, false],
      [officeCrypto.encrypt(template, { password: 'secret' }), true],
      [open, false],
      [await pdf.save(), true],
    ];
    for (const [bytes, locked] of cases) {
      const d = await deposit(bytes);
      expect((await stateOf(d.t, d.blobId)).locked).toBeNull();
      await handlerOf().run(d.t, d.blobId, 1);
      expect(await stateOf(d.t, d.blobId)).toMatchObject({ scan_status: 'clean', locked });
    }
  });

  it('reconnaît les macros d’un document, ancien format, format récent ou rangé dans une archive', async () => {
    // Un vrai conteneur OLE, auquel on ajoute le nom que porte tout projet VBA.
    const template = await readFile(new URL('../src/office/templates/blank.docx', import.meta.url));
    const container = officeCrypto.encrypt(template, { password: 'secret' });
    const vba = Buffer.concat([container, Buffer.from('_VBA_PROJECT', 'utf16le')]);
    const document = craftZip([{ name: 'word/vbaProject.bin', content: vba }]);
    const cases: [Uint8Array, boolean][] = [
      [template, false],
      [vba, true],
      [document, true],
      [craftZip([{ name: 'a.docm', content: document, method: 0 }]), true],
    ];
    for (const [bytes, macros] of cases) {
      const d = await deposit(bytes);
      expect((await stateOf(d.t, d.blobId)).macros).toBeNull();
      await handlerOf().run(d.t, d.blobId, 1);
      expect(await stateOf(d.t, d.blobId)).toMatchObject({ scan_status: 'clean', macros });
    }
  });

  it('garde le signalement des macros d’un document qu’il n’a pas pu lire en entier : on peut le libérer', async () => {
    const vba = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(600),
      Buffer.from('_VBA_PROJECT', 'utf16le'),
    ]);
    const entries = [{ name: 'word/vbaProject.bin', content: vba }];
    // `clamd` dit sain ; la seconde lecture trouve les macros, puis des octets de trop.
    const d = await deposit(craftZip(entries, { trailing: Buffer.from('de trop') }));
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'unscannable',
      macros: true,
    });
  });

  it('ne dit rien des macros d’un contenu refusé', async () => {
    const d = await deposit(eicar());
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({ scan_status: 'infected', macros: null });
  });

  it('texte et SVG sains : clean, et seulement du texte (D-127)', async () => {
    for (const bytes of [
      Buffer.from('bonjour'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    ]) {
      const d = await deposit(bytes);
      await handlerOf().run(d.t, d.blobId, 1);
      expect(await stateOf(d.t, d.blobId)).toMatchObject({
        scan_status: 'clean',
        media_type: 'text/plain',
        media_pixels: null,
      });
    }
  });

  it('ZIP chiffré : unscannable, raison encrypted, avec le nom de la détection', async () => {
    const d = await deposit(encryptedZip());
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'unscannable',
      scan_reason: 'encrypted',
      scan_signature: 'Heuristics.Encrypted.Zip',
      media_type: null,
    });
  });

  it('ce que clamd saute sans le dire n’est jamais sain (D-122)', async () => {
    // Les membres plus gros que MaxFileSize (1 Gio) sont éprouvés sans clamd, dans zip-check.test.ts.
    // Assez de texte autour pour que la compression cache le témoin.
    const witness = Buffer.concat([Buffer.alloc(300, 'newgate '), MARKER_BYTES()]);
    const spots = Object.entries(blindSpots(witness, 1024)).filter(
      ([name]) => !name.includes('trop gros'),
    );
    expect(spots.length).toBeGreaterThan(8);
    const scanner = spy(liveScanner());
    for (const [name, bytes] of spots) {
      const d = await deposit(bytes, 'archive.docx');
      await handlerOf({ scanner }).run(d.t, d.blobId, 1);
      expect(scanner.results.at(-1), name).toEqual({ kind: 'ok' });
      expect(await stateOf(d.t, d.blobId), name).toMatchObject({
        scan_status: 'unscannable',
        scan_reason: 'limits',
        scan_signature: null,
        read_through: false,
      });
    }
  });

  it('ce que clamd ne lit pas de lui-même lui est donné, où que ce soit (D-131)', async () => {
    const witness = Buffer.concat([Buffer.alloc(300, 'newgate '), MARKER_BYTES()]);
    for (const [name, bytes] of Object.entries(buried(witness))) {
      const scanner = spy(liveScanner());
      const d = await deposit(bytes, 'photo.jpg');
      await handlerOf({ scanner }).run(d.t, d.blobId, 1);
      expect(scanner.results[0], name).toEqual({ kind: 'ok' });
      expect(await stateOf(d.t, d.blobId), name).toMatchObject({
        scan_status: 'infected',
        scan_signature: 'NewGate.Test.Marker.UNOFFICIAL',
        read_through: false,
      });
    }
  });

  it('ce que clamd prend pour un tar ou un disque n’est jamais sain (D-132)', async () => {
    const witness = Buffer.concat([Buffer.alloc(300, 'newgate '), MARKER_BYTES()]);
    for (const [name, bytes] of Object.entries(mistaken(witness, deflateRawSync(witness)))) {
      const scanner = spy(liveScanner());
      const d = await deposit(bytes, 'archive');
      await handlerOf({ scanner }).run(d.t, d.blobId, 1);
      expect(scanner.results, name).toEqual([{ kind: 'ok' }]);
      expect(await stateOf(d.t, d.blobId), name).toMatchObject({
        scan_status: 'unscannable',
        scan_reason: 'limits',
        read_through: false,
      });
    }
  });

  it('l’en-tête étendu d’un tar, que clamd saute, lui est donné (D-132)', async () => {
    const scanner = spy(liveScanner());
    const file = { content: Buffer.from('bonjour') };
    // Compressé : dans les octets bruts, clamd le verrait.
    const hidden = craftGzip('a', deflateRawSync(MARKER_BYTES()));
    const d = await deposit(craftTar([{ type: 'x', content: hidden }, file]), 'a.tar');
    await handlerOf({ scanner }).run(d.t, d.blobId, 1);
    expect(scanner.results[0]).toEqual({ kind: 'ok' });
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      scan_signature: 'NewGate.Test.Marker.UNOFFICIAL',
    });
  });

  it('une image disque ou un tar dont les archives sont lisibles est sain', async () => {
    const zip = craftZip([{ content: Buffer.from('bonjour') }]);
    for (const bytes of [
      Buffer.concat([Buffer.alloc(1024), zip, Buffer.alloc(1024), zip]),
      craftTar([{ content: zip }, { name: 'b', content: zip }]),
    ]) {
      const d = await deposit(bytes);
      await handlerOf().run(d.t, d.blobId, 1);
      expect(await stateOf(d.t, d.blobId)).toMatchObject({
        scan_status: 'clean',
        read_through: true,
      });
    }
  });

  it('un ZIP ou un autre contenu relu jusqu’au bout est sain, et le dit', async () => {
    const zip = craftZip([{ content: Buffer.from('bonjour') }]);
    for (const bytes of [zip, randomBytes(200_000), Buffer.from('texte')]) {
      const d = await deposit(bytes);
      await handlerOf().run(d.t, d.blobId, 1);
      expect(await stateOf(d.t, d.blobId)).toMatchObject({
        scan_status: 'clean',
        read_through: true,
      });
    }
  });

  it('relit une archive accrochée à la fin d’un autre contenu, par parties', async () => {
    const zip = craftZip([{ content: Buffer.from('bonjour') }]);
    const d = await deposit(Buffer.concat([Buffer.from('MZ'), randomBytes(300_000), zip]));
    await handlerOf().run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'clean',
      read_through: true,
    });
  });

  describe('ancien document Office à archives morcelées (D-126)', () => {
    const start = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(3000, 7),
    ]);
    /** Une archive dont la première entrée est coupée par un secteur étranger, à `cut`. */
    const torn = (content: Buffer, cut: number) => {
      const zip = craftZip([
        { name: 'a.xml', content },
        { name: 'b.xml', content: Buffer.from('bonjour') },
      ]);
      const foreign = Buffer.alloc(512, 0xff);
      return Buffer.concat([start, zip.subarray(0, cut), foreign, zip.subarray(cut), start]);
    };
    const text = Buffer.from(randomBytes(3000).toString('hex'));
    const scanned = async (bytes: Buffer, scanner: Scanner = liveScanner()) => {
      const d = await deposit(bytes, 'vieux.ppt');
      await handlerOf({ scanner }).run(d.t, d.blobId, 1);
      return stateOf(d.t, d.blobId);
    };

    it('est sain, une fois ses morceaux analysés à part', async () => {
      const scanner = spy(liveScanner());
      expect(await scanned(torn(text, 1500), scanner)).toMatchObject({
        scan_status: 'clean',
        read_through: true,
      });
      // Le document, puis l'entrée coupée telle que divers logiciels la liraient : une fois ou plus, selon le contenu.
      expect(scanner.results.length).toBeGreaterThan(1);
      expect(new Set(scanner.results.map(({ kind }) => kind))).toEqual(new Set(['ok']));
    });

    it('est infecté si un logiciel s’arrête exactement à la fin d’un fichier connu', async () => {
      const scanner = spy(liveScanner());
      // La signature porte sur le fichier entier : suivi d'autre chose, il n'est plus reconnu.
      const content = Buffer.concat([eicar(), text]);
      const lying = craftZip([{ content, local: { size: eicar().length } }], { without: 'table' });
      expect(await scanned(Buffer.concat([start, lying, start]), scanner)).toMatchObject({
        scan_status: 'infected',
      });
      expect(scanner.results.slice(0, 2)).toEqual([{ kind: 'ok' }, { kind: 'ok' }]);
    });

    it('est infecté si un morceau l’est, même quand clamd ne voit rien dans le document', async () => {
      const scanner = spy(liveScanner());
      // Des tailles placées après les données : clamd saute l'entrée.
      const content = Buffer.concat([text, MARKER_BYTES()]);
      const bytes = Buffer.concat([start, craftZip([{ content, descriptor: 32 }]), start]);
      expect(await scanned(bytes, scanner)).toMatchObject({
        scan_status: 'infected',
        scan_signature: 'NewGate.Test.Marker.UNOFFICIAL',
        read_through: false,
      });
      expect(scanner.results[0]).toEqual({ kind: 'ok' });
    });

    it('n’a pas de verdict si l’antivirus tombe avant ses morceaux', async () => {
      const live = liveScanner();
      let calls = 0;
      const falling: Scanner = {
        scan: (...args) => {
          calls += 1;
          return calls === 1 ? live.scan(...args) : deadScanner().scan(...args);
        },
        version: () => live.version(),
      };
      const d = await deposit(torn(text, 1500), 'vieux.ppt');
      await expect(handlerOf({ scanner: falling }).run(d.t, d.blobId, 1)).rejects.toThrow();
      expect(calls).toBe(2);
      expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
    });
  });

  it('un worker qui ne connaît pas la seconde lecture peut encore écrire son verdict', async () => {
    const d = await deposit(craftZip([{ content: Buffer.from('bonjour') }]));
    await handlerOf().run(d.t, d.blobId, 1);
    expect((await stateOf(d.t, d.blobId)).read_through).toBe(true);
    await scanDb.withTenant(d.t, (tx) =>
      tx.execute(sql`update drive.blobs set scan_status = 'infected', scan_signature = 'Essai'
                      where blob_id = ${d.blobId}::uuid`),
    );
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      read_through: false,
    });
  });

  it('une panne pendant la seconde lecture n’est pas un verdict', async () => {
    const d = await deposit(craftZip([{ content: Buffer.from('bonjour') }]));
    let reads = 0;
    const storage: BlobStorage = {
      put: (...a) => f.storage.put(...a),
      delete: (...a) => f.storage.delete(...a),
      abortUploads: (...a) => f.storage.abortUploads(...a),
      async get(...a) {
        const got = await f.storage.get(...a);
        reads += 1;
        if (reads === 1) return got;
        await got.body.cancel();
        return {
          ...got,
          body: new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error('coupé'));
            },
          }),
        };
      },
    };
    await expect(handlerOf({ storage }).run(d.t, d.blobId, 1)).rejects.toThrow('second-read');
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });

  it('au-delà de maxBytes : unscannable/too_large, sans connexion à clamd', async () => {
    const d = await deposit(randomBytes(64));
    const scanner = spy(liveScanner());
    await handlerOf({ scanner, maxBytes: 63 }).run(d.t, d.blobId, 1);
    expect(scanner.calls).toBe(0);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'unscannable',
      scan_reason: 'too_large',
      scan_signature: null,
      scanned_seq: '1',
    });
  });

  it('exactement maxBytes : analysé', async () => {
    const d = await deposit(randomBytes(64));
    await handlerOf({ maxBytes: 64 }).run(d.t, d.blobId, 1);
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('clean');
  });

  it('rescan : même gestionnaire pour drive.blob.rescan', async () => {
    const d = await deposit(randomBytes(40));
    await q(`update drive.blobs set scan_seq = 2 where tenant_id = $1 and blob_id = $2`, [
      d.t,
      d.blobId,
    ]);
    await handlerOf().run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({ scan_status: 'clean', scanned_seq: '2' });
  });

  it('rejoué deux fois : même verdict, une seule analyse, une seule écriture', async () => {
    const d = await deposit(eicar());
    const scanner = spy(liveScanner());
    const h = handlerOf({ scanner });
    await h.run(d.t, d.blobId, 1);
    const first = await stateOf(d.t, d.blobId);
    await h.run(d.t, d.blobId, 1);
    await h.run(d.t, d.blobId, 1, BLOB_RESCAN);
    expect(scanner.calls).toBe(1);
    expect(await stateOf(d.t, d.blobId)).toEqual(first);
  });

  it('s’exécute connecté en ngw_drive (aucune requête hors des colonnes accordées)', async () => {
    const [who] = (
      await scanDb.withTenant(randomUUID() as TenantId, (tx) =>
        tx.execute<{ u: string }>(sql`select current_user as u`),
      )
    ).rows;
    expect(who?.u).toBe('ngw_drive');
  });
});

describe('contenu absent', () => {
  it('contenu supprimé entre-temps : acquitté, rien d’écrit', async () => {
    const d = await deposit(randomBytes(20));
    await q(`delete from drive.nodes where tenant_id = $1`, [d.t]);
    await q(`delete from drive.versions where tenant_id = $1`, [d.t]);
    await q(`delete from drive.blobs where tenant_id = $1 and blob_id = $2`, [d.t, d.blobId]);
    const scanner = spy(liveScanner());
    await expect(handlerOf({ scanner }).run(d.t, d.blobId, 1)).resolves.toBeUndefined();
    expect(scanner.calls).toBe(0);
  });

  it('ligne présente mais objet S3 absent : échec (visible dans la file des échecs), contenu pending', async () => {
    const d = await deposit(randomBytes(20));
    await f.storage.delete(blobKey(d.t, d.blobId));
    await expect(handlerOf().run(d.t, d.blobId, 1)).rejects.toThrow();
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });

  it('événement du tenant A portant un blobId du tenant B : acquitté, rien d’écrit', async () => {
    const a = await deposit(randomBytes(20));
    const b = await deposit(eicar());
    const scanner = spy(liveScanner());
    await handlerOf({ scanner }).run(a.t, b.blobId, 1);
    expect(scanner.calls).toBe(0);
    expect((await stateOf(b.t, b.blobId)).scan_status).toBe('pending');
  });

  it('charge utile invalide : échec', async () => {
    const { handlers } = handlerOf();
    const bad: OutboxEvent = {
      id: newId(),
      tenantId: randomUUID(),
      type: BLOB_STORED,
      payload: { blobId: 'pas-un-uuid' },
      createdAt: new Date().toISOString(),
      attempts: 1,
    };
    await expect(handlers[BLOB_STORED]?.[0]?.(bad)).rejects.toThrow();
  });
});

describe('intégrité des octets lus', () => {
  it('objet remplacé par d’autres octets de même taille : échec, jamais de verdict, fin INSTREAM jamais envoyée', async () => {
    const d = await deposit(randomBytes(500));
    await f.client.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: blobKey(d.t, d.blobId),
        Body: randomBytes(500),
      }),
    );
    const scanner = spy(liveScanner());
    await expect(handlerOf({ scanner }).run(d.t, d.blobId, 1)).rejects.toThrow();
    // `source` : le flux a été coupé par la vérification d'empreinte, avant la fin du flux.
    expect(scanner.results).toEqual([{ kind: 'error', code: 'source' }]);
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
    // Écart d'empreinte : signal de compromission du stockage, au niveau error, distinct d'une panne S3.
    expect(errors.some((l) => l.includes('"code":"integrity"') && l.includes(d.blobId))).toBe(true);
  });

  it('objet remplacé par EICAR de même taille que le contenu : jamais de verdict sur d’autres octets', async () => {
    const original = Buffer.alloc(eicar().length, 0x41);
    const d = await deposit(original);
    await f.client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: blobKey(d.t, d.blobId), Body: eicar() }),
    );
    await expect(handlerOf().run(d.t, d.blobId, 1)).rejects.toThrow();
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });

  it('flux coupé : échec, jamais de verdict', async () => {
    const d = await deposit(randomBytes(5000));
    const cut: BlobStorage = {
      ...f.storage,
      put: (...a) => f.storage.put(...a),
      get: async (key, range) => {
        const got = await f.storage.get(key, range);
        const reader = got.body.getReader();
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const next = await reader.read();
            if (next.done || sent > 1000) {
              controller.close();
              return;
            }
            sent += next.value.length;
            controller.enqueue(next.value.subarray(0, 1000));
          },
        });
        return { body, size: got.size };
      },
    };
    const scanner = spy(liveScanner());
    await expect(handlerOf({ scanner, storage: cut }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect(scanner.results[0]?.kind).toBe('error');
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });

  it('taille de l’objet différente de celle de blobs : échec avant toute analyse', async () => {
    const d = await deposit(randomBytes(300));
    await f.client.send(
      new PutObjectCommand({ Bucket: BUCKET, Key: blobKey(d.t, d.blobId), Body: randomBytes(301) }),
    );
    const scanner = spy(liveScanner());
    await expect(handlerOf({ scanner }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect(scanner.calls).toBe(0);
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
    expect(errors.some((l) => l.includes('"code":"integrity"') && l.includes(d.blobId))).toBe(true);
  });

  it('une panne du stockage (flux coupé par S3) n’est pas journalisée comme une atteinte à l’intégrité', async () => {
    const d = await deposit(randomBytes(300));
    const broken: BlobStorage = {
      ...f.storage,
      get: async (key, range) => {
        const got = await f.storage.get(key, range);
        void got.body.cancel();
        return {
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error('S3 coupé'));
            },
          }),
          size: got.size,
        };
      },
    };
    errors.length = 0;
    await expect(handlerOf({ storage: broken }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect(errors.filter((l) => l.includes(d.blobId))).toEqual([]);
  });
});

describe('clamd absent, muet ou en erreur', () => {
  it('clamd arrêté : échec, contenu pending ; au retour de clamd : clean', async () => {
    const d = await deposit(randomBytes(100));
    await expect(handlerOf({ scanner: deadScanner() }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'pending',
      scanned_seq: null,
      scanned_at: null,
    });
    await handlerOf().run(d.t, d.blobId, 1);
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('clean');
  });

  it.each<[string, ClamdResult]>([
    ['réponse ERROR', { kind: 'error', code: 'engine' }],
    ['délai', { kind: 'error', code: 'timeout' }],
    ['réponse illisible', { kind: 'error', code: 'protocol' }],
  ])('%s : échec, contenu pending', async (_name, result) => {
    const d = await deposit(randomBytes(100));
    await expect(handlerOf({ scanner: stub(result) }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });

  it('version de clamd illisible : échec, pas de verdict sans moteur connu', async () => {
    const d = await deposit(randomBytes(100));
    const scanner: Scanner = {
      scan: (body, size, signal) => liveScanner().scan(body, size, signal),
      version: () => Promise.reject(new Error('coupé')),
    };
    await expect(handlerOf({ scanner }).run(d.t, d.blobId, 1)).rejects.toThrow();
    expect((await stateOf(d.t, d.blobId)).scan_status).toBe('pending');
  });
});

describe('générations et libération', () => {
  it('deux analyses en vol, la plus ancienne finit en dernier : son verdict est ignoré', async () => {
    const d = await deposit(randomBytes(50));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: Scanner = {
      scan: async (body) => {
        await body.cancel();
        await gate;
        return { kind: 'found', signature: 'NewGate.Test.EICAR' };
      },
      version: () => Promise.resolve('ClamAV 0.0.0/1/Mon Jan 1 00:00:00 2026'),
    };
    const older = handlerOf({ scanner: slow }).run(d.t, d.blobId, 1);
    // Le rescan passe à la génération 2 et son analyse se termine d'abord.
    await new Promise((r) => setTimeout(r, 300));
    await q(`update drive.blobs set scan_seq = 2 where tenant_id = $1 and blob_id = $2`, [
      d.t,
      d.blobId,
    ]);
    await handlerOf().run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({ scan_status: 'clean', scanned_seq: '2' });
    release();
    await older;
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'clean',
      scanned_seq: '2',
      scan_signature: null,
    });
  });

  it('événement d’une génération périmée : acquitté sans analyse', async () => {
    const d = await deposit(randomBytes(50));
    await q(`update drive.blobs set scan_seq = 3 where tenant_id = $1 and blob_id = $2`, [
      d.t,
      d.blobId,
    ]);
    const scanner = spy(liveScanner());
    await handlerOf({ scanner }).run(d.t, d.blobId, 2);
    expect(scanner.calls).toBe(0);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'pending',
      scanned_seq: null,
    });
  });

  it('verdict déjà rendu pour cette génération : jamais réécrit, même par un autre verdict', async () => {
    const d = await deposit(randomBytes(50));
    await handlerOf().run(d.t, d.blobId, 1);
    const before = await stateOf(d.t, d.blobId);
    await handlerOf({ scanner: stub({ kind: 'found', signature: 'X.Y' }) }).run(d.t, d.blobId, 1);
    expect(await stateOf(d.t, d.blobId)).toEqual(before);
  });

  const releasedUnscannable = async (extra = '') => {
    const d = await deposit(randomBytes(50));
    await q(
      `update drive.blobs set scan_status = 'unscannable', scan_reason = 'encrypted',
              scan_signature = 'Heuristics.Encrypted.Zip', scanned_at = now(), scanned_seq = 1,
              released_at = now(), released_by = $3, scan_seq = 2 ${extra}
        where tenant_id = $1 and blob_id = $2`,
      [d.t, d.blobId, d.actor.userId],
    );
    return d;
  };

  it('un unscannable libéré qui devient infected : la libération est effacée', async () => {
    const d = await releasedUnscannable();
    expect((await stateOf(d.t, d.blobId)).released_at).toBeInstanceOf(Date);
    await handlerOf({
      scanner: stub({ kind: 'found', signature: 'NewGate.Test.EICAR' }),
    }).run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      scan_signature: 'NewGate.Test.EICAR',
      scan_reason: null,
      scanned_seq: '2',
      released_at: null,
      released_by: null,
    });
  });

  it('un unscannable libéré qui reste unscannable (même statut, nouvelle génération) : libération effacée', async () => {
    const d = await releasedUnscannable();
    await handlerOf({
      scanner: stub({ kind: 'found', signature: 'Heuristics.Encrypted.Zip' }),
    }).run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'unscannable',
      scanned_seq: '2',
      released_at: null,
      released_by: null,
    });
  });

  it('un infected libéré qui devient clean : libération effacée, jamais de média non clean', async () => {
    const d = await deposit(png(4, 4));
    await q(
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Old.Sig', scanned_seq = 1,
              scanned_at = now(), released_at = now(), released_by = $3, scan_seq = 2
        where tenant_id = $1 and blob_id = $2`,
      [d.t, d.blobId, d.actor.userId],
    );
    await handlerOf().run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'clean',
      scan_signature: null,
      released_at: null,
      released_by: null,
      media_type: 'image/png',
    });
  });

  it('un clean qui devient infected perd son type de média', async () => {
    const d = await deposit(png(4, 4));
    await handlerOf().run(d.t, d.blobId, 1);
    expect((await stateOf(d.t, d.blobId)).media_type).toBe('image/png');
    await q(`update drive.blobs set scan_seq = 2 where tenant_id = $1 and blob_id = $2`, [
      d.t,
      d.blobId,
    ]);
    await handlerOf({
      scanner: stub({ kind: 'found', signature: 'NewGate.Test.EICAR' }),
    }).run(d.t, d.blobId, 2, BLOB_RESCAN);
    expect(await stateOf(d.t, d.blobId)).toMatchObject({
      scan_status: 'infected',
      media_type: null,
      media_pixels: null,
    });
  });
});

describe('journaux', () => {
  it('aucune ligne ne contient le nom du fichier, ni un message d’erreur', async () => {
    const name = 'nom-secret-du-fichier-42.txt';
    const ok = await deposit(randomBytes(30), name);
    const bad = await deposit(randomBytes(30), name);
    await handlerOf().run(ok.t, ok.blobId, 1);
    await expect(handlerOf({ scanner: deadScanner() }).run(bad.t, bad.blobId, 1)).rejects.toThrow();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(name);
    expect(logs.join('\n')).not.toContain('ECONNREFUSED');
  });
});
