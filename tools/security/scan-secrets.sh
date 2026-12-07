#!/usr/bin/env bash
# Recherche de secrets dans un dossier (contenu des fichiers, sans historique git).
# Usage : scan-secrets.sh <dossier>   — code 1 si un secret est trouvé.
set -euo pipefail
target="$(cd "${1:?usage: scan-secrets.sh <dossier>}" && pwd)"
docker run --rm --network none -v "${target}:/scan:ro" \
  ghcr.io/gitleaks/gitleaks:v8.30.1 dir /scan --no-banner --redact
