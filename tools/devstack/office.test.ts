// Collabora dans la pile de dev (tâche 4 du plan 2.3, D-84, D-85).
import { execFileSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { COMPOSE_FILE, dev, ROOT } from './dev-env.ts';
import {
  ALLOWLIST_FILE,
  COLLABORA_IMAGE,
  COLLABORA_PARAMS,
  collaboraParams,
  DEV_OFFICE,
  ensureProofKey,
  officeProbes,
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
}

const compose = parse(
  readFileSync(COMPOSE_FILE, 'utf8').replaceAll('${NEWGATE_HTTPS_PORT:-443}', dev.httpsPort),
) as { services: Record<string, Service> };
const caddyImage = compose.services.caddy?.image ?? '';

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
    expect(service?.tmpfs?.map((entry) => entry.split(':')[0])).toEqual([
      '/tmp',
      '/opt/cool/child-roots',
      '/opt/cool/cache',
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

  it('refuses a path that is not a file instead of starting without a key', () => {
    const file = join(dir, 'directory');
    mkdirSync(file);
    expect(() => ensureProofKey(file)).toThrow(/proof key/);
  });
});

/** Réponse à un GET dont le chemin part tel quel, sans la normalisation de `fetch`. */
function rawGet(port: number, path: string): Promise<{ status: number; csp: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path }, (res) => {
      res.resume();
      resolve({
        status: res.statusCode ?? 0,
        csp: String(res.headers['content-security-policy'] ?? ''),
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('allowlist.caddy', () => {
  let dir: string;
  let container = '';
  let port = 0;
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

  // Le vrai Caddy, devant un faux éditeur qui répond 200 à tout : un 404 ne peut venir que de la liste.
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'newgate-allowlist-'));
    const csp = [
      "default-src 'none'",
      'frame-ancestors https://app.example.org 127.0.0.1:* core:*',
      "img-src 'self' data: https://www.collaboraoffice.com",
      "connect-src 'self' https://www.zotero.org https://api.zotero.org wss://office.example.org",
      "frame-src 'self' https://rating.collaboraonline.com blob:",
    ].join('; ');
    writeFileSync(
      join(dir, 'Caddyfile'),
      `{
	admin off
	auto_https off
}
:8080 {
	import /etc/caddy/allowlist.caddy 127.0.0.1:9980 https://app.example.org
}
http://127.0.0.1:9980 {
	header Content-Security-Policy "${csp}"
	respond 200
}
`,
    );
    container = docker(
      ...['run', '-d', '--rm', '-p', '127.0.0.1::8080', '-m', '128m'],
      ...['-v', `${join(dir, 'Caddyfile')}:/etc/caddy/Caddyfile:ro`],
      ...['-v', `${ALLOWLIST_FILE}:/etc/caddy/allowlist.caddy:ro`],
      caddyImage,
    );
    port = Number(docker('port', container, '8080/tcp').split(':').at(-1));
    await vi.waitFor(() => rawGet(port, '/'), { timeout: 20_000, interval: 100 });
  }, 60_000);

  afterAll(() => {
    if (container !== '') docker('rm', '-f', container);
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens the editor only', async () => {
    const wrong: string[] = [];
    for (const probe of officeProbes('', '38e5d6ebeb')) {
      const { status } = await rawGet(port, probe.url);
      // Le faux éditeur répond 200 à la WebSocket ; 101 est vérifié contre le vrai (smoke.ts).
      if (status !== probe.expect) wrong.push(`${probe.url} → ${String(status)}`);
    }
    expect(wrong).toEqual([]);
    expect((await rawGet(port, '/cool/ws?WOPISrc=http%3A%2F%2Fcore%2Fwopi')).status).toBe(200);
  });

  it('lets only the app frame the editor, and the editor reach no other site', async () => {
    const { csp } = await rawGet(port, '/browser/38e5d6ebeb/cool.html');
    expect(csp.split('; ')).toEqual([
      "default-src 'none'",
      'frame-ancestors https://app.example.org',
      "img-src 'self' data:",
      "connect-src 'self' wss://office.example.org",
      "frame-src 'self' blob:",
    ]);
  });
});
