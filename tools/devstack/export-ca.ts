// Copie le certificat racine de la CA interne de Caddy dans infra/compose/.local/caddy-root.crt,
// pour que les outils (et, si on le souhaite, le navigateur) fassent confiance aux URL https://*.newgate.localhost.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { CA_FILE, COMPOSE_FILE, LOCAL_DIR } from './dev-env.ts';

const ROOT_CERT = 'caddy:/data/caddy/pki/authorities/local/root.crt';
const ATTEMPTS = 20;

mkdirSync(LOCAL_DIR, { recursive: true });
// Caddy crée sa CA au premier certificat émis : quelques secondes après le démarrage au plus.
for (let attempt = 1; ; attempt++) {
  try {
    execFileSync('docker', ['compose', '-f', COMPOSE_FILE, 'cp', ROOT_CERT, CA_FILE], {
      stdio: 'pipe',
    });
    break;
  } catch (error) {
    if (attempt === ATTEMPTS) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
if (!readFileSync(CA_FILE, 'utf8').includes('BEGIN CERTIFICATE')) {
  throw new Error(`${CA_FILE} n'est pas un certificat PEM`);
}
console.log(`✓ CA de Caddy exportée : ${CA_FILE}`);
