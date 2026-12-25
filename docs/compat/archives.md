# Compatibilité des archives ZIP et des fichiers protégés (D-113 à D-115)

## Vérifié automatiquement

| Ce qui est essayé | Comment |
|---|---|
| ZIP créé par NewGate, ouvert par `unzip` et 7-Zip | `zip-writer.test.ts` |
| ZIP protégé (AES-256), ouvert par 7-Zip avec le bon mot de passe, refusé avec un autre | `zip-writer.test.ts`, parcours `archives.e2e.ts` |
| ZIP de `zip` et de Python (ZIP64), et ZIP chiffrés de 7-Zip (AES, ZipCrypto) et de `zip` (ZipCrypto), lus par NewGate | `zip-reader.test.ts` |
| Noms accentués en UTF-8 et en CP850 (vieux ZIP de Windows) | `zip-reader.test.ts` |

## À essayer par Francis

Avec un même ZIP protégé, créé dans NewGate. Écrire le résultat dans la colonne.

| Outil | ZIP simple | ZIP protégé |
|---|---|---|
| Explorateur de Windows 11 | | |
| 7-Zip ou WinRAR sous Windows | | |
| Finder de macOS | | |
| Keka ou The Unarchiver sous macOS | | |
| Gestionnaire de fichiers d'Android | | |
| Fichiers, sur iPhone | | |
| Gestionnaire d'archives de Linux | | |

L'AES dans un ZIP est une extension de WinZip, que tous les systèmes ne lisent pas sans outil ajouté. L'écran conseille 7-Zip et WinRAR.

## Mot de passe dans le fichier lui-même (D-115)

| Vérifié | Comment |
|---|---|
| PDF et document Office, aller et retour, contenu intact ; mauvais mot de passe refusé | `document-cipher.test.ts` |
| docx, xlsx et pptx protégés par NewGate, ouverts par LibreOffice avec le bon mot de passe, refusés avec un autre | À la main, 2026-12-25 |
| PDF venus d'ailleurs : annotations, langue, `\` et parenthèses, PDF/A, impression limitée | `document-cipher.test.ts` |

À essayer par Francis, avec une copie créée par « Dans le fichier lui-même » :

| Outil | docx, xlsx, pptx | PDF |
|---|---|---|
| Word, Excel, PowerPoint sous Windows ou macOS | | sans objet |
| Office ou Google Docs sur téléphone | | sans objet |
| Lecteur de PDF du navigateur | sans objet | |
| Adobe Reader | sans objet | |
| Lecteur de PDF du téléphone | sans objet | |

Et dans l'autre sens : un document protégé par Word, déposé dans Fichiers, puis « Retirer le mot de passe ».
