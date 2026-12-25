#!/bin/sh
# Part du mail qui vit sur l'hôte (D-73, D-82), rendue par pnpm ops:stack. En root, depuis ce dossier :
#   sudo ./mail-host.sh install    une fois : pare-feu avant Docker, entretien deux fois par jour
#   sudo ./mail-host.sh firewall   charge mail-firewall.nft
#   sudo ./mail-host.sh export     certificat de Traefik vers le dossier de Stalwart, sans y toucher (deploy.sh)
#   sudo ./mail-host.sh cert       certificat de Traefik vers Stalwart, redémarré s'il a changé
#   sudo ./mail-host.sh maintain   firewall puis cert (minuterie)
#   sudo ./mail-host.sh space      alerte si une boîte dépasse le seuil (minuterie)
#   sudo ./mail-host.sh install-space   pose cette minuterie (deploy.sh)
#   sudo ./mail-host.sh check      règles chargées et gardées au redémarrage (deploy.sh)
# Échec, montré par systemctl --failed : certificat absent, non servi ou proche de sa fin ; boîte trop pleine.
set -eu
umask 077
cd "$(dirname "$0")"
STACK=$(pwd)
ACME='__NEWGATE_ACME_FILE__'
TLS_DIR='__NEWGATE_MAIL_TLS_DIR__'
IMAGE='__NEWGATE_CORE_IMAGE__'
HOSTS='__NEWGATE_MAIL_CERT_HOSTS__'
# Taille d'une boîte qui alerte, en Go (mail.spaceAlertGb d'instance.yaml).
SPACE_ALERT_GB='__NEWGATE_MAIL_SPACE_ALERT_GB__'
UNITS=${NEWGATE_UNIT_DIR:-/etc/systemd/system}
# Jours restants en dessous desquels Traefik aurait déjà dû renouveler.
MIN_DAYS=10

fail() {
  echo "mail-host.sh : $1" >&2
  exit 1
}
# Répétition (sans root) : le propriétaire des fichiers reste celui qui la lance.
if [ "${NEWGATE_HOST_SKIP_ROOT:-}" != 1 ] && [ "$(id -u)" != 0 ]; then
  fail "à lancer en root (sudo)"
fi

# mail-cert.mjs dans l'image core, déjà vérifiée : ni réseau (sauf celui donné), ni écriture, ni droits.
cert_tool() {
  network=$1
  shift
  # --log-driver none : extract rend la clé privée sur sa sortie, que Docker garderait dans ses journaux.
  docker run -i --rm --log-driver none --network "$network" --read-only --cap-drop ALL \
    --security-opt no-new-privileges --memory 128m --user 65534:65534 \
    --entrypoint node "$IMAGE" --input-type=module -e "$(cat mail-cert.mjs)" mail-cert.mjs "$@"
}

firewall() {
  command -v nft >/dev/null 2>&1 || fail "nft absent : installer le paquet nftables"
  nft -f "$STACK/mail-firewall.nft" || fail "mail-firewall.nft refusé"
}

export_cert() {
  TMP=$(mktemp -d)
  trap 'rm -f "$TMP/all" "$TMP/tls.crt" "$TMP/tls.key"; rmdir "$TMP"' EXIT
  # shellcheck disable=SC2086
  cert_tool none extract $HOSTS <"$ACME" >"$TMP/all" ||
    fail "export du certificat en échec ($ACME) ; l'ancien est gardé"
  sed -n '/BEGIN CERTIFICATE/,/END CERTIFICATE/p' "$TMP/all" >"$TMP/tls.crt"
  sed -n '/BEGIN .*PRIVATE KEY/,/END .*PRIVATE KEY/p' "$TMP/all" >"$TMP/tls.key"
  changed=no
  if ! cmp -s "$TMP/tls.crt" "$TLS_DIR/tls.crt" || ! cmp -s "$TMP/tls.key" "$TLS_DIR/tls.key"; then
    changed=yes
    mkdir -p "$TLS_DIR"
    # Le certificat en dernier : une interruption entre les deux laisse un écart, réparé au passage suivant.
    for f in tls.key tls.crt; do
      cp "$TMP/$f" "$TLS_DIR/.$f.new"
      if [ "${NEWGATE_HOST_SKIP_ROOT:-}" = 1 ]; then
        chmod 644 "$TLS_DIR/.$f.new"
      else
        # Utilisateur stalwart de l'image.
        chown 2000:2000 "$TLS_DIR/.$f.new"
        chmod 400 "$TLS_DIR/.$f.new"
      fi
      mv "$TLS_DIR/.$f.new" "$TLS_DIR/$f"
    done
    if [ "${NEWGATE_HOST_SKIP_ROOT:-}" = 1 ]; then
      chmod 755 "$TLS_DIR"
    else
      chown 2000:2000 "$TLS_DIR"
      chmod 500 "$TLS_DIR"
    fi
  fi
}

# Stalwart ne relit ses fichiers qu'au démarrage : quelques secondes de coupure.
restart_stalwart() {
  docker compose restart stalwart || fail "redémarrage de Stalwart en échec"
  docker compose up -d --wait --wait-timeout 300 --no-recreate stalwart ||
    fail "Stalwart non sain après le changement de certificat"
}
probe_cert() { cert_tool "container:$id" probe "$MIN_DAYS" <"$TLS_DIR/tls.crt"; }

cert() {
  export_cert
  # Avant le premier déploiement, Stalwart n'existe pas encore : il lira les fichiers à son démarrage.
  id=$(docker compose ps -q stalwart) || id=
  [ -n "$id" ] || return 0
  [ "$changed" = no ] || restart_stalwart
  code=0
  probe_cert || code=$?
  # 3 : il sert encore l'ancien (déploiement coupé après l'export, redémarrage manqué).
  if [ "$code" = 3 ] && [ "$changed" = no ]; then
    restart_stalwart
    code=0
    probe_cert || code=$?
  fi
  [ "$code" = 0 ] || fail "certificat du mail à examiner"
}

# Le journal ne nomme personne : la commande sans seuil, lancée à la main, dit de qui il s'agit.
space() {
  # deploy.sh prend le même verrou : il recrée core et arrête Stalwart un moment.
  exec 9<.
  flock -w "${NEWGATE_LOCK_WAIT:-300}" 9 || {
    echo "mail-host.sh : déploiement en cours ; place mesurée au prochain passage"
    exit 0
  }
  id=$(docker compose ps -aq core) || fail "place des boîtes non mesurée : docker compose en échec"
  # Avant le premier déploiement, core n'existe pas encore.
  [ -n "$id" ] || return 0
  code=0
  docker compose exec -T core node apps/core/src/main.ts admin mail-space \
    --alert-gb "$SPACE_ALERT_GB" || code=$?
  [ "$code" != 2 ] ||
    fail "boîte trop pleine : sudo docker compose exec core node apps/core/src/main.ts admin mail-space"
  [ "$code" = 0 ] || fail "place des boîtes non mesurée (core arrêté, ou deploy.sh à lancer)"
}

# À part du certificat : une boîte trop pleine ne cache pas une panne de l'autre.
install_space() {
  cat >"$UNITS/newgate-mail-space.service" <<EOF
[Unit]
Description=NewGate : place prise par les boîtes
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=$STACK/mail-host.sh space
EOF
  cat >"$UNITS/newgate-mail-space.timer" <<EOF
[Unit]
Description=NewGate : place prise par les boîtes, une fois par jour

[Timer]
OnCalendar=*-*-* 05:40
RandomizedDelaySec=5m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS/newgate-mail-space.service" "$UNITS/newgate-mail-space.timer"
  systemctl daemon-reload
  systemctl enable --now newgate-mail-space.timer
}

check() {
  for command in "nft list table inet newgate_mail" \
    "systemctl is-enabled newgate-mail-firewall.service newgate-mail-maintain.timer"; do
    $command >/dev/null 2>&1 || fail "« $command » en échec : sudo ./mail-host.sh install"
  done
}

install_units() {
  cat >"$UNITS/newgate-mail-firewall.service" <<EOF
[Unit]
Description=NewGate : pare-feu de la sortie du mail
# Chargé avant que Docker relance Stalwart ; après nftables.service, qui vide toutes les tables.
Before=docker.service
After=nftables.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$STACK/mail-host.sh firewall

[Install]
WantedBy=multi-user.target docker.service
EOF
  cat >"$UNITS/newgate-mail-maintain.service" <<EOF
[Unit]
Description=NewGate : certificat et pare-feu du mail
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=$STACK/mail-host.sh maintain
EOF
  cat >"$UNITS/newgate-mail-maintain.timer" <<EOF
[Unit]
Description=NewGate : entretien du mail, deux fois par jour

[Timer]
OnCalendar=*-*-* 04,16:20
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  chmod 644 "$UNITS/newgate-mail-firewall.service" "$UNITS/newgate-mail-maintain.service" \
    "$UNITS/newgate-mail-maintain.timer"
  firewall
  systemctl daemon-reload
  systemctl enable --now newgate-mail-firewall.service newgate-mail-maintain.timer
}

case "${1:-}" in
  install) install_units ;;
  firewall) firewall ;;
  export) export_cert ;;
  cert) cert ;;
  maintain)
    firewall
    cert
    ;;
  space) space ;;
  install-space) install_space ;;
  check) check ;;
  *) fail "commande attendue : install, firewall, export, cert, maintain, space, install-space ou check" ;;
esac
