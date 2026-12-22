#!/bin/sh
# Sonde de santé de clamd (D-88), lancée dans son conteneur par la santé de Compose et par scan-host.sh :
# analyse d'un EICAR assemblé ici, à l'exécution, `FOUND` attendu. Jamais un simple ping ni la lecture de la
# version : après un rechargement raté des signatures, clamd reste vivant sans moteur, répond au ping et seul un
# redémarrage le répare (docs/notes/clamav-pdfjs-1.3.md, fait 3). L'EICAR n'est jamais écrit en un morceau,
# ni ici ni dans le dépôt : un antivirus qui lirait ce fichier ne verrait rien.
#
# `nINSTREAM` : la commande, puis un bloc de 68 octets (longueur sur quatre octets, \000\000\000D), puis la
# longueur zéro qui clôt le flux. CLAMD_HOST et CLAMD_PORT ne servent qu'aux essais.
{
  printf 'nINSTREAM\n\000\000\000D'
  printf '%s%s%s%s' 'X5O!P%@AP[4\PZX54(P^)7CC)7}$' 'EICAR-STANDARD-' 'ANTIVIRUS-TEST-FILE' '!$H+H*'
  printf '\000\000\000\000'
} | nc -w 5 "${CLAMD_HOST:-127.0.0.1}" "${CLAMD_PORT:-3310}" | grep -q FOUND
