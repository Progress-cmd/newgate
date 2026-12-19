// Politique de sécurité du contenu de l'interface web (D-39). Source unique : Vite l'applique en dev
// et en preview ; l'image web (Caddy) sert la version `runtime`, complétée au démarrage (D-50).

/** Jeton remplacé par l'origine de l'émetteur au démarrage de l'image web (D-50). */
export const RUNTIME_ISSUER_ORIGIN = '__NEWGATE_OIDC_ORIGIN__';

/** Jeton de l'origine des messages (D-77), remplacé ou retiré au démarrage de l'image web. */
export const RUNTIME_CONTENT_ORIGIN = '__NEWGATE_CONTENT_ORIGIN__';

/** Jeton de l'origine de l'éditeur Office (D-85), remplacé ou retiré au démarrage de l'image web. */
export const RUNTIME_OFFICE_ORIGIN = '__NEWGATE_OFFICE_ORIGIN__';

export type CspOptions =
  | {
      /** strict : la version construite. dev : le serveur Vite, avec rechargement à chaud. */
      mode: 'strict' | 'dev';
      /** Origine de l'émetteur OIDC (Keycloak), seule origine externe autorisée. */
      issuerOrigin: string;
      /** Origine où sont servis les messages (D-77) ; absente sans webmail. */
      contentOrigin?: string;
      /** Origine de l'éditeur Office (D-85) ; absente sans éditeur. */
      officeOrigin?: string;
      /** Origine WebSocket du rechargement à chaud (mode dev). */
      hmrOrigin?: string;
    }
  | {
      /** runtime : la version stricte, dont l'origine de l'émetteur est fixée au démarrage. */
      mode: 'runtime';
    };

const ORIGIN = /^(https|wss):\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

function origin(value: string, scheme: 'https' | 'wss', name: string): string {
  if (!ORIGIN.test(value) || !value.startsWith(`${scheme}://`)) {
    throw new Error(`${name} : origine ${scheme}:// attendue, reçu ${JSON.stringify(value)}`);
  }
  return value;
}

export function contentSecurityPolicy(options: CspOptions): string {
  const issuer =
    options.mode === 'runtime'
      ? RUNTIME_ISSUER_ORIGIN
      : origin(options.issuerOrigin, 'https', 'issuerOrigin');
  let content: string[] = [];
  if (options.mode === 'runtime') content = [RUNTIME_CONTENT_ORIGIN];
  else if (options.contentOrigin !== undefined) {
    content = [origin(options.contentOrigin, 'https', 'contentOrigin')];
  }
  let office: string[] = [];
  if (options.mode === 'runtime') office = [RUNTIME_OFFICE_ORIGIN];
  else if (options.officeOrigin !== undefined) {
    office = [origin(options.officeOrigin, 'https', 'officeOrigin')];
  }
  const dev = options.mode === 'dev';
  // En dev seulement : le préambule de React Refresh est un script en ligne, et Vite injecte le CSS
  // dans des balises <style>. La version construite n'a ni l'un ni l'autre (build.test.ts).
  const inline = dev ? ["'unsafe-inline'"] : [];
  const hmr =
    options.mode === 'dev'
      ? [origin(options.hmrOrigin ?? 'wss://newgate.localhost', 'wss', 'hmrOrigin')]
      : [];

  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", ...inline]],
    ['style-src', ["'self'", ...inline]],
    ['img-src', ["'self'", 'data:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", issuer, ...hmr]],
    // Renouvellement silencieux : Keycloak dans une iframe, qui revient sur /silent-renew.html.
    // Messages du webmail : dans une iframe sandbox, depuis leur propre origine (D-77).
    // Éditeur Office : dans une iframe remplie par un formulaire, qui porte le jeton d'édition (D-86).
    ['frame-src', ["'self'", issuer, ...content, ...office]],
    ['frame-ancestors', ["'self'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'", issuer, ...office]],
    ['object-src', ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}
