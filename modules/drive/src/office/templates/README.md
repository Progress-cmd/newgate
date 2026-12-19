# Modèles de documents vierges

`blank.docx`, `blank.xlsx` et `blank.pptx` sont ce que « Nouveau » crée (`createOfficeModule().create`).
Ce sont des fichiers binaires, lus par `core` à la demande (`templates.ts`) : ils voyagent avec le code
dans l'image (`COPY . .`, voir `.dockerignore`), et `pnpm images:check core` échoue s'ils manquent ou
sont vides.

**Ne pas les modifier à la main.** La source de vérité est l'arbre XML de `sources/docx`, `sources/xlsx`
et `sources/pptx` (une partie du paquet OOXML par fichier). Après une modification :

```sh
sh modules/drive/src/office/templates/build.sh   # refait les trois .docx, .xlsx et .pptx
pnpm --filter @newgate/module-drive exec vitest run src/office/templates.test.ts
```

`build.sh` n'utilise que `zip` : archive reproductible (`[Content_Types].xml` d'abord, ordre fixe, entrées
datées du 1er janvier 1980), donc deux fabrications donnent les mêmes octets.

## Contenu voulu

| Modèle | Page | Police par défaut |
|---|---|---|
| `blank.docx` | A4 portrait, marges de 2,54 cm (en-tête et pied à 708 twips), style `Normal` par défaut, mode Word 2013 et suivants (`compatibilityMode` 15) | Carlito 11 pt (équivalent métrique de Calibri, `altName` Calibri) |
| `blank.xlsx` | une feuille « Sheet1 » vide, A4 (`paperSize="9"`), marges, hauteur de ligne et largeur de colonne par défaut d'Excel | Calibri 11 pt |
| `blank.pptx` | 16:9 de PowerPoint (12 192 000 × 6 858 000 EMU) ; une diapositive de titre ; un masque (titre, texte, date, pied de page, numéro) et trois dispositions : « Diapositive de titre », « Titre et contenu », « Vide » | Calibri, par les polices du thème (`+mj-lt`, `+mn-lt`) |

Les trois thèmes sont celui d'Office (palette 2013 et suivantes), avec la police du modèle en police des
titres et du texte. Aucune langue n'est imposée (ni `w:lang`, ni `lang` dans les diapositives) : l'éditeur
prend celle du navigateur. Ni macro, ni lien externe, ni propriétés de document (`docProps`) : aucun
auteur, aucune date, aucun nom de machine, aucune trace de l'outil de conversion. Le masque ne porte pas de
champ de date (son texte en mémoire serait une date).

## Origine des sources

- **DOCX et XLSX** : sortie de Collabora pour une source ODF vide (`sources/blank.odt` et `blank.ods`,
  écrites à la main : A4, Carlito 11 pt, un paragraphe ou une cellule vide), puis retouchée à la main :
  propriétés de document, extensions de l'outil (`loext`) et polices de la machine retirées, langue retirée ;
  style `Normal` par défaut, marges d'en-tête, table des polices dédoublonnée, hauteur de ligne, marges
  et feuille vide à la façon d'Excel, thème d'Office.
- **PPTX** : écrit à la main, conforme à ISO/IEC 29500 transitional (la sortie de Collabora, dont
  `sources/blank.odp` est l'origine, avait un masque et une disposition sans zones : une nouvelle diapositive
  aurait été sans titre ni contenu). Les identifiants du masque (2147483648) et des dispositions
  (2147483649 à 2147483651) sont uniques, chaque zone de la diapositive a son pendant (type et indice) dans sa
  disposition, et chaque disposition dépend du masque.

Pour partir d'une source ODF neuve, la convertir dans un Collabora jetable (port publié sur 127.0.0.1
seulement, `/cool/convert-to` ne devant jamais être ouvert au-delà ; la liste blanche de Caddy le ferme) :

```sh
docker run -d --name modeles --cap-drop ALL --security-opt no-new-privileges:true --read-only \
  --pids-limit 512 --memory 1536m --tmpfs /tmp:uid=1001,gid=1001 \
  --tmpfs /opt/cool/child-roots:exec,uid=1001,gid=1001 --tmpfs /opt/cool/cache:uid=1001,gid=1001 \
  -p 127.0.0.1:19980:9980 collabora/code@sha256:<empreinte de COLLABORA_IMAGE> \
  --o:ssl.enable=false --o:ssl.termination=true --o:net.proto=IPv4 --o:mount_jail_tree=false \
  --o:admin_console.enable=false --o:security.enable_macros_execution=false --o:home_mode.enable=true
curl -F data=@sources/blank.odt http://127.0.0.1:19980/cool/convert-to/docx -o converti.docx
docker rm -f modeles
```

## Contrôles

1. `templates.test.ts` : types de contenu, relations, absence de macro, d'auteur et de trace de l'outil,
   zones, identifiants et valeurs ci-dessus.
2. `xmllint --noout` sur chaque partie XML.
3. Dans Collabora (conteneur jetable ci-dessus) : conversion de chaque modèle en PDF, vue en image (A4,
   16:9, Carlito), et aller-retour `convert-to` du PPTX (les trois dispositions et la diapositive
   reviennent). Dans LibreOffice local : ajout d'une diapositive « Titre et contenu » par UNO, qui reçoit
   un titre et un contenu.
4. Ouverture dans Microsoft Office par une personne avant de les remplacer : aucun message de réparation.

Fabriqués avec Collabora CODE 26.04.6.2 (`COLLABORA_IMAGE`).
