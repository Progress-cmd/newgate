import { join } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite';
import { contentSecurityPolicy } from './csp.ts';
import { loadOfficeOrigin, loadWebConfig } from './src/lib/config-env.ts';
import type { WebConfig } from './src/lib/config.ts';

// Servie par Caddy sur https://newgate.localhost (D-39) : Vite n'écoute qu'en 127.0.0.1:5173.
const HOST = '127.0.0.1';
const PORT = 5173;
const PUBLIC_HOST = 'newgate.localhost';

/** Sert /config.json comme l'image web en production (D-50), à partir des variables VITE_*. */
function runtimeConfig(config: WebConfig): Plugin {
  const body = JSON.stringify({
    ...config,
    sourceUrl: config.sourceUrl ?? '',
    contentOrigin: config.contentOrigin ?? '',
  });
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    if (req.url?.split('?')[0] !== '/config.json') {
      next();
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  };
  return {
    name: 'newgate-runtime-config',
    configureServer: (server) => {
      server.middlewares.use(serve);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(serve);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'VITE_');
  const config = loadWebConfig(env);
  const issuerOrigin = new URL(config.oidcIssuer).origin;
  const httpsPort = Number(process.env.NEWGATE_HTTPS_PORT ?? '443');
  const publicPort = httpsPort === 443 ? '' : `:${String(httpsPort)}`;

  const embedded = {
    ...(config.contentOrigin === null ? {} : { contentOrigin: config.contentOrigin }),
    officeOrigin: loadOfficeOrigin(env),
  };

  const common = { host: HOST, port: PORT, strictPort: true, allowedHosts: [PUBLIC_HOST] };
  // D-94 : comme l'image web (web.Caddyfile).
  const isolation = { 'Origin-Agent-Cluster': '?1' };
  return {
    plugins: [react(), tailwindcss(), runtimeConfig(config)],
    server: {
      ...common,
      // Rechargement à chaud à travers Caddy : le navigateur ouvre wss://newgate.localhost.
      ws: { protocol: 'wss', host: PUBLIC_HOST, clientPort: httpsPort },
      headers: {
        ...isolation,
        'Content-Security-Policy': contentSecurityPolicy({
          mode: 'dev',
          issuerOrigin,
          ...embedded,
          hmrOrigin: `wss://${PUBLIC_HOST}${publicPort}`,
        }),
      },
    },
    preview: {
      ...common,
      headers: {
        ...isolation,
        'Content-Security-Policy': contentSecurityPolicy({
          mode: 'strict',
          issuerOrigin,
          ...embedded,
        }),
      },
    },
    build: {
      rolldownOptions: {
        input: {
          main: join(import.meta.dirname, 'index.html'),
          silent: join(import.meta.dirname, 'silent-renew.html'),
        },
      },
    },
  };
});
