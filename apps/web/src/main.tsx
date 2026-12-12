import './styles.css';
import { UserManager } from 'oidc-client-ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { BootError } from './boot-error.tsx';
import { createApiClient } from './lib/api.ts';
import { createAuth, oidcSettings } from './lib/auth.ts';
import { fetchWebConfig, type WebConfig } from './lib/config.ts';
import { createI18n } from './lib/i18n.ts';
import { createServices } from './lib/services.ts';

const container = document.getElementById('root');
if (container === null) throw new Error('élément #root absent de index.html');
const root = createRoot(container);
const i18n = createI18n();

function start(config: WebConfig): void {
  const auth = createAuth({
    config,
    userManager: new UserManager(oidcSettings(config, globalThis.location.origin)),
    language: () => i18n.language,
  });
  const services = createServices({
    config,
    auth,
    i18n,
    api: ({ onUnauthenticated }) =>
      createApiClient({ auth, onUnauthenticated, language: () => i18n.language }),
  });
  root.render(
    <StrictMode>
      <App services={services} />
    </StrictMode>,
  );
  void services.session.start(globalThis.location.pathname);
}

// La configuration (émetteur OIDC, dépôt du code source) est lue au démarrage (D-50).
fetchWebConfig().then(start, (error: unknown) => {
  console.error(error);
  root.render(<BootError i18n={i18n} />);
});
