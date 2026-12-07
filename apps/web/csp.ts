// Politique de sécurité du contenu de l'interface web (D-39). Source unique : Vite l'applique en dev
// et en preview ; la configuration de production (Caddy, phase 0.6) doit reprendre la version stricte.

export interface CspOptions {
  /** strict : la version construite. dev : le serveur Vite, avec rechargement à chaud. */
  mode: 'strict' | 'dev';
  /** Origine de l'émetteur OIDC (Keycloak), seule origine externe autorisée. */
  issuerOrigin: string;
  /** Origine WebSocket du rechargement à chaud (mode dev). */
  hmrOrigin?: string;
}

const ORIGIN = /^(https|wss):\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

function origin(value: string, scheme: 'https' | 'wss', name: string): string {
  if (!ORIGIN.test(value) || !value.startsWith(`${scheme}://`)) {
    throw new Error(`${name} : origine ${scheme}:// attendue, reçu ${JSON.stringify(value)}`);
  }
  return value;
}

export function contentSecurityPolicy(options: CspOptions): string {
  const issuer = origin(options.issuerOrigin, 'https', 'issuerOrigin');
  const dev = options.mode === 'dev';
  // En dev seulement : le préambule de React Refresh est un script en ligne, et Vite injecte le CSS
  // dans des balises <style>. La version construite n'a ni l'un ni l'autre (build.test.ts).
  const inline = dev ? ["'unsafe-inline'"] : [];
  const hmr = dev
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
    ['frame-src', ["'self'", issuer]],
    ['frame-ancestors', ["'self'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'", issuer]],
    ['object-src', ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}
