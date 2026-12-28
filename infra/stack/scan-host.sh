#!/bin/sh
# Part de l'antivirus qui vit sur l'hôte (D-88, D-91), rendue par pnpm ops:stack. En root, depuis ce dossier :
#   sudo ./scan-host.sh install    une fois : pare-feu de scan-out avant Docker, santé toutes les 15 minutes
#   sudo ./scan-host.sh firewall   charge scan-firewall.nft
#   sudo ./scan-host.sh check      règles chargées et gardées au redémarrage (deploy.sh)
#   sudo ./scan-host.sh db         signatures du volume : 0 valides, 2 absentes, 1 refusées (deploy.sh)
#   sudo ./scan-host.sh health     contrôle complet, lancé par la minuterie
#   sudo ./scan-host.sh shared     analyse de nouveau ce qui est partagé, lancé chaque nuit (D-125)
#   sudo ./scan-host.sh install-shared   pose cette minuterie (deploy.sh)
# La santé : événements en échec et analyses en attente (admin health), âge des signatures, canari EICAR (une
# seconde tentative 60 s plus tard, puis redémarrage de clamd : ni Docker ni Compose ne redémarrent un conteneur
# `unhealthy`), noms des fichiers du volume des signatures ; puis, si tout va bien, la sonde « push » de
# supervision. Un échec se voit par systemctl --failed, et par l'absence d'appel de la sonde (alerte sous 60 min).
set -eu
umask 077
export LC_ALL=C
cd "$(dirname "$0")"
STACK=$(pwd)
IMAGE='__NEWGATE_CLAMAV_IMAGE__'
VOLUME='__NEWGATE_CLAMAV_DB_VOLUME__'
# Adresse de la sonde « push » : un secret (son jeton est dans l'adresse), donc un fichier du dossier des secrets.
PUSH_FILE=${NEWGATE_SCAN_PUSH_FILE:-__NEWGATE_SECRETS_DIR__/newgate-scan-push.url}
UNITS=${NEWGATE_UNIT_DIR:-/etc/systemd/system}
# Délai entre les deux essais du canari : un rechargement des signatures (une trentaine de secondes) n'est pas une panne.
RETRY_SECONDS=${NEWGATE_SCAN_RETRY_SECONDS:-60}
MAX_AGE_DAYS=3
CANARY='sh /usr/local/bin/canary.sh'

fail() {
  echo "scan-host.sh : $1" >&2
  exit 1
}
# Répétition (sans root) : le propriétaire des fichiers reste celui qui la lance.
if [ "${NEWGATE_HOST_SKIP_ROOT:-}" != 1 ] && [ "$(id -u)" != 0 ]; then
  fail "à lancer en root (sudo)"
fi

firewall() {
  command -v nft >/dev/null 2>&1 || fail "nft absent : installer le paquet nftables"
  nft -f "$STACK/scan-firewall.nft" || fail "scan-firewall.nft refusé"
}

check() {
  for command in "nft list table inet newgate_scan" \
    "systemctl is-enabled newgate-scan-firewall.service newgate-scan-health.timer"; do
    $command >/dev/null 2>&1 || fail "« $command » en échec : sudo ./scan-host.sh install"
  done
}

# Le volume des signatures, lu dans un conteneur sans réseau, en lecture seule, sans droits. 0 : valide ;
# 2 : absent ou vide (rien n'est encore téléchargé) ; 1 : refusé. Un fichier hors des noms officiels pourrait
# être chargé par clamd (signatures locales, liste blanche `.ign2`) : refusé. Les signatures de test (répétition
# de restauration, NEWGATE_SCAN_TEST_SIGNATURES=1) ne passent jamais autrement.
db() {
  # Sans le volume, `docker run -v` en créerait un vide et propriétaire root : freshclam n'y écrirait plus.
  docker volume inspect "$VOLUME" >/dev/null 2>&1 || return 2
  files=$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 64m --user 100:101 -v "$VOLUME:/var/lib/clamav:ro" --entrypoint ls "$IMAGE" -A1 /var/lib/clamav) ||
    {
      echo "scan-host.sh : volume $VOLUME illisible" >&2
      return 1
    }
  [ -n "$files" ] || return 2
  [ "${NEWGATE_SCAN_TEST_SIGNATURES:-}" != 1 ] || return 0
  # Un nom qui n'est pas dans la liste, jamais le contenu d'un fichier ; les tmp. (sans second point : jamais une
  # extension que libclamav charge, .ign2 ou .ldb) sont ceux d'une mise à jour en cours.
  unknown=$(printf '%s\n' "$files" |
    grep -Ev '^(main|daily|bytecode)\.c[vl]d$|^freshclam\.dat$|^tmp\.[A-Za-z0-9_-]+$' | tr -c 'A-Za-z0-9._\n-' '?' | head -n 5) || unknown=
  if [ -n "$unknown" ]; then
    echo "scan-host.sh : fichier hors des noms officiels dans $VOLUME : $(printf '%s' "$unknown" | tr '\n' ' ')" >&2
    return 1
  fi
  for base in main daily; do
    printf '%s\n' "$files" | grep -Eq "^$base\.c[vl]d$" || {
      echo "scan-host.sh : $base.cvd (ou .cld) officiel absent de $VOLUME" >&2
      return 1
    }
  done
}

problems=0
problem() {
  echo "scan-host.sh : $1" >&2
  problems=$((problems + 1))
}

# Date de la base lue dans la réponse de clamd (`ClamAV <moteur>/<base>/<date>`), jamais dans un fichier :
# après un rechargement raté, elle est illisible, et c'est le signal voulu.
signatures_age() {
  [ "${NEWGATE_SCAN_TEST_SIGNATURES:-}" != 1 ] || return 0
  version=$(docker compose exec -T clamd clamdscan --config-file=/etc/clamav/clamd.conf --version 2>/dev/null |
    grep -m 1 '^ClamAV [^/]*/[^/]*/') || version=
  stamp=${version#*/}
  stamp=${stamp#*/}
  built=$(date -u -d "$stamp" +%s 2>/dev/null) || built=
  if [ -z "$stamp" ] || [ -z "$built" ]; then
    problem "date des signatures illisible (réponse de clamd à VERSION) : clamd n'a pas de moteur ?"
    return 0
  fi
  age=$(($(date +%s) - built))
  if [ "$age" -gt $((MAX_AGE_DAYS * 86400)) ]; then
    problem "les signatures ont plus de $MAX_AGE_DAYS jours ($((age / 86400)) jours) : freshclam ne les met plus à jour (docker compose logs freshclam)"
  fi
}

# Le canari : un EICAR assemblé dans le conteneur, FOUND attendu. Deux essais à RETRY_SECONDS d'écart, puis
# redémarrage.
canary() {
  # shellcheck disable=SC2086
  docker compose exec -T clamd $CANARY >/dev/null 2>&1
}
check_canary() {
  canary && return 0
  sleep "$RETRY_SECONDS"
  canary && return 0
  problem "clamd n'analyse plus EICAR après $RETRY_SECONDS s : redémarrage"
  docker compose restart clamd >&2 || problem "redémarrage de clamd en échec"
}

push() {
  if [ -s "$PUSH_FILE" ]; then
    url=$(cat "$PUSH_FILE")
    # L'adresse entre dans une ligne de configuration de curl : un guillemet, une barre oblique inverse ou un saut de
    # ligne y ajouterait des directives (output, config...). Refusée sans la nommer : elle porte un jeton.
    case "$url" in
      *[!A-Za-z0-9._~:/?\&=%+@-]*)
        echo "scan-host.sh : adresse de la sonde refusée (caractère non permis dans $PUSH_FILE) : aucun appel" >&2
        return 0
        ;;
    esac
    # L'adresse porte un jeton : ni dans le journal, ni dans l'erreur de curl, ni dans ses arguments (lisibles par tous
    # dans /proc/*/cmdline) : elle passe par la configuration de curl, sur son entrée standard.
    printf 'url = "%s"\n' "$url" | curl -fsS -m 15 -o /dev/null -K - 2>/dev/null ||
      echo "scan-host.sh : sonde de supervision injoignable" >&2
  else
    echo "scan-host.sh : pas de sonde (fichier $PUSH_FILE absent ou vide) : aucun appel, l'alerte de silence ne sera pas armée"
  fi
}

health() {
  # Un redémarrage qui a vidé les tables (nftables.service) laisserait freshclam sortir sans filtre.
  (check) || problem "pare-feu de scan-out absent ou non rechargé au démarrage"
  docker compose run --rm -T admin health >&2 ||
    problem "admin health : événement en échec ou analyse en attente depuis plus de 10 min (docker compose run --rm admin events failed list, admin drive scan-status)"
  signatures_age
  check_canary
  code=0
  db || code=$?
  [ "$code" = 0 ] || problem "signatures du volume $VOLUME refusées ou absentes"
  [ "$problems" = 0 ] || fail "$problems problème(s), sonde non appelée"
  push
}

shared() {
  docker compose run --rm -T admin drive rescan-shared >&2 ||
    fail "nouvelle analyse de ce qui est partagé inachevée (docker compose run --rm admin drive scan-status)"
}

install_shared() {
  # Le délai passe celui que la commande se donne (2 h).
  cat >"$UNITS/newgate-scan-shared.service" <<EOF
[Unit]
Description=NewGate : nouvelle analyse de ce qui est partagé
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=$STACK/scan-host.sh shared
Nice=10
TimeoutStartSec=3h
EOF
  cat >"$UNITS/newgate-scan-shared.timer" <<EOF
[Unit]
Description=NewGate : nouvelle analyse de ce qui est partagé, chaque nuit

[Timer]
OnCalendar=*-*-* 02:10
RandomizedDelaySec=5m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS/newgate-scan-shared.service" "$UNITS/newgate-scan-shared.timer"
  systemctl daemon-reload
  systemctl enable --now newgate-scan-shared.timer
}

install_units() {
  cat >"$UNITS/newgate-scan-firewall.service" <<EOF
[Unit]
Description=NewGate : pare-feu de la sortie de l'antivirus
# Chargé avant que Docker relance freshclam ; après nftables.service, qui vide toutes les tables.
Before=docker.service
After=nftables.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$STACK/scan-host.sh firewall

[Install]
WantedBy=multi-user.target docker.service
EOF
  cat >"$UNITS/newgate-scan-health.service" <<EOF
[Unit]
Description=NewGate : santé de l'antivirus (canari EICAR, signatures, file des échecs)
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=$STACK/scan-host.sh health
Nice=10
# Un docker qui se fige ne doit pas empiler les passages du timer.
TimeoutStartSec=10min
EOF
  # AccuracySec : par défaut, systemd décale d'une minute.
  cat >"$UNITS/newgate-scan-health.timer" <<EOF
[Unit]
Description=NewGate : santé de l'antivirus, toutes les 15 minutes

[Timer]
OnCalendar=*:0/15
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS/newgate-scan-firewall.service" "$UNITS/newgate-scan-health.service" \
    "$UNITS/newgate-scan-health.timer"
  firewall
  systemctl daemon-reload
  systemctl enable --now newgate-scan-firewall.service newgate-scan-health.timer
}

case "${1:-}" in
  install) install_units ;;
  firewall) firewall ;;
  check) check ;;
  db) db ;;
  health) health ;;
  shared) shared ;;
  install-shared) install_shared ;;
  *) fail "commande attendue : install, firewall, check, db, health, shared ou install-shared" ;;
esac
