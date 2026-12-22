#!/usr/bin/env bash
# Sauvegarde continue de Postgres (D-80, D-82), rendue par pnpm ops:stack. En root, depuis ce dossier :
#   sudo ./wal-backup.sh install   une fois : journaux toutes les 5 minutes, copie complète chaque jour
#   sudo ./wal-backup.sh wal       journaux archivés vers le dépôt restic (minuterie)
#   sudo ./wal-backup.sh base      copie complète, point de départ des journaux (minuterie)
#   sudo ./wal-backup.sh restore [instantané]   données perdues : copie complète, puis journaux, les
#                                  derniers par défaut (docs/ops/restauration.md)
#   sudo ./wal-backup.sh check     minuteries en place (deploy.sh)
# Dépôt et mots de passe : fichier d'environnement de restic, hors de ce dossier. Un échec est visible
# par systemctl --failed, et par NEWGATE_WAL_PUSH_URL (sonde « push »), appelée après chaque réussite.
set -euo pipefail
umask 077
export LC_ALL=C
cd "$(dirname "$0")"
STACK=$(pwd)
WAL='__NEWGATE_DATA_DIR__/wal'
PGDIR='__NEWGATE_DATA_DIR__/postgres'
RESTIC_ENV=${NEWGATE_RESTIC_ENV:-__NEWGATE_SECRETS_DIR__/restic.env}
UNITS=${NEWGATE_UNIT_DIR:-/etc/systemd/system}
TIMERS='newgate-wal.timer newgate-base.timer'

fail() {
  echo "wal-backup.sh : $1" >&2
  exit 1
}
if [ "${NEWGATE_HOST_SKIP_ROOT:-}" != 1 ] && [ "$(id -u)" != 0 ]; then
  fail "à lancer en root (sudo)"
fi

repository() {
  [ -r "$RESTIC_ENV" ] || fail "$RESTIC_ENV absent : y mettre RESTIC_REPOSITORY et RESTIC_PASSWORD"
  set -a
  # shellcheck disable=SC1090
  . "$RESTIC_ENV"
  set +a
}

sql() { docker exec newgate-postgres psql -U postgres -d postgres -XtAc "$1"; }

# Trois façons d'avoir des copies qui réussissent et ne se restaurent pas : Postgres n'archive pas,
# n'y arrive plus, ou le dossier contient les journaux d'une autre base (restauration par vidage).
archiving() {
  stuck=$(sql "select case when current_setting('archive_mode') = 'off' then 'off' when last_failed_time > coalesce(last_archived_time, '-infinity') then last_failed_wal end from pg_stat_archiver") ||
    fail "Postgres injoignable"
  [ "$stuck" != off ] || fail "Postgres n'archive pas encore ses journaux : sudo ./deploy.sh d'abord"
  [ -z "$stuck" ] ||
    fail "Postgres n'arrive pas à archiver $stuck dans $WAL : disque plein, droits, ou dossier d'une autre base (docker logs newgate-postgres)"
  system=$(sql 'select system_identifier from pg_control_system()') || fail "Postgres injoignable"
  if [ -s "$WAL/SYSTEM" ]; then
    [ "$(cat "$WAL/SYSTEM")" = "$system" ] ||
      fail "$WAL contient les journaux d'une autre base : l'écarter, recréer le dossier vide (même propriétaire, mode 700), puis ./wal-backup.sh base"
  else
    printf '%s\n' "$system" >"$WAL/SYSTEM"
  fi
}

# Un seul à la fois touche au dossier des journaux ; la copie complète, longue, se fait hors du verrou.
lock() {
  exec 9>"$WAL/.lock"
  flock -w 120 9 || fail "une autre copie des journaux est en cours"
}

copy_journals() {
  restic backup --quiet --retry-lock 2m --tag newgate-wal --exclude '*.tmp' --exclude .lock "$WAL" ||
    fail "copie des journaux en échec ; ils restent dans $WAL"
  # Sans ce contrôle, la sonde resterait verte pendant que les journaux s'accumulent sans fin.
  [ -z "$(find "$WAL/BASE" -mtime +1)" ] ||
    fail "journaux copiés, mais la dernière copie complète a plus de 2 jours : journalctl -u newgate-base"
  # L'adresse entre dans une ligne de configuration de curl : un guillemet, une barre oblique inverse ou un saut de
  # ligne y ajouterait des directives (output, config...). Refusée sans la nommer : elle porte un jeton.
  case "${NEWGATE_WAL_PUSH_URL:-}" in
    *[!A-Za-z0-9._~:/?\&=%+@-]*)
      echo "sonde de supervision : adresse refusée (caractère non permis dans NEWGATE_WAL_PUSH_URL) : aucun appel" >&2
      return 0
      ;;
  esac
  # Elle passe par l'entrée de curl, jamais par ses arguments (visibles dans /proc).
  [ -z "${NEWGATE_WAL_PUSH_URL:-}" ] ||
    printf 'url = "%s"\n' "$NEWGATE_WAL_PUSH_URL" | curl -fsS -m 15 -o /dev/null -K - 2>/dev/null ||
    echo "sonde de supervision injoignable" >&2
}

base() {
  archiving
  # -X none : les journaux de la copie sont dans l'archive, et pg_basebackup attend qu'ils y soient.
  id=$(docker exec newgate-postgres pg_basebackup -U postgres -D - -Ft -X none -c fast |
    restic backup --json --retry-lock 2m --tag newgate-base --stdin --stdin-filename newgate-base.tar |
    sed -n 's/.*"snapshot_id":"\([0-9a-f]*\)".*/\1/p') || fail "copie complète en échec ; la précédente reste valable"
  [ -n "$id" ] || fail "copie complète sans identifiant ; la précédente reste valable"
  lock
  # Le nom de la copie voyage avec les journaux : une copie coupée, jamais nommée ici, ne sera pas relue.
  printf '%s\n' "$id" >"$WAL/BASE.tmp"
  mv "$WAL/BASE.tmp" "$WAL/BASE"
  # Les journaux d'avant cette copie ne servent plus qu'aux instantanés plus anciens, qui les ont.
  start=$(find "$WAL" -name '*.backup.gz' -printf '%f\n' | sort | tail -n 1 | cut -c1-24)
  if [ -n "$start" ]; then
    find "$WAL" -regextype posix-extended -regex '.*/[0-9A-F]{24}(\..*)?\.gz' -printf '%f\n' |
      while read -r name; do
        if [[ "${name:0:24}" < "$start" ]]; then rm -f "${WAL:?}/$name"; fi
      done
  fi
  copy_journals
}

wal() {
  # Première fois, ou après une restauration par vidage : il n'y a pas encore de point de départ.
  if [ ! -s "$WAL/BASE" ]; then
    base
    return
  fi
  archiving
  lock
  copy_journals
}

restore() {
  for dir in "$PGDIR" "$WAL"; do
    [ -d "$dir" ] || fail "$dir absent : le créer (README.md, premier déploiement)"
    [ -z "$(ls -A "$dir")" ] || fail "$dir n'est pas vide : l'écarter d'abord"
  done
  repository
  snapshot=${1:-latest}
  echo "journaux repris :"
  if [ "$snapshot" = latest ]; then
    restic snapshots --tag newgate-wal --latest 1 --compact || fail "dépôt illisible"
  else
    restic snapshots "$snapshot" --compact || fail "instantané $snapshot introuvable"
  fi
  restic restore "$snapshot:$WAL" --tag newgate-wal --target "$WAL" || fail "journaux non restaurés"
  id=$(cat "$WAL/BASE") || fail "journaux sans copie complète (BASE)"
  # Dans l'image de Postgres : son utilisateur et son dossier de données ($PGDATA, propre à la version).
  # shellcheck disable=SC2016
  restic dump "$id" /newgate-base.tar |
    docker compose run --rm -T --no-deps --entrypoint sh postgres -c \
      'umask 077 && mkdir -p "$PGDATA" && tar -x -C "$PGDATA" && touch "$PGDATA/recovery.signal"' ||
    fail "copie complète $id non restaurée"
  docker compose up -d postgres || fail "Postgres ne démarre pas"
  echo "relecture des journaux…"
  until [ "$(sql 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do
    [ -n "$(docker compose ps -q --status running postgres)" ] ||
      fail "Postgres s'est arrêté : docker compose logs postgres"
    sleep 2
  done
  echo "dernière écriture rejouée : $(sql 'select pg_last_xact_replay_timestamp()')"
  echo "si cette heure n'est pas celle attendue : docs/ops/restauration.md, étape 4 bis"
}

install_units() {
  for name in wal base; do
    cat >"$UNITS/newgate-$name.service" <<EOF
[Unit]
Description=NewGate : sauvegarde de Postgres ($name)
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=$STACK/wal-backup.sh $name
Nice=10
EOF
  done
  # AccuracySec : par défaut, systemd décale d'une minute.
  cat >"$UNITS/newgate-wal.timer" <<EOF
[Unit]
Description=NewGate : journaux de Postgres, toutes les 5 minutes

[Timer]
OnCalendar=*:0/5
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
  cat >"$UNITS/newgate-base.timer" <<EOF
[Unit]
Description=NewGate : copie complète de Postgres, chaque jour

[Timer]
OnCalendar=*-*-* 11:30
Persistent=true

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS"/newgate-wal.* "$UNITS"/newgate-base.*
  systemctl daemon-reload
  # shellcheck disable=SC2086
  systemctl enable --now $TIMERS
}

case "${1:-}" in
  install)
    repository
    install_units
    ;;
  wal)
    repository
    wal
    ;;
  base)
    repository
    base
    ;;
  restore) restore "${2:-}" ;;
  check)
    # shellcheck disable=SC2086
    { systemctl is-enabled $TIMERS && systemctl is-active $TIMERS; } >/dev/null 2>&1 ||
      fail "minuteries absentes ou arrêtées : sudo ./wal-backup.sh install"
    ;;
  *) fail "commande attendue : install, wal, base, restore ou check" ;;
esac
