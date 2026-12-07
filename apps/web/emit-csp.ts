// Produit l'en-tête CSP de production pour Caddy (image web), à partir de la même source que Vite :
//   node apps/web/emit-csp.ts > csp.env   (lu par `caddy run --envfile`)
// Les variables VITE_* sont celles de la construction de la SPA.
import { contentSecurityPolicy } from './csp.ts';
import { loadWebConfig } from './src/lib/config.ts';

export function emitCspEnv(env: Readonly<Record<string, string | undefined>>): string {
  const issuerOrigin = new URL(loadWebConfig(env).oidcIssuer).origin;
  return `NEWGATE_CSP=${contentSecurityPolicy({ mode: 'strict', issuerOrigin })}\n`;
}

if (import.meta.main) {
  process.stdout.write(emitCspEnv(process.env));
}
