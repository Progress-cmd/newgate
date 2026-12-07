import { request } from '@playwright/test';

/** Échoue tôt, avec un message clair, si la pile de dev n'est pas lancée. */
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
}
