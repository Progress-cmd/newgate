// Politique de sécurité du contenu des pages de visionneuse (D-95), sur toutes les réponses de /v/.
// Le document est en origine opaque : `'self'` n'y désigne rien (WebKit), les origines sont nommées.
// La directive `sandbox` ferme la navigation directe, que l'attribut de l'iframe ne couvre pas.

/** Jetons remplacés au démarrage de l'image web (D-50). */
export const RUNTIME_APP_ORIGIN = '__NEWGATE_APP_ORIGIN__';
export const RUNTIME_VIEWER_CONTENT_ORIGIN = '__NEWGATE_CONTENT_ORIGIN__';

export type ViewerCspOptions =
  | { mode: 'runtime' }
  | {
      mode?: 'strict';
      /** Seule origine admise à encadrer les pages. */
      appOrigin: string;
      /** Origine de contenu, qui sert /v/ et /d. */
      contentOrigin: string;
    };

const ORIGIN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

function origin(value: string, name: string): string {
  if (!ORIGIN.test(value)) {
    throw new Error(`${name} : origine https:// attendue, reçu ${JSON.stringify(value)}`);
  }
  return value;
}

export function viewerContentSecurityPolicy(options: ViewerCspOptions): string {
  const runtime = options.mode === 'runtime';
  const app = runtime ? RUNTIME_APP_ORIGIN : origin(options.appOrigin, 'appOrigin');
  const content = runtime
    ? RUNTIME_VIEWER_CONTENT_ORIGIN
    : origin(options.contentOrigin, 'contentOrigin');
  const pages = `${content}/v/`;
  const directives: [string, string][] = [
    ['default-src', "'none'"],
    ['script-src', pages],
    ['worker-src', pages],
    ['connect-src', `${content}/d ${pages}`],
    ['img-src', `${pages} blob: data:`],
    ['style-src', pages],
    ['font-src', pages],
    ['frame-ancestors', app],
    ['base-uri', "'none'"],
    ['form-action', "'none'"],
    ['object-src', "'none'"],
    ['sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox'],
  ];
  return directives.map(([name, value]) => `${name} ${value}`).join('; ');
}
