// Antivirus dans la stack d'instance (D-88, D-91) : services clamd et freshclam, réseaux scan et scan-out,
// pare-feu de scan-out chargé pour de vrai dans un espace réseau isolé, scan-host.sh (unités, santé, redémarrage
// de clamd) avec docker factice, et sonde canari.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CLAMD_ENTRYPOINT, CLAMD_SETTINGS, CLAMD_USER, eicar } from '@newgate/testing';
import { CLAMAV_IMAGE, parseClamdConf } from '../../devstack/clamav.ts';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance, withOffice } from './fixtures.ts';
import { loadTemplates, renderStack, type Release } from './render.ts';
import { renderScanFirewall } from './scan-out.ts';

const RELEASE: Release = {
  commit: '0123456789abcdef0123456789abcdef01234567',
  digests: {
    core: `sha256:${'a'.repeat(64)}`,
    worker: `sha256:${'b'.repeat(64)}`,
    web: `sha256:${'c'.repeat(64)}`,
    stalwart: `sha256:${'d'.repeat(64)}`,
  },
};
const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVICE_DIR = join(ROOT, 'infra', 'services', 'clamav');

interface Service {
  image: string;
  container_name?: string;
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  mem_limit?: string;
  memswap_limit?: string;
  cpus?: number;
  pids_limit?: number;
  restart?: string;
  tmpfs?: string[];
  volumes?: string[];
  networks?: string[] | Record<string, { ipv4_address?: string } | null>;
  labels?: Record<string, string>;
  depends_on?: Record<string, unknown>;
  environment?: Record<string, string>;
  env_file?: string[];
  entrypoint?: string[];
  command?: string[];
  dns?: string[];
  healthcheck?: { test: string[]; start_period?: string };
  logging?: unknown;
}
interface Compose {
  services: Record<string, Service>;
  networks: Record<string, Record<string, unknown>>;
  volumes?: Record<string, Record<string, unknown> | null>;
}

function render(raw: Record<string, unknown> = exampleInstance()) {
  const instance = parseInstance(raw);
  const files = renderStack(instance, RELEASE, '2026-12-22', loadTemplates());
  const compose = parse(files['compose.yaml']) as Compose;
  const service = (name: string) => {
    const found = compose.services[name];
    if (!found) throw new Error(`service ${name} absent`);
    return found;
  };
  return { instance, files, compose, service };
}
const base = render();
const memberOf = (compose: Compose, network: string) =>
  Object.entries(compose.services)
    .filter(([, s]) =>
      Array.isArray(s.networks)
        ? s.networks.includes(network)
        : Object.keys(s.networks ?? {}).includes(network),
    )
    .map(([name]) => name)
    .sort();
const settings = (text: string) => parseClamdConf(text);

describe('clamd (D-88)', () => {
  const clamd = base.service('clamd');

  it('runs the official image pinned by digest, without root, read-only and without capability', () => {
    expect(clamd.image).toBe(CLAMAV_IMAGE);
    expect(clamd.image).toMatch(/^clamav\/clamav:[\d.]+_base@sha256:[0-9a-f]{64}$/);
    expect(base.files['compose.yaml']).toMatch(
      new RegExp(`image: ${CLAMAV_IMAGE.replace(/[.]/g, '\\.')} {2}# figé le 2026-12-22\\n`),
    );
    expect(clamd).toMatchObject({
      container_name: 'newgate-clamd',
      user: CLAMD_USER,
      read_only: true,
      cap_drop: ['ALL'],
      restart: 'unless-stopped',
    });
    expect(clamd.security_opt).toContain('no-new-privileges:true');
  });

  it('empties its temporary folder at every start, as in the development stack', () => {
    expect(clamd.entrypoint).toEqual([...CLAMD_ENTRYPOINT]);
    expect(clamd.entrypoint?.join(' ')).toContain('find /var/log/clamav -mindepth 1 -delete');
  });

  it('sits on the internal scan network only, with no router and no published port', () => {
    expect(clamd.networks).toEqual(['scan']);
    expect(Object.keys(clamd.labels ?? {})).toEqual(['newgate.config-sha256']);
    expect(base.compose.networks.scan).toEqual({ internal: true });
    expect(JSON.stringify(clamd)).not.toMatch(/traefik|ports|network_mode/);
  });

  it('reads the signatures read-only, and keeps its temporary files on a disk volume of its own', () => {
    expect(clamd.volumes).toEqual([
      './clamd.conf:/etc/clamav/clamd.conf:ro',
      'clamav-db:/var/lib/clamav:ro',
      'clamd-tmp:/var/log/clamav',
      './canary.sh:/usr/local/bin/canary.sh:ro',
    ]);
    // Un tmpfs compterait dans la mémoire : INSTREAM recopie tout le flux avant de l'analyser.
    expect(clamd.tmpfs).toBeUndefined();
    expect(base.files['compose.yaml']).not.toMatch(/tmpfs:\n\s+- \/var\/log\/clamav/);
    // Volumes nommés, hors du dossier de données : la sauvegarde (restic sur data) ne les prend pas.
    expect(Object.keys(base.compose.volumes ?? {}).sort()).toEqual(['clamav-db', 'clamd-tmp']);
    expect(base.compose.volumes?.['clamav-db']).toEqual({ name: 'newgate-clamav-db' });
    for (const volume of clamd.volumes ?? []) {
      expect(volume.startsWith(base.instance.paths.data)).toBe(false);
    }
  });

  it('is limited to one core, the memory of the instance, few processes and a bounded log', () => {
    expect(clamd.cpus).toBe(1);
    expect(clamd.mem_limit).toBe(base.instance.memory.clamd);
    expect(clamd.mem_limit).toBe('1536m');
    // Égal à mem_limit : pas d'échange sur disque en plus.
    expect(clamd.memswap_limit).toBe(clamd.mem_limit);
    expect(clamd.pids_limit).toBeGreaterThan(0);
    expect(clamd.pids_limit).toBeLessThanOrEqual(200);
    expect(clamd.logging).toEqual({
      driver: 'json-file',
      options: { 'max-size': '10m', 'max-file': '3' },
    });
    const bigger = render({ ...exampleInstance(), memory: { clamd: '2g' } });
    expect(bigger.service('clamd').mem_limit).toBe('2g');
    expect(bigger.service('clamd').memswap_limit).toBe('2g');
  });

  it('is healthy only when it detects an EICAR assembled at run time, never on PING', () => {
    const probe = clamd.healthcheck?.test ?? [];
    expect(probe).toEqual(['CMD', 'sh', '/usr/local/bin/canary.sh']);
    expect(clamd.healthcheck?.start_period).toMatch(/^\d+s$/);
    expect(Number.parseInt(clamd.healthcheck?.start_period ?? '0', 10)).toBeGreaterThanOrEqual(120);
    expect(base.files['canary.sh']).not.toMatch(/PING|VERSION/);
  });

  it('uses the settings of D-88: the file is the one the tests and the dev stack read', () => {
    const conf = base.files['clamd.conf'];
    expect(conf).toBe(readFileSync(join(SERVICE_DIR, 'clamd.conf'), 'utf8'));
    expect(settings(conf)).toEqual(CLAMD_SETTINGS);
    const text = conf
      .split('\n')
      .filter((l) => !l.startsWith('#'))
      .join('\n');
    expect(text).not.toMatch(/VirusEvent|OnAccess/);
    expect(settings(conf).BytecodeUnsigned).toBe('no');
    expect(settings(conf).ConcurrentDatabaseReload).toBe('no');
    // Sans lui, un PNG géant de quelques Kio fait tuer clamd faute de mémoire.
    expect(settings(conf).ScanImageFuzzyHash).toBe('no');
  });

  it('is started by nobody: no service waits for it, and the worker does not die with it', () => {
    for (const [name, service] of Object.entries(base.compose.services)) {
      expect(Object.keys(service.depends_on ?? {}), name).not.toContain('clamd');
    }
  });
});

describe('freshclam (D-88)', () => {
  const freshclam = base.service('freshclam');

  it('is the only one to go out, on scan-out, and reaches nothing else of the stack', () => {
    expect(freshclam.networks).toEqual({ 'scan-out': { ipv4_address: '10.213.80.2' } });
    expect(memberOf(base.compose, 'scan-out')).toEqual(['freshclam']);
    for (const network of ['db', 'storage', 'scan', 'proxy', 'groupware']) {
      expect(memberOf(base.compose, network)).not.toContain('freshclam');
    }
    expect(base.compose.networks['scan-out']).toEqual({
      enable_ipv6: false,
      ipam: { config: [{ subnet: '10.213.80.0/28' }] },
      driver_opts: { 'com.docker.network.bridge.name': 'ng-scan-out' },
    });
    expect(Object.keys(freshclam.labels ?? {})).toEqual(['newgate.config-sha256']);
    expect(freshclam.depends_on).toBeUndefined();
  });

  it('is hardened like clamd, under its own limits', () => {
    expect(freshclam).toMatchObject({
      container_name: 'newgate-freshclam',
      image: CLAMAV_IMAGE,
      user: CLAMD_USER,
      read_only: true,
      cap_drop: ['ALL'],
      restart: 'unless-stopped',
      mem_limit: '256m',
    });
    expect(freshclam.security_opt).toContain('no-new-privileges:true');
    expect(freshclam.pids_limit).toBeGreaterThan(0);
    expect(freshclam.logging).toEqual({
      driver: 'json-file',
      options: { 'max-size': '10m', 'max-file': '3' },
    });
  });

  it('writes the signatures to the shared volume and reads nothing else of the host', () => {
    expect(freshclam.volumes).toEqual([
      './freshclam.conf:/etc/clamav/freshclam.conf:ro',
      'clamav-db:/var/lib/clamav',
    ]);
    expect(freshclam.env_file).toBeUndefined();
    expect(freshclam.entrypoint).toEqual(['freshclam']);
    // Quatre vérifications par jour, au premier plan, journaux sur la sortie standard.
    expect(freshclam.command).toEqual([
      '--daemon',
      '--foreground',
      '--stdout',
      '--checks=4',
      '--config-file=/etc/clamav/freshclam.conf',
    ]);
  });

  it('has no custom mirror, no private mirror and no second loading of the databases', () => {
    const conf = base.files['freshclam.conf'];
    expect(conf).toBe(readFileSync(join(SERVICE_DIR, 'freshclam.conf'), 'utf8'));
    const lines = conf.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#'));
    const keys = lines.map((l) => l.split(/\s+/)[0]);
    expect(keys).not.toContain('DatabaseCustomURL');
    expect(keys).not.toContain('PrivateMirror');
    expect(lines).toContain('TestDatabases no');
    expect(lines).toContain('DatabaseMirror database.clamav.net');
    // DNSDatabaseInfo reste à sa valeur par défaut (fait 9).
    expect(keys).not.toContain('DNSDatabaseInfo');
  });

  it('opens nothing in IPv6: the network has none and the rules accept no IPv6 address', () => {
    expect(base.compose.networks['scan-out']).toMatchObject({ enable_ipv6: false });
    const accepts = base.files['scan-firewall.nft']
      .split('\n')
      .filter((line) => /\bip6\b/.test(line) && /\baccept\b/.test(line));
    expect(accepts).toEqual([]);
  });

  it('asks the resolver of the host only when the instance names one', () => {
    expect(freshclam.dns).toBeUndefined();
    const named = render({ ...exampleInstance(), scanResolver: '192.168.50.53' });
    expect(named.service('freshclam').dns).toEqual(['192.168.50.53']);
    expect(named.files['scan-firewall.nft']).toContain('192.168.50.53');
    expect(base.files['scan-firewall.nft']).not.toContain('192.168.50.53');
  });
});

describe('scan network and the worker (D-88, D-89)', () => {
  it('joins the worker to scan, and nobody else but clamd', () => {
    expect(memberOf(base.compose, 'scan')).toEqual(['clamd', 'worker']);
    expect(base.service('worker').networks).toEqual(['db', 'storage', 'scan']);
    for (const name of ['core', 'admin', 'web', 'keycloak', 'postgres', 'stalwart', 'seaweedfs']) {
      expect(memberOf(base.compose, 'scan'), name).not.toContain(name);
    }
  });

  it('gives the worker the address of clamd, and its role of analysis only through its secrets file', () => {
    const worker = base.service('worker');
    expect(worker.environment?.NEWGATE_CLAMD_URL).toBe('tcp://newgate-clamd:3310');
    expect(worker.env_file).toEqual([`${base.instance.paths.secretsDir}/newgate-worker.env`]);
    expect(JSON.stringify(base.compose)).not.toMatch(/ngw_|WORKER_DATABASE_URL/);
  });

  it('keeps every exit of the stack named: mail-out for the mail, scan-out for freshclam', () => {
    const mail = render(exampleMailInstance({ domains: { primary: 'example.org' } }));
    const open = Object.entries(mail.compose.networks)
      .filter(([name, n]) => name !== 'proxy' && n.internal !== true)
      .map(([name]) => name)
      .sort();
    expect(open).toEqual(['mail-out', 'scan-out']);
    expect(memberOf(mail.compose, 'scan-out')).toEqual(['freshclam']);
    expect(memberOf(mail.compose, 'mail-out')).toEqual(['stalwart', 'unbound']);
    expect(mail.instance.scanOutSubnet).not.toBe(mail.instance.mailOutSubnet);
  });

  it('is in every instance, with or without the mail or the office editor', () => {
    for (const raw of [
      exampleInstance(),
      withOffice(),
      exampleMailInstance({ domains: { primary: 'example.org' } }),
    ]) {
      const rendered = render(raw);
      expect(Object.keys(rendered.compose.services)).toEqual(
        expect.arrayContaining(['clamd', 'freshclam']),
      );
      expect(rendered.service('worker').networks).toContain('scan');
    }
  });

  it('follows the subnet of the instance', () => {
    const moved = render({ ...exampleInstance(), scanOutSubnet: '192.168.251.16/28' });
    expect(moved.service('freshclam').networks).toEqual({
      'scan-out': { ipv4_address: '192.168.251.18' },
    });
    expect(moved.files['scan-firewall.nft']).toContain('192.168.251.18');
  });
});

describe('files of the antivirus in the stack', () => {
  it('writes the settings, the probe, the host script and the rules, without any placeholder left', () => {
    for (const name of [
      'clamd.conf',
      'freshclam.conf',
      'canary.sh',
      'scan-host.sh',
      'scan-firewall.nft',
    ] as const) {
      expect(base.files[name], name).toBeDefined();
      expect(base.files[name], name).not.toContain('__NEWGATE_');
    }
    const mail = render(exampleMailInstance({ domains: { primary: 'example.org' } }));
    expect(Object.keys(mail.files)).toEqual(
      expect.arrayContaining(['scan-host.sh', 'mail-host.sh']),
    );
  });

  it('keeps the host script, the rules and the README free of any value of a server', () => {
    const text = [
      base.files['scan-host.sh'],
      base.files['scan-firewall.nft'],
      base.files['README.md'],
    ].join('\n');
    expect(text).toContain('/srv/secrets/newgate-scan-push.url');
    expect(text).not.toMatch(/\/home\/|\/root\/|francis|progon/i);
  });

  it('documents the service in the README: memory, push probe, signatures out of the backup', () => {
    const readme = base.files['README.md'];
    expect(readme).toContain('## Antivirus');
    expect(readme).toContain('sudo ./scan-host.sh install');
    expect(readme).toContain('/srv/secrets/newgate-scan-push.url');
    expect(readme).toContain('clamd-tmp');
    expect(readme).toContain('newgate-clamav-db');
    expect(readme).toContain('1536m');
    expect(readme).toContain('scanOutSubnet');
    expect(readme).not.toMatch(/\{\{|\}\}/);
  });

  it('documents both fallbacks in the README, each one stopping the health timer first', () => {
    const readme = base.files['README.md'];
    const hot = readme.split('\n').find((l) => l.includes('Repli à chaud')) ?? '';
    const full = readme.split('\n').find((l) => l.includes('Repli complet')) ?? '';
    expect(hot).toContain('systemctl stop newgate-scan-health.timer');
    // Sans antivirus, celle de la nuit remplirait la file des échecs.
    expect(hot).toContain('systemctl stop newgate-scan-health.timer newgate-scan-shared.timer');
    expect(hot).toContain('systemctl start newgate-scan-health.timer newgate-scan-shared.timer');
    expect(hot).toContain('docker compose stop clamd freshclam');
    expect(hot).toContain('events failed retry --all --module drive');
    // Le rendu d'avant n'a pas de clamd : sa santé le ferait redémarrer (ou échouer) sans fin.
    expect(full).toContain('systemctl stop newgate-scan-health.timer');
    expect(full).toMatch(
      /systemctl disable --now newgate-scan-health\.timer newgate-scan-firewall\.service/,
    );
    expect(full).toContain('scan-host.sh');
  });

  it('tells where to read the resolver of scanResolver without sending to /etc/resolv.conf', () => {
    const line =
      base.files['README.md'].split('\n').find((l) => l.includes('Sortie de `freshclam`')) ?? '';
    expect(line).toContain('resolvectl status');
    expect(line).not.toContain('/etc/resolv.conf');
    expect(line).toMatch(/facultatif|bouclage/);
  });

  it('passes the memory of clamd and the image to deploy.sh and scan-host.sh', () => {
    expect(base.files['deploy.sh']).toContain(`CLAMD_MEMORY_MB='1536'`);
    expect(render({ ...exampleInstance(), memory: { clamd: '2g' } }).files['deploy.sh']).toContain(
      `CLAMD_MEMORY_MB='2048'`,
    );
    expect(base.files['scan-host.sh']).toContain(`IMAGE='${CLAMAV_IMAGE}'`);
  });
});

// Pare-feu de scan-out, chargé pour de vrai dans un espace réseau isolé : un « hôte » qui route, freshclam
// d'un côté, Internet, une machine du domicile et un résolveur de l'autre. Rien ne touche au réseau du poste.
const HOST = '10.213.80.1';
const FRESHCLAM = '10.213.80.2';
const OTHER = '10.213.80.3';
const INTERNET = '198.51.100.9';
const PUBLIC_RESOLVER = '198.51.100.53';
const HOME = '192.168.50.9';
const HOME_RESOLVER = '192.168.50.53';
// Métadonnées du nuage (lien local) et réseau du VPN de l'hôte (CGNAT) : joignables en mode témoin.
const METADATA = '169.254.169.254';
const VPN_HOST = '100.64.0.9';

const LISTENER = `
const net = require('node:net');
const dgram = require('node:dgram');
for (const port of [22, 53, 80, 443])
  net.createServer((s) => s.on('error', () => {}).end('ok')).listen(port, '0.0.0.0');
// Une prise UDP par adresse : une prise en 0.0.0.0 répondrait de l'adresse principale, que le suivi de connexion
// ne reconnaîtrait pas comme la réponse à une requête adressée à une autre.
for (const addresses of Object.values(require('node:os').networkInterfaces()))
  for (const { family, address } of addresses ?? []) {
    if (family !== 'IPv4') continue;
    const udp = dgram.createSocket('udp4');
    udp.on('message', (_m, from) => udp.send('ok', from.port, from.address));
    udp.on('error', () => {});
    udp.bind(53, address);
  }
`;
const PROBE = `
const net = require('node:net');
const dgram = require('node:dgram');
const tcp = (from, to, port) => new Promise((done) => {
  const s = net.connect({ host: to, port, localAddress: from, timeout: 1500 });
  s.once('connect', () => { s.destroy(); done(true); });
  for (const e of ['timeout', 'error']) s.once(e, () => { s.destroy(); done(false); });
});
const udp = (from, to, port) => new Promise((done) => {
  const s = dgram.createSocket('udp4');
  const end = (ok) => { clearTimeout(timer); s.close(); done(ok); };
  const timer = setTimeout(() => end(false), 1500);
  s.once('message', () => end(true));
  s.once('error', () => end(false));
  s.bind(0, from, () => s.send('?', port, to));
});
(async () => {
  const cases = JSON.parse(process.argv[2]);
  const out = await Promise.all(cases.map(([proto, from, to, port]) =>
    (proto === 'tcp' ? tcp : udp)(from, to, port)));
  console.log(JSON.stringify(out));
})();
`;

type Case = [proto: 'tcp' | 'udp', from: string, to: string, port: number];

/** Monte le réseau, charge `nft` (vide : aucun filtre) et rend, pour chaque essai, s'il passe. */
function reach(nft: string, cases: Case[]): boolean[] {
  const dir = mkdtempSync(join(tmpdir(), 'ng-scan-fw-'));
  writeFileSync(join(dir, 'rules.nft'), nft);
  writeFileSync(join(dir, 'listen.cjs'), LISTENER);
  writeFileSync(join(dir, 'probe.cjs'), PROBE);
  const script = `set -eu
mount -t tmpfs none /run
PATH="$PATH:/usr/sbin:/sbin"
ip link set lo up
for ns in clam world; do ip netns add $ns; ip -n $ns link set lo up; done
ip link add ng-scan-out type veth peer name eth0 netns clam
ip link add wan type veth peer name eth0 netns world
ip addr add ${HOST}/28 dev ng-scan-out; ip link set ng-scan-out up
ip addr add 198.51.100.1/24 dev wan; ip addr add 192.168.50.1/24 dev wan
ip addr add 100.64.0.1/24 dev wan; ip addr add 169.254.169.1/24 dev wan; ip link set wan up
for a in ${FRESHCLAM} ${OTHER}; do ip -n clam addr add $a/28 dev eth0; done
ip -n clam link set eth0 up; ip -n clam route add default via ${HOST}
for a in ${INTERNET} ${PUBLIC_RESOLVER} ${HOME} ${HOME_RESOLVER} ${METADATA} ${VPN_HOST}; do ip -n world addr add $a/24 dev eth0; done
ip -n world link set eth0 up; ip -n world route add 10.213.80.0/28 via 198.51.100.1
echo 1 >/proc/sys/net/ipv4/ip_forward
nft -f rules.nft
# Deux chargements : scan-host.sh le refait à chaque passage.
nft -f rules.nft
ip netns exec world "$NODE" listen.cjs & A=$!
"$NODE" listen.cjs & B=$!
trap 'kill $A $B' EXIT
sleep 1
ip netns exec clam "$NODE" probe.cjs "$CASES"
`;
  const env = { ...process.env, NODE: process.execPath, CASES: JSON.stringify(cases) };
  const run = (command: string, args: string[]) =>
    spawnSync(command, [...args, 'sh', '-c', script], { cwd: dir, env, encoding: 'utf8' });
  let result = run('unshare', ['-rnm']);
  // Ubuntu peut refuser les espaces utilisateur (CI) : même essai en root.
  if (result.status !== 0 && result.stdout === '') {
    result = run('sudo', ['-n', '--preserve-env=NODE,CASES', 'unshare', '-nm']);
  }
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as boolean[];
}

const rules = (resolver?: string) =>
  renderScanFirewall(
    parseInstance({
      ...exampleInstance(),
      ...(resolver === undefined ? {} : { scanResolver: resolver }),
    }),
    loadTemplates().scanFirewall,
  );

const ALLOWED: Case[] = [['tcp', FRESHCLAM, INTERNET, 443]];
const REFUSED: Case[] = [
  // Seul TCP 443.
  ['tcp', FRESHCLAM, INTERNET, 80],
  ['tcp', FRESHCLAM, INTERNET, 22],
  ['tcp', FRESHCLAM, INTERNET, 53],
  ['udp', FRESHCLAM, INTERNET, 53],
  // Ni le réseau du domicile, ni son résolveur, ni l'hôte.
  ['tcp', FRESHCLAM, HOME, 443],
  ['tcp', FRESHCLAM, HOME, 80],
  // Ni les métadonnées du nuage, ni une machine du VPN de l'hôte (100.64.0.0/10).
  ['tcp', FRESHCLAM, METADATA, 443],
  ['tcp', FRESHCLAM, METADATA, 80],
  ['tcp', FRESHCLAM, VPN_HOST, 443],
  ['udp', FRESHCLAM, HOME_RESOLVER, 53],
  ['tcp', FRESHCLAM, HOST, 22],
  ['tcp', FRESHCLAM, HOST, 443],
  ['udp', FRESHCLAM, HOST, 53],
  // Une autre adresse du réseau ne sort pas.
  ['tcp', OTHER, INTERNET, 443],
];

describe('scan-out firewall (D-88)', () => {
  beforeAll(() => {
    // Témoin : sans filtre, tout passe ; un refus vu ensuite vient donc des règles.
    const all = [...ALLOWED, ...REFUSED];
    expect(reach('', all)).toEqual(all.map(() => true));
  });

  it('lets freshclam out on TCP 443 only, never to a private, local or host address', () => {
    expect(reach(rules(), [...ALLOWED, ...REFUSED])).toEqual([
      ...ALLOWED.map(() => true),
      ...REFUSED.map(() => false),
    ]);
  });

  it('opens DNS to the single upstream resolver of the host when the instance names one', () => {
    const cases: Case[] = [
      ['udp', FRESHCLAM, HOME_RESOLVER, 53],
      ['tcp', FRESHCLAM, HOME_RESOLVER, 53],
      ['tcp', FRESHCLAM, INTERNET, 443],
      // Ni un autre port de ce résolveur, ni un autre résolveur, ni une autre adresse du réseau.
      ['tcp', FRESHCLAM, HOME_RESOLVER, 443],
      ['udp', FRESHCLAM, HOME, 53],
      ['udp', FRESHCLAM, PUBLIC_RESOLVER, 53],
      ['udp', OTHER, HOME_RESOLVER, 53],
      ['tcp', FRESHCLAM, HOME, 443],
    ];
    expect(reach(rules(HOME_RESOLVER), cases)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      reach(rules(PUBLIC_RESOLVER), [
        ['udp', FRESHCLAM, PUBLIC_RESOLVER, 53],
        ['tcp', FRESHCLAM, PUBLIC_RESOLVER, 53],
        ['udp', FRESHCLAM, INTERNET, 53],
      ]),
    ).toEqual([true, true, false]);
  });
});

// scan-host.sh avec docker, nft, systemctl et curl factices : unités, contrôles, redémarrage de clamd.
const FAKE_DOCKER = `#!/bin/sh
echo "docker $*" >>"$FAKE_LOG"
case "$*" in
  "volume inspect newgate-clamav-db") exit "\${FAKE_VOLUME:-0}" ;;
  "run "*"--entrypoint ls "*) printf '%b' "\${FAKE_DB_FILES-main.cvd\\ndaily.cld\\nbytecode.cvd\\nfreshclam.dat\\n}" ;;
  "compose exec -T clamd clamdscan --config-file=/etc/clamav/clamd.conf --version")
    [ -n "\${FAKE_VERSION:-}" ] || exit 1
    echo "$FAKE_VERSION" ;;
  "compose exec -T clamd sh /usr/local/bin/canary.sh")
    n=$(cat "$FAKE_LOG.canary" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" >"$FAKE_LOG.canary"
    [ "$n" -gt "\${FAKE_CANARY_FAILS:-0}" ] || exit 1 ;;
  "compose run --rm -T admin health")
    [ -z "\${FAKE_ADMIN_HEALTH:-}" ] || { echo "événements en échec : drive"; exit 1; } ;;
  "compose run --rm -T admin drive rescan-shared") exit "\${FAKE_SHARED:-0}" ;;
esac
exit 0
`;
const recorder = (name: string) =>
  `#!/bin/sh\necho "${name} $*" >>"$FAKE_LOG"\ncase "$*" in *"\${FAKE_FAIL:-@}"*) exit 1 ;; esac\nexit 0\n`;

// curl factice : ses arguments au journal, et ce qu'il lit sur son entrée standard (`-K -`) à part, car c'est là que
// la sonde met son adresse. Il échoue si l'un ou l'autre contient FAKE_FAIL.
const FAKE_CURL = `#!/bin/sh
echo "curl $*" >>"$FAKE_LOG"
input=$(cat)
printf '%s\\n' "$input" >>"$FAKE_LOG.curlin"
case "$* $input" in *"\${FAKE_FAIL:-@}"*) exit 1 ;; esac
exit 0
`;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Version telle que clamd la rend : `ClamAV <moteur>/<base>/<date de la base>` (ctime, UTC). */
function versionOf(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${DAYS[d.getUTCDay()] ?? ''} ${MONTHS[d.getUTCMonth()] ?? ''} ${String(d.getUTCDate()).padStart(2, ' ')} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${String(d.getUTCFullYear())}`;
  return `ClamAV 1.4.7/28218/${date}`;
}
const PUSH_URL = 'https://uptime.example.org/api/push/sonde-secrete-0123?status=up';

function host() {
  const root = mkdtempSync(join(tmpdir(), 'ng-scan-host-'));
  const stack = join(root, 'stacks', 'newgate');
  const secrets = join(root, 'secrets');
  const bin = join(root, 'bin');
  const units = join(root, 'units');
  for (const dir of [stack, secrets, bin, units]) mkdirSync(dir, { recursive: true });
  const files = renderStack(
    parseInstance({
      ...exampleInstance(),
      paths: { data: join(root, 'data'), secretsDir: secrets },
    }),
    RELEASE,
    '2026-12-22',
    loadTemplates(),
  );
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(stack, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
  }
  for (const [name, content] of [
    ['docker', FAKE_DOCKER],
    ['nft', recorder('nft')],
    ['systemctl', recorder('systemctl')],
    ['curl', FAKE_CURL],
  ] as const) {
    writeFileSync(join(bin, name), content, { mode: 0o755 });
  }
  const log = join(root, 'calls.log');
  const pushFile = join(secrets, 'newgate-scan-push.url');
  const run = (args: string[], env: Record<string, string> = {}) => {
    writeFileSync(log, '');
    spawnSync('rm', ['-f', `${log}.canary`, `${log}.curlin`]);
    const result = spawnSync('sh', [join(stack, 'scan-host.sh'), ...args], {
      encoding: 'utf8',
      input: '',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        FAKE_LOG: log,
        NEWGATE_HOST_SKIP_ROOT: '1',
        NEWGATE_UNIT_DIR: units,
        NEWGATE_SCAN_RETRY_SECONDS: '0',
        FAKE_VERSION: versionOf(0.2),
        ...env,
      },
    });
    return { ...result, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
  };
  const withProbe = () => {
    writeFileSync(pushFile, `${PUSH_URL}\n`, { mode: 0o600 });
  };
  return { stack, units, secrets, pushFile, run, withProbe };
}
const restarts = (calls: string[]) => calls.filter((c) => c === 'docker compose restart clamd');
const pushes = (calls: string[]) => calls.filter((c) => c.startsWith('curl '));

describe('scan-host.sh install, firewall and check', () => {
  it('loads the firewall before Docker and checks the antivirus every 15 minutes', () => {
    const h = host();
    const result = h.run(['install']);
    expect(result.status, result.stderr).toBe(0);
    const unit = (name: string) => readFileSync(join(h.units, name), 'utf8');
    expect(unit('newgate-scan-firewall.service')).toMatch(/^Before=docker\.service$/m);
    expect(unit('newgate-scan-firewall.service')).toMatch(/^After=nftables\.service$/m);
    expect(unit('newgate-scan-firewall.service')).toContain(
      `ExecStart=${h.stack}/scan-host.sh firewall`,
    );
    const health = unit('newgate-scan-health.service');
    expect(health).toContain(`ExecStart=${h.stack}/scan-host.sh health`);
    expect(health).toMatch(/^Type=oneshot$/m);
    // Un docker qui se fige ne doit pas bloquer les passages suivants du timer.
    expect(health).toMatch(/^TimeoutStartSec=10min$/m);
    expect(health).toMatch(/^Requires=docker\.service$/m);
    const timer = unit('newgate-scan-health.timer');
    expect(timer).toMatch(/^OnCalendar=\*:0\/15$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    expect(result.calls).toContain(`nft -f ${h.stack}/scan-firewall.nft`);
    expect(result.calls).toContain('systemctl daemon-reload');
    expect(result.calls).toContain(
      'systemctl enable --now newgate-scan-firewall.service newgate-scan-health.timer',
    );
  });

  it('scans again what is shared, every night, away from the health check (D-125)', () => {
    const h = host();
    const result = h.run(['install-shared']);
    expect(result.status, result.stderr).toBe(0);
    const unit = (name: string) => readFileSync(join(h.units, name), 'utf8');
    const service = unit('newgate-scan-shared.service');
    expect(service).toContain(`ExecStart=${h.stack}/scan-host.sh shared`);
    expect(service).toMatch(/^Requires=docker\.service$/m);
    // Au-delà du temps que la commande se donne elle-même (2 h).
    expect(service).toMatch(/^TimeoutStartSec=3h$/m);
    const timer = unit('newgate-scan-shared.timer');
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* 02:10$/m);
    expect(timer).toMatch(/^Persistent=true$/m);
    expect(result.calls).toEqual([
      'systemctl daemon-reload',
      'systemctl enable --now newgate-scan-shared.timer',
    ]);
    const run = h.run(['shared']);
    expect(run.status, run.stderr).toBe(0);
    expect(run.calls).toEqual(['docker compose run --rm -T admin drive rescan-shared']);
    const failed = h.run(['shared'], { FAKE_SHARED: '1' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('partagé');
  });

  it('checks that the rules are loaded and come back after a reboot', () => {
    const h = host();
    expect(h.run(['check']).status).toBe(0);
    for (const FAKE_FAIL of ['list table inet newgate_scan', 'is-enabled']) {
      const result = h.run(['check'], { FAKE_FAIL });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('sudo ./scan-host.sh install');
    }
  });

  it('loads the rules of this rendering, and refuses to run without root or an unknown command', () => {
    const h = host();
    expect(h.run(['firewall']).calls).toEqual([`nft -f ${h.stack}/scan-firewall.nft`]);
    expect(h.run(['firewall'], { FAKE_FAIL: 'nft' }).status).toBe(1);
    expect(h.run(['health'], { NEWGATE_HOST_SKIP_ROOT: '' }).stderr).toContain('root');
    expect(h.run(['autre']).status).toBe(1);
  });
});

describe('scan-host.sh db (signatures of the volume)', () => {
  const db = (FAKE_DB_FILES: string, env: Record<string, string> = {}) =>
    host().run(['db'], { FAKE_DB_FILES, ...env });

  it('accepts the official databases, whatever the form (cvd or cld) and the leftovers of an update', () => {
    for (const files of [
      'main.cvd\ndaily.cvd\nbytecode.cvd\nfreshclam.dat\n',
      'main.cld\ndaily.cld\nbytecode.cld\n',
      'main.cvd\ndaily.cld\ntmp.a1B2c3\n',
    ]) {
      expect(db(files).status, files).toBe(0);
    }
  });

  it('refuses a file that has no official name: a signature file could be loaded by clamd', () => {
    for (const extra of [
      'x.ign2',
      'evil.ndb',
      'newgate-test.ndb',
      'newgate-eicar.hdb',
      'daily.cvd.bak',
      // Le préfixe tmp. ne doit pas servir de laissez-passer à une extension que libclamav charge.
      'tmp.x.ign2',
      'tmp.x.ldb',
      'tmp.x.cvd',
    ]) {
      const result = db(`main.cvd\ndaily.cld\n${extra}\n`);
      expect(result.status, extra).toBe(1);
      expect(result.stderr, extra).toContain(extra);
    }
  });

  it('refuses a database without main or daily, and says it is empty when nothing is there', () => {
    expect(db('main.cvd\n').status).toBe(1);
    expect(db('daily.cld\nbytecode.cvd\n').status).toBe(1);
    expect(db('').status).toBe(2);
    expect(host().run(['db'], { FAKE_VOLUME: '1' }).status).toBe(2);
  });

  it('reads the volume in a container without network, read-only, without capability nor root', () => {
    const run = db('main.cvd\ndaily.cld\n').calls.find((c) => c.startsWith('docker run '));
    for (const option of [
      '--network none',
      '--read-only',
      '--cap-drop ALL',
      '--security-opt no-new-privileges',
      '--user 100:101',
      '-v newgate-clamav-db:/var/lib/clamav:ro',
      CLAMAV_IMAGE,
    ]) {
      expect(run).toContain(option);
    }
  });

  it('does not create the volume when it is missing: the first freshclam does, with the right owner', () => {
    const calls = host().run(['db'], { FAKE_VOLUME: '1' }).calls;
    expect(calls).toEqual(['docker volume inspect newgate-clamav-db']);
  });

  it('accepts the test signatures only in a rehearsal, never by default', () => {
    const files = 'newgate-eicar.hdb\nnewgate-test.ndb\n';
    expect(db(files).status).toBe(1);
    expect(db(files, { NEWGATE_SCAN_TEST_SIGNATURES: '1' }).status).toBe(0);
    expect(db('', { NEWGATE_SCAN_TEST_SIGNATURES: '1' }).status).toBe(2);
  });
});

describe('scan-host.sh health (the unit of the timer, D-88, D-91)', () => {
  it('runs every check, then calls the push probe when all is well', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health']);
    expect(result.status, result.stderr).toBe(0);
    const order = [
      'docker compose run --rm -T admin health',
      'docker compose exec -T clamd clamdscan --config-file=/etc/clamav/clamd.conf --version',
      'docker compose exec -T clamd sh /usr/local/bin/canary.sh',
      'docker volume inspect newgate-clamav-db',
    ];
    const positions = order.map((c) => result.calls.indexOf(c));
    expect(
      positions.every((p) => p >= 0),
      result.calls.join('\n'),
    ).toBe(true);
    expect(restarts(result.calls)).toEqual([]);
    const [push] = pushes(result.calls);
    // L'adresse est sur l'entrée standard de curl (test suivant), pas dans ses arguments.
    expect(push).toMatch(/-m 15/);
    // Après tous les contrôles.
    expect(result.calls.indexOf(push ?? '')).toBeGreaterThan(Math.max(...positions));
  });

  it('restarts clamd once when the canary fails twice, and fails: neither Docker nor Compose do it', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health'], { FAKE_CANARY_FAILS: '2' });
    expect(result.status).toBe(1);
    const canaries = result.calls.filter((c) => c.endsWith('canary.sh'));
    expect(canaries).toHaveLength(2);
    expect(restarts(result.calls)).toHaveLength(1);
    expect(result.stderr).toMatch(/redémarr/);
    // Une alerte qui se tait : sans réussite, la sonde n'est pas appelée.
    expect(pushes(result.calls)).toEqual([]);
    // Le redémarrage vient après la seconde tentative.
    expect(result.calls.indexOf('docker compose restart clamd')).toBeGreaterThan(
      result.calls.lastIndexOf('docker compose exec -T clamd sh /usr/local/bin/canary.sh'),
    );
  });

  it('retries once before restarting: a canary that fails the first time and then passes changes nothing', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health'], { FAKE_CANARY_FAILS: '1' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.filter((c) => c.endsWith('canary.sh'))).toHaveLength(2);
    expect(restarts(result.calls)).toEqual([]);
    expect(pushes(result.calls)).toHaveLength(1);
  });

  it('waits before the second attempt: a reload in progress must not be taken for a failure', () => {
    const script = readFileSync(join(host().stack, 'scan-host.sh'), 'utf8');
    expect(script).toMatch(/NEWGATE_SCAN_RETRY_SECONDS:-60/);
    expect(script).toMatch(/sleep "\$RETRY_SECONDS"/);
  });

  it('fails when the signatures are more than 3 days old, and passes just under', () => {
    const old = host();
    old.withProbe();
    const four = old.run(['health'], { FAKE_VERSION: versionOf(4) });
    expect(four.status).toBe(1);
    expect(four.stderr).toMatch(/signatures.*3 jours/);
    expect(pushes(four.calls)).toEqual([]);
    expect(restarts(four.calls)).toEqual([]);
    const fresh = host();
    fresh.withProbe();
    expect(fresh.run(['health'], { FAKE_VERSION: versionOf(2.9) }).status).toBe(0);
  });

  it('fails when the date of the signatures cannot be read, as after a failed reload', () => {
    for (const FAKE_VERSION of ['ClamAV 1.4.7/4294967295/invalid timestam', 'ClamAV 1.4.7', '']) {
      const h = host();
      h.withProbe();
      const result = h.run(['health'], { FAKE_VERSION });
      expect(result.status, FAKE_VERSION).toBe(1);
      expect(result.stderr, FAKE_VERSION).toMatch(/date des signatures/);
      expect(pushes(result.calls), FAKE_VERSION).toEqual([]);
    }
  });

  it('fails on any file of the signature volume outside the official names', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health'], { FAKE_DB_FILES: 'main.cvd\ndaily.cld\nx.ign2\n' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('x.ign2');
    expect(pushes(result.calls)).toEqual([]);
  });

  it('fails when the scan-out firewall is no longer loaded, but still runs the other checks', () => {
    for (const FAKE_FAIL of ['list table inet newgate_scan', 'is-enabled']) {
      const h = host();
      h.withProbe();
      const result = h.run(['health'], { FAKE_FAIL });
      expect(result.status, FAKE_FAIL).toBe(1);
      expect(result.stderr, FAKE_FAIL).toContain('sudo ./scan-host.sh install');
      expect(result.calls, FAKE_FAIL).toContain(
        'docker compose exec -T clamd sh /usr/local/bin/canary.sh',
      );
      expect(pushes(result.calls), FAKE_FAIL).toEqual([]);
    }
  });

  it('fails when admin health reports a problem, but still runs the other checks', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health'], { FAKE_ADMIN_HEALTH: '1' });
    expect(result.status).toBe(1);
    expect(result.calls).toContain('docker compose exec -T clamd sh /usr/local/bin/canary.sh');
    expect(result.calls).toContain(
      'docker compose exec -T clamd clamdscan --config-file=/etc/clamav/clamd.conf --version',
    );
    expect(pushes(result.calls)).toEqual([]);
    expect(result.stderr + result.stdout).toContain('événements en échec');
  });

  it('calls nothing without a probe file, and says so in its journal', () => {
    const h = host();
    const missing = h.run(['health']);
    expect(missing.status, missing.stderr).toBe(0);
    expect(pushes(missing.calls)).toEqual([]);
    expect(missing.stdout + missing.stderr).toContain('newgate-scan-push.url');
    writeFileSync(h.pushFile, '', { mode: 0o600 });
    const empty = h.run(['health']);
    expect(empty.status).toBe(0);
    expect(pushes(empty.calls)).toEqual([]);
    expect(empty.stdout + empty.stderr).toContain('newgate-scan-push.url');
  });

  it('gives the probe address to curl on its standard input, never in its arguments (visible in /proc)', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health']);
    expect(result.status, result.stderr).toBe(0);
    const [call] = pushes(result.calls);
    expect(call).toBeDefined();
    expect(call).not.toContain('sonde-secrete');
    expect(call).not.toContain('uptime.example.org');
    expect(call).toMatch(/ -K -/);
    const stdin = readFileSync(`${join(h.stack, '..', '..', 'calls.log')}.curlin`, 'utf8');
    expect(stdin).toContain(`url = "${PUSH_URL}"`);
  });

  it('refuses a probe address that could add a line to the curl configuration, without calling curl or naming it', () => {
    const h = host();
    h.withProbe();
    for (const bad of [
      'https://uptime.example.org/push/sonde-secrete-0123"\noutput = "/tmp/x',
      'https://uptime.example.org/push/sonde-secrete-0123"',
      'https://uptime.example.org/push/sonde-secrete\\0123',
    ]) {
      writeFileSync(h.pushFile, `${bad}\n`, { mode: 0o600 });
      const result = h.run(['health']);
      expect(result.status, bad).toBe(0);
      expect(pushes(result.calls), bad).toEqual([]);
      expect(result.stdout + result.stderr, bad).not.toContain('sonde-secrete');
      expect(result.stdout + result.stderr, bad).not.toContain('uptime.example.org');
      expect(result.stderr, bad).toMatch(/sonde.*refusée/);
    }
  });

  it('keeps the probe address out of its journal, and does not fail when the probe is unreachable', () => {
    const h = host();
    h.withProbe();
    const result = h.run(['health'], { FAKE_FAIL: 'uptime.example.org' });
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).not.toContain('sonde-secrete');
    expect(result.stderr).toMatch(/sonde.*injoignable/);
  });

  it('skips the age and the names of the signatures with the test signatures of a rehearsal only', () => {
    const h = host();
    h.withProbe();
    const env = { FAKE_VERSION: 'ClamAV 1.4.7/0/invalid', FAKE_DB_FILES: 'newgate-test.ndb\n' };
    expect(h.run(['health'], env).status).toBe(1);
    const rehearsal = h.run(['health'], { ...env, NEWGATE_SCAN_TEST_SIGNATURES: '1' });
    expect(rehearsal.status, rehearsal.stderr).toBe(0);
    // Le canari reste exigé, test ou non.
    expect(
      h.run(['health'], { ...env, NEWGATE_SCAN_TEST_SIGNATURES: '1', FAKE_CANARY_FAILS: '2' })
        .status,
    ).toBe(1);
  });
});

// canary.sh contre un faux clamd : les octets envoyés sont ceux d'INSTREAM avec un EICAR entier, et seul
// « FOUND » rend la santé.
describe('canary.sh', () => {
  const script = join(SERVICE_DIR, 'canary.sh');

  function against(reply: string | null) {
    return new Promise<{ status: number | null; received: Buffer }>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const expected = 10 + 4 + eicar().length + 4;
      const server = createServer((socket) => {
        socket.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          if (Buffer.concat(chunks).length >= expected) {
            if (reply === null) socket.destroy();
            else socket.end(reply);
          }
        });
        socket.on('error', () => undefined);
      });
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? String(address.port) : '0';
        const child = spawn('sh', [script], {
          env: { PATH: process.env.PATH ?? '', CLAMD_HOST: '127.0.0.1', CLAMD_PORT: port },
        });
        child.on('error', reject);
        child.on('close', (status) => {
          server.close();
          resolve({ status, received: Buffer.concat(chunks) });
        });
      });
    });
  }

  beforeAll(() => {
    chmodSync(script, 0o755);
  });

  it('sends an INSTREAM of the whole EICAR, and is healthy on FOUND', async () => {
    const result = await against('stream: Eicar-Signature FOUND\n');
    expect(result.status).toBe(0);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(eicar().length);
    expect(result.received).toEqual(
      Buffer.concat([Buffer.from('nINSTREAM\n'), size, eicar(), Buffer.alloc(4)]),
    );
  });

  it('is unhealthy on OK, on ERROR, and on silence', async () => {
    for (const reply of ['stream: OK\n', 'Error writing to temporary file ERROR\n', null]) {
      expect((await against(reply)).status, String(reply)).toBe(1);
    }
  });

  it('never holds the EICAR in one piece, and never asks PING', () => {
    const text = readFileSync(script, 'utf8');
    expect(text).not.toContain(eicar().toString());
    expect(text).not.toMatch(/PING|VERSION/);
    // Les quatre morceaux de la sonde du poste (CLAMD_HEALTHCHECK) : même assemblage.
    for (const part of ['EICAR-STANDARD-', 'ANTIVIRUS-TEST-FILE', 'nINSTREAM']) {
      expect(text).toContain(part);
    }
  });

  it('answers unhealthy when nothing listens', () => {
    const result = spawnSync('sh', [script], {
      env: { PATH: process.env.PATH ?? '', CLAMD_HOST: '127.0.0.1', CLAMD_PORT: '1' },
      timeout: 15_000,
    });
    expect(result.status).toBe(1);
  });
});
