#!/bin/sh
# Démarrage de l'image web (D-50) : la configuration de l'interface est lue dans l'environnement au
# démarrage, pas à la construction. Une même image sert donc toutes les instances.
#   NEWGATE_OIDC_ISSUER     émetteur OIDC (https://hôte[:port]/chemin)
#   NEWGATE_OIDC_ORIGIN     son origine (https://hôte[:port]), ajoutée à la CSP
#   NEWGATE_CONTENT_ORIGIN  origine de contenu : messages du webmail (D-77) et aperçus (D-94) ; vide ou
#                           absente sans eux
#   NEWGATE_APP_ORIGIN      origine de l'interface : seule admise à encadrer l'éditeur et les pages de
#                           visionneuse. Avec NEWGATE_CONTENT_ORIGIN, les pages sont servies sur 8082 (D-95)
#   NEWGATE_WEBMAIL         true si l'instance a un webmail (l'interface propose « Mail ») ; vide, absente
#                           ou false sinon
#   Éditeur Office (D-85), les deux ci-dessous avec NEWGATE_APP_ORIGIN, ou aucune :
#   NEWGATE_OFFICE_ORIGIN   son origine, pour la CSP
#   NEWGATE_OFFICE_UPSTREAM Collabora sur le réseau interne (hôte:port), servi sur le port 8081
#   NEWGATE_OFFICE_RELAY_UPSTREAM core (hôte:port), qui relaie la WebSocket de l'éditeur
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
APP_TOKEN='__NEWGATE_APP_ORIGIN__'
VIEWER_CSP_TEMPLATE="${NEWGATE_VIEWER_CSP_TEMPLATE:-/etc/caddy/viewer-csp.template}"
VIEWER_PAGES="${NEWGATE_VIEWER_PAGES:-/etc/caddy/viewer-pages}"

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
office_relay="${NEWGATE_OFFICE_RELAY_UPSTREAM:-}"
app="${NEWGATE_APP_ORIGIN:-}"
webmail="${NEWGATE_WEBMAIL:-false}"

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
if [ -n "$app" ]; then
	matches "$app" "https://${HOST}" ||
		fail NEWGATE_APP_ORIGIN 'origine https:// stricte attendue'
fi
case "$webmail" in
true | false) ;;
*) fail NEWGATE_WEBMAIL 'true, false ou vide attendu' ;;
esac
caddyfile=/etc/caddy/Caddyfile
if [ -n "$office$office_upstream$office_relay" ]; then
	matches "$office" "https://${HOST}" ||
		fail NEWGATE_OFFICE_ORIGIN 'origine https:// stricte attendue avec un éditeur'
	matches "$office_upstream" '[a-z0-9]([a-z0-9.-]*[a-z0-9])?:[0-9]{1,5}' ||
		fail NEWGATE_OFFICE_UPSTREAM 'hôte:port attendu avec un éditeur'
	matches "$office_relay" '[a-z0-9]([a-z0-9.-]*[a-z0-9])?:[0-9]{1,5}' ||
		fail NEWGATE_OFFICE_RELAY_UPSTREAM 'hôte:port de core attendu avec un éditeur'
	[ -n "$app" ] ||
		fail NEWGATE_APP_ORIGIN 'origine https:// stricte attendue avec un éditeur'
	caddyfile=/etc/caddy/office.Caddyfile
fi

template="$(cat "$CSP_TEMPLATE")"
case "$template" in
*"$TOKEN"*) ;;
*) fail "$CSP_TEMPLATE" 'modèle de CSP sans origine à remplacer' ;;
esac

mkdir -p "$RUNTIME_DIR"
printf '{"oidcIssuer":"%s","oidcClientId":"%s","sourceUrl":"%s","contentOrigin":"%s","webmail":%s}\n' \
	"$issuer" "$client_id" "$source_url" "$content" "$webmail" >"$RUNTIME_DIR/config.json.tmp"
mv "$RUNTIME_DIR/config.json.tmp" "$RUNTIME_DIR/config.json"

# Les origines validées ne contiennent ni « | » ni « & » ni « \ » : sans danger pour sed.
NEWGATE_CSP="$(printf '%s' "$template" | sed "s|$TOKEN|$origin|g; s| $CONTENT_TOKEN|${content:+ $content}|g; s| $OFFICE_TOKEN|${office:+ $office}|g")"
export NEWGATE_CSP

# Pages de visionneuse (D-95) : seulement avec les deux origines, qui doivent différer (les pages
# exécutent pdf.js sur un fichier hostile, à côté de rien).
if [ -n "$app" ] && [ -n "$content" ]; then
	# « :443 » est le port par défaut : avec ou sans lui, c'est la même origine.
	[ "$(printf '%s' "$app" | sed 's/:0*443$//')" != "$(printf '%s' "$content" | sed 's/:0*443$//')" ] ||
		fail NEWGATE_CONTENT_ORIGIN "elle doit différer de NEWGATE_APP_ORIGIN"
	viewer="$(cat "$VIEWER_CSP_TEMPLATE")"
	case "$viewer" in
	*"$APP_TOKEN"*) ;;
	*) fail "$VIEWER_CSP_TEMPLATE" 'modèle de CSP sans origine à remplacer' ;;
	esac
	case "$viewer" in
	*"$CONTENT_TOKEN"*) ;;
	*) fail "$VIEWER_CSP_TEMPLATE" 'modèle de CSP sans origine de contenu à remplacer' ;;
	esac
	NEWGATE_VIEWER_CSP="$(printf '%s' "$viewer" | sed "s|$APP_TOKEN|$app|g; s|$CONTENT_TOKEN|$content|g")"
	export NEWGATE_VIEWER_CSP
	mkdir -p "$RUNTIME_DIR/viewer/v"
	for page in image.html pdf.html text.html; do
		sed "s|$APP_TOKEN|$app|g" "$VIEWER_PAGES/$page" >"$RUNTIME_DIR/viewer/v/$page"
	done
	printf 'import %s\nimport /etc/caddy/content.Caddyfile\n' "$caddyfile" >"$RUNTIME_DIR/Caddyfile"
	caddyfile="$RUNTIME_DIR/Caddyfile"
fi

exec caddy run --config "$caddyfile" --adapter caddyfile
