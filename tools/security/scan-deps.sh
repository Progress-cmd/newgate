#!/usr/bin/env bash
# Vulnérabilités connues des dépendances (base OSV), à partir du lockfile.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
docker run --rm -v "${repo}/pnpm-lock.yaml:/repo/pnpm-lock.yaml:ro" \
  ghcr.io/google/osv-scanner:v2.7.1 scan source --lockfile /repo/pnpm-lock.yaml
