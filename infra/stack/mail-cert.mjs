// Certificat du mail (D-82), lancé par mail-host.sh dans l'image core, sans réseau ni écriture.
//   node mail-cert.mjs extract <hôte>… < acme.json   → chaîne puis clé (PEM) sur la sortie
//   node mail-cert.mjs probe <jours> < tls.crt       → Stalwart (993) sert-il ce certificat, encore
//                                                      valable au moins <jours> jours ? (3 : il en
//                                                      sert un autre)
// Les erreurs ne citent ni le contenu du stockage ni la clé.
import { Buffer } from 'node:buffer';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { connect } from 'node:tls';

const DAY = 24 * 60 * 60 * 1000;
const fail = (message, code = 1) => {
  process.stderr.write(`mail-cert : ${message}\n`);
  process.exit(code);
};

/** Certificats de tous les résolveurs du stockage ACME de Traefik. */
function stored(text) {
  let storage;
  try {
    storage = JSON.parse(text);
  } catch {
    return fail('stockage ACME illisible (JSON attendu)');
  }
  return Object.values(storage ?? {}).flatMap((resolver) => resolver?.Certificates ?? []);
}

function extract(hosts) {
  const usable = stored(readFileSync(0, 'utf8')).flatMap((entry) => {
    try {
      const chain = Buffer.from(entry.certificate, 'base64').toString('utf8');
      const key = Buffer.from(entry.key, 'base64').toString('utf8');
      const leaf = new X509Certificate(chain);
      const covers = hosts.every((host) => leaf.checkHost(host) !== undefined);
      if (!covers || !leaf.checkPrivateKey(createPrivateKey(key))) return [];
      return [{ chain, key, until: Date.parse(leaf.validTo) }];
    } catch {
      return [];
    }
  });
  const [best] = usable.filter((c) => c.until > Date.now()).sort((a, b) => b.until - a.until);
  if (best === undefined) fail(`aucun certificat valable pour ${hosts.join(' et ')}`);
  process.stdout.write(`${best.chain.trim()}\n${best.key.trim()}\n`);
}

function probe(days) {
  const expected = new X509Certificate(readFileSync(0, 'utf8'));
  // Seul le certificat présenté compte ici : il est comparé à celui du fichier.
  const socket = connect({
    host: '127.0.0.1',
    port: Number(process.env.PORT || 993),
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    rejectUnauthorized: false,
    timeout: 10_000,
  });
  socket.once('timeout', () => fail('Stalwart ne répond pas sur le port 993'));
  socket.once('error', () => fail('Stalwart ne répond pas sur le port 993'));
  socket.once('secureConnect', () => {
    const served = socket.getPeerX509Certificate();
    socket.destroy();
    if (served?.fingerprint256 !== expected.fingerprint256) {
      fail('Stalwart ne sert pas le certificat exporté', 3);
    }
    const left = Math.floor((Date.parse(expected.validTo) - Date.now()) / DAY);
    if (left < days)
      fail(`le certificat expire dans ${left} jours : Traefik ne le renouvelle plus`);
    process.stdout.write(`certificat du mail valable encore ${left} jours\n`);
  });
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'extract' && args.length > 0) extract(args);
else if (mode === 'probe') probe(Number(args[0] ?? 10));
else fail('usage : extract <hôte>… | probe <jours>');
