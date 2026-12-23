import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Un dossier temporaire par lancement, effacé à la fin : chaque test y crée les siens sans avoir à les ranger.
 * Sans lui, `/tmp` (en mémoire sur beaucoup de postes) gardait des milliers de dossiers par jour.
 * N'efface que le dossier créé ici, jamais `tmpdir()`.
 */
export default function setup(): () => void {
  const before = process.env.TMPDIR;
  const created = mkdtempSync(join(tmpdir(), 'newgate-tools-'));
  process.env.TMPDIR = created;
  return () => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(created, { recursive: true, force: true });
  };
}
