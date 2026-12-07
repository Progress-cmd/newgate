// pnpm dev:realm:reset : supprime le realm newgate, redémarre Keycloak (qui réimporte
// infra/services/keycloak/realm-newgate.json), puis recrée les tenants de démonstration (db:seed).
import { execFileSync } from 'node:child_process';
import { COMPOSE_FILE, ROOT } from './dev-env.ts';
import { closeDevAgent } from './http.ts';
import { keycloakAdmin } from './keycloak-admin.ts';

try {
  await keycloakAdmin('/newgate', { method: 'DELETE' });
  console.log('✓ realm newgate supprimé');
} catch (error) {
  if (!String(error).includes('HTTP 404')) throw error;
  console.log('· realm newgate absent');
}
await closeDevAgent();

const compose = (...args: string[]) => {
  execFileSync('docker', ['compose', '-f', COMPOSE_FILE, ...args], { stdio: 'inherit' });
};
compose('restart', 'keycloak');
compose('up', '-d', '--wait', 'keycloak');
console.log('✓ Keycloak redémarré, realm réimporté');

execFileSync('pnpm', ['db:seed'], { stdio: 'inherit', cwd: ROOT });
