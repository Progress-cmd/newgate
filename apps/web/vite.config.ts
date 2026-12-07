import { join } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { contentSecurityPolicy } from './csp.ts';
import { loadWebConfig } from './src/lib/config.ts';

// Servie par Caddy sur https://newgate.localhost (D-39) : Vite n'écoute qu'en 127.0.0.1:5173.
const HOST = '127.0.0.1';
const PORT = 5173;
const PUBLIC_HOST = 'newgate.localhost';

export default defineConfig(({ mode }) => {
  const config = loadWebConfig(loadEnv(mode, import.meta.dirname, 'VITE_'));
  const issuerOrigin = new URL(config.oidcIssuer).origin;
  const httpsPort = Number(process.env.NEWGATE_HTTPS_PORT ?? '443');
  const publicPort = httpsPort === 443 ? '' : `:${String(httpsPort)}`;

  const common = { host: HOST, port: PORT, strictPort: true, allowedHosts: [PUBLIC_HOST] };
  return {
    plugins: [react(), tailwindcss()],
    server: {
      ...common,
      // Rechargement à chaud à travers Caddy : le navigateur ouvre wss://newgate.localhost.
      ws: { protocol: 'wss', host: PUBLIC_HOST, clientPort: httpsPort },
      headers: {
        'Content-Security-Policy': contentSecurityPolicy({
          mode: 'dev',
          issuerOrigin,
          hmrOrigin: `wss://${PUBLIC_HOST}${publicPort}`,
        }),
      },
    },
    preview: {
      ...common,
      headers: {
        'Content-Security-Policy': contentSecurityPolicy({ mode: 'strict', issuerOrigin }),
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
