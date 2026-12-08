#!/bin/sh
# Déploiement de la stack NewGate (D-53), rendu par pnpm ops:stack pour le commit __NEWGATE_COMMIT__.
# À lancer en root depuis le dossier de la stack : sudo ./deploy.sh
# Une étape en échec arrête tout ; une migration en échec ne démarre rien de plus.
set -eu
cd "$(dirname "$0")"
STACK=$(pwd)
STACKS=$(dirname "$STACK")
COMMIT='__NEWGATE_COMMIT__'
WAIT='--wait --wait-timeout 300'

step() { printf '\n== %s\n' "$1"; }
fail() {
  echo "deploy.sh : $1" >&2
  exit 1
}
# Adresses en écoute sur l'hôte (TCP), sans les processus : elles ne doivent pas changer.
ports() { ss -tlnH | awk '{print $4}' | sort -u; }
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

step "contrôle de compose.yaml"
docker compose config -q || fail "compose.yaml invalide"

step "téléchargement des images"
docker compose --profile admin pull || fail "téléchargement des images en échec"

BEFORE=$(ports)

step "démarrage des bases (postgres, seaweedfs)"
# shellcheck disable=SC2086
docker compose up -d $WAIT postgres seaweedfs || unhealthy

step "préparation : base, bucket, migrations"
for command in bootstrap create-bucket migrate; do
  docker compose run --rm admin "$command" ||
    fail "admin $command en échec : aucun autre service n'est démarré"
done

step "démarrage de la stack"
# shellcheck disable=SC2086
docker compose up -d $WAIT || unhealthy

step "contrôle des ports"
AFTER=$(ports)
if [ "$BEFORE" != "$AFTER" ]; then
  echo "deploy.sh : nouvelles adresses en écoute sur l'hôte :" >&2
  printf '%s\n' "$AFTER" | grep -vxF -e "$BEFORE" >&2 || :
  exit 1
fi
for id in $(docker compose ps -q); do
  bindings=$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")
  case "$bindings" in
    '{}' | 'null') ;;
    *) fail "port publié par le conteneur $id : $bindings" ;;
  esac
done

step "déployé : commit $COMMIT"
echo "À faire : git -C $STACKS add -A && git -C $STACKS commit -m 'newgate : $COMMIT'"
