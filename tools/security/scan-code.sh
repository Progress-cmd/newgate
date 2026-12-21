#!/usr/bin/env bash
# Analyse statique du code (Semgrep, règles TypeScript et Node.js).
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
docker run --rm -v "${repo}:/src:ro" -w /src semgrep/semgrep:1.188.0 \
  semgrep scan --config p/typescript --config p/nodejs --error --metrics=off --quiet \
  --exclude 'node_modules' --exclude '**/fixtures/**' --exclude 'tools/spikes' .
