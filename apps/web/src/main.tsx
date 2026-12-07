import './styles.css';
import { UserManager } from 'oidc-client-ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { createApiClient } from './lib/api.ts';
import { createAuth, oidcSettings } from './lib/auth.ts';
import { loadWebConfig } from './lib/config.ts';
import { createI18n } from './lib/i18n.ts';
import { createServices } from './lib/services.ts';

const config = loadWebConfig();
const i18n = createI18n();
const auth = createAuth({
  config,
  userManager: new UserManager(oidcSettings(config, globalThis.location.origin)),
  language: () => i18n.language,
});
const services = createServices({
  config,
  auth,
  i18n,
  api: ({ onUnauthenticated }) => createApiClient({ auth, onUnauthenticated }),
});

const container = document.getElementById('root');
if (container === null) throw new Error('élément #root absent de index.html');

createRoot(container).render(
  <StrictMode>
    <App services={services} />
  </StrictMode>,
);
void services.session.start(globalThis.location.pathname);
