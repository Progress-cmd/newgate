// Produit les modèles de CSP de l'image web, à partir des mêmes sources que Vite :
//   node apps/web/emit-csp.ts > csp.template
//   node apps/web/emit-csp.ts viewer > viewer-csp.template   (pages de visionneuse, D-95)
// Le jeton de l'origine de l'émetteur est remplacé au démarrage par infra/docker/web-entrypoint.sh
// (D-50) : l'image ne contient aucune URL propre à une instance.
import { contentSecurityPolicy } from './csp.ts';
import { viewerContentSecurityPolicy } from './viewer-csp.ts';

export function emitCspTemplate(): string {
  return `${contentSecurityPolicy({ mode: 'runtime' })}\n`;
}

export function emitViewerCspTemplate(): string {
  return `${viewerContentSecurityPolicy({ mode: 'runtime' })}\n`;
}

if (import.meta.main) {
  process.stdout.write(process.argv[2] === 'viewer' ? emitViewerCspTemplate() : emitCspTemplate());
}
