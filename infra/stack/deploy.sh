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
WAIT='--wait --wait-timeout 300'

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

step "contrôle des secrets"
case "$ENV_DIR/" in
  "$STACKS"/*) fail "le dossier de secrets $ENV_DIR est sous $STACKS : git add -A le publierait" ;;
esac
# Sans cette valeur, le realm importé garderait le texte littéral du modèle (public) comme secret.
KEY=NEWGATE_ADMIN_CLIENT_SECRET
grep -q "^$KEY=." "$ENV_DIR/newgate-keycloak.env" ||
  fail "$KEY absente ou vide dans $ENV_DIR/newgate-keycloak.env (lancer ./secrets.sh)"

step "contrôle de compose.yaml"
docker compose config -q || fail "compose.yaml invalide"

step "téléchargement des images"
docker compose --profile admin pull || fail "téléchargement des images en échec"

BEFORE=$(mktemp)
AFTER=$(mktemp)
trap 'rm -f "$BEFORE" "$AFTER"' EXIT
ports >"$BEFORE" || fail "ss en échec : impossible de relever les ports en écoute"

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
docker compose up -d --remove-orphans $WAIT || unhealthy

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

step "déployé : commit $COMMIT"
echo "À faire : git -C $STACKS add -A && git -C $STACKS commit -m 'newgate : $COMMIT'"
