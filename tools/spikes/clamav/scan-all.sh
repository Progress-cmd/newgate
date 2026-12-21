#!/bin/sh
# Spike tâche 2 : envoie chaque fichier du dossier à clamd (INSTREAM) et affiche « fichier -> réponse ».
# usage : scan-all.sh <ip> <dossier> [wait-ms]
here=$(dirname "$0")
for f in "$2"/*; do
  [ -f "$f" ] || continue
  printf '%s -> ' "$(basename "$f")"
  node "$here/instream.mjs" "$1" 3310 --file "$f" --wait-ms "${3:-120000}" | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(l.reply+" ("+l.ms+" ms"+(l.error?", "+l.error:"")+")")'
done
