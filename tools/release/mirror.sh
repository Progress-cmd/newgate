#!/usr/bin/env bash
# Miroir Codeberg (D-17, D-41) : pousse main et les étiquettes du dépôt courant vers Codeberg.
# Codeberg déconseille les miroirs « pull » : c'est donc GitHub qui pousse, sur chaque push vers main.
#   CODEBERG_TOKEN       jeton Codeberg limité au dépôt (vide : miroir non configuré, rien à faire)
#   CODEBERG_REPOSITORY  propriétaire/dépôt sur Codeberg
# Le jeton passe par la configuration git d'environnement : jamais dans l'URL, les arguments ni les journaux.
# Pas de --mirror, qui pousserait aussi refs/pull/* et les branches de travail.
set -euo pipefail

if [[ -z "${CODEBERG_TOKEN:-}" ]]; then
  echo "miroir Codeberg non configuré (CODEBERG_TOKEN absent) : rien à faire"
  exit 0
fi

repository="${CODEBERG_REPOSITORY:-}"
if [[ ! "${repository}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || [[ "${repository}" == *..* ]]; then
  echo "CODEBERG_REPOSITORY invalide : propriétaire/dépôt attendu" >&2
  exit 2
fi

base="${NEWGATE_MIRROR_BASE_URL:-https://codeberg.org}"
# Forgejo accepte le jeton comme identifiant HTTP Basic, avec le mot de passe x-oauth-basic.
auth="$(printf '%s:x-oauth-basic' "${CODEBERG_TOKEN}" | base64 | tr -d '\n')"
export GIT_TERMINAL_PROMPT=0
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.${base}/.extraHeader"
export GIT_CONFIG_VALUE_0="Authorization: Basic ${auth}"

git push --quiet "${base}/${repository}.git" "HEAD:refs/heads/main" "refs/tags/*:refs/tags/*"
echo "miroir Codeberg à jour : ${repository}"
