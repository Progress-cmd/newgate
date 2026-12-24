// Secrets d'une instance : un fichier par service (D-49, revue de sécurité de la tâche 1), générés
// sur le serveur par secrets.sh, en mode 600, jamais affichés ni écrasés. Rien ici n'est un secret :
// ce module ne décrit que les fichiers et leurs clés, et rend le script qui tire les valeurs.
import type { Instance } from '../instance.ts';

export const MODULES = ['tenancy', 'identity', 'authz', 'drive', 'mail', 'email'] as const;
/** Modules qui ont un rôle d'analyse `ngw_<module>` (D-89) : le drive seul. */
export const SCAN_MODULES = ['drive'] as const;
/**
 * Modules qui ont reçu leur base après la première mise en service (D-106) : secrets.sh donne leurs deux rôles
 * aux instances déjà en service.
 */
const LATER_MODULES = ['email'] as const;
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
  'newgate-worker.env': [
    ...MODULES.map((m) => `NEWGATE_RELAY_DATABASE_URL_${upper(m)}`),
    // Rôle d'analyse `ngw_drive` (D-89) : le seul module qui analyse ses contenus.
    ...SCAN_MODULES.map((m) => `NEWGATE_WORKER_DATABASE_URL_${upper(m)}`),
    ...S3,
  ],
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
    // admin migrate crée le rôle d'analyse ngw_<module> avec ce mot de passe (D-89).
    ...SCAN_MODULES.map((m) => `NEWGATE_PG_WORKER_PASSWORD_${upper(m)}`),
    // admin events failed (D-91) : rôle relais ngr_<module>, même valeur que celle du worker.
    ...MODULES.map((m) => `NEWGATE_RELAY_DATABASE_URL_${upper(m)}`),
    'NEWGATE_DATABASE_URL_TENANCY',
    // admin drive scan-backfill (D-93) et admin office revoke (D-85) : l'accès au drive.
    'NEWGATE_DATABASE_URL_DRIVE',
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

/**
 * Clé de preuve de l'éditeur Office (D-85) : Collabora signe avec elle ses demandes à core. Ajoutée par
 * secrets.sh aux instances qui ont un éditeur, déjà en service comprises. Lisible par l'utilisateur de
 * son conteneur (1001) seulement.
 */
export const OFFICE_PROOF_KEY_FILE = 'newgate-office-proof.pem';
const COLLABORA_USER = '1001:1001';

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

/**
 * Une instance en service est complétée, jamais refaite : chaque fichier est écrit à côté puis déplacé d'un coup,
 * ce qui manque est ajouté et le reste ne bouge pas. Une instance incomplète est refusée. Ajoute le rôle d'analyse
 * (D-89) à toute instance, l'accès au drive et les relais de `admin` (D-91, D-93) de même, et avec l'éditeur
 * (D-85) sa clé de preuve, en dernier : présente, elle dit que tout y est.
 */
function completeExisting(office: boolean): string {
  return `# Ajoute ce qui manque à une instance en service. Dans un sous-shell, pour son propre nettoyage.
complete() (
  ADMIN="$DIR/newgate-admin.env"
  WORKER="$DIR/newgate-worker.env"
  CORE="$DIR/newgate-core.env"
${
  office
    ? `  KEY="$DIR/${OFFICE_PROOF_KEY_FILE}"
  if [ -e "$KEY" ] && { [ ! -f "$KEY" ] || [ ! -s "$KEY" ]; }; then
    echo "secrets.sh : $KEY n'est pas une clé (dossier ou fichier vide) ; le retirer, puis relancer" >&2
    exit 1
  fi
`
    : ''
}  TMP=$(mktemp -d "$DIR/.newgate-complete.XXXXXX")
  trap 'rm -f "$TMP/admin.env" "$TMP/extra.env" "$TMP/worker.env" "$TMP/more.env" "$TMP/key.pem"; rmdir "$TMP"' EXIT
  trap 'exit 1' HUP INT TERM

  # Lignes à ajouter au fichier d'admin : une par URL manquante, mot de passe repris de ce même fichier.
  # scan-backfill (D-93) et la révocation de l'éditeur : même mot de passe que core. admin events failed et admin health (D-91) :
  # même rôle relais que le worker.
  EXTRA="$TMP/extra.env"
  : >"$EXTRA"
  value() { sed -n "s/^$1=//p" "$ADMIN" "$EXTRA" | head -n 1; }
  # Mot de passe neuf d'un module venu plus tard. Une adresse sans lui est refusée : en tirer un autre ferait
  # deux valeurs qui ne s'accordent pas.
  draw() { # clé du mot de passe, fichier et clé de l'adresse qui le porte
    [ -z "$(value "$1")" ] || return 0
    if grep -q "^$3=." "$2"; then
      echo "secrets.sh : $3 existe dans $2, mais pas $1 dans $ADMIN ; rien n'est écrit" >&2
      exit 1
    fi
    echo "$1=$(rand)" >>"$EXTRA"
    ADDED="$ADDED $1"
  }
  # Adresse d'un module venu plus tard, tirée du fichier d'administration déjà complet.
  derive() { # fichier, clé, rôle, clé du mot de passe
    if grep -q "^$2=." "$1"; then return 0; fi
    cp -p "$1" "$TMP/more.env"
    [ -z "$(tail -c 1 "$TMP/more.env")" ] || echo >>"$TMP/more.env"
    echo "$2=postgres://$3:$(value "$4")@${internalHost('postgres')}:5432/newgate" >>"$TMP/more.env"
    mv "$TMP/more.env" "$1"
    echo "secrets.sh : $2 ajoutée à $1"
  }
  need() { # clé, rôle, clé du mot de passe
    if ! grep -q "^$1=." "$ADMIN"; then
      PW=$(value "$3")
      case "$PW" in
        '' | *[!A-Za-z0-9]*)
          echo "secrets.sh : $3 absente ou de forme inattendue dans $ADMIN" >&2
          exit 1
          ;;
      esac
      echo "$1=postgres://$2:$PW@${internalHost('postgres')}:5432/newgate" >>"$EXTRA"
      ADDED="$ADDED $1"
    fi
  }
  ADDED=
${LATER_MODULES.map(
  (m) => `  draw NEWGATE_PG_PASSWORD_${upper(m)} "$CORE" NEWGATE_DATABASE_URL_${upper(m)}
  draw NEWGATE_PG_RELAY_PASSWORD_${upper(m)} "$WORKER" NEWGATE_RELAY_DATABASE_URL_${upper(m)}`,
).join('\n')}
  need NEWGATE_DATABASE_URL_DRIVE ng_drive NEWGATE_PG_PASSWORD_DRIVE
${MODULES.map((m) => `  need NEWGATE_RELAY_DATABASE_URL_${upper(m)} ngr_${m} NEWGATE_PG_RELAY_PASSWORD_${upper(m)}`).join('\n')}

  # Rôle d'analyse (D-89) : un mot de passe neuf, que admin migrate pose et que le worker présente. Une adresse
  # sans mot de passe est refusée : en tirer un autre ferait deux valeurs qui ne s'accordent pas.
${SCAN_MODULES.map(
  (m) => `  WORKER_PW=$(sed -n "s/^NEWGATE_PG_WORKER_PASSWORD_${upper(m)}=//p" "$ADMIN")
  WORKER_HAS_URL=no
  if grep -q "^NEWGATE_WORKER_DATABASE_URL_${upper(m)}=." "$WORKER"; then WORKER_HAS_URL=yes; fi
  if [ -z "$WORKER_PW" ]; then
    if [ "$WORKER_HAS_URL" = yes ]; then
      echo "secrets.sh : NEWGATE_WORKER_DATABASE_URL_${upper(m)} existe dans $WORKER, mais pas NEWGATE_PG_WORKER_PASSWORD_${upper(m)} dans $ADMIN ; rien n'est écrit" >&2
      exit 1
    fi
    WORKER_PW=$(rand)
    echo "NEWGATE_PG_WORKER_PASSWORD_${upper(m)}=$WORKER_PW" >>"$EXTRA"
    ADDED="$ADDED NEWGATE_PG_WORKER_PASSWORD_${upper(m)}"
  fi
  case "$WORKER_PW" in
    *[!A-Za-z0-9]*)
      echo "secrets.sh : NEWGATE_PG_WORKER_PASSWORD_${upper(m)} de forme inattendue dans $ADMIN" >&2
      exit 1
      ;;
  esac`,
).join('\n')}

  if [ -n "$ADDED" ]; then
    # cp -p garde le mode et le propriétaire.
    cp -p "$ADMIN" "$TMP/admin.env"
    [ -z "$(tail -c 1 "$TMP/admin.env")" ] || echo >>"$TMP/admin.env"
    cat "$EXTRA" >>"$TMP/admin.env"
  fi
${SCAN_MODULES.map(
  (m) => `  if [ "$WORKER_HAS_URL" = no ]; then
    cp -p "$WORKER" "$TMP/worker.env"
    [ -z "$(tail -c 1 "$TMP/worker.env")" ] || echo >>"$TMP/worker.env"
    echo "NEWGATE_WORKER_DATABASE_URL_${upper(m)}=${url(`ngw_${m}`, '$WORKER_PW')}" >>"$TMP/worker.env"
    ADDED_WORKER=NEWGATE_WORKER_DATABASE_URL_${upper(m)}
  fi`,
).join('\n')}
  # L'administration d'abord : le worker n'a son adresse qu'une fois le mot de passe écrit chez elle.
  if [ -n "$ADDED" ]; then
    mv "$TMP/admin.env" "$ADMIN"
    for k in $ADDED; do echo "secrets.sh : $k ajoutée à $ADMIN"; done
  fi
  if [ "$WORKER_HAS_URL" = no ]; then
    mv "$TMP/worker.env" "$WORKER"
    echo "secrets.sh : $ADDED_WORKER ajoutée à $WORKER"
  fi
${LATER_MODULES.map(
  (m) => `  derive "$CORE" NEWGATE_DATABASE_URL_${upper(m)} ng_${m} NEWGATE_PG_PASSWORD_${upper(m)}
  derive "$WORKER" NEWGATE_RELAY_DATABASE_URL_${upper(m)} ngr_${m} NEWGATE_PG_RELAY_PASSWORD_${upper(m)}`,
).join('\n')}
${
  office
    ? `
  if [ ! -e "$KEY" ]; then
    # PEM PKCS#1 : -traditional depuis OpenSSL 3, seule forme avant.
    openssl genrsa -traditional -out "$TMP/key.pem" 2048 2>/dev/null ||
      openssl genrsa -out "$TMP/key.pem" 2048 2>/dev/null ||
      { echo "secrets.sh : clé de preuve de l'éditeur non créée (openssl)" >&2; exit 1; }
    if [ "\${NEWGATE_SECRETS_SKIP_CHOWN:-}" != 1 ]; then
      chown ${COLLABORA_USER} "$TMP/key.pem"
    fi
    chmod 400 "$TMP/key.pem"
    mv "$TMP/key.pem" "$KEY"
    echo "secrets.sh : $KEY créée"
  fi
`
    : ''
})

PRESENT=
MISSING=
for f in $FILES; do
  if [ -e "$DIR/$f" ]; then PRESENT=$f; else MISSING=$f; fi
done
if [ -n "$PRESENT" ] && [ -n "$MISSING" ]; then
  echo "secrets.sh : $DIR/$PRESENT existe déjà, mais pas $DIR/$MISSING ; rien n'est écrit" >&2
  exit 1
fi
if [ -n "$PRESENT" ]; then
  complete
  echo "secrets.sh : secrets de $DIR complets, ceux déjà présents inchangés"
  exit 0
fi
${
  office
    ? `if [ -e "$DIR/${OFFICE_PROOF_KEY_FILE}" ]; then
  echo "secrets.sh : $DIR/${OFFICE_PROOF_KEY_FILE} existe déjà, sans les autres ; rien n'est écrit" >&2
  exit 1
fi
`
    : ''
}`;
}

/** Script POSIX qui génère les fichiers de secrets ; à lancer une fois, en root, sur le serveur. */
export function renderSecretsScript(instance: Instance): string {
  const files = Object.keys(SECRET_FILES).join(' ');
  const office = instance.hosts.office !== undefined;
  const worker = (m: string, M: string) =>
    `NEWGATE_WORKER_DATABASE_URL_${M}=${url(`ngw_${m}`, `$WORKER_${M}`)}`;
  const lines = (f: (m: string, M: string) => string) =>
    MODULES.map((m) => f(m, upper(m))).join('\n');
  // Deux identités S3 : celle de core et du worker, limitée aux objets du bucket ; celle des commandes
  // d'administration (create-bucket), seule à avoir le droit Admin.
  const s3 = 'NEWGATE_S3_ACCESS_KEY_ID=newgate-app\nNEWGATE_S3_SECRET_ACCESS_KEY=$S3_APP';
  const s3Admin = 'NEWGATE_S3_ACCESS_KEY_ID=newgate-admin\nNEWGATE_S3_SECRET_ACCESS_KEY=$S3_ADMIN';
  return `#!/bin/sh
# Secrets de l'instance NewGate : un fichier par service dans ${instance.paths.secretsDir}, mode 600.
# À lancer une seule fois, en root, avant le premier déploiement${office ? ", et à relancer quand l'éditeur Office\n# arrive sur une instance en service" : ''}. N'affiche aucune valeur et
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

# 43 caractères alphanumériques tirés de /dev/urandom : plus de 256 bits.
rand() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 43; }
${completeExisting(office)}
PG_SUPER=$(rand)
PG_OWNER=$(rand)
PG_BACKUP=$(rand)
PG_KEYCLOAK=$(rand)
PG_STALWART=$(rand)
KID="newgate-$(rand | head -c 16)"
${lines((_m, M) => `PW_${M}=$(rand)\nRELAY_${M}=$(rand)`)}
${SCAN_MODULES.map((m) => `WORKER_${upper(m)}=$(rand)`).join('\n')}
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
${SCAN_MODULES.map((m) => worker(m, upper(m))).join('\n')}
${s3}
EOF

cat >"$TMP/newgate-admin.env" <<EOF
NEWGATE_PG_SUPERUSER_URL=${url('postgres', '$PG_SUPER', 'postgres')}
NEWGATE_PG_OWNER_URL=${url('newgate_owner', '$PG_OWNER')}
NEWGATE_PG_BACKUP_URL=${url('newgate_backup', '$PG_BACKUP')}
NEWGATE_PG_KEYCLOAK_PASSWORD=$PG_KEYCLOAK
NEWGATE_PG_STALWART_PASSWORD=$PG_STALWART
${lines((_m, M) => `NEWGATE_PG_PASSWORD_${M}=$PW_${M}\nNEWGATE_PG_RELAY_PASSWORD_${M}=$RELAY_${M}`)}
${SCAN_MODULES.map((m) => `NEWGATE_PG_WORKER_PASSWORD_${upper(m)}=$WORKER_${upper(m)}`).join('\n')}
${lines((m, M) => `NEWGATE_RELAY_DATABASE_URL_${M}=${url(`ngr_${m}`, `$RELAY_${M}`)}`)}
NEWGATE_DATABASE_URL_TENANCY=${url('ng_tenancy', '$PW_TENANCY')}
NEWGATE_DATABASE_URL_DRIVE=${url('ng_drive', '$PW_DRIVE')}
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
${office ? 'complete\n' : ''}`;
}
