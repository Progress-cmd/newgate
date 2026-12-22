// pnpm test:antivirus:corpus : faux positifs des signatures officielles sur `CORPUS_ROOTS` (D-96).
// Sur le poste seulement, jamais en CI (miroir limité et bloquant) : les signatures viennent de
// `pnpm dev:clamav:signatures`. Échoue sur toute réponse autre que `OK` (détection, alerte heuristique, erreur).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanBuffer, startClamdTestServer } from '@newgate/testing';
import { DEV_CLAMAV } from '../../devstack/clamav.ts';
import { ROOT } from '../../devstack/dev-env.ts';

export interface Detection {
  file: string;
  reply: string;
}

/**
 * Dossiers du corpus : `tools/compat` (formats d'échange, PDF sain) et les modèles Office du drive
 * (docx, xlsx, pptx, odt, ods, odp), analysés sur place sans les dupliquer.
 */
export const CORPUS_ROOTS = ['tools/compat/', 'modules/drive/src/office/templates/'] as const;

/** Les fichiers suivis par Git sous les dossiers du corpus, chemins relatifs à la racine. */
export function corpusFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', ...CORPUS_ROOTS], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return out.split('\0').filter((file) => file !== '');
}

/** Analyse chaque fichier ; rend ceux dont la réponse n'est pas exactement `stream: OK`. */
export async function scanCorpus(
  files: readonly string[],
  scan: (file: string) => Promise<string>,
): Promise<Detection[]> {
  const found: Detection[] = [];
  for (const file of files) {
    const reply = await scan(file);
    if (reply !== 'stream: OK') found.push({ file, reply });
  }
  return found;
}

async function main(): Promise<number> {
  for (const database of ['main.cvd', 'daily.cvd']) {
    if (!existsSync(join(DEV_CLAMAV.officialDir, database))) {
      console.error(
        `${database} manque dans ${DEV_CLAMAV.officialDir} : lancer pnpm dev:clamav:signatures`,
      );
      return 2;
    }
  }
  const files = corpusFiles();
  const clamd = await startClamdTestServer({ signatures: DEV_CLAMAV.officialDir });
  try {
    const found = await scanCorpus(files, (file) =>
      scanBuffer(clamd.url, readFileSync(join(ROOT, file))),
    );
    console.log(`${String(files.length)} fichiers analysés, ${String(found.length)} détection(s)`);
    for (const { file, reply } of found) console.error(`${file} : ${reply}`);
    return found.length === 0 ? 0 : 1;
  } finally {
    await clamd.stop();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
