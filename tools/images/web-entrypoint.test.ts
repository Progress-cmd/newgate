// Démarrage de l'image web (D-50) : configuration lue dans l'environnement, validée, puis écrite dans
// /config.json et dans la CSP. Une valeur invalide arrête le conteneur avant Caddy.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../devstack/dev-env.ts';

const SCRIPT = join(ROOT, 'infra', 'docker', 'web-entrypoint.sh');
const TOKEN = '__NEWGATE_OIDC_ORIGIN__';
const CONTENT = '__NEWGATE_CONTENT_ORIGIN__';
const OFFICE = '__NEWGATE_OFFICE_ORIGIN__';
const TEMPLATE = `default-src 'self'; frame-src 'self' ${TOKEN} ${CONTENT} ${OFFICE}; form-action 'self' ${TOKEN} ${OFFICE}`;

const VIEWER_TEMPLATE = `connect-src __NEWGATE_CONTENT_ORIGIN__/d __NEWGATE_CONTENT_ORIGIN__/v/; frame-ancestors __NEWGATE_APP_ORIGIN__`;

const VIEWER_ENV = {
  NEWGATE_APP_ORIGIN: 'https://app.example.org',
  NEWGATE_CONTENT_ORIGIN: 'https://content.example.org',
};

const VALID = {
  NEWGATE_OIDC_ISSUER: 'https://auth.example.org/realms/newgate',
  NEWGATE_OIDC_ORIGIN: 'https://auth.example.org',
  NEWGATE_SOURCE_URL: 'https://code.example.org/newgate',
};

const OFFICE_ENV = {
  NEWGATE_APP_ORIGIN: 'https://app.example.org',
  NEWGATE_OFFICE_ORIGIN: 'https://office.example.org',
  NEWGATE_OFFICE_UPSTREAM: 'newgate-collabora:9980',
  NEWGATE_OFFICE_RELAY_UPSTREAM: 'newgate-core:3000',
};

/** Lance le script avec un faux `caddy` qui enregistre NEWGATE_CSP et ses arguments. */
function start(env: Record<string, string>, opts: { viewerTemplate?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'newgate-web-entry-'));
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(
    join(bin, 'caddy'),
    `#!/bin/sh\nprintf '%s' "$NEWGATE_CSP" > "${dir}/csp"\nprintf '%s' "$NEWGATE_VIEWER_CSP" > "${dir}/viewer-csp"\nprintf '%s ' "$@" > "${dir}/args"\n`,
  );
  chmodSync(join(bin, 'caddy'), 0o755);
  writeFileSync(join(dir, 'csp.template'), `${TEMPLATE}\n`);
  writeFileSync(join(dir, 'viewer-csp.template'), `${opts.viewerTemplate ?? VIEWER_TEMPLATE}\n`);
  mkdirSync(join(dir, 'pages'));
  for (const page of ['image.html', 'pdf.html', 'text.html']) {
    writeFileSync(join(dir, 'pages', page), '<meta content="__NEWGATE_APP_ORIGIN__">\n');
  }
  const result = spawnSync('sh', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      NEWGATE_WEB_RUNTIME_DIR: join(dir, 'run'),
      NEWGATE_CSP_TEMPLATE: join(dir, 'csp.template'),
      NEWGATE_VIEWER_CSP_TEMPLATE: join(dir, 'viewer-csp.template'),
      NEWGATE_VIEWER_PAGES: join(dir, 'pages'),
      ...env,
    },
  });
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return undefined;
    }
  };
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    config: read('run/config.json'),
    csp: read('csp'),
    args: read('args'),
    viewerCsp: read('viewer-csp'),
    caddyfile: read('run/Caddyfile'),
    page: read('run/viewer/v/pdf.html'),
    dir,
  };
}

describe('web entrypoint', () => {
  it('announces a webmail only when NEWGATE_WEBMAIL says true', () => {
    const webmail = (env: Record<string, string>) =>
      (JSON.parse(start({ ...VALID, ...env }).config ?? '{}') as { webmail?: unknown }).webmail;
    expect(webmail({})).toBe(false);
    expect(webmail(VIEWER_ENV)).toBe(false);
    expect(webmail({ NEWGATE_WEBMAIL: '' })).toBe(false);
    expect(webmail({ NEWGATE_WEBMAIL: 'false' })).toBe(false);
    expect(webmail({ NEWGATE_WEBMAIL: 'true' })).toBe(true);
  });

  it.each(['yes', '1', 'true\nfalse', 'true,"sourceUrl":"x"'])(
    'refuses to start with NEWGATE_WEBMAIL=%j',
    (value) => {
      const result = start({ ...VALID, NEWGATE_WEBMAIL: value });
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('NEWGATE_WEBMAIL');
      expect(result.config).toBeUndefined();
    },
  );

  it('writes config.json and the CSP, then starts Caddy', () => {
    const run = start(VALID);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.config ?? '')).toEqual({
      oidcIssuer: VALID.NEWGATE_OIDC_ISSUER,
      oidcClientId: 'newgate-web',
      sourceUrl: VALID.NEWGATE_SOURCE_URL,
      contentOrigin: '',
      webmail: false,
    });
    // Sans webmail ni éditeur, aucune de leurs origines dans la CSP.
    expect(run.csp).toBe(
      "default-src 'self'; frame-src 'self' https://auth.example.org; form-action 'self' https://auth.example.org",
    );
    expect(run.args).toContain('run --config /etc/caddy/Caddyfile');
  });

  it('adds the content origin of the messages to the CSP when there is one (D-77)', () => {
    const run = start({ ...VALID, NEWGATE_CONTENT_ORIGIN: 'https://content.example.org' });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.config ?? '')).toMatchObject({
      contentOrigin: 'https://content.example.org',
      webmail: false,
    });
    expect(run.csp).toContain(
      "frame-src 'self' https://auth.example.org https://content.example.org;",
    );
  });

  it('adds the editor origin to the CSP and serves its site when there is one (D-85)', () => {
    const run = start({ ...VALID, ...OFFICE_ENV });
    expect(run.args).toContain('run --config /etc/caddy/office.Caddyfile');
    expect(run.status).toBe(0);
    expect(run.csp).toBe(
      "default-src 'self'; frame-src 'self' https://auth.example.org https://office.example.org; " +
        "form-action 'self' https://auth.example.org https://office.example.org",
    );
  });

  it.each(Object.keys(OFFICE_ENV))('wants the whole editor configuration: %s missing', (name) => {
    const run = start({ ...VALID, ...OFFICE_ENV, [name]: '' });
    expect(run.status).toBe(1);
    expect(run.output).toContain(name);
    expect(run.args).toBeUndefined();
  });

  it.each([
    ['without editor', {}, '/etc/caddy/Caddyfile'],
    ['with the editor', OFFICE_ENV, '/etc/caddy/office.Caddyfile'],
  ])('serves the viewer pages on 8082 with both origins, %s (D-95)', (_name, office, base) => {
    const run = start({ ...VALID, ...office, ...VIEWER_ENV });
    expect(run.status).toBe(0);
    expect(run.args).toContain(`run --config ${run.dir}/run/Caddyfile`);
    expect(run.caddyfile).toBe(`import ${base}\nimport /etc/caddy/content.Caddyfile\n`);
    expect(run.viewerCsp).toBe(
      'connect-src https://content.example.org/d https://content.example.org/v/; ' +
        'frame-ancestors https://app.example.org',
    );
    expect(run.page).toBe('<meta content="https://app.example.org">\n');
  });

  it.each([
    ['NEWGATE_APP_ORIGIN', { NEWGATE_CONTENT_ORIGIN: VIEWER_ENV.NEWGATE_CONTENT_ORIGIN }],
    ['NEWGATE_CONTENT_ORIGIN', { NEWGATE_APP_ORIGIN: VIEWER_ENV.NEWGATE_APP_ORIGIN }],
  ])('serves no viewer page without %s', (_name, env) => {
    const run = start({ ...VALID, ...env });
    expect(run.status).toBe(0);
    expect(run.args).toContain('run --config /etc/caddy/Caddyfile');
    expect(run.caddyfile).toBeUndefined();
    expect(run.page).toBeUndefined();
  });

  it('refuses an app origin equal to the content origin: the pages would run next to the app', () => {
    const run = start({
      ...VALID,
      ...VIEWER_ENV,
      NEWGATE_APP_ORIGIN: 'https://content.example.org',
    });
    expect(run.status).toBe(1);
    expect(run.output).toContain('NEWGATE_CONTENT_ORIGIN');
    expect(run.args).toBeUndefined();
  });

  it.each([
    ['https://content.example.org:443', 'https://content.example.org'],
    ['https://content.example.org', 'https://content.example.org:443'],
    ['https://content.example.org:0443', 'https://content.example.org'],
  ])('knows that %s and %s are one origin', (app, content) => {
    const run = start({ ...VALID, NEWGATE_APP_ORIGIN: app, NEWGATE_CONTENT_ORIGIN: content });
    expect(run.status).toBe(1);
    expect(run.output).toContain('NEWGATE_CONTENT_ORIGIN');
    expect(run.args).toBeUndefined();
  });

  it('keeps two ports of one host apart', () => {
    const run = start({
      ...VALID,
      NEWGATE_APP_ORIGIN: 'https://a.example.org:8443',
      NEWGATE_CONTENT_ORIGIN: 'https://a.example.org',
    });
    expect(run.status).toBe(0);
  });

  it.each(['__NEWGATE_APP_ORIGIN__', '__NEWGATE_CONTENT_ORIGIN__'])(
    'refuses a viewer CSP template without %s',
    (token) => {
      const run = start(
        { ...VALID, ...VIEWER_ENV },
        { viewerTemplate: VIEWER_TEMPLATE.replaceAll(token, 'https://fixed.example.org') },
      );
      expect(run.status).toBe(1);
      expect(run.output).toContain('viewer-csp.template');
      expect(run.args).toBeUndefined();
    },
  );

  it('accepts an empty source URL and a custom client id', () => {
    const run = start({ ...VALID, NEWGATE_SOURCE_URL: '', NEWGATE_OIDC_CLIENT_ID: 'web-1' });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.config ?? '')).toMatchObject({ oidcClientId: 'web-1', sourceUrl: '' });
  });

  it.each([
    ['NEWGATE_OIDC_ISSUER', undefined],
    ['NEWGATE_OIDC_ISSUER', 'http://auth.example.org/realms/newgate'],
    ['NEWGATE_OIDC_ISSUER', 'https://auth.example.org/realms/"x'],
    ['NEWGATE_OIDC_ORIGIN', undefined],
    ['NEWGATE_OIDC_ORIGIN', "https://auth.example.org; script-src 'unsafe-inline'"],
    ['NEWGATE_OIDC_ORIGIN', 'https://*.example.org'],
    ['NEWGATE_OIDC_ORIGIN', 'https://other.example.org'],
    ['NEWGATE_OIDC_CLIENT_ID', 'a b'],
    ['NEWGATE_SOURCE_URL', 'javascript:alert(1)'],
    ['NEWGATE_CONTENT_ORIGIN', 'https://content.example.org; script-src *'],
    ['NEWGATE_CONTENT_ORIGIN', 'https://content.example.org/m'],
    ['NEWGATE_OFFICE_ORIGIN', 'https://office.example.org; script-src *'],
    ['NEWGATE_OFFICE_ORIGIN', 'https://office.example.org/browser'],
    ['NEWGATE_APP_ORIGIN', 'https://app.example.org { respond 200 }'],
    ['NEWGATE_APP_ORIGIN', 'http://app.example.org'],
    ['NEWGATE_OFFICE_UPSTREAM', 'http://newgate-collabora:9980'],
    ['NEWGATE_OFFICE_UPSTREAM', 'newgate-collabora'],
    ['NEWGATE_OFFICE_RELAY_UPSTREAM', undefined],
    ['NEWGATE_OFFICE_RELAY_UPSTREAM', 'http://newgate-core:3000'],
    ['NEWGATE_OFFICE_RELAY_UPSTREAM', 'newgate-core:3000\nbogus'],
    ['NEWGATE_OFFICE_UPSTREAM', 'newgate-collabora:9980 other:80'],
    // Une ligne valable ne rachète pas les autres : Caddy lirait la seconde comme une directive.
    ['NEWGATE_OFFICE_UPSTREAM', 'newgate-collabora:9980\nbogus'],
    ['NEWGATE_OFFICE_UPSTREAM', 'newgate-collabora:9980\n'],
    ['NEWGATE_OFFICE_ORIGIN', 'https://office.example.org\nx'],
    ['NEWGATE_APP_ORIGIN', 'x\nhttps://app.example.org'],
    ['NEWGATE_OIDC_ISSUER', 'https://auth.example.org/realms/newgate\nx'],
    ['NEWGATE_OIDC_ORIGIN', 'https://auth.example.org\nx'],
    ['NEWGATE_OIDC_CLIENT_ID', 'web\nx'],
    ['NEWGATE_SOURCE_URL', 'https://code.example.org\nx'],
    ['NEWGATE_CONTENT_ORIGIN', 'https://content.example.org\nx'],
  ])('refuses %s = %j before starting Caddy', (name, value) => {
    const all = /OFFICE|APP/.test(name) ? { ...VALID, ...OFFICE_ENV } : VALID;
    const others = Object.entries(all).filter(([key]) => key !== name);
    const env = Object.fromEntries(value === undefined ? others : [...others, [name, value]]);
    const run = start(env);
    expect(run.status).toBe(1);
    expect(run.output).toContain(name);
    expect(run.args).toBeUndefined();
    expect(run.config).toBeUndefined();
  });
});

describe('viewer pages', () => {
  // Une page construite mais oubliée ici répondrait 404 sur l'instance, et seulement là.
  it('are the same in the build, in the start script and in Caddy', () => {
    const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8');
    const pages = (text: string | undefined) =>
      [...(text ?? '').matchAll(/(\w+)\.html/g)].map(([, name]) => name).sort();
    const built = pages(/input: \{[^}]*\}/.exec(read('apps', 'web', 'vite.viewer.config.ts'))?.[0]);
    expect(built).toContain('pdf');
    expect(pages(/for page in .*/.exec(readFileSync(SCRIPT, 'utf8'))?.[0])).toEqual(built);
    const caddy = read('infra', 'services', 'caddy', 'web-content.Caddyfile');
    expect(pages(/@pages path .*/.exec(caddy)?.[0])).toEqual(built);
  });
});
