#!/usr/bin/env bash
# Recherche de secrets dans l'historique git d'un dépôt, copies de travail (`git worktree`) comprises.
# Usage : scan-history.sh <dépôt>   — code différent de 0 si un secret est trouvé, ou si rien n'a été lu.
set -euo pipefail
repo="$(cd "${1:?usage: scan-history.sh <dépôt>}" && pwd)"
# Le `.git` d'une copie de travail n'est qu'un chemin vers le dépôt d'origine : il doit exister aussi dans le conteneur.
history="$(git -C "${repo}" rev-parse --path-format=absolute --git-common-dir)"
code=0
said="$(docker run --rm --network none -v "${repo}:/repo:ro" -v "${history}:${history}:ro" \
  ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --no-banner --no-color --redact 2>&1)" || code=$?
echo "${said}"
[[ "${code}" -eq 0 ]] || exit "${code}"
# gitleaks réussit aussi quand git n'a rien pu lire.
if ! grep -qE '\b[1-9][0-9]* commits scanned' <<<"${said}"; then
  echo "Aucun commit lu : l'historique n'a pas été analysé." >&2
  exit 1
fi
