// pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier> (D-53) : vérifie les images du
// commit (empreintes, cosign), puis écrit la stack rendue. Rien n'est écrit si une vérification échoue.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadInstance } from '../instance.ts';
import { loadTemplates, renderStack } from './render.ts';
import { type CommandRunner, verifyImages } from './verify.ts';

const EXECUTABLE = new Set(['deploy.sh', 'secrets.sh']);

export async function runStack(opts: {
  commit: string;
  instanceFile: string;
  out: string;
  runner: CommandRunner;
  today: string;
}): Promise<string[]> {
  const instance = loadInstance(opts.instanceFile);
  const digests = await verifyImages({ instance, commit: opts.commit, runner: opts.runner });
  const files = renderStack(
    instance,
    { commit: opts.commit, digests },
    opts.today,
    loadTemplates(),
  );
  mkdirSync(opts.out, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(opts.out, name);
    writeFileSync(path, content);
    chmodSync(path, EXECUTABLE.has(name) ? 0o755 : 0o644);
  }
  return Object.keys(files);
}

const runCommand: CommandRunner = (command, args) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', () => {
      resolve({ code: 127, stdout, stderr });
    });
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { instance: { type: 'string' }, out: { type: 'string' } },
  });
  const [commit] = positionals;
  if (commit === undefined || values.instance === undefined || values.out === undefined) {
    console.error('usage : pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>');
    process.exit(1);
  }
  try {
    const written = await runStack({
      commit,
      instanceFile: values.instance,
      out: values.out,
      runner: runCommand,
      today: new Date().toISOString().slice(0, 10),
    });
    console.log(`✓ images vérifiées ; ${written.join(', ')} écrits dans ${values.out}`);
  } catch (error) {
    console.error(`ops:stack : ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
