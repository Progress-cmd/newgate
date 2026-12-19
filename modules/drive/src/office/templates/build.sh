#!/bin/sh
# Refait blank.docx, blank.xlsx et blank.pptx depuis les arbres XML de sources/ (voir README.md).
# Archives reproductibles : [Content_Types].xml d'abord, ordre fixe, date du 1er janvier 1980.
# Usage : sh build.sh [dossier de sortie, par défaut ce dossier]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "${1:-$here}" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for ext in docx xlsx pptx; do
  rm -rf "$work/tree" && cp -R "$here/sources/$ext" "$work/tree"
  (
    cd "$work/tree"
    find . -type f -exec touch -t 198001010000 {} +
    rm -f "$out/blank.$ext"
    { echo '[Content_Types].xml'; find . -type f ! -name '[[]Content_Types].xml' | sed 's#^\./##' | LC_ALL=C sort; } \
      | TZ=UTC zip -q -X9 "$out/blank.$ext" -@
  )
done
