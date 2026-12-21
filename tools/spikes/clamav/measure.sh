#!/bin/sh
# Spike tâche 2 : lance un client INSTREAM pendant que la mémoire du conteneur est échantillonnée.
# usage : measure.sh <conteneur> <ip> <fichier d'échantillons> <dossier temporaire> <arguments de instream.mjs…>
set -eu
here=$(dirname "$0")
name="$1"; ip="$2"; out="$3"; tmp="$4"; shift 4
setsid nohup "$here/sample.sh" "$name" "$out" "$tmp" >/dev/null 2>&1 &
pid=$!
sleep 2
node "$here/instream.mjs" "$ip" 3310 "$@"
sleep 3
kill "$pid" 2>/dev/null || true
pkill -f "sample.sh $name" 2>/dev/null || true
awk 'NR==1{base=$3} {if($2>c)c=$2; if($3>a)a=$3; if($4>f)f=$4; if($5>t)t=$5; p=$6} END{printf "repos anon=%d MiB | max current=%d MiB, max anon=%d MiB, max file=%d MiB, max tmp=%d MiB | memory.peak=%d MiB\n", base/1048576, c/1048576, a/1048576, f/1048576, t/1048576, p/1048576}' "$out"
