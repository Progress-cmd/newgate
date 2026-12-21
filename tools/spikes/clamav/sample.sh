#!/bin/sh
# Spike tâche 2 : échantillonne la mémoire d'un conteneur (cgroup v2) et la taille de son dossier temporaire.
# usage : sample.sh <conteneur> <fichier de sortie> [dossier temporaire dans le conteneur]
# Colonnes : secondes, memory.current, anon, file, taille du dossier temporaire (octets), memory.peak
set -eu
name="$1"; out="$2"; tmp="${3:-}"
id=$(docker inspect "$name" --format '{{.Id}}')
cg="/sys/fs/cgroup/system.slice/docker-$id.scope"
start=$(date +%s)
: > "$out"
while [ -d "$cg" ]; do
  cur=$(cat "$cg/memory.current"); peak=$(cat "$cg/memory.peak")
  anon=$(awk '$1=="anon"{print $2}' "$cg/memory.stat"); file=$(awk '$1=="file"{print $2}' "$cg/memory.stat")
  size=0
  if [ -n "$tmp" ]; then size=$(docker exec "$name" sh -c "du -sk $tmp 2>/dev/null | cut -f1" 2>/dev/null || echo 0); size=$((${size:-0} * 1024)); fi
  echo "$(( $(date +%s) - start )) $cur $anon $file $size $peak" >> "$out"
  sleep 1
done
