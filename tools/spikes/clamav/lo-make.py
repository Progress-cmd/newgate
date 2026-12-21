# Spike tâche 2 : documents Office protégés par mot de passe, par LibreOffice (UNO).
# usage : python3 lo-make.py <dossier> ; produit enc-*.docx, enc-*.xlsx, enc-*.pptx, et *.odt protégé.
import os, subprocess, sys, time
import uno
from com.sun.star.beans import PropertyValue

out = os.path.abspath(sys.argv[1])
profile = "file://" + os.environ.get("LO_PROFILE", "/tmp/lo-spike-profile")
proc = subprocess.Popen(
    ["soffice", "--headless", "--norestore", f"-env:UserInstallation={profile}",
     "--accept=socket,host=127.0.0.1,port=2002;urp;"],
    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def prop(name, value):
    p = PropertyValue(); p.Name = name; p.Value = value; return p

ctx = None
for _ in range(60):
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
        ctx = resolver.resolve("uno:socket,host=127.0.0.1,port=2002;urp;StarOffice.ComponentContext")
        break
    except Exception:
        time.sleep(1)
desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)

def save(url_in, name, filter_name, password=None):
    doc = desktop.loadComponentFromURL(uno.systemPathToFileUrl(url_in), "_blank", 0, (prop("Hidden", True),))
    args = [prop("FilterName", filter_name)]
    if password:
        args.append(prop("Password", password))
    doc.storeToURL(uno.systemPathToFileUrl(os.path.join(out, name)), tuple(args))
    doc.close(True)

src = os.path.join(out, "doc.txt")
try:
    save(src, "enc-secret.docx", "MS Word 2007 XML", "secret123")
    save(src, "enc-secret.odt", "writer8", "secret123")
    save(src, "plain.docx", "MS Word 2007 XML")
    # tableur et présentation à partir d'un CSV et d'un texte
    csv = os.path.join(out, "sheet.csv"); open(csv, "w").write("a,b\n1,2\n")
    save(csv, "enc-secret.xlsx", "Calc MS Excel 2007 XML", "secret123")
    save(csv, "plain.xlsx", "Calc MS Excel 2007 XML")
finally:
    try: desktop.terminate()
    except Exception: pass
    time.sleep(1); proc.kill()
