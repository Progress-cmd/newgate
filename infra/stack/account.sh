#!/bin/sh
# Coupe ou rétablit un compte partout (D-119), en root : sudo ./account.sh disable|enable <nom de connexion>
# Deux moitiés, car aucun conteneur n'a les deux droits : `admin` touche à Keycloak et à l'état du compte ;
# `core`, seul à pouvoir signer pour Stalwart (D-69), coupe mail, agenda, contacts et mots de passe
# d'application. Relancer est sans danger.
set -eu
cd "$(dirname "$0")"

ACTION=${1:-}
NAME=${2:-}
if [ $# -ne 2 ] || [ -z "$NAME" ]; then ACTION=; fi
case "$ACTION" in
  disable) MAIL_ACTION=mail-suspend ;;
  enable) MAIL_ACTION=mail-resume ;;
  *)
    echo "usage : sudo ./account.sh disable|enable <nom de connexion>" >&2
    exit 2
    ;;
esac

# Un seul à la fois : une coupure et un rétablissement mêlés laisseraient le compte à moitié ouvert.
exec 9<account.sh
flock -w 300 9 || {
  echo "account.sh : une autre commande est en cours ; rien n'a changé" >&2
  exit 1
}

DONE=yes
ACCOUNT=$(docker compose run --rm -T admin "account-$ACTION" "--user=$NAME") || DONE=no
if [ "$DONE" = no ] && [ "$ACTION" = enable ]; then
  echo "account.sh : compte non rétabli (voir ci-dessus) ; le mail reste coupé" >&2
  exit 1
fi

# « tenant utilisateur » ; vide si la personne n'a pas de compte NewGate.
if [ -n "$ACCOUNT" ]; then
  UUID='[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'
  if ! printf '%s\n' "$ACCOUNT" | grep -Eqx "$UUID $UUID" || [ "$(printf '%s\n' "$ACCOUNT" | wc -l)" -ne 1 ]; then
    echo "account.sh : réponse inattendue du conteneur admin ; le mail n'a pas changé, relancer" >&2
    exit 1
  fi
  docker compose exec -T core node apps/core/src/main.ts admin "$MAIL_ACTION" \
    --tenant "${ACCOUNT%% *}" --user "${ACCOUNT##* }" --if-exists || {
    if [ "$ACTION" = disable ]; then
      echo "account.sh : mail, agenda et contacts peut-être encore ouverts sur ses appareils ; relancer" >&2
    else
      echo "account.sh : compte rétabli, mais pas son mail ; relancer" >&2
    fi
    exit 1
  }
fi

if [ "$DONE" = no ] && [ -z "$ACCOUNT" ]; then
  echo "account.sh : mail, agenda et contacts non coupés, et le reste non confirmé (voir ci-dessus)" >&2
  exit 1
fi
if [ "$DONE" = no ]; then
  echo "account.sh : coupure incomplète (voir ci-dessus) ; relancer" >&2
  exit 1
fi
if [ "$ACTION" = disable ]; then
  echo "✓ $NAME : compte coupé partout ; rien n'est effacé, le mail arrive toujours"
else
  echo "✓ $NAME : compte rétabli ; cette personne recrée ses mots de passe d'application et sa réponse d'absence"
fi
