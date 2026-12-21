# Spike tâche 2 (fait 4) : ZIP « zip64 en flux » (extension zip64 dans l'en-tête local, tailles 64 bits dans le descripteur
# de données), tel que l'écrit zipfile de Python avec force_zip64. clamd 1.4.7 répond OK sans en lire le contenu.
# Le témoin est la signature maison NewGate.Test.Marker (voir docs/notes/clamav-pdfjs-1.3.md). usage : python3 -I zip64-stream.py <dossier>
import os, sys, zipfile

marker = b"abc NEWGATE-TEST-MARKER-0001 xyz"
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
with zipfile.ZipFile(os.path.join(out, "zip-ordinaire.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("a.bin", marker)
with zipfile.ZipFile(os.path.join(out, "zip-descripteur.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    with z.open("a.bin", "w") as f:
        f.write(marker)
with zipfile.ZipFile(os.path.join(out, "zip64-en-flux.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    with z.open("a.bin", "w", force_zip64=True) as f:
        f.write(marker)
