// Pare-feu de la sortie du mail (D-73, D-82), chargé pour de vrai dans un espace réseau isolé : un
// « hôte » qui route, les adresses de Stalwart et d'Unbound d'un côté, Internet et une machine du
// domicile de l'autre. Rien ne touche au réseau du poste.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleMailInstance } from './fixtures.ts';
import { loadTemplates } from './render.ts';
import { renderMailFirewall } from './mail-out.ts';

const STALWART = '10.213.79.3';
const UNBOUND = '10.213.79.2';
const INTERNET = '198.51.100.9';
const HOME = '192.168.50.9';
const HOST = '10.213.79.1';

const rules = (outbound: Record<string, unknown> = { mode: 'direct' }) =>
  renderMailFirewall(
    parseInstance(exampleMailInstance({ domains: { primary: 'example.org' }, outbound })),
    loadTemplates().mailFirewall,
  );

const LISTENER = `
const net = require('node:net');
const dgram = require('node:dgram');
for (const port of [22, 25, 53, 80, 443, 465, 2465])
  net.createServer((s) => s.on('error', () => {}).end('ok')).listen(port, '0.0.0.0');
const udp = dgram.createSocket('udp4');
udp.on('message', (_m, from) => udp.send('ok', from.port, from.address));
udp.bind(53);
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
  const cases = JSON.parse(process.argv[1]);
  const out = await Promise.all(cases.map(([proto, from, to, port]) =>
    (proto === 'tcp' ? tcp : udp)(from, to, port)));
  console.log(JSON.stringify(out));
})();
`;

type Case = [proto: 'tcp' | 'udp', from: string, to: string, port: number];

/** Monte le réseau, charge `nft` (vide : aucun filtre) et rend, pour chaque essai, s'il passe. */
function reach(nft: string, cases: Case[]): boolean[] {
  const dir = mkdtempSync(join(tmpdir(), 'ng-fw-'));
  writeFileSync(join(dir, 'rules.nft'), nft);
  writeFileSync(join(dir, 'listen.cjs'), LISTENER);
  writeFileSync(join(dir, 'probe.cjs'), PROBE.replace('process.argv[1]', 'process.argv[2]'));
  const script = `set -eu
mount -t tmpfs none /run
PATH="$PATH:/usr/sbin:/sbin"
ip link set lo up
for ns in mail world; do ip netns add $ns; ip -n $ns link set lo up; done
ip link add ng-mail-out type veth peer name eth0 netns mail
ip link add wan type veth peer name eth0 netns world
ip addr add ${HOST}/28 dev ng-mail-out; ip link set ng-mail-out up
ip addr add 198.51.100.1/24 dev wan; ip addr add 192.168.50.1/24 dev wan; ip link set wan up
for a in ${STALWART} ${UNBOUND}; do ip -n mail addr add $a/28 dev eth0; done
ip -n mail link set eth0 up; ip -n mail route add default via ${HOST}
for a in ${INTERNET} ${HOME}; do ip -n world addr add $a/24 dev eth0; done
ip -n world link set eth0 up; ip -n world route add 10.213.79.0/28 via 198.51.100.1
echo 1 >/proc/sys/net/ipv4/ip_forward
nft -f rules.nft
# Deux chargements : mail-host.sh le refait à chaque passage.
nft -f rules.nft
ip netns exec world "$NODE" listen.cjs & A=$!
"$NODE" listen.cjs & B=$!
trap 'kill $A $B' EXIT
sleep 1
ip netns exec mail "$NODE" probe.cjs "$CASES"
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

const ALLOWED: Case[] = [
  ['tcp', STALWART, INTERNET, 25],
  ['tcp', STALWART, INTERNET, 443],
  ['udp', UNBOUND, INTERNET, 53],
  ['tcp', UNBOUND, INTERNET, 53],
];
const REFUSED: Case[] = [
  ['tcp', STALWART, INTERNET, 80],
  ['tcp', STALWART, INTERNET, 22],
  ['tcp', STALWART, INTERNET, 465],
  ['tcp', STALWART, INTERNET, 2465],
  ['udp', STALWART, INTERNET, 53],
  ['tcp', UNBOUND, INTERNET, 25],
  ['tcp', UNBOUND, INTERNET, 443],
  ['tcp', STALWART, HOME, 25],
  ['tcp', STALWART, HOME, 443],
  ['udp', UNBOUND, HOME, 53],
  ['tcp', STALWART, HOST, 22],
  ['udp', UNBOUND, HOST, 53],
];

describe('mail firewall', () => {
  beforeAll(() => {
    // Témoin : sans filtre, tout passe ; un refus vu ensuite vient donc des règles.
    const all = [...ALLOWED, ...REFUSED];
    expect(reach('', all)).toEqual(all.map(() => true));
  });

  it('lets out mail, MTA-STS and the queries of Unbound, and nothing else', () => {
    expect(reach(rules(), [...ALLOWED, ...REFUSED])).toEqual([
      ...ALLOWED.map(() => true),
      ...REFUSED.map(() => false),
    ]);
  });

  it('opens the port of the relay instead of port 25 in relay mode', () => {
    const relay = rules({ mode: 'relay', host: 'smtp.relais.example', port: 2465, username: 'n' });
    expect(
      reach(relay, [
        ['tcp', STALWART, INTERNET, 2465],
        ['tcp', STALWART, INTERNET, 25],
      ]),
    ).toEqual([true, false]);
  });
});
