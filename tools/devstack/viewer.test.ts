// Pile de dev : l'hôte de contenu sert les pages de visionneuse comme l'image web (D-95).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { viewerContentSecurityPolicy } from '../../apps/web/viewer-csp.ts';
import { ROOT } from './dev-env.ts';

const caddyfile = readFileSync(join(ROOT, 'infra/services/caddy/Caddyfile'), 'utf8');
const start = caddyfile.indexOf('\ncontent.newgate.localhost {');
const content = caddyfile.slice(start, caddyfile.indexOf('\n}', start + 1));

describe('Caddyfile, content host', () => {
  it('sends the CSP of the viewer to the letter, on the default HTTPS port as on another', () => {
    const port = '{$NEWGATE_HTTPS_PORT:443}';
    const marker = 'https://content.newgate.localhost:1';
    const expected = viewerContentSecurityPolicy({
      appOrigin: 'https://newgate.localhost:2',
      contentOrigin: marker,
    })
      .replaceAll(marker, `https://content.newgate.localhost:${port}`)
      .replaceAll('https://newgate.localhost:2', `https://newgate.localhost:${port}`);
    expect(/Content-Security-Policy "([^"]*)"/.exec(content)?.[1]).toBe(expected);
  });

  it('serves /v/ with its headers, /d through core, and nothing else', () => {
    expect(/@content path (.+)/.exec(content)?.[1]).toBe('/m/* /a/* /d');
    expect(content).toMatch(/handle_path \/v\/\* \{/);
    for (const header of [
      'Referrer-Policy no-referrer',
      'Origin-Agent-Cluster "?1"',
      'Access-Control-Allow-Origin "*"',
    ]) {
      expect(content).toContain(header);
    }
    expect(content).toContain('root * /web-app/dist-viewer');
    expect(content).toMatch(/handle \{\s*respond 404\s*\}/);
  });
});
