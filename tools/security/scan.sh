#!/usr/bin/env bash
# Toutes les analyses de sécurité du dépôt (appelé par `pnpm security`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "${here}/../.." && pwd)"

echo "→ Secrets (historique git des fichiers suivis)"
docker run --rm --network none -v "${repo}:/repo:ro" \
  ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --no-banner --redact

echo "→ Vulnérabilités des dépendances"
bash "${here}/scan-deps.sh"

echo "→ Workflows GitHub Actions"
bash "${here}/scan-workflows.sh"

echo "→ Analyse statique du code"
bash "${here}/scan-code.sh"
