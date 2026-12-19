#!/bin/sh
# Démarrage de l'image web (D-50) : la configuration de l'interface est lue dans l'environnement au
# démarrage, pas à la construction. Une même image sert donc toutes les instances.
#   NEWGATE_OIDC_ISSUER     émetteur OIDC (https://hôte[:port]/chemin)
#   NEWGATE_OIDC_ORIGIN     son origine (https://hôte[:port]), ajoutée à la CSP
#   NEWGATE_CONTENT_ORIGIN  origine des messages du webmail (D-77) ; vide ou absente sans webmail
#   Éditeur Office (D-85), les trois ou aucune :
#   NEWGATE_OFFICE_ORIGIN   son origine, pour la CSP
#   NEWGATE_OFFICE_UPSTREAM Collabora sur le réseau interne (hôte:port), servi sur le port 8081
#   NEWGATE_APP_ORIGIN      origine de l'interface, seule admise à encadrer l'éditeur
#   NEWGATE_OIDC_CLIENT_ID  client public de l'interface (défaut : newgate-web)
#   NEWGATE_SOURCE_URL      dépôt du code source (AGPL §13), https:// ou vide
# Chaque valeur est validée par un motif strict avant d'être écrite : aucune ne peut injecter une
# directive dans la CSP ni sortir de sa chaîne JSON. Une valeur invalide arrête le conteneur.
set -eu

RUNTIME_DIR="${NEWGATE_WEB_RUNTIME_DIR:-/tmp/newgate}"
CSP_TEMPLATE="${NEWGATE_CSP_TEMPLATE:-/etc/caddy/csp.template}"
TOKEN='__NEWGATE_OIDC_ORIGIN__'
CONTENT_TOKEN='__NEWGATE_CONTENT_ORIGIN__'
OFFICE_TOKEN='__NEWGATE_OFFICE_ORIGIN__'

HOST='[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?'
PATH_PART='(/[A-Za-z0-9._~/-]*)?'

fail() {
	echo "web : $1 invalide ($2) ; le conteneur s'arrête" >&2
	exit 1
}

# grep juge ligne par ligne : une ligne valable ferait passer les autres.
matches() {
	[ "$(printf '%s' "$1" | wc -l)" -eq 0 ] || return 1
	printf '%s' "$1" | grep -Eq "^$2\$"
}

issuer="${NEWGATE_OIDC_ISSUER:-}"
origin="${NEWGATE_OIDC_ORIGIN:-}"
client_id="${NEWGATE_OIDC_CLIENT_ID:-newgate-web}"
source_url="${NEWGATE_SOURCE_URL:-}"
content="${NEWGATE_CONTENT_ORIGIN:-}"
office="${NEWGATE_OFFICE_ORIGIN:-}"
office_upstream="${NEWGATE_OFFICE_UPSTREAM:-}"
app="${NEWGATE_APP_ORIGIN:-}"

matches "$issuer" "https://${HOST}${PATH_PART}" ||
	fail NEWGATE_OIDC_ISSUER 'URL https:// attendue'
matches "$origin" "https://${HOST}" ||
	fail NEWGATE_OIDC_ORIGIN 'origine https:// stricte attendue'
case "$issuer" in
"$origin" | "$origin"/*) ;;
*) fail NEWGATE_OIDC_ORIGIN "ce n'est pas l'origine de NEWGATE_OIDC_ISSUER" ;;
esac
matches "$client_id" '[A-Za-z0-9._-]{1,64}' ||
	fail NEWGATE_OIDC_CLIENT_ID 'identifiant de client attendu'
if [ -n "$source_url" ]; then
	matches "$source_url" "https://${HOST}${PATH_PART}" ||
		fail NEWGATE_SOURCE_URL 'URL https:// ou vide attendue'
fi
if [ -n "$content" ]; then
	matches "$content" "https://${HOST}" ||
		fail NEWGATE_CONTENT_ORIGIN 'origine https:// stricte ou vide attendue'
fi
caddyfile=/etc/caddy/Caddyfile
if [ -n "$office$office_upstream$app" ]; then
	matches "$office" "https://${HOST}" ||
		fail NEWGATE_OFFICE_ORIGIN 'origine https:// stricte attendue avec un éditeur'
	matches "$office_upstream" '[a-z0-9]([a-z0-9.-]*[a-z0-9])?:[0-9]{1,5}' ||
		fail NEWGATE_OFFICE_UPSTREAM 'hôte:port attendu avec un éditeur'
	matches "$app" "https://${HOST}" ||
		fail NEWGATE_APP_ORIGIN 'origine https:// stricte attendue avec un éditeur'
	caddyfile=/etc/caddy/office.Caddyfile
fi

template="$(cat "$CSP_TEMPLATE")"
case "$template" in
*"$TOKEN"*) ;;
*) fail "$CSP_TEMPLATE" 'modèle de CSP sans origine à remplacer' ;;
esac

mkdir -p "$RUNTIME_DIR"
printf '{"oidcIssuer":"%s","oidcClientId":"%s","sourceUrl":"%s","contentOrigin":"%s"}\n' \
	"$issuer" "$client_id" "$source_url" "$content" >"$RUNTIME_DIR/config.json.tmp"
mv "$RUNTIME_DIR/config.json.tmp" "$RUNTIME_DIR/config.json"

# Les origines validées ne contiennent ni « | » ni « & » ni « \ » : sans danger pour sed.
NEWGATE_CSP="$(printf '%s' "$template" | sed "s|$TOKEN|$origin|g; s| $CONTENT_TOKEN|${content:+ $content}|g; s| $OFFICE_TOKEN|${office:+ $office}|g")"
export NEWGATE_CSP

exec caddy run --config "$caddyfile" --adapter caddyfile
