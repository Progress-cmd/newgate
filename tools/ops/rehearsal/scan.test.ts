// Antivirus dans la répétition de restauration (D-88 à D-96) : les parties sans Docker.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { eicar } from '@newgate/testing';
import { describe, expect, it } from 'vitest';
import { FILES } from './scenario.ts';
import {
  agedQueueSql,
  calmHealthMismatch,
  cutSignature,
  EXPECTED_SIGNATURE,
  freshclamOffline,
  INSTREAM_PROBE,
  isInfectedProblem,
  LEGACY_NAMES,
  legacySql,
  OUTAGE_NAME,
  parseInstreamReply,
  SCAN_SAMPLES,
  sampleBytes,
  scanLines,
  scanMemoryNote,
  TRASH_NAME,
  waitingScans,
} from './scan.ts';

const ID = '0197b0a0-0000-7000-8000-000000000001';

describe('SCAN_SAMPLES', () => {
  it('holds one EICAR and clean files, named apart from the 40 files of the scenario', () => {
    expect(SCAN_SAMPLES.filter((s) => s.kind === 'eicar')).toHaveLength(1);
    expect(SCAN_SAMPLES.filter((s) => s.kind === 'clean').length).toBeGreaterThanOrEqual(2);
    const names = [...SCAN_SAMPLES.map((s) => s.name), ...LEGACY_NAMES, OUTAGE_NAME, TRASH_NAME];
    expect(new Set(names).size).toBe(names.length);
    const taken = new Set(FILES.map((f) => f.name));
    for (const name of names) {
      expect(taken.has(name)).toBe(false);
      // deleteOneBlob exclut ce préfixe : le contenu effacé dans S3 n'est jamais l'un d'eux.
      expect(name.startsWith('analyse-')).toBe(true);
    }
  });

  it('writes the real EICAR for the infected sample, and bytes no antivirus would flag otherwise', () => {
    const infected = SCAN_SAMPLES.find((s) => s.kind === 'eicar');
    if (infected === undefined) throw new Error('aucun échantillon EICAR');
    expect(sampleBytes(infected).equals(eicar())).toBe(true);
    for (const sample of SCAN_SAMPLES.filter((s) => s.kind === 'clean')) {
      const bytes = sampleBytes(sample);
      expect(bytes.length).toBeGreaterThan(0);
      expect(bytes.toString('latin1')).not.toContain('EICAR');
    }
  });

  it('expects the test signature of the repository, with or without the UNOFFICIAL suffix', () => {
    expect(EXPECTED_SIGNATURE.test('NewGate.Test.EICAR')).toBe(true);
    expect(EXPECTED_SIGNATURE.test('NewGate.Test.EICAR.UNOFFICIAL')).toBe(true);
    expect(EXPECTED_SIGNATURE.test('Win.Test.EICAR_HDB-1')).toBe(false);
  });
});

describe('scanLines and waitingScans', () => {
  const items = [
    { nodeId: 'b', scan: { status: 'clean' } },
    { nodeId: 'a', scan: { status: 'infected' } },
    { nodeId: 'c', scan: { status: 'pending' } },
    { nodeId: 'd', scan: null },
  ];

  it('keeps one line per file, sorted, with its status (a folder has none)', () => {
    expect(scanLines(items)).toEqual(['a\tinfected', 'b\tclean', 'c\tpending', 'd\t-']);
    expect(scanLines([...items].reverse())).toEqual(scanLines(items));
  });

  it('counts the files still waiting for a verdict', () => {
    expect(waitingScans(items)).toBe(1);
    expect(waitingScans(items.slice(0, 2))).toBe(0);
  });
});

describe('isInfectedProblem', () => {
  const body = (type: string) => JSON.stringify({ type, status: 409 });

  it('recognises the refusal of an infected file, and nothing else', () => {
    expect(isInfectedProblem(409, body('https://x.test/problems/file-infected'))).toBe(true);
    expect(isInfectedProblem(409, body('https://x.test/problems/scan-pending'))).toBe(false);
    expect(isInfectedProblem(200, body('https://x.test/problems/file-infected'))).toBe(false);
    expect(isInfectedProblem(409, 'pas du JSON')).toBe(false);
  });
});

describe('legacySql and agedQueueSql', () => {
  it('turns contents into what they were before the antivirus: no queue date, no event, backfill forgotten', () => {
    const sql = legacySql([ID]);
    expect(sql).toContain(`update drive.blobs set scan_queued_at = null`);
    expect(sql).toContain(`'${ID}'`);
    expect(sql).toMatch(
      /delete from drive\.outbox where type in \('drive\.blob\.stored', 'drive\.blob\.rescan'\) and payload->>'blobId' in \('/,
    );
    expect(sql).toContain(
      `delete from newgate_admin.data_migrations where module = 'drive' and name = 'scan-backfill'`,
    );
  });

  it('refuses anything that is not a UUID, and an empty list', () => {
    expect(() => legacySql(["x'; drop table drive.blobs; --"])).toThrow(/UUID/);
    expect(() => legacySql([])).toThrow(/aucun/);
  });

  it('puts a content in the queue minutes ago, for the 10 minutes of the alert (injected clock)', () => {
    const sql = agedQueueSql(ID, 11);
    expect(sql).toContain(`now() - make_interval(mins => 11)`);
    expect(sql).toContain(`'${ID}'`);
    expect(() => agedQueueSql('1; drop', 11)).toThrow(/UUID/);
    expect(() => agedQueueSql(ID, -1)).toThrow(/minutes/);
  });
});

describe('cutSignature', () => {
  it('cuts a signature file in the middle of its first line: a reload cannot read it, an empty one it could', () => {
    const hdb = `${'d'.repeat(32)}:68:NewGate.Test.EICAR\n`;
    const cut = cutSignature(hdb);
    expect(cut.length).toBeGreaterThan(0);
    expect(cut.length).toBeLessThan(hdb.length);
    expect(cut).not.toContain('\n');
    expect(cut).not.toContain(':68:');
  });

  it('refuses a file too short to be cut', () => {
    expect(() => cutSignature('a:1')).toThrow(/trop court/);
  });
});

describe('freshclamOffline', () => {
  const conf = readFileSync(
    join(import.meta.dirname, '..', '..', '..', 'infra', 'services', 'clamav', 'freshclam.conf'),
    'utf8',
  );

  it('points the mirror of the real freshclam.conf at a name that never resolves, and changes nothing else', () => {
    const offline = freshclamOffline(conf);
    expect(offline).not.toContain('database.clamav.net');
    expect(offline).toMatch(/^DatabaseMirror \S+\.invalid$/m);
    const kept = (text: string) => text.split('\n').filter((l) => !l.startsWith('DatabaseMirror'));
    expect(kept(offline)).toEqual(kept(conf));
  });

  it('fails when the mirror line is not where it is expected (the rehearsal would download signatures)', () => {
    expect(() => freshclamOffline('Foreground yes\n')).toThrow(/DatabaseMirror/);
  });
});

describe('scanMemoryNote', () => {
  const MIB = 1024 * 1024;

  it('names clamd and freshclam, and says test signatures give a low value', () => {
    const note = scanMemoryNote([
      { name: 'newgate-clamd', bytes: 40 * MIB },
      { name: 'newgate-core', bytes: 90 * MIB },
      { name: 'newgate-freshclam', bytes: 12 * MIB },
    ]);
    expect(note).toContain('clamd 40 Mio');
    expect(note).toContain('freshclam 12 Mio');
    expect(note).not.toContain('core');
    expect(note).toMatch(/signatures de test/);
    expect(note).toMatch(/valeur basse/);
  });

  it('says so when a service is not running', () => {
    expect(scanMemoryNote([{ name: 'newgate-clamd', bytes: MIB }])).toContain('freshclam absent');
  });
});

describe('calmHealthMismatch', () => {
  // scan-host.sh health lancé sans root (la répétition, en CI comme ailleurs) : `nft list table` y échoue, c'est le
  // seul problème attendu (le pare-feu est vérifié à part, par `sudo scan-host.sh check`).
  const firewallOnly = {
    status: 1,
    stderr:
      'scan-host.sh : « nft list table inet newgate_scan » en échec : sudo ./scan-host.sh install\n' +
      'scan-host.sh : pare-feu de scan-out absent ou non rechargé au démarrage\n' +
      'scan-host.sh : 1 problème(s), sonde non appelée\n',
  };

  it('accepts the firewall alone as the only problem, with or without root on the runner', () => {
    expect(calmHealthMismatch(firewallOnly)).toBeUndefined();
  });

  it('refuses a clean exit: without root the firewall check cannot pass, so something is not what we think', () => {
    expect(calmHealthMismatch({ status: 0, stderr: '' })).toMatch(/code 0/);
  });

  it('refuses a second problem, a restart of clamd, or a problem other than the firewall', () => {
    const more = {
      ...firewallOnly,
      stderr: firewallOnly.stderr.replace('1 problème', '2 problème'),
    };
    expect(calmHealthMismatch(more)).toMatch(/1 problème/);
    // « 11 problème(s) » contient « 1 problème(s) » : seul le compte entier de la ligne finale compte.
    const eleven = {
      ...firewallOnly,
      stderr: firewallOnly.stderr.replace('1 problème', '11 problème'),
    };
    expect(calmHealthMismatch(eleven)).toMatch(/1 problème/);
    const restarted = {
      ...firewallOnly,
      stderr: `${firewallOnly.stderr}scan-host.sh : clamd n'analyse plus EICAR après 0 s : redémarrage\n`,
    };
    expect(calmHealthMismatch(restarted)).toMatch(/redémarrage/);
    const other = {
      status: 1,
      stderr:
        'scan-host.sh : date des signatures illisible\nscan-host.sh : 1 problème(s), sonde non appelée\n',
    };
    expect(calmHealthMismatch(other)).toMatch(/pare-feu/);
  });
});

describe('INSTREAM_PROBE and parseInstreamReply', () => {
  /** Faux clamd : rend ce que lui dit son client, et la réponse voulue. */
  async function fakeClamd(reply: string): Promise<{ port: number; received: Promise<Buffer> }> {
    let resolve: (value: Buffer) => void = () => undefined;
    const received = new Promise<Buffer>((r) => {
      resolve = r;
    });
    const server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        const all = Buffer.concat(chunks);
        if (all.subarray(-4).equals(Buffer.alloc(4))) {
          socket.end(`${reply}\0`);
          resolve(all);
          server.close();
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const address = server.address();
    return { port: typeof address === 'object' && address !== null ? address.port : 0, received };
  }

  const probe = (port: number) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', INSTREAM_PROBE], {
        env: {
          ...process.env,
          CLAMD_HOST: '127.0.0.1',
          CLAMD_PORT: String(port),
          PAYLOAD_B64: eicar().toString('base64'),
        },
      });
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
      });
      child.on('error', reject);
      child.on('close', () => {
        resolve(out);
      });
    });

  it('sends nINSTREAM, the length-prefixed payload and the closing zero chunk, and prints the reply', async () => {
    const clamd = await fakeClamd('stream: NewGate.Test.EICAR FOUND');
    const out = await probe(clamd.port);
    expect(parseInstreamReply(out)).toBe('stream: NewGate.Test.EICAR FOUND');
    const sent = await clamd.received;
    expect(sent.subarray(0, 10).toString()).toBe('nINSTREAM\n');
    expect(sent.readUInt32BE(10)).toBe(eicar().length);
    expect(sent.subarray(14, 14 + eicar().length).equals(eicar())).toBe(true);
  });

  it('classifies the replies: found, ok, error, nothing', () => {
    expect(parseInstreamReply('stream: OK\n')).toBe('stream: OK');
    expect(parseInstreamReply('INSTREAM: ERROR\n')).toBe('INSTREAM: ERROR');
    expect(parseInstreamReply('')).toBe('');
  });
});
