import { get } from 'node:http';
import { request } from '@playwright/test';

/** En-tête CSP du serveur déjà à l'écoute sur 127.0.0.1:5173, ou null s'il n'y en a pas. */
function cspOfRunningServer(): Promise<string | null> {
  return new Promise((resolve) => {
    get(
      'http://127.0.0.1:5173/',
      { headers: { host: 'newgate.localhost' }, timeout: 2_000 },
      (res) => {
        res.resume();
        const csp = res.headers['content-security-policy'];
        resolve(typeof csp === 'string' ? csp : '');
      },
    )
      .on('timeout', function onTimeout(this: { destroy(): void }) {
        this.destroy();
      })
      .on('error', () => {
        resolve(null);
      });
  });
}

/** Échoue tôt, avec un message clair, si la pile de dev n'est pas prête pour les E2E. */
export default async function globalSetup(): Promise<void> {
  const context = await request.newContext({ ignoreHTTPSErrors: true });
  try {
    const response = await context.get(
      'https://auth.newgate.localhost/realms/newgate/.well-known/openid-configuration',
      { timeout: 5_000 },
    );
    if (!response.ok()) throw new Error(`HTTP ${String(response.status())}`);
  } catch (error) {
    throw new Error(
      `Pile de dev injoignable (${String(error)}) : lancer pnpm dev:infra, puis pnpm dev:infra:check.`,
      { cause: error },
    );
  } finally {
    await context.dispose();
  }

  // Playwright réutilise un serveur déjà lancé sur 5173 : il doit s'agir de la version construite.
  const csp = await cspOfRunningServer();
  if (csp?.includes('unsafe-inline') === true) {
    throw new Error(
      'Le serveur de dev (pnpm dev:web, CSP assouplie) occupe 127.0.0.1:5173 : ' +
        "l'arrêter avant pnpm e2e, qui teste la version construite avec la CSP stricte.",
    );
  }
}
