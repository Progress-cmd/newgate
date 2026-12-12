#!/bin/sh
# archive_command de Postgres (D-82) : un journal terminé, compressé dans le dossier de la stack. Lancé
# dans le conteneur postgres : sh wal-archive.sh <chemin> <nom>. Postgres garde le journal et réessaie
# tant que cette commande échoue.
set -eu
DIR=${NEWGATE_WAL_DIR:-/wal}
DEST="$DIR/$2.gz"
if [ -e "$DEST" ]; then
  # Arrêt entre l'archivage et sa prise en compte : le même journal revient. Un autre contenu sous le
  # même nom est celui d'une autre base, jamais écrasé.
  gunzip -c "$DEST" | cmp -s - "$1" && exit 0
  echo "wal-archive.sh : $2 existe déjà avec un autre contenu" >&2
  exit 1
fi
gzip -c "$1" >"$DEST.tmp"
sync "$DEST.tmp"
mv "$DEST.tmp" "$DEST"
