// Mot de passe d'un PDF (D-115), posé et retiré par `qpdf`, dans son propre processus : la mémoire que prend un PDF
// piégé n'est jamais celle de `core`. Le mot de passe passe par l'entrée standard : une ligne de commande se lit dans
// la liste des processus.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLockFinder } from '../domain/protection.ts';
import { type CipherOrder, DocumentCipherError, spellings } from './document-cipher.ts';

/** Suivi du numéro du processus : une exécution ne confond pas ses dossiers avec ceux d'une autre. */
export const TEMPORARY_PREFIX = 'newgate-pdf-';

const MAX_MEMORY_KB = 256 * 1024;
const MAX_CPU_SECONDS = 120;
/** En blocs de 512 octets : 64 Mio, plus du double d'une entrée. */
const MAX_FILE_BLOCKS = 131_072;
const LIMITED = [
  'ulimit -c 0',
  `ulimit -v ${String(MAX_MEMORY_KB)}`,
  `ulimit -t ${String(MAX_CPU_SECONDS)}`,
  `ulimit -f ${String(MAX_FILE_BLOCKS)}`,
  // `qpdf` partage la mémoire du conteneur : s'il en manque, c'est lui que le noyau arrête, pas core.
  '{ echo 1000 > /proc/self/oom_score_adj || true; } 2>/dev/null',
  'exec qpdf @-',
].join(' && ');
const MAX_OUTPUT = 4096;

/** Codes de `qpdf` : réussi, et réussi avec des avertissements, le plus souvent bénins. */
const DONE = new Set([0, 3]);
/** Table des objets reconstituée : des pages ont pu disparaître, et rien ne dit lesquelles. */
const DAMAGED = /file is damaged|reconstruct/;
/** Codes de `--requires-password`. */
const REQUIRES_PASSWORD = 0;
const OPENS_WITHOUT = 3;

interface Result {
  code: number;
  out: string;
  err: string;
}

function qpdf(args: readonly string[], signal: AbortSignal): Promise<Result> {
  // Une ligne par option : un saut de ligne en ajouterait une.
  if (args.some((arg) => /\p{Cc}/u.test(arg))) throw new Error('caractère de contrôle refusé');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', LIMITED], {
      // Rien d'autre de l'environnement de core (secrets).
      env: { PATH: process.env.PATH ?? '', LC_ALL: 'C.UTF-8' },
      stdio: 'pipe',
    });
    let out = '';
    let err = '';
    const kill = () => child.kill('SIGKILL');
    signal.addEventListener('abort', kill, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length < MAX_OUTPUT) out += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString();
      // Le début dit que le fichier est abîmé ; la fin, pourquoi `qpdf` s'est arrêté.
      if (err.length > 2 * MAX_OUTPUT)
        err = `${err.slice(0, MAX_OUTPUT)}\n${err.slice(-MAX_OUTPUT)}`;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (signal.aborted) reject(signal.reason as Error);
      else if (code === 127) reject(new Error('qpdf introuvable'));
      // Tué par une limite, ou à court de mémoire ; au-delà de 128, la même chose vue par le shell.
      else if (code === null || code > 128 || /bad_alloc|out of memory/i.test(err)) {
        reject(new DocumentCipherError('too-complex'));
      } else resolve({ code, out, err });
    });
    // Arrêté avant d'avoir tout lu : `close` dit pourquoi.
    child.stdin.on('error', () => undefined);
    child.stdin.end(args.map((arg) => `${arg}\n`).join(''));
  });
}

function isLocked(bytes: Uint8Array): boolean {
  const finder = createLockFinder();
  finder.push(bytes);
  return finder.locked();
}

/** `signal` arrête `qpdf` ; sa raison est alors l'erreur rendue. */
export async function runPdfCipher(
  { action, bytes, password }: CipherOrder,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const document = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!document.subarray(0, 1024).includes('%PDF-')) {
    throw new DocumentCipherError('broken-document');
  }
  // Ni chiffré, ni rangé dans un paquet compressé : la signature désigne des octets du fichier.
  if (/\/ByteRange\s*\[/.test(document.toString('latin1'))) {
    throw new DocumentCipherError('signed-document');
  }
  const locked = isLocked(document);
  if (action === 'protect' && locked) throw new DocumentCipherError('already-protected');
  if (action === 'unprotect' && !locked) throw new DocumentCipherError('not-protected');

  const directory = await mkdtemp(join(tmpdir(), `${TEMPORARY_PREFIX}${String(process.pid)}-`));
  const source = join(directory, 'source.pdf');
  const target = join(directory, 'resultat.pdf');
  const requiresPassword = async (path: string) =>
    (await qpdf(['--requires-password', path], signal)).code;
  const pages = async (path: string, secret?: string) => {
    const known = secret === undefined ? [] : [`--password=${secret}`];
    const { code, out } = await qpdf([...known, '--show-npages', path], signal);
    return DONE.has(code) ? Number(out) : 0;
  };
  /** Relu avant d'être rangé. */
  const checked = async (inSource: number, inTarget: number, requires: number) => {
    if (inSource === 0) throw new DocumentCipherError('broken-document');
    if (inTarget !== inSource || (await requiresPassword(target)) !== requires) {
      throw new Error('PDF mal récrit');
    }
    return readFile(target);
  };
  try {
    await writeFile(source, document, { mode: 0o600 });
    if (action === 'protect') {
      const secret = password.normalize('NFC');
      const { code, err } = await qpdf(
        [
          '--stream-data=preserve',
          '--encrypt',
          `--user-password=${secret}`,
          `--owner-password=${secret}`,
          '--bits=256',
          '--',
          source,
          target,
        ],
        signal,
      );
      if (!DONE.has(code) || DAMAGED.test(err)) throw new DocumentCipherError('broken-document');
      return await checked(await pages(source), await pages(target, secret), REQUIRES_PASSWORD);
    }
    for (const secret of spellings(password)) {
      const { code, err } = await qpdf(
        ['--stream-data=preserve', `--password=${secret}`, '--decrypt', source, target],
        signal,
      );
      if (DAMAGED.test(err)) throw new DocumentCipherError('broken-document');
      if (DONE.has(code)) {
        // 2 : pas chiffré.
        return await checked(await pages(source, secret), await pages(target), 2);
      }
      if (!err.includes('invalid password')) throw new DocumentCipherError('broken-document');
    }
    // Beaucoup de PDF ne sont chiffrés que pour limiter l'impression ou la copie.
    const opens = (await requiresPassword(source)) === OPENS_WITHOUT;
    throw new DocumentCipherError(opens ? 'not-protected' : 'wrong-password');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
