# Spike tâche 2 : archives d'essai (bombes et limites), écrites dans le dossier donné. usage : python3 -I make-archives.py <dossier>
import io, os, sys, zipfile

out = sys.argv[1]
os.makedirs(out, exist_ok=True)

# 20 niveaux d'archives imbriquées (MaxRecursion 16)
data = b"contenu interne\n"
for level in range(20):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"niveau-{level}.bin" if level == 0 else f"niveau-{level}.zip", data)
    data = buf.getvalue()
open(os.path.join(out, "nested-20.zip"), "wb").write(data)

# 10 001 fichiers (MaxFiles 10 000)
with zipfile.ZipFile(os.path.join(out, "files-10001.zip"), "w", zipfile.ZIP_STORED) as z:
    for i in range(10001):
        z.writestr(f"f{i}.txt", b"x")

# Un fichier de 1,1 Gio de zéros dans une archive (MaxFileSize 1 Gio) : environ 1 Mio compressé
with zipfile.ZipFile(os.path.join(out, "one-file-1.1g.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    with z.open("zeros.bin", "w", force_zip64=False) as f:
        block = bytes(1 << 20)
        for _ in range(1126):
            f.write(block)

# Quatre fichiers de 600 Mio (2,4 Gio au total, MaxScanSize 2 Gio ; chacun sous MaxFileSize)
with zipfile.ZipFile(os.path.join(out, "four-files-2.4g.zip"), "w", zipfile.ZIP_DEFLATED) as z:
    for n in range(4):
        with z.open(f"zeros{n}.bin", "w") as f:
            block = bytes(1 << 20)
            for _ in range(600):
                f.write(block)
