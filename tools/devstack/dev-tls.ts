// Certificat de Stalwart dans la pile de dev, signé par la CA interne de Caddy : le client de mail qui
// fait confiance à cette CA (docs/dev/mail.md) ne demande aucune exception.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPOSE_FILE, DEV_TLS_DIR } from './dev-env.ts';

export interface PemPair {
  cert: string;
  key: string;
}

/** Refait à chaque `pnpm dev:infra` : un an laisse de la marge, sous les 398 jours des clients. */
const VALIDITY_DAYS = '365';
const CADDY_CA = '/data/caddy/pki/authorities/local/root';

const openssl = (args: string[], cwd: string): void => {
  execFileSync('openssl', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
};

/** Certificat serveur EC P-256 pour `host`. La clé de la CA ne reste pas sur le disque. */
export function issueServerCertificate(ca: PemPair, host: string): PemPair {
  const dir = mkdtempSync(join(tmpdir(), 'newgate-dev-tls-'));
  try {
    // mkdtemp crée un dossier réservé à l'utilisateur (0700), supprimé en sortie.
    writeFileSync(join(dir, 'ca.pem'), ca.cert);
    writeFileSync(join(dir, 'ca.key'), ca.key, { mode: 0o600 });
    writeFileSync(
      join(dir, 'server.ext'),
      [
        'basicConstraints=critical,CA:FALSE',
        'keyUsage=critical,digitalSignature',
        'extendedKeyUsage=serverAuth',
        `subjectAltName=DNS:${host}`,
        '',
      ].join('\n'),
    );
    openssl(
      [
        ...['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${host}`],
      ],
      dir,
    );
    openssl(
      [
        ...['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key'],
        ...['-days', VALIDITY_DAYS, '-extfile', 'server.ext', '-out', 'server.pem'],
      ],
      dir,
    );
    const read = (name: string) => readFileSync(join(dir, name), 'utf8');
    return { cert: read('server.pem'), key: read('server.key') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Écrit server.pem et server.key dans DEV_TLS_DIR, monté en lecture seule dans Stalwart. Racine de
 * Caddy plutôt que son intermédiaire, qui ne vit que sept jours. La clé est lisible par tous :
 * Stalwart tourne sans CAP_DAC_OVERRIDE et ce certificat ne vaut que sur ce poste.
 */
export function prepareDevCertificate(host: string): void {
  const read = (extension: string) =>
    execFileSync(
      'docker',
      ['compose', '-f', COMPOSE_FILE, 'exec', '-T', 'caddy', 'cat', `${CADDY_CA}.${extension}`],
      { encoding: 'utf8' },
    );
  const { cert, key } = issueServerCertificate({ cert: read('crt'), key: read('key') }, host);
  mkdirSync(DEV_TLS_DIR, { recursive: true });
  for (const [name, content] of [
    ['server.pem', cert],
    ['server.key', key],
  ] as const) {
    const file = join(DEV_TLS_DIR, name);
    writeFileSync(file, content);
    chmodSync(file, 0o644);
  }
}
