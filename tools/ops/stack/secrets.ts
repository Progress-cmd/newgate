// Secrets d'une instance : un fichier par service (D-49, revue de sécurité de la tâche 1), générés
// sur le serveur par secrets.sh, en mode 600, jamais affichés ni écrasés. Rien ici n'est un secret :
// ce module ne décrit que les fichiers et leurs clés, et rend le script qui tire les valeurs.
import type { Instance } from '../instance.ts';

export const MODULES = ['tenancy', 'identity', 'authz', 'drive', 'mail'] as const;
const upper = (m: string) => m.toUpperCase();
const S3 = ['NEWGATE_S3_ACCESS_KEY_ID', 'NEWGATE_S3_SECRET_ACCESS_KEY'];

/** Fichiers du dossier de secrets et leurs clés (le JSON de SeaweedFS n'a pas de clés d'environnement). */
export const SECRET_FILES = {
  'newgate-postgres.env': ['POSTGRES_PASSWORD'],
  'newgate-keycloak.env': ['KC_DB_PASSWORD', 'NEWGATE_ADMIN_CLIENT_SECRET'],
  'newgate-core.env': [
    ...MODULES.map((m) => `NEWGATE_DATABASE_URL_${upper(m)}`),
    ...S3,
    // Clé privée ES256 des jetons dérivés (D-69), en JWK : core seul signe.
    'NEWGATE_STALWART_TOKEN_KEY',
  ],
  'newgate-worker.env': [...MODULES.map((m) => `NEWGATE_RELAY_DATABASE_URL_${upper(m)}`), ...S3],
  'newgate-admin.env': [
    'NEWGATE_PG_SUPERUSER_URL',
    'NEWGATE_PG_OWNER_URL',
    'NEWGATE_PG_BACKUP_URL',
    'NEWGATE_PG_KEYCLOAK_PASSWORD',
    'NEWGATE_PG_STALWART_PASSWORD',
    ...MODULES.flatMap((m) => [
      `NEWGATE_PG_PASSWORD_${upper(m)}`,
      `NEWGATE_PG_RELAY_PASSWORD_${upper(m)}`,
    ]),
    'NEWGATE_DATABASE_URL_TENANCY',
    // admin mail-addresses (D-74).
    'NEWGATE_DATABASE_URL_IDENTITY',
    'NEWGATE_DATABASE_URL_MAIL',
    'NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET',
    ...S3,
  ],
  'newgate-seaweedfs-s3.json': [],
  // Rôle stalwart, propriétaire de sa seule base (D-66).
  'newgate-stalwart.env': ['STALWART_DB_PASSWORD'],
  // Clé publique des jetons dérivés, servie à Stalwart par l'émetteur statique (D-69) : pas un secret,
  // mais tirée ici avec la clé privée.
  'newgate-stalwart-jwks.json': [],
} as const satisfies Record<string, readonly string[]>;

/**
 * Hors de secrets.sh : le certificat exporté de Traefik par mail-host.sh (dossier lu par Stalwart
 * seul), et le mot de passe du relais sortant, posé à la main (D-73). Préfixe newgate- : la sauvegarde
 * du serveur les prend avec les autres.
 */
export const MAIL_TLS_DIR = 'newgate-stalwart-tls';
export const MAIL_RELAY_FILE = 'newgate-mail-relay';

export type SecretFile = keyof typeof SECRET_FILES;

/** Chemin d'un fichier de secrets sur le serveur. */
export const secretPath = (instance: Instance, file: SecretFile): string =>
  `${instance.paths.secretsDir}/${file}`;

/**
 * Nom d'hôte d'un service pour les autres : son container_name, unique sur l'hôte. Le nom court du
 * service répondrait aussi pour un voisin d'un réseau commun (Traefik, sur le réseau proxy).
 */
export const internalHost = (service: string): string => `newgate-${service}`;

const url = (role: string, password: string, db = 'newgate') =>
  `postgres://${role}:${password}@${internalHost('postgres')}:5432/${db}`;

/** Script POSIX qui génère les fichiers de secrets ; à lancer une fois, en root, sur le serveur. */
export function renderSecretsScript(instance: Instance): string {
  const files = Object.keys(SECRET_FILES).join(' ');
  const lines = (f: (m: string, M: string) => string) =>
    MODULES.map((m) => f(m, upper(m))).join('\n');
  // Deux identités S3 : celle de core et du worker, limitée aux objets du bucket ; celle des commandes
  // d'administration (create-bucket), seule à avoir le droit Admin.
  const s3 = 'NEWGATE_S3_ACCESS_KEY_ID=newgate-app\nNEWGATE_S3_SECRET_ACCESS_KEY=$S3_APP';
  const s3Admin = 'NEWGATE_S3_ACCESS_KEY_ID=newgate-admin\nNEWGATE_S3_SECRET_ACCESS_KEY=$S3_ADMIN';
  return `#!/bin/sh
# Secrets de l'instance NewGate : un fichier par service dans ${instance.paths.secretsDir}, mode 600.
# À lancer une seule fois, en root, avant le premier déploiement. N'affiche aucune valeur et
# n'écrase jamais un fichier existant. Rendu par pnpm ops:stack ; ne contient aucun secret.
set -eu
umask 077

DIR='${instance.paths.secretsDir}'
FILES='${files}'

if [ "\${NEWGATE_SECRETS_SKIP_CHOWN:-}" != 1 ] && [ "$(id -u)" != 0 ]; then
  echo "secrets.sh : à lancer en root (sudo)" >&2
  exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "secrets.sh : openssl est requis (clé de signature des jetons dérivés)" >&2
  exit 1
fi
for f in $FILES; do
  if [ -e "$DIR/$f" ]; then
    echo "secrets.sh : $DIR/$f existe déjà ; rien n'est écrit" >&2
    exit 1
  fi
done

# 43 caractères alphanumériques tirés de /dev/urandom : plus de 256 bits.
rand() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 43; }

PG_SUPER=$(rand)
PG_OWNER=$(rand)
PG_BACKUP=$(rand)
PG_KEYCLOAK=$(rand)
PG_STALWART=$(rand)
KID="newgate-$(rand | head -c 16)"
${lines((_m, M) => `PW_${M}=$(rand)\nRELAY_${M}=$(rand)`)}
S3_APP=$(rand)
S3_ADMIN=$(rand)
ADMIN_CLIENT=$(rand)

# Créé en 700 ; un dossier existant (partagé avec d'autres stacks) garde son mode.
if [ ! -d "$DIR" ]; then
  mkdir -p "$DIR"
  chmod 700 "$DIR"
fi
# Fichiers écrits à côté, puis déplacés d'un coup : une interruption ne laisse rien à moitié.
TMP=$(mktemp -d "$DIR/.newgate-secrets.XXXXXX")
cleanup() {
  for f in $FILES; do rm -f "$TMP/$f"; done
  rm -f "$TMP/.key.der"
  rmdir "$TMP" 2>/dev/null || :
}
trap cleanup EXIT

# Clé ES256 des jetons dérivés (D-69). ECPrivateKey (RFC 5915) en DER pour P-256 : 121 octets,
# clé privée aux octets 7 à 38, point public non compressé (04, x, y) à partir de l'octet 56.
openssl ecparam -name prime256v1 -genkey -noout -outform DER -out "$TMP/.key.der" 2>/dev/null
octet() { od -An -tx1 -j "$1" -N 1 "$TMP/.key.der" | tr -d ' \n'; }
if [ "$(($(wc -c <"$TMP/.key.der")))" != 121 ] || [ "$(octet 6)" != 20 ] || [ "$(octet 56)" != 04 ]; then
  echo "secrets.sh : clé EC P-256 de forme inattendue" >&2
  exit 1
fi
b64url() { base64 | tr '+/' '-_' | tr -d '=\n'; }
part() { dd if="$TMP/.key.der" bs=1 skip="$1" count=32 2>/dev/null | b64url; }
KEY_D=$(part 7)
KEY_X=$(part 57)
KEY_Y=$(part 89)
rm -f "$TMP/.key.der"

cat >"$TMP/newgate-postgres.env" <<EOF
POSTGRES_PASSWORD=$PG_SUPER
EOF

cat >"$TMP/newgate-keycloak.env" <<EOF
KC_DB_PASSWORD=$PG_KEYCLOAK
NEWGATE_ADMIN_CLIENT_SECRET=$ADMIN_CLIENT
EOF

cat >"$TMP/newgate-core.env" <<EOF
${lines((m, M) => `NEWGATE_DATABASE_URL_${M}=${url(`ng_${m}`, `$PW_${M}`)}`)}
${s3}
NEWGATE_STALWART_TOKEN_KEY='{"kty":"EC","crv":"P-256","alg":"ES256","kid":"$KID","x":"$KEY_X","y":"$KEY_Y","d":"$KEY_D"}'
EOF

cat >"$TMP/newgate-stalwart.env" <<EOF
STALWART_DB_PASSWORD=$PG_STALWART
EOF

cat >"$TMP/newgate-stalwart-jwks.json" <<EOF
{"keys":[{"kty":"EC","crv":"P-256","alg":"ES256","use":"sig","kid":"$KID","x":"$KEY_X","y":"$KEY_Y"}]}
EOF

cat >"$TMP/newgate-worker.env" <<EOF
${lines((m, M) => `NEWGATE_RELAY_DATABASE_URL_${M}=${url(`ngr_${m}`, `$RELAY_${M}`)}`)}
${s3}
EOF

cat >"$TMP/newgate-admin.env" <<EOF
NEWGATE_PG_SUPERUSER_URL=${url('postgres', '$PG_SUPER', 'postgres')}
NEWGATE_PG_OWNER_URL=${url('newgate_owner', '$PG_OWNER')}
NEWGATE_PG_BACKUP_URL=${url('newgate_backup', '$PG_BACKUP')}
NEWGATE_PG_KEYCLOAK_PASSWORD=$PG_KEYCLOAK
NEWGATE_PG_STALWART_PASSWORD=$PG_STALWART
${lines((_m, M) => `NEWGATE_PG_PASSWORD_${M}=$PW_${M}\nNEWGATE_PG_RELAY_PASSWORD_${M}=$RELAY_${M}`)}
NEWGATE_DATABASE_URL_TENANCY=${url('ng_tenancy', '$PW_TENANCY')}
NEWGATE_DATABASE_URL_IDENTITY=${url('ng_identity', '$PW_IDENTITY')}
NEWGATE_DATABASE_URL_MAIL=${url('ng_mail', '$PW_MAIL')}
NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET=$ADMIN_CLIENT
${s3Admin}
EOF

cat >"$TMP/newgate-seaweedfs-s3.json" <<EOF
{"identities":[{"name":"newgate-app","credentials":[{"accessKey":"newgate-app","secretKey":"$S3_APP"}],"actions":["Read:newgate","Write:newgate","List:newgate","Tagging:newgate"]},{"name":"newgate-admin","credentials":[{"accessKey":"newgate-admin","secretKey":"$S3_ADMIN"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
EOF

chmod 600 "$TMP"/*
# SeaweedFS et l'émetteur des jetons dérivés lisent leur fichier sous l'utilisateur de la stack.
if [ "\${NEWGATE_SECRETS_SKIP_CHOWN:-}" != 1 ]; then
  chown ${String(instance.uid)}:${String(instance.gid)} "$TMP/newgate-seaweedfs-s3.json" "$TMP/newgate-stalwart-jwks.json"
fi
for f in $FILES; do
  mv "$TMP/$f" "$DIR/$f"
done
echo "secrets.sh : fichiers de secrets écrits dans $DIR (mode 600)"
`;
}
