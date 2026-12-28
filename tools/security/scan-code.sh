#!/usr/bin/env bash
# Analyse statique du code (Semgrep, règles TypeScript et Node.js).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
# Dans une copie de travail (`git worktree`), semgrep doit atteindre le dépôt d'origine pour lister les fichiers suivis.
history="$(git -C "${repo}" rev-parse --path-format=absolute --git-common-dir)"
docker run --rm -v "${repo}:/src:ro" -v "${history}:${history}:ro" -w /src semgrep/semgrep:1.188.0 \
  semgrep scan --config p/typescript --config p/nodejs --error --metrics=off --quiet \
  --exclude 'node_modules' --exclude '**/fixtures/**' --exclude 'tools/spikes' .
