#!/bin/sh
# Comptes coupés ou rétablis partout (D-119), en root depuis ce dossier :
#   sudo ./account.sh disable <nom de connexion>   coupe
#   sudo ./account.sh enable <nom de connexion>    rétablit
#   sudo ./account.sh sync      rattrapage, lancé par la minuterie : coupe un compte désactivé ou supprimé
#                               dans Keycloak seul, finit une coupure restée en route ; ne rétablit personne
#   sudo ./account.sh install   pose la minuterie (deploy.sh)
# Deux moitiés, car aucun conteneur n'a les deux droits : `admin` touche à Keycloak et à l'état du compte ;
# `core`, seul à pouvoir signer pour Stalwart (D-69), coupe mail, agenda, contacts et mots de passe
# d'application. Relancer est sans danger.
set -eu
cd "$(dirname "$0")"
STACK=$(pwd)
UNITS=${NEWGATE_UNIT_DIR:-/etc/systemd/system}
UUID='[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'

fail() {
  echo "account.sh : $1" >&2
  exit 1
}
usage() {
  echo "usage : sudo ./account.sh disable|enable <nom de connexion>, ou sync, ou install" >&2
  exit 2
}
# Une commande à la fois, déploiement compris (deploy.sh prend le même verrou) : une coupure et un
# rétablissement mêlés laisseraient le compte à moitié ouvert.
lock() {
  # Le dossier, pas le fichier : git remplace le fichier, et le verrou avec.
  exec 9<.
  flock "$@" 9
}
# Vrai si la réponse du conteneur admin ne porte que des lignes « tenant utilisateur ».
only_ids() {
  ! printf '%s\n' "$1" | grep -Eqvx "$UUID $UUID"
}
core_admin() {
  docker compose exec -T core node apps/core/src/main.ts admin "$@"
}

change() { # disable|enable, nom
  lock -w 300 || fail "une autre commande est en cours ; rien n'a changé"
  DONE=yes
  ACCOUNT=$(docker compose run --rm -T admin "account-$1" "--user=$2") || DONE=no
  if [ "$DONE" = no ] && [ "$1" = enable ]; then
    fail "compte non rétabli (voir ci-dessus) ; le mail reste coupé"
  fi
  # Vide si la personne n'a pas de compte NewGate.
  if [ -n "$ACCOUNT" ]; then
    only_ids "$ACCOUNT" && [ "$(printf '%s\n' "$ACCOUNT" | wc -l)" -eq 1 ] ||
      fail "réponse inattendue du conteneur admin ; le mail n'a pas changé, relancer"
    if [ "$1" = disable ]; then
      core_admin mail-suspend --tenant "${ACCOUNT%% *}" --user "${ACCOUNT##* }" --if-exists ||
        fail "mail, agenda et contacts peut-être encore ouverts sur ses appareils ; relancer"
    else
      core_admin mail-resume --tenant "${ACCOUNT%% *}" --user "${ACCOUNT##* }" --if-exists ||
        fail "compte rétabli, mais pas son mail ; relancer"
    fi
  elif [ "$DONE" = no ]; then
    fail "mail, agenda et contacts non coupés, et le reste non confirmé (voir ci-dessus)"
  fi
  [ "$DONE" = yes ] || fail "coupure incomplète (voir ci-dessus) ; relancer"
  if [ "$1" = disable ]; then
    echo "✓ $2 : compte coupé partout ; rien n'est effacé, le mail arrive toujours"
  else
    echo "✓ $2 : compte rétabli ; cette personne recrée ses mots de passe d'application et sa réponse d'absence"
  fi
}

sync_accounts() {
  lock -n || {
    echo "account.sh : déploiement ou autre commande en cours ; au prochain passage"
    exit 0
  }
  CODE=0
  ACCOUNTS=$(docker compose run --rm -T admin account-sync) || CODE=1
  if [ -n "$ACCOUNTS" ]; then
    only_ids "$ACCOUNTS" || fail "réponse inattendue du conteneur admin ; aucun mail coupé"
    printf '%s\n' "$ACCOUNTS" | core_admin mail-suspend --stdin || CODE=1
  fi
  [ "$CODE" = 0 ] || fail "rattrapage incomplet (voir ci-dessus) ; repris au prochain passage"
}

install_units() {
  cat >"$UNITS/newgate-account-sync.service" <<EOF
[Unit]
Description=NewGate : coupe partout les comptes désactivés dans Keycloak
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/bin/sh $STACK/account.sh sync
Nice=10
TimeoutStartSec=10min
EOF
  # À 7, 22, 37 et 52 : la santé de l'antivirus occupe les quarts d'heure.
  cat >"$UNITS/newgate-account-sync.timer" <<EOF
[Unit]
Description=NewGate : rattrapage des comptes, toutes les 15 minutes

[Timer]
OnCalendar=*:7/15
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS/newgate-account-sync.service" "$UNITS/newgate-account-sync.timer"
  systemctl daemon-reload
  systemctl enable --now newgate-account-sync.timer
}

case "${1:-}" in
  disable | enable)
    if [ $# -ne 2 ] || [ -z "$2" ]; then usage; fi
    change "$1" "$2"
    ;;
  sync) sync_accounts ;;
  install) install_units ;;
  *) usage ;;
esac
