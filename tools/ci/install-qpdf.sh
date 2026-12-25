#!/usr/bin/env bash
# Mot de passe d'un PDF (D-115) : `qpdf`, lancé par les tests du module drive. Absent de l'image des exécuteurs.
set -euo pipefail
command -v qpdf >/dev/null && exit 0
sudo apt-get update -q
sudo apt-get install -yq --no-install-recommends qpdf
