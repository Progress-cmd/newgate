#!/usr/bin/env bash
# Tâche requise d'un groupe de morceaux : réussit seulement si tous ont réussi.
#   RESULTS  résultats des morceaux, séparés par des espaces (success, failure, cancelled, skipped)
set -euo pipefail

echo "résultats : ${RESULTS:-aucun}"
[[ -n "${RESULTS:-}" ]] || exit 1
for result in $RESULTS; do
  [[ "$result" == success ]] || exit 1
done
