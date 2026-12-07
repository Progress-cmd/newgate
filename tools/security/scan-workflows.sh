#!/usr/bin/env bash
# Audit des workflows GitHub Actions (zizmor) : injections, permissions, épinglage, identifiants.
# Hors ligne : les règles qui interrogent l'API GitHub sont désactivées (la portabilité et
# l'épinglage par SHA sont vérifiés par tools/ci/workflows.test.ts).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
docker run --rm --network none -v "${repo}:/repo:ro" -w /repo \
  ghcr.io/zizmorcore/zizmor:1.33.1@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516 \
  --offline --persona pedantic --no-progress .github/workflows .github/dependabot.yml
