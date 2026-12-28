// Collabora dans la pile de dev (tâche 4 du plan 2.3, D-84, D-85).
import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as connectTls } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { COMPOSE_FILE, dev, devAppEnv, ROOT } from './dev-env.ts';
import {
  ALLOWLIST_FILE,
  COLLABORA_IMAGE,
  COLLABORA_PARAMS,
  collaboraParams,
  DEV_OFFICE,
  ensureProofKey,
  failedOfficeProbes,
  officeProbes,
  sendOfficeProbe,
  websocketHeaders,
} from './office.ts';

interface Service {
  image: string;
  profiles?: string[];
  command?: string[];
  ports?: string[];
  user?: string;
  cap_add?: string[];
  cap_drop?: string[];
  privileged?: boolean;
  security_opt?: string[];
  read_only?: boolean;
  tmpfs?: string[];
  pids_limit?: number;
  mem_limit?: string;
  memswap_limit?: string;
  cpus?: number;
  volumes?: unknown[];
}

const compose = parse(
  readFileSync(COMPOSE_FILE, 'utf8').replaceAll('${NEWGATE_HTTPS_PORT:-443}', dev.httpsPort),
) as { services: Record<string, Service> };
const caddyImage = compose.services.caddy?.image ?? '';

describe('devAppEnv', () => {
  it('plugs core into the editor of the stack', () => {
    const env = devAppEnv();
    const port = dev.httpsPort === '443' ? '' : `:${dev.httpsPort}`;
    expect(env.NEWGATE_OFFICE_PUBLIC_URL).toBe(`https://office.newgate.localhost${port}`);
    expect(env.NEWGATE_OFFICE_INTERNAL_URL).toBe(DEV_OFFICE.internalUrl);
    expect(env.NEWGATE_OFFICE_WOPI_URL).toBe(DEV_OFFICE.site.wopiUrl);
  });
});

describe('dev.yml', () => {
  const service = compose.services.collabora;

  it('cites the same image and the same parameters as office.ts', () => {
    expect(COLLABORA_IMAGE).toMatch(/^collabora\/code@sha256:[0-9a-f]{64}$/);
    expect(service?.image).toBe(COLLABORA_IMAGE);
    expect(service?.command).toEqual(collaboraParams(DEV_OFFICE.site));
  });

  it('starts the editor only on demand, without any privilege, under a memory limit', () => {
    expect(service?.profiles).toEqual(['office']);
    expect(service?.cap_drop).toEqual(['ALL']);
    expect(service?.cap_add).toBeUndefined();
    expect(service?.privileged).toBeUndefined();
    expect(service?.user).toBeUndefined();
    expect(service?.security_opt).toEqual(['no-new-privileges:true']);
    expect(service?.read_only).toBe(true);
    expect(service?.pids_limit).toBe(512);
    // Même valeur pour les deux : pas d'échange sur disque en plus de la mémoire.
    expect([service?.mem_limit, service?.memswap_limit]).toEqual(['1536m', '1536m']);
    expect(service?.cpus).toBe(4);
    // À l'utilisateur de l'image (1001) ; seuls les espaces des documents ont besoin d'`exec`.
    expect(service?.tmpfs).toEqual([
      '/tmp:uid=1001,gid=1001',
      '/opt/cool/child-roots:exec,uid=1001,gid=1001',
      '/opt/cool/cache:uid=1001,gid=1001',
    ]);
  });

  it('mounts the proof key read-only, and does not start without it', () => {
    expect(service?.volumes).toEqual([
      {
        type: 'bind',
        source: './.local/office/proof_key',
        target: '/etc/coolwsd/proof_key',
        read_only: true,
        bind: { create_host_path: false },
      },
    ]);
  });

  it('is stopped by pnpm dev:infra:down and absent from pnpm dev:infra', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['dev:infra:down']).toContain('--profile office');
    expect(scripts['dev:infra']).not.toContain('office');
  });
});

describe('collaboraParams', () => {
  const params = collaboraParams({
    appOrigin: 'https://app.example.org',
    publicHost: 'office.example.org',
    wopiUrl: 'http://core:3000',
    listen: 'any',
  });

  it('keeps every fixed setting and adds what depends on the site', () => {
    expect(params.slice(0, COLLABORA_PARAMS.length)).toEqual(COLLABORA_PARAMS);
    expect(params.slice(COLLABORA_PARAMS.length)).toEqual([
      '--o:net.listen=any',
      '--o:server_name=office.example.org',
      '--o:net.content_security_policy=frame-ancestors https://app.example.org',
      '--o:storage.wopi.alias_groups.group[0].host=http://core:3000',
      '--o:storage.wopi.alias_groups.group[0].host[@allow]=true',
    ]);
    expect(COLLABORA_PARAMS.join(' ')).not.toMatch(/localhost|127\.0\.0\.1/);
  });

  it('never loosens the isolation of documents', () => {
    expect(params.join(' ')).not.toMatch(/security\.(capabilities|seccomp)/);
    expect(params).toContain('--o:security.enable_macros_execution=false');
    // En mode « first », le premier hôte WOPI venu deviendrait l'hôte de confiance.
    expect(params).toContain('--o:storage.wopi.alias_groups[@mode]=groups');
  });
});

describe('ensureProofKey', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'newgate-office-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the proof key once, in a private directory, and never overwrites it', () => {
    const file = join(dir, 'office', 'proof_key');
    expect(ensureProofKey(file)).toBe(true);
    const pem = readFileSync(file, 'utf8');
    const key = createPrivateKey(pem);
    expect(key.asymmetricKeyType).toBe('rsa');
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
    // Lisible par l'utilisateur 1001 du conteneur ; le dossier, lui, est fermé aux autres comptes.
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(statSync(join(dir, 'office')).mode & 0o777).toBe(0o700);

    expect(ensureProofKey(file)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(pem);
  });

  it.each(['', '-----BEGIN RSA PRIVATE KEY-----\nMIIEow'])(
    'refuses an empty or truncated key, without overwriting it (%j)',
    (content) => {
      const file = join(dir, 'broken_key');
      writeFileSync(file, content);
      expect(() => ensureProofKey(file)).toThrow(/proof key/);
      expect(readFileSync(file, 'utf8')).toBe(content);
    },
  );

  it('leaves no partial file next to the key', () => {
    const file = join(dir, 'alone', 'proof_key');
    ensureProofKey(file);
    expect(readdirSync(join(dir, 'alone'))).toEqual(['proof_key']);
  });

  it('refuses a path that is not a file instead of starting without a key', () => {
    const file = join(dir, 'directory');
    mkdirSync(file);
    expect(() => ensureProofKey(file)).toThrow(/proof key/);
  });
});

describe('allowlist.caddy', () => {
  const version = '38e5d6ebeb';
  const origin = 'https://office.example.org';
  const secret = 'dev-secret-token';
  let dir: string;
  let container = '';
  const ports: Record<string, number> = {};
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const get = (site: string, path: string) =>
    fetch(`http://127.0.0.1:${String(ports[site])}${path}`);

  // Le vrai Caddy, devant un faux éditeur qui répond 200 à tout : un refus ne peut venir que de la
  // liste. Deux autres sites : un éditeur sans CSP, et un éditeur arrêté.
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'newgate-allowlist-'));
    const csp = [
      "default-src 'none'",
      'frame-ancestors https://app.example.org 127.0.0.1:* core:*',
      "img-src 'self' data: https://www.collaboraoffice.com",
      "connect-src 'self' https://www.zotero.org https://api.zotero.org wss://office.example.org",
      "frame-src 'self' https://rating.collaboraonline.com blob:",
    ].join('; ');
    const site = (port: number, upstream: number, relay = upstream) => `:${String(port)} {
	import /etc/caddy/allowlist.caddy 127.0.0.1:${String(upstream)} https://app.example.org 127.0.0.1:${String(relay)}
}
`;
    writeFileSync(
      join(dir, 'Caddyfile'),
      `{
	admin off
	auto_https off
}
${site(8080, 9980)}${site(8081, 9981)}${site(8082, 9)}${site(8083, 9980, 9982)}
http://127.0.0.1:9980 {
	header Content-Security-Policy "${csp}"
	header Cache-Control "max-age=11059200"
	respond 200
}
http://127.0.0.1:9981 {
	respond 200
}
http://127.0.0.1:9982 {
	respond 418
}
`,
    );
    container = docker(
      ...['run', '-d', '--rm', '-m', '128m'],
      ...['-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081', '-p', '127.0.0.1::8082'],
      ...['-p', '127.0.0.1::8083'],
      ...['-v', `${join(dir, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`],
      ...['-v', `${ALLOWLIST_FILE}:/etc/caddy/allowlist.caddy:ro`],
      caddyImage,
    );
    for (const [name, port] of Object.entries({
      editor: 8080,
      withoutCsp: 8081,
      down: 8082,
      relayed: 8083,
    })) {
      ports[name] = Number(
        docker('port', container, `${String(port)}/tcp`)
          .split(':')
          .at(-1),
      );
    }
    await vi.waitFor(() => get('editor', '/'), { timeout: 20_000, interval: 100 });
  }, 60_000);

  afterAll(() => {
    if (container !== '') docker('rm', '-f', container);
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens the editor only', async () => {
    const target = { host: '127.0.0.1', port: ports.editor };
    expect(await failedOfficeProbes(request, target, officeProbes(version, origin))).toEqual([]);
  });

  it('hands the WebSocket, and nothing else, to core', async () => {
    const target = { host: '127.0.0.1', port: ports.relayed };
    const probes = officeProbes(version, origin);
    const socket = probes.filter((p) => p.expect === 403);
    expect(socket).toHaveLength(1);
    for (const probe of socket) expect(await sendOfficeProbe(request, target, probe)).toBe(418);
    const others = probes.filter((p) => p.expect !== 403);
    expect(await failedOfficeProbes(request, target, others)).toEqual([]);
  });

  it('serves the copy of a document without letting any cache or browser reinterpret it', async () => {
    const copy = officeProbes(version, origin).find((p) => p.method === 'GET' && p.expect === 400);
    const response = await get('editor', copy?.path ?? '');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each([
    ['/cool/clipboard', 'GET'],
    ['cool-help.html', 'GET'],
  ])('never lets a browser run what it reads from %s', async (part, method) => {
    const probe = officeProbes(version, origin).find(
      (p) => p.method === method && p.path.includes(part) && [200, 400].includes(p.expect),
    );
    const { headers, status } = await get('editor', probe?.path ?? '');
    expect(status).toBe(200);
    expect(headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('cache-control')).toBe('no-store');
  });

  it('lets the editor reach no other site', async () => {
    const response = await get('editor', `/browser/${version}/cool.html`);
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("connect-src 'self' wss://office.example.org;");
    expect(csp).toContain("img-src 'self' data:;");
    expect(csp).not.toMatch(/zotero|collabora/);
  });

  // Plusieurs en-têtes s'additionnent : le navigateur exige que chacun admette la page parente.
  it.each(['editor', 'withoutCsp'])('lets only the app frame the editor (%s)', async (site) => {
    const response = await get(site, `/browser/${version}/cool.html`);
    const policies = (response.headers.get('content-security-policy') ?? '').split(', ');
    expect(policies).toContain('frame-ancestors https://app.example.org');
  });

  it('keeps the edit token out of the log when the editor is down', async () => {
    for (const [path, headers] of [
      [`/cool/ws?access_token=${secret}`, websocketHeaders(origin)],
      [`/browser/${version}/cool.html?access_token=${secret}`, {}],
    ] as const) {
      const target = { host: '127.0.0.1', port: ports.down };
      const probe = { method: 'GET', path, headers, expect: 404 } as const;
      expect(await sendOfficeProbe(request, target, probe)).toBe(502);
    }
    expect((await get('down', `/browser/${version}/cool.html`)).headers.get('server')).toBeNull();
    const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8' });
    expect(logs.stderr).toContain('server running');
    expect(logs.stdout + logs.stderr).not.toContain(secret);
  });
});

// Caddy avertit d'une réponse coupée en route en y joignant la demande, adresse et en-têtes compris. Les
// deux vraies configurations, devant un faux éditeur qui se tait ou coupe au milieu de sa réponse.
describe.each([
  {
    name: 'web image',
    files: { 'web.Caddyfile': 'Caddyfile', 'web-office.Caddyfile': 'office.Caddyfile' },
    main: 'office.Caddyfile',
    port: 8081,
    send: request,
    target: {},
    upstreams: ['{$NEWGATE_OFFICE_UPSTREAM}', '{$NEWGATE_OFFICE_RELAY_UPSTREAM}'],
  },
  {
    name: 'dev stack',
    files: { Caddyfile: 'Caddyfile' },
    main: 'Caddyfile',
    port: 443,
    send: httpsRequest,
    // Boucle locale vers un Caddy jetable, dont l'AC interne n'existe que le temps du test.
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    target: { servername: 'office.newgate.localhost', rejectUnauthorized: false },
    upstreams: ['127.0.0.1:9980', '127.0.0.1:3000'],
  },
])(
  'log of Caddy when an answer is cut ($name)',
  ({ files, main, port, send, target, upstreams }) => {
    const TOKEN = 'dev-secret-token';
    const TAG = '0123456789ABCDEF';
    const WOPI_SRC =
      'http%3A%2F%2Fnewgate-core%3A3000%2Fwopi%2Ffiles%2F00000000-0000-7000-8000-000000000000';
    const socket = `/cool/ws?WOPISrc=${WOPI_SRC}&access_token=${TOKEN}`;
    const clipboard = `/cool/clipboard?WOPISrc=${WOPI_SRC}&ServerId=A0B1C2D3&ViewId=4&Tag=${TAG}`;
    const host = 'office.newgate.localhost';
    let dir: string;
    let editor: Server;
    let container = '';
    let published = 0;
    let cut = false;

    const logs = () => {
      const { stdout, stderr } = spawnSync('docker', ['logs', container], { encoding: 'utf8' });
      return stdout + stderr;
    };
    const warnings = () => logs().split('aborting with incomplete response').length - 1;
    /** Demande dont la réponse s'arrête au milieu : coupée par l'éditeur, ou par le navigateur. */
    const interrupted = (path: string, headers: Record<string, string>) =>
      new Promise<void>((resolve, reject) => {
        const secrets = { referer: `https://${host}${path}`, cookie: `k=${TOKEN}`, 'x-tag': TAG };
        const req = send({
          ...{ host: '127.0.0.1', port: published, path, ...target },
          headers: { host, ...headers, ...secrets },
        });
        req.on('response', (res) => {
          res.on('error', () => undefined);
          res.on('close', resolve);
          res.once('data', () => {
            if (!cut) req.destroy();
          });
        });
        req.on('error', (error) => {
          if (!req.destroyed) reject(error);
        });
        req.end();
      });

    const handshake = () =>
      new Promise<void>((resolve, reject) => {
        const socket = connectTls({ host: '127.0.0.1', port: published, ...target }, () => {
          socket.destroy();
          resolve();
        });
        socket.on('error', reject);
      });

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'newgate-caddy-log-'));
      // Prise Unix : joignable du conteneur quel que soit le pare-feu du poste.
      editor = createServer((client) => {
        client.on('error', () => undefined);
        client.once('data', () => {
          client.write('HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\ndébut');
          if (cut) setTimeout(() => client.destroy(), 50);
          else setInterval(() => client.write('x'.repeat(100)), 20).unref();
        });
      });
      await new Promise<void>((resolve) => editor.listen(join(dir, 'editor.sock'), resolve));
      chmodSync(join(dir, 'editor.sock'), 0o777);
      for (const [from, to] of Object.entries(files)) {
        const source = readFileSync(join(ROOT, 'infra', 'services', 'caddy', from), 'utf8');
        const text = upstreams
          .reduce((t, upstream) => t.replaceAll(upstream, 'unix//etc/caddy/editor.sock'), source)
          .replace('default_bind 127.0.0.1', 'default_bind 0.0.0.0');
        writeFileSync(join(dir, to), text);
      }
      writeFileSync(join(dir, 'allowlist.caddy'), readFileSync(ALLOWLIST_FILE, 'utf8'));
      container = execFileSync(
        'docker',
        [
          ...['run', '-d', '--rm', '-m', '128m', '-p', `127.0.0.1::${String(port)}`],
          ...['-e', 'NEWGATE_CSP=x', '-e', 'NEWGATE_APP_ORIGIN=https://app.example.org'],
          ...['-v', `${dir}:/etc/caddy`, caddyImage],
          ...['caddy', 'run', '--config', `/etc/caddy/${main}`, '--adapter', 'caddyfile'],
        ],
        { encoding: 'utf8' },
      ).trim();
      published = Number(
        execFileSync('docker', ['port', container, `${String(port)}/tcp`], { encoding: 'utf8' })
          .trim()
          .split(':')
          .at(-1),
      );
      await vi.waitFor(
        () => {
          expect(logs()).toContain('serving initial configuration');
        },
        {
          timeout: 20_000,
          interval: 100,
        },
      );
      // Caddy fabrique son certificat après ce message : jusque-là, il refuse toute connexion TLS.
      if (send === httpsRequest) await vi.waitFor(handshake, { timeout: 20_000, interval: 100 });
    }, 60_000);

    afterAll(() => {
      if (container !== '') spawnSync('docker', ['rm', '-f', container]);
      editor.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      ['the editor', 'WebSocket', socket, websocketHeaders(`https://${host}`)],
      ['the editor', 'clipboard', clipboard, {}],
      ['the browser', 'WebSocket', socket, websocketHeaders(`https://${host}`)],
      ['the browser', 'clipboard', clipboard, {}],
    ])(
      'keeps the token and the clipboard key out, cut by %s (%s)',
      async (by, _, path, headers) => {
        cut = by === 'the editor';
        const before = warnings();
        await interrupted(path, headers);
        // L'avertissement est bien écrit : sans lui, son silence ne prouverait rien.
        await vi.waitFor(
          () => {
            expect(warnings()).toBeGreaterThan(before);
          },
          { timeout: 5_000 },
        );
        const text = logs();
        for (const secret of [TOKEN, TAG, 'WOPISrc', '/cool/']) expect(text).not.toContain(secret);
      },
    );
  },
);
