#!/bin/sh
# Déploiement de la stack NewGate (D-53), rendu par pnpm ops:stack pour le commit __NEWGATE_COMMIT__.
# À lancer en root depuis le dossier de la stack : sudo ./deploy.sh
# Une étape en échec arrête tout ; une migration en échec ne démarre rien de plus.
set -eu
# Tri et comparaison des adresses octet par octet, quelle que soit la locale du serveur.
export LC_ALL=C
cd "$(dirname "$0")"
STACK=$(pwd)
STACKS=$(dirname "$STACK")
COMMIT='__NEWGATE_COMMIT__'
ENV_DIR='__NEWGATE_SECRETS_DIR__'
PROXY_NETWORK='__NEWGATE_PROXY_NETWORK__'
# Adresses fixes de Traefik sur ce réseau (trustedProxies, D-71).
TRAEFIK_IPS='__NEWGATE_TRUSTED_PROXIES__'
# yes si l'instance a une section mail (D-72 à D-74).
MAIL='__NEWGATE_MAIL__'
# Fichier attendu quand un relais porte l'envoi (D-73) ; vide sinon.
RELAY_FILE='__NEWGATE_MAIL_RELAY_FILE__'
# Clé de preuve de l'éditeur Office (D-85) ; vide sans éditeur.
OFFICE_PROOF_KEY='__NEWGATE_OFFICE_PROOF_KEY__'
# Mémoire de clamd (memory.clamd, D-88), en Mio : avec 512 Mio de marge, ce que le serveur doit avoir de libre.
CLAMD_MEMORY_MB='__NEWGATE_CLAMD_MEMORY_MB__'
# Journaux archivés de Postgres (avec mail), et leur propriétaire.
WAL_DIR='__NEWGATE_WAL_DIR__'
OWNER='__NEWGATE_OWNER__'
CREATE="docker network create --internal --subnet <sous-réseau> --ip-range <moitié haute> $PROXY_NETWORK"
WAIT='--wait --wait-timeout 300'
# freshclam ponctuel, avant le premier démarrage de clamd : mêmes réglages que le service, sans le démon.
FRESHCLAM_ONCE='--foreground --stdout --config-file=/etc/clamav/freshclam.conf'

step() { printf '\n== %s\n' "$1"; }
fail() {
  echo "deploy.sh : $1" >&2
  exit 1
}
# Adresses en écoute sur l'hôte (TCP), sans les processus : elles ne doivent pas changer. La boucle
# locale n'expose rien au réseau, et d'autres processus de l'hôte y ouvrent des ports à tout moment ;
# les ports publiés par la stack, boucle locale comprise, sont vus par PortBindings. Un ss en échec
# est un échec : deux relevés vides ne prouveraient rien.
ports() {
  listening=$(ss -tlnH) || return 1
  printf '%s\n' "$listening" | awk '{print $4}' |
    grep -Ev '^(127\.[0-9.]+(%[a-z0-9]+)?|\[::1\]|\[::ffff:127\.[0-9.]+\]):' | sort -u
}
# Échec après démarrage (port exposé) : la stack est arrêtée plutôt que laissée exposée.
stop_and_fail() {
  docker compose down || :
  fail "$1"
}
# Un service n'est pas sain dans le délai : ses 50 dernières lignes de journal, puis arrêt.
unhealthy() {
  echo "deploy.sh : service non sain après 5 minutes" >&2
  docker compose ps --all --format '{{.Service}} {{.Health}}' | while read -r service health; do
    [ "$health" = healthy ] && continue
    echo "--- $service ($health) : 50 dernières lignes du journal" >&2
    docker compose logs --tail 50 "$service" >&2 || :
  done
  exit 1
}

# Pas de coupure de compte pendant un déploiement : core est arrêté un moment (account.sh prend ce verrou).
exec 8<.
flock -w 300 8 || fail "account.sh est en cours depuis 5 minutes ; rien n'est démarré"

step "contrôle des secrets"
case "$ENV_DIR/" in
  "$STACKS"/*) fail "le dossier de secrets $ENV_DIR est sous $STACKS : git add -A le publierait" ;;
esac
# Sans cette valeur, le realm importé garderait le texte littéral du modèle (public) comme secret.
KEY=NEWGATE_ADMIN_CLIENT_SECRET
grep -q "^$KEY=." "$ENV_DIR/newgate-keycloak.env" ||
  fail "$KEY absente ou vide dans $ENV_DIR/newgate-keycloak.env (lancer ./secrets.sh)"

# L'antivirus est de toute instance (D-88) : rôle d'analyse, accès de admin au drive (rattrapage D-93, santé D-91).
# Le module email a sa base depuis D-106 : ses deux rôles.
# Tout ce qui manque est dit d'un coup ; secrets.sh complète une instance en service sans rien changer d'autre.
ABSENT_KEYS=
for entry in "newgate-admin.env NEWGATE_DATABASE_URL_DRIVE" \
  "newgate-admin.env NEWGATE_RELAY_DATABASE_URL_DRIVE" \
  "newgate-admin.env NEWGATE_PG_WORKER_PASSWORD_DRIVE" \
  "newgate-admin.env NEWGATE_PG_PASSWORD_EMAIL" \
  "newgate-admin.env NEWGATE_PG_RELAY_PASSWORD_EMAIL" \
  "newgate-core.env NEWGATE_DATABASE_URL_EMAIL" \
  "newgate-worker.env NEWGATE_RELAY_DATABASE_URL_EMAIL" \
  "newgate-worker.env NEWGATE_WORKER_DATABASE_URL_DRIVE"; do
  # shellcheck disable=SC2086
  set -- $entry
  grep -q "^$2=." "$ENV_DIR/$1" 2>/dev/null || ABSENT_KEYS="$ABSENT_KEYS $2 ($1)"
done
[ -z "$ABSENT_KEYS" ] ||
  fail "absentes ou vides :$ABSENT_KEYS : lancer ./secrets.sh, qui les ajoute sans rien changer d'autre ; rien n'est démarré"

[ -z "$RELAY_FILE" ] || [ -s "$RELAY_FILE" ] ||
  fail "$RELAY_FILE absent ou vide : y écrire le mot de passe du relais (propriétaire 2000, mode 400)"

if [ -n "$OFFICE_PROOF_KEY" ]; then
  step "contrôle de l'éditeur Office (D-85)"
  LSM=$(cat "${NEWGATE_LSM_FILE:-/sys/kernel/security/lsm}") || LSM=
  case ",$LSM," in
    *,landlock,*) ;;
    *) fail "Landlock absent du noyau (/sys/kernel/security/lsm : ${LSM:-illisible}) : sans lui, l'éditeur n'isole pas les documents. L'activer (paramètre lsm= du noyau) ou retirer hosts.office ; rien n'est démarré" ;;
  esac
  # Collabora en prend 2 (cpus: 2) : Docker refuserait de le créer, une fois les autres arrêtés.
  [ "$(nproc)" -ge 2 ] ||
    fail "l'éditeur demande 2 cœurs, le serveur en a $(nproc) : retirer hosts.office ; rien n'est démarré"
  if [ ! -f "$OFFICE_PROOF_KEY" ] || [ ! -s "$OFFICE_PROOF_KEY" ]; then
    fail "$OFFICE_PROOF_KEY absent ou vide : lancer ./secrets.sh, qui complète les secrets sans les changer ; rien n'est démarré"
  fi
  # Collabora (utilisateur 1001) doit la lire, et lui seul : illisible, il ne signerait plus ses demandes.
  [ "$(stat -c '%u %a' "$OFFICE_PROOF_KEY")" = '1001 400' ] ||
    fail "$OFFICE_PROOF_KEY doit être à l'utilisateur 1001, en mode 400 : chown 1001:1001 $OFFICE_PROOF_KEY && chmod 400 $OFFICE_PROOF_KEY ; rien n'est démarré"
fi

step "contrôle de la mémoire pour clamd (D-88)"
# clamd tient ses signatures en mémoire (941 Mio mesurés, 1,1 Gio au pic) : sans la place, le noyau arrêterait un
# service au hasard. Ce que clamd tient déjà compte comme libre, sinon un redéploiement s'en refuserait lui-même.
MEMINFO=${NEWGATE_MEMINFO_FILE:-/proc/meminfo}
AVAILABLE_MB=$(awk '/^MemAvailable:/ { printf "%d", $2 / 1024 }' "$MEMINFO") ||
  fail "MemAvailable illisible dans $MEMINFO ; rien n'est démarré"
[ -n "$AVAILABLE_MB" ] || fail "MemAvailable absent de $MEMINFO ; rien n'est démarré"
CLAMD_MB=0
CLAMD_ID=$(docker compose ps -q clamd 2>/dev/null) || CLAMD_ID=
if [ -n "$CLAMD_ID" ]; then
  CLAMD_MB=$(docker stats --no-stream --format '{{.MemUsage}}' "$CLAMD_ID" 2>/dev/null |
    awk '{ n = $1; u = $1; sub(/[0-9.]+/, "", u); sub(/[A-Za-z]+$/, "", n);
      m = (u == "GiB") ? n * 1024 : (u == "MiB") ? n : (u == "KiB") ? n / 1024 : 0; printf "%d", m }') || CLAMD_MB=0
  [ -n "$CLAMD_MB" ] || CLAMD_MB=0
fi
NEEDED_MB=$((CLAMD_MEMORY_MB + 512))
[ $((AVAILABLE_MB + CLAMD_MB)) -ge "$NEEDED_MB" ] ||
  fail "mémoire insuffisante pour clamd : $AVAILABLE_MB Mio disponibles + $CLAMD_MB Mio déjà à clamd = $((AVAILABLE_MB + CLAMD_MB)) Mio, il en faut $NEEDED_MB Mio (memory.clamd $CLAMD_MEMORY_MB + 512) ; rien n'est démarré"

if [ "${NEWGATE_FIREWALL_SKIP:-}" != 1 ]; then
  step "contrôle du pare-feu de scan-out (D-88)"
  ./scan-host.sh check || fail "pare-feu de la sortie de l'antivirus (scan-out) absent : rien n'est démarré"
  # Celles de ce rendu : un changement de sous-réseau ou de résolveur change les règles.
  ./scan-host.sh firewall || fail "pare-feu de la sortie de l'antivirus (scan-out) refusé : rien n'est démarré"
fi

if [ "$MAIL" = yes ] && [ "${NEWGATE_FIREWALL_SKIP:-}" != 1 ]; then
  step "contrôle du pare-feu du mail (D-73)"
  ./mail-host.sh check || fail "pare-feu de la sortie du mail absent : rien n'est démarré"
  # Celles de ce rendu : un passage au relais change les ports permis.
  ./mail-host.sh firewall || fail "pare-feu de la sortie du mail refusé : rien n'est démarré"
fi

if [ "$MAIL" = yes ]; then
  if [ "${NEWGATE_WAL_SKIP:-}" != 1 ]; then
    step "contrôle de la sauvegarde continue (D-82)"
    ./wal-backup.sh check || fail "sauvegarde des journaux absente : rien n'est démarré"
  fi
  # Absent, Docker le créerait au nom de root, et Postgres ne pourrait rien y écrire.
  [ -d "$WAL_DIR" ] || install -d -m 700 -o "${OWNER%:*}" -g "${OWNER#*:}" "$WAL_DIR" ||
    fail "dossier $WAL_DIR non créé"
fi

step "contrôle du réseau $PROXY_NETWORK (D-71)"
# Réseau dédié Traefik ↔ NewGate : interne, il ne donne ni accès direct aux autres stacks ni sortie
# Internet. Le réseau partagé du serveur laisserait un voisin joindre Stalwart sans passer par Traefik.
INTERNAL=$(docker network inspect --format '{{.Internal}}' "$PROXY_NETWORK") ||
  fail "réseau $PROXY_NETWORK absent : $CREATE, puis y joindre Traefik à une adresse fixe hors de --ip-range (docs/ops/instance.md)"
[ "$INTERNAL" = true ] ||
  fail "réseau $PROXY_NETWORK non interne : le recréer avec $CREATE (docs/ops/instance.md)"

step "contrôle de compose.yaml"
docker compose config -q || fail "compose.yaml invalide"

step "téléchargement des images"
docker compose --profile admin pull || fail "téléchargement des images en échec"

if [ "$MAIL" = yes ]; then
  step "certificat du mail (D-82)"
  ./mail-host.sh export || fail "certificat du mail en échec : aucun service n'est arrêté ni démarré"
fi

BEFORE=$(mktemp)
AFTER=$(mktemp)
LIMITS=$(mktemp)
ALIASES=$(mktemp)
ZONES=$(mktemp)
trap 'rm -f "$BEFORE" "$AFTER" "$LIMITS" "$ALIASES" "$ZONES"' EXIT
ports >"$BEFORE" || fail "ss en échec : impossible de relever les ports en écoute"

step "démarrage des bases (postgres, seaweedfs)"
# shellcheck disable=SC2086
docker compose up -d $WAIT postgres seaweedfs || unhealthy
# Postgres recréé (nouvelle image, nouveaux réglages) : un Keycloak resté en marche garde des connexions
# mortes et refuse les demandes (HTTP 400 ou 500). Plus ancien que Postgres, il redémarre ; les dates de
# Docker sont en UTC, comparées à la seconde.
PG_ID=$(docker compose ps -q postgres) || fail "conteneur postgres illisible"
KC_ID=$(docker compose ps -q keycloak) || fail "conteneur keycloak illisible"
if [ -n "$PG_ID" ] && [ -n "$KC_ID" ]; then
  PG_START=$(docker inspect --format '{{.State.StartedAt}}' "$PG_ID") || fail "date de démarrage de postgres illisible"
  KC_START=$(docker inspect --format '{{.State.StartedAt}}' "$KC_ID") || fail "date de démarrage de keycloak illisible"
  OLDEST=$(printf '%.19s\n%.19s\n' "$KC_START" "$PG_START" | sort | head -n 1)
  if [ "$OLDEST" = "$(printf '%.19s' "$KC_START")" ]; then
    docker compose restart keycloak || fail "redémarrage de keycloak en échec"
  fi
fi

step "préparation : base, bucket, migrations"
for command in bootstrap create-bucket migrate; do
  docker compose run --rm admin "$command" ||
    fail "admin $command en échec : aucun autre service n'est démarré"
done

step "signatures de l'antivirus (D-88)"
# Obligatoires : sans clamd, aucun contenu ne sort de l'attente. Un volume vide est rempli par un freshclam
# ponctuel, dont on attend la fin ; un volume qui contient autre chose que les bases officielles est refusé.
code=0
./scan-host.sh db || code=$?
case "$code" in
  0) ;;
  2)
    # Le démon de freshclam, s'il tourne, a l'adresse du service : un seul à la fois.
    docker compose stop freshclam || fail "arrêt de freshclam en échec : aucun autre service n'est démarré"
    # shellcheck disable=SC2086
    docker compose run --rm --no-deps freshclam $FRESHCLAM_ONCE ||
      fail "premier téléchargement des signatures (freshclam) en échec : TCP 443 et DNS sont-ils ouverts ? (docs/ops/instance.md) ; aucun autre service n'est démarré"
    ./scan-host.sh db ||
      fail "signatures absentes ou refusées après le téléchargement : aucun autre service n'est démarré"
    ;;
  *) fail "signatures de l'antivirus refusées (main et daily officiels seuls, jamais de signatures de test) : aucun autre service n'est démarré" ;;
esac
# shellcheck disable=SC2086
docker compose up -d $WAIT clamd freshclam || unhealthy

if [ "$MAIL" = yes ]; then
  step "adresses mail (D-74)"
  # Calculées avant d'arrêter Stalwart : un échec ici laisse le mail en service. Keycloak donne le
  # compte de chaque nom d'utilisateur ; un utilisateur jamais connecté est signalé, sans échec.
  # shellcheck disable=SC2086
  docker compose up -d $WAIT keycloak || unhealthy
  # core arrêté pendant la lecture : une adresse créée ou retirée dans l'appli entre elle et l'arrêt
  # de Stalwart serait défaite par le plan (D-105). Il redémarre avec la stack.
  docker compose stop core || fail "arrêt de core en échec"
  if ! docker compose run --rm -T admin mail-addresses <mail-addresses.json >"$ALIASES"; then
    docker compose start core || :
    fail "admin mail-addresses en échec : plan Stalwart non appliqué"
  fi
fi

step "plan Stalwart (D-66)"
# Stalwart arrêté, un conteneur jetable en mode récupération (API d'administration sur sa boucle
# locale) reçoit le plan, puis disparaît avec son mot de passe d'administration, tiré à chaque
# déploiement. Le mot de passe passe par l'environnement, jamais par une ligne de commande de l'hôte.
docker compose stop stalwart || fail "arrêt de Stalwart en échec"
STALWART_RECOVERY_ADMIN="admin:$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
export STALWART_RECOVERY_ADMIN
plan_failed() {
  docker compose --profile setup rm -sf stalwart-plan || :
  fail "plan Stalwart en échec : aucun autre service n'est démarré"
}
# shellcheck disable=SC2086
docker compose --profile setup up -d $WAIT stalwart-plan || plan_failed
# shellcheck disable=SC2016
docker compose --profile setup exec -T stalwart-plan sh -c 'exec stalwart-cli --url http://127.0.0.1:8081 --user admin --password "${STALWART_RECOVERY_ADMIN#admin:}" apply --file /etc/stalwart/plan.ndjson' ||
  plan_failed
if [ "$MAIL" = yes ]; then
  # shellcheck disable=SC2016
  docker compose --profile setup exec -T stalwart-plan sh -c 'exec stalwart-cli --url http://127.0.0.1:8081 --user admin --password "${STALWART_RECOVERY_ADMIN#admin:}" apply --stdin' <"$ALIASES" ||
    plan_failed
  # shellcheck disable=SC2016
  docker compose --profile setup exec -T stalwart-plan sh -c 'exec stalwart-cli --url http://127.0.0.1:8081 --user admin --password "${STALWART_RECOVERY_ADMIN#admin:}" query Domain --fields name,dnsZoneFile --json' >"$ZONES" ||
    plan_failed
fi
docker compose --profile setup rm -sf stalwart-plan || fail "suppression de stalwart-plan en échec"
unset STALWART_RECOVERY_ADMIN

step "démarrage de la stack"
# shellcheck disable=SC2086
docker compose up -d --remove-orphans $WAIT || unhealthy

step "contrôle des membres du réseau $PROXY_NETWORK (D-71)"
# Chaque adresse de confiance est celle de Traefik, jamais d'un conteneur de la stack (il serait cru quand
# il pose X-Forwarded-For), et aucun conteneur d'une autre stack n'est sur le réseau. Les conteneurs de
# la stack sont ceux de compose, pas ceux dont le nom commence par newgate-.
MEMBERS=$(docker network inspect --format '{{range .Containers}}{{println .Name .IPv4Address}}{{end}}' "$PROXY_NETWORK") ||
  stop_and_fail "membres du réseau $PROXY_NETWORK illisibles ; stack arrêtée"
OURS=$(docker compose ps --format '{{.Name}}') ||
  stop_and_fail "conteneurs de la stack illisibles ; stack arrêtée"
OURS=" $(printf '%s\n' "$OURS" | tr '\n' ' ')"
for ip in $TRAEFIK_IPS; do
  holder=$(printf '%s\n' "$MEMBERS" | awk -v ip="$ip" '{ split($2, a, "/") } a[1] == ip { print $1 }')
  [ -n "$holder" ] ||
    stop_and_fail "aucun conteneur n'a l'adresse de Traefik $ip sur $PROXY_NETWORK ; stack arrêtée"
  if [ "$MAIL" = yes ]; then
    # Lecture et envoi restent privés : seul le 25 de Traefik peut écouter sur toutes les adresses.
    OPEN=$(docker inspect --format '{{range $p, $b := .HostConfig.PortBindings}}{{range $b}}{{println .HostIp .HostPort}}{{end}}{{end}}' "$holder" |
      awk '{ ip = NF > 1 ? $1 : ""; port = $NF } port ~ /^(465|587|993)$/ && (ip == "" || ip == "0.0.0.0" || ip == "::") { print port }')
    [ -z "$OPEN" ] ||
      stop_and_fail "Traefik ouvre sur toutes les adresses de l'hôte : $(printf '%s\n' "$OPEN" | tr '\n' ' '); les lier à l'adresse du réseau privé (D-82) ; stack arrêtée"
  fi
  case "$OURS" in
    *" $holder "*) stop_and_fail "$holder a l'adresse de Traefik $ip (réseau créé sans --ip-range ?) ; stack arrêtée" ;;
  esac
done
FOREIGN=$(printf '%s\n' "$MEMBERS" | awk -v ours="$OURS" -v trusted=" $TRAEFIK_IPS " \
  '$1 != "" && index(ours, " " $1 " ") == 0 { split($2, a, "/"); if (index(trusted, " " a[1] " ") == 0) print $1 }')
[ -z "$FOREIGN" ] ||
  stop_and_fail "conteneurs d'autres stacks sur $PROXY_NETWORK : $(printf '%s\n' "$FOREIGN" | tr '\n' ' ') ; stack arrêtée"

step "contrôle des sorties de l'antivirus (D-88)"
# clamd n'a que le réseau scan, interne : aucune sortie, quel que soit le pare-feu de l'hôte.
if docker compose exec -T clamd nc -w 3 1.1.1.1 443 </dev/null >/dev/null 2>&1; then
  stop_and_fail "clamd atteint Internet : son réseau n'est pas interne ; stack arrêtée"
fi
# freshclam sort en TCP 443 seulement (le CDN des signatures n'a pas d'adresse fixe) : le port 80 doit être fermé.
if [ "${NEWGATE_FIREWALL_SKIP:-}" != 1 ] &&
  docker compose exec -T freshclam nc -w 3 1.1.1.1 80 </dev/null >/dev/null 2>&1; then
  stop_and_fail "freshclam sort vers Internet hors du port 443 : sudo ./scan-host.sh install ; stack arrêtée"
fi

step "contrôle de Stalwart (D-69)"
# Stalwart ne lit l'émetteur des jetons dérivés qu'au démarrage : healthy ne prouve pas qu'il les accepte.
docker compose exec -T core node apps/core/src/main.ts admin check-stalwart ||
  fail "Stalwart refuse les jetons de core : sudo docker compose restart stalwart, puis relancer ./deploy.sh"

if [ "$MAIL" = yes ]; then
  step "contrôle du mail (D-73, D-82)"
  if [ "${NEWGATE_FIREWALL_SKIP:-}" != 1 ] &&
    docker compose exec -T stalwart curl -s -m 5 http://1.1.1.1/ >/dev/null; then
    stop_and_fail "Stalwart sort vers Internet hors des ports permis : sudo ./mail-host.sh install ; stack arrêtée"
  fi
  ./mail-host.sh cert || fail "Stalwart ne sert pas le certificat de Traefik (la stack est démarrée)"
fi

step "contrôle des ports"
# Seules les adresses apparues comptent : une autre stack a pu en fermer entre-temps.
ports >"$AFTER" || stop_and_fail "ss en échec : ports non vérifiés, stack arrêtée"
ADDED=$(comm -13 "$BEFORE" "$AFTER")
if [ -n "$ADDED" ]; then
  echo "deploy.sh : nouvelles adresses en écoute sur l'hôte :" >&2
  printf '%s\n' "$ADDED" >&2
  stop_and_fail "stack arrêtée : nouvelle adresse en écoute"
fi
for id in $(docker compose ps -q); do
  bindings=$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")
  case "$bindings" in
    '{}' | 'null') ;;
    *) stop_and_fail "port publié par le conteneur $id : $bindings ; stack arrêtée" ;;
  esac
done

step "rattrapage de l'analyse des contenus (D-93)"
# Après le démarrage complet, jamais avant : tant que l'ancien worker (d'avant l'antivirus) tourne, il réclame tout
# type d'événement et acquitte, sans les traiter, ceux qu'il ne connaît pas ; `scan_queued_at` déjà posé, un second
# rattrapage ne les republierait pas, et les contenus resteraient `pending`. Ici le nouveau worker et un clamd sain
# sont en place. Et après tous les contrôles d'étanchéité, qui font tomber la stack : un rattrapage en échec ne doit
# pas les faire sauter. Les fichiers déposés par l'ancien core entre la migration et ce démarrage, sans événement,
# sont repris aussi. Reprenable : rien n'est republié pour un contenu déjà en file ou analysé ; le débit est celui
# de la voie d'analyse du worker, l'instance reste utilisable.
docker compose run --rm admin drive scan-backfill ||
  fail "admin drive scan-backfill en échec (la stack est démarrée ; relancer ./deploy.sh : le rattrapage reprend où il s'est arrêté)"

if [ "${NEWGATE_FIREWALL_SKIP:-}" != 1 ]; then
  step "nouvelle analyse de ce qui est partagé, chaque nuit (D-125)"
  ./scan-host.sh install-shared || fail "minuterie de l'analyse de nuit non posée (la stack est démarrée)"
  step "rattrapage des comptes coupés dans Keycloak (D-119)"
  ./account.sh install || fail "minuterie des comptes non posée (la stack est démarrée)"
  if [ "$MAIL" = yes ]; then
    ./mail-host.sh install-space || fail "minuterie de la place des boîtes non posée (la stack est démarrée)"
  fi
fi

step "limites des boîtes (D-120)"
# Un compte se borne à son ouverture ; ici, ceux d'avant et les changements d'offre. admin lit les tenants, core
# seul signe pour Stalwart.
docker compose run --rm -T admin mailbox-limits >"$LIMITS" ||
  fail "limites des boîtes non lues (la stack est démarrée ; relancer ./deploy.sh)"
docker compose exec -T core node apps/core/src/main.ts admin mailbox-limits --stdin <"$LIMITS" ||
  fail "limites des boîtes non posées (la stack est démarrée ; relancer ./deploy.sh)"

if [ "$MAIL" = yes ]; then
  step "enregistrements DNS du mail (D-74)"
  cat mail-addresses.json "$ZONES" | docker compose run --rm -T admin mail-dns >dns-records.txt ||
    fail "admin mail-dns en échec (la stack est démarrée)"
  echo "À publier : $STACK/dns-records.txt"
fi

step "déployé : commit $COMMIT"
echo "À faire : git -C $STACKS add -A && git -C $STACKS commit -m 'newgate : $COMMIT'"
