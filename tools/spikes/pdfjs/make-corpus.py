# Spike tâche 2 (faits 8, 12, 13) : PDF de 50 Mio et images d'essai. usage : python3 -I make-corpus.py <dossier>
import io, os, random, struct, sys
from PIL import Image

out = sys.argv[1]
os.makedirs(out, exist_ok=True)

# PDF de 50 pages, une image de 1 Mio (octets aléatoires, non compressibles) par page : environ 50 Mio, sans linéarisation
def build_pdf(path, pages, side=1024, clustered=False):
    # clustered : pages et contenus d'abord, images ensuite (disposition courante) ; sinon chaque page suit son image
    rnd = random.Random(7)
    objs = []
    def add(b): objs.append(b); return len(objs)
    cat = add(b"")          # 1 : catalogue (rempli après)
    pgs = add(b"")          # 2 : arbre des pages
    kids = []
    first_img = 3 + pages * 2 if clustered else None
    for i in range(pages):
        if clustered:
            img_no = first_img + i
            content = b"q 500 0 0 500 50 150 cm /Im0 Do Q BT /F1 24 Tf 50 100 Td (Page %d) Tj ET" % (i + 1)
            c = add(b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream")
            p = add(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents %d 0 R /Resources << /XObject << /Im0 %d 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>" % (c, img_no))
            kids.append(p)
            continue
        data = rnd.randbytes(side * side)
        img = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Length %d >>\nstream\n" % (side, side, len(data)) + data + b"\nendstream")
        content = b"q 500 0 0 500 50 150 cm /Im0 Do Q BT /F1 24 Tf 50 100 Td (Page %d) Tj ET" % (i + 1)
        c = add(b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream")
        p = add(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents %d 0 R /Resources << /XObject << /Im0 %d 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>" % (c, img))
        kids.append(p)
    if clustered:
        for i in range(pages):
            data = rnd.randbytes(side * side)
            add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Length %d >>\nstream\n" % (side, side, len(data)) + data + b"\nendstream")
    objs[cat - 1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    objs[pgs - 1] = b"<< /Type /Pages /Count %d /Kids [%s] >>" % (pages, b" ".join(b"%d 0 R" % k for k in kids))
    buf = io.BytesIO(); buf.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"); offs = []
    for n, b in enumerate(objs, 1):
        offs.append(buf.tell()); buf.write(b"%d 0 obj\n" % n + b + b"\nendobj\n")
    x = buf.tell()
    buf.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for o in offs: buf.write(b"%010d 00000 n \n" % o)
    buf.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x))
    open(path, "wb").write(buf.getvalue())

build_pdf(os.path.join(out, "big-50mib.pdf"), 50)
build_pdf(os.path.join(out, "big-50mib-clustered.pdf"), 50, clustered=True)
build_pdf(os.path.join(out, "small-3pages.pdf"), 3, 256)

# Images : JPEG avec orientation EXIF 6 (à tourner de 90°), GIF animé, PNG, WebP, AVIF si disponible
im = Image.new("RGB", (400, 200), (255, 255, 255))
for x in range(400):
    for y in range(200):
        im.putpixel((x, y), (x * 255 // 400, y * 255 // 200, 128))
for x in range(20):
    for y in range(20):
        im.putpixel((x, y), (255, 0, 0))   # coin haut gauche rouge : repère d'orientation
exif = Image.Exif(); exif[0x0112] = 6
im.save(os.path.join(out, "exif-orientation-6.jpg"), "JPEG", exif=exif, quality=90)
im.save(os.path.join(out, "plain.png"))
im.save(os.path.join(out, "plain.webp"), "WEBP")
try:
    im.save(os.path.join(out, "plain.avif"), "AVIF")
except Exception as e:
    print("AVIF non disponible :", e)
frames = [Image.new("RGB", (64, 64), c) for c in [(255, 0, 0), (0, 255, 0), (0, 0, 255)]]
frames[0].save(os.path.join(out, "animated.gif"), save_all=True, append_images=frames[1:], duration=200, loop=0)
