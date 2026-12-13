# Modèles de documents vierges

`blank.docx`, `blank.xlsx` et `blank.pptx` sont ce que « Nouveau » crée (`createOfficeModule().create`).
Ce sont des fichiers binaires, lus par `core` à la demande (`templates.ts`) : ils voyagent avec le code
dans l'image (`COPY . .`, voir `.dockerignore`), et `pnpm images:check core` échoue s'ils manquent.
Ne pas les modifier à la main : les refaire par la méthode ci-dessous, puis relancer
`templates.test.ts`.

## Contenu voulu

| Modèle | Page | Police par défaut |
|---|---|---|
| `blank.docx` | A4 portrait, marges de 2,54 cm | Carlito 11 pt (équivalent métrique de Calibri) |
| `blank.xlsx` | une feuille « Sheet1 » vide, A4 (`paperSize="9"`), marges par défaut d'Excel | Calibri 11 pt |
| `blank.pptx` | 16:9 de PowerPoint (12 192 000 × 6 858 000 EMU), une diapositive de titre vide | Calibri |

Aucune langue n'est imposée (ni `w:lang`, ni `lang` dans les diapositives) : l'éditeur prend celle du
navigateur. Ni macro, ni lien externe, ni propriétés de document : aucun auteur, aucune date, aucun nom
de machine, aucune trace de l'outil de conversion.

## Fabrication

1. **Sources ODF vides** dans `sources/`, écrites à la main (`mimetype` stocké en premier,
   `META-INF/manifest.xml`, `content.xml`, `styles.xml`), une par format : texte (`odt`), tableur (`ods`),
   présentation (`odp`). `unzip` les ouvre ; pour en refaire une, mettre `mimetype` en premier, sans
   compression (`zip -X0`), puis le reste (`zip -X9 -r`).
   Elles fixent la page (21 × 29,7 cm ; 33,867 × 19,05 cm pour la présentation), la police par défaut
   (`Carlito`, 11 pt) et le contenu vide (un paragraphe, une cellule, une diapositive de titre avec un
   titre et un sous-titre vides).
2. **Conversion par Collabora**, dans un conteneur jetable, port publié sur 127.0.0.1 seulement. La route
   `/cool/convert-to` ne doit jamais être ouverte au-delà : la liste blanche de Caddy la ferme.

   ```sh
   docker run -d --name modeles --cap-drop ALL --security-opt no-new-privileges:true --read-only \
     --pids-limit 512 --memory 1536m --tmpfs /tmp:uid=1001,gid=1001 \
     --tmpfs /opt/cool/child-roots:exec,uid=1001,gid=1001 --tmpfs /opt/cool/cache:uid=1001,gid=1001 \
     -p 127.0.0.1:19980:9980 collabora/code@sha256:<empreinte de COLLABORA_IMAGE> \
     --o:ssl.enable=false --o:ssl.termination=true --o:net.proto=IPv4 --o:mount_jail_tree=false \
     --o:admin_console.enable=false --o:security.enable_macros_execution=false --o:home_mode.enable=true
   curl -F data=@blank.odt http://127.0.0.1:19980/cool/convert-to/docx -o converti.docx
   curl -F data=@blank.ods http://127.0.0.1:19980/cool/convert-to/xlsx -o converti.xlsx
   curl -F data=@blank.odp http://127.0.0.1:19980/cool/convert-to/pptx -o converti.pptx
   docker rm -f modeles
   ```

3. **Nettoyage** de chaque fichier converti, avec le script ci-dessous (`unzip`, `sed`, `zip`) :
   propriétés de document supprimées (`docProps`, leurs relations et leurs types de contenu), extensions
   propres à l'outil supprimées, langue et polices de la machine retirées, marges d'Excel rétablies pour
   le tableur, puis archive refaite avec `[Content_Types].xml` en premier, un ordre fixe et la date du
   1er janvier 1980. Les fichiers doivent rester des documents Office valides.

   ```sh
   #!/bin/sh
   # finish.sh <converti.ext> <sortie.ext>   (ext : docx, xlsx ou pptx)
   set -eu
   in=$(realpath "$1"); out=$(realpath -m "$2"); ext=${out##*.}
   work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
   cd "$work"; unzip -q "$in"
   rm -rf docProps
   sed -i -E 's#<Relationship [^>]*Target="docProps/[^>]*/>##g' _rels/.rels
   sed -i -E 's#<Override PartName="/docProps/[^>]*/>##g' '[Content_Types].xml'
   find . -name '*.xml' -exec sed -i -E \
     -e 's#<p:extLst><p:ext uri="urn:com:collaboraoffice[^>]*>.*</p:ext></p:extLst>##' \
     -e 's#<a:ea typeface="DejaVu Sans"/>#<a:ea typeface=""/>#g' \
     -e 's#<a:cs typeface="DejaVu Sans"/>#<a:cs typeface=""/>#g' {} +
   case "$ext" in
     docx) sed -i -E -e 's#<w:lang [^>]*/>##g' -e 's# w:eastAsia="DejaVu Sans" w:cs="DejaVu Sans"##' word/styles.xml ;;
     xlsx)
       sed -i -E -e 's#<fileVersion appName="Calc"/>##' -e 's#<extLst>.*</extLst>##' xl/workbook.xml
       sed -i -E 's#<pageMargins [^>]*/>#<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>#' xl/worksheets/sheet1.xml ;;
     pptx) find ppt -name '*.xml' -exec sed -i -E 's# lang="en-US"##g' {} + ;;
   esac
   find . -type f -exec touch -t 198001010000 {} +
   rm -f "$out"
   { echo '[Content_Types].xml'; find . -type f ! -name '[[]Content_Types].xml' | sed 's#^\./##' | LC_ALL=C sort; } \
     | TZ=UTC zip -q -X9 "$out" -@
   ```

4. **Contrôles** : `xmllint --noout` sur chaque partie XML ; `pnpm --filter @newgate/module-drive exec
   vitest run src/office/templates.test.ts` (types de contenu, relations, absence de macro, d'auteur et
   de trace de l'outil) ; conversion de chaque modèle en PDF par Collabora, rendue en image (A4, 16:9,
   Carlito) ; ouverture dans Microsoft Office par une personne avant de les remplacer.

Fabriqués avec Collabora CODE 26.04.6.2 (`COLLABORA_IMAGE`).
