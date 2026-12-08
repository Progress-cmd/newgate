// Produit le modèle de CSP de l'image web, à partir de la même source que Vite :
//   node apps/web/emit-csp.ts > csp.template
// Le jeton de l'origine de l'émetteur est remplacé au démarrage par infra/docker/web-entrypoint.sh
// (D-50) : l'image ne contient aucune URL propre à une instance.
import { contentSecurityPolicy } from './csp.ts';

export function emitCspTemplate(): string {
  return `${contentSecurityPolicy({ mode: 'runtime' })}\n`;
}

if (import.meta.main) {
  process.stdout.write(emitCspTemplate());
}
