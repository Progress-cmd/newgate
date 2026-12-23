import { deflateRawSync, deflateSync, crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getContainerRuntimeClient } from 'testcontainers';
import {
  CLAMD_TEMP_DIR,
  clamdIsHealthy,
  MARKER_BYTES,
  scanBuffer,
  startClamdTestServer,
  type ClamdTestServer,
} from './clamav.ts';
import { eicar } from './eicar.ts';

/** ZIP minimal : méthode 0 (stocké) ou 8 (deflate) ; `flags` 1 = entrée chiffrée (le contenu n'est pas lu). */
function zip(name: string, content: Buffer, opts: { method: 0 | 8; flags?: number }): Buffer {
  const data = opts.method === 8 ? deflateRawSync(content) : content;
  const nameBuf = Buffer.from(name);
  const flags = opts.flags ?? 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(opts.method, 8);
  local.writeUInt32LE(crc32(content), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(opts.method, 10);
  central.writeUInt32LE(crc32(content), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const localPart = Buffer.concat([local, nameBuf, data]);
  const centralPart = Buffer.concat([central, nameBuf]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

/**
 * PDF dont le trailer porte /Encrypt (mot de passe d'ouverture) : avec `AlertEncryptedDoc yes`, ClamAV répond
 * `Heuristics.Encrypted.PDF` (mesuré en tâche 2) ; D-88 garde `no`, donc `OK`. La table xref doit être juste.
 */
function protectedPdf(): Buffer {
  const hex32 = '00'.repeat(32);
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 5 0 R>>',
    `<</Filter/Standard/V 1/R 2/O<${hex32}>/U<${hex32}>/P -4>>`,
    '<</Length 4>>\nstream\nabcd\nendstream',
  ];
  let out = '%PDF-1.6\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const id = `<${'00'.repeat(16)}>`;
  out += `trailer\n<</Size 6/Root 1 0 R/Encrypt 4 0 R/ID[${id}${id}]>>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('clamd with the test signatures (D-96)', () => {
  let clamd: ClamdTestServer;
  const scan = (data: Buffer) => scanBuffer(clamd.url, data);

  beforeAll(async () => {
    clamd = await startClamdTestServer();
  });
  afterAll(async () => {
    await clamd.stop();
  });

  it('detects EICAR, built at run time, by its test signature', async () => {
    expect(await scan(eicar())).toMatch(/^stream: NewGate\.Test\.EICAR(\.UNOFFICIAL)? FOUND$/);
  });

  it('detects the marker inside a compressed ZIP', async () => {
    const archive = zip('inner.txt', Buffer.concat([Buffer.from('abc '), MARKER_BYTES()]), {
      method: 8,
    });
    expect(archive.includes(MARKER_BYTES())).toBe(false);
    expect(await scan(archive)).toMatch(/^stream: NewGate\.Test\.Marker(\.UNOFFICIAL)? FOUND$/);
  });

  it('detects EICAR inside a compressed ZIP', async () => {
    const archive = zip('eicar.com', eicar(), { method: 8 });
    expect(archive.includes(eicar())).toBe(false);
    expect(await scan(archive)).toMatch(/^stream: NewGate\.Test\.EICAR(\.UNOFFICIAL)? FOUND$/);
  });

  it('flags an encrypted ZIP by the heuristic of D-88', async () => {
    const archive = zip('secret.bin', Buffer.alloc(24, 7), { method: 0, flags: 1 });
    expect(await scan(archive)).toBe('stream: Heuristics.Encrypted.Zip FOUND');
  });

  it('lets a password-protected PDF through (AlertEncryptedDoc no)', async () => {
    expect(await scan(protectedPdf())).toBe('stream: OK');
  });

  it('lets a clean file through', async () => {
    expect(await scan(Buffer.from('Un document sans histoire.\n'))).toBe('stream: OK');
  });

  it('is healthy by the canary, which is what the health check relies on', async () => {
    expect(await clamdIsHealthy(clamd.url)).toBe(true);
  });

  it('passes the shell health check of the stack', async () => {
    const result = await clamd.container.exec(['sh', '-c', clamd.healthcheck]);
    expect(result.exitCode).toBe(0);
  });

  it('runs without outbound network, unprivileged, read-only and without capability', async () => {
    const client = await getContainerRuntimeClient();
    const info = await client.container.getById(clamd.container.getId()).inspect();
    expect(info.Config.User).toBe('100:101');
    expect(info.HostConfig.ReadonlyRootfs).toBe(true);
    expect(info.HostConfig.CapDrop).toEqual(['ALL']);
    expect(info.HostConfig.CapAdd ?? []).toEqual([]);
    expect(info.HostConfig.Privileged).toBe(false);
    expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
    expect(Object.keys(info.NetworkSettings.Networks)).toEqual([clamd.networkName]);
    const network = await client.network.getById(clamd.networkName).inspect();
    expect(network.Internal).toBe(true);

    const uid = await clamd.container.exec(['id', '-u']);
    expect(uid.output.trim()).toBe('100');
    // Un dossier que l'utilisateur 100 possède (le dossier temporaire) accepte l'écriture ; le même
    // utilisateur n'écrit pas dans le dossier des signatures, ni à la racine : racine et signatures en lecture seule.
    const owned = await clamd.container.exec(['sh', '-c', `touch ${CLAMD_TEMP_DIR}/probe`]);
    expect(owned.exitCode).toBe(0);
    const signatures = await clamd.container.exec(['sh', '-c', 'touch /var/lib/clamav/probe']);
    expect(signatures.exitCode).not.toBe(0);
    expect(signatures.output).toMatch(/read-only file system/i);
    const root = await clamd.container.exec(['sh', '-c', 'touch /tmp/probe']);
    expect(root.exitCode).not.toBe(0);
    expect(root.output).toMatch(/read-only file system/i);

    // `nc` existe et marche (il joint clamd lui-même), mais rien ne sort : « unreachable » et non un délai.
    const self = await clamd.container.exec(['nc', '-z', '-w', '3', '127.0.0.1', '3310']);
    expect(self.exitCode).toBe(0);
    for (const target of ['1.1.1.1:443', '9.9.9.9:53']) {
      const [host, port] = target.split(':');
      const reach = await clamd.container.exec(['nc', '-z', '-w', '3', host ?? '', port ?? '']);
      expect(reach.exitCode).not.toBe(0);
    }
    // `nc` de busybox ne dit rien ; `wget` donne la cause : pas de route, et non un délai dépassé.
    const wget = await clamd.container.exec([
      'wget',
      '-T',
      '3',
      '-q',
      '-O',
      '-',
      'http://1.1.1.1/',
    ]);
    expect(wget.exitCode).not.toBe(0);
    expect(wget.output).toMatch(/Network unreachable/i);
  });
});

/** PNG gris 1 bit, uni : 49 Kio pour 20 000 × 20 000, soit 400 Mpx à décoder. */
function giantPng(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([1, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((1 + Math.ceil(side / 8)) * side);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('clamd under the memory limit of the stack (D-88)', () => {
  let clamd: ClamdTestServer;

  beforeAll(async () => {
    clamd = await startClamdTestServer({ memoryGb: 1.5 });
  });
  afterAll(async () => {
    await clamd.stop();
  });

  it('scans a 20000 × 20000 PNG and stays alive', async () => {
    const client = await getContainerRuntimeClient();
    const container = client.container.getById(clamd.container.getId());
    const limit = 1536 * 1024 * 1024;
    // Sans swap, comme dans la stack (memswap_limit = mem_limit) : avec, le dépassement passerait inaperçu.
    expect((await container.inspect()).HostConfig).toMatchObject({
      Memory: limit,
      MemorySwap: limit,
    });

    const reply = await scanBuffer(clamd.url, giantPng(20_000)).catch((error: unknown) =>
      String(error),
    );
    const { State } = await container.inspect();
    expect({ reply, running: State.Running, oomKilled: State.OOMKilled }).toEqual({
      reply: 'stream: OK',
      running: true,
      oomKilled: false,
    });
    expect(await clamdIsHealthy(clamd.url)).toBe(true);
  });
});
