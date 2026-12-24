# Compresser et extraire des ZIP dans Fichiers

**Demande de Francis, 2026-12-24.** Décision : D-113. Règles de sécurité : section « Sécurité » ci-dessous, reprises dans `docs/securite/drive.md` avec leurs preuves pendant la réalisation.

## Ce que fait l'appli

**Compresser** (un ou plusieurs éléments choisis, là où l'on peut écrire) :
- Un ZIP apparaît dans le même dossier : `Photos.zip` pour un seul élément, `Archive.zip` pour plusieurs, avec `(2)` si le nom est pris.
- Les contenus sont vraiment compressés, sauf ceux qui le sont déjà (photos, vidéos, docx, zip).
- Seuls les fichiers déclarés sains entrent. Les autres sont laissés de côté et nommés.

**Extraire** (un fichier `.zip`) :
- Un nouveau dossier du nom de l'archive apparaît à côté, avec `(2)` si le nom est pris. Rien d'existant n'est modifié. Si l'archive ne contient qu'un dossier, il n'est pas répété à l'intérieur.
- Dates des fichiers non reprises ; accents lus correctement, y compris dans les vieux ZIP de Windows.
- Un bilan nomme ce qui a été laissé de côté, et pourquoi.

**Protéger par mot de passe** (D-114, demande de Francis) :
- Sur un fichier ou une sélection : un ZIP chiffré en AES-256 à côté, `rapport.pdf.zip`. « Extraire » demande le mot de passe et rend les fichiers.
- À l'écran, avant de valider : un mot de passe perdu ne se retrouve pas ; les noms des fichiers restent visibles ; l'original reste, avec une case pour le mettre à la corbeille.
- S'ouvre avec 7-Zip, Keka et les outils qui lisent l'AES. L'Explorateur de Windows, le Finder et les téléphones sont à essayer (`docs/compat/`).

**Pendant le travail** : une ligne d'avancement avec « Annuler ». On peut continuer à se servir de l'appli, ou la fermer. **Tout ou rien** : le ZIP ou le dossier n'apparaît qu'une fois complet. Échec, annulation ou redémarrage du serveur : rien n'apparaît, et l'espace est rendu.

**Hors périmètre** : RAR, 7z, tar ; mot de passe posé dans un PDF ou un document Office lui-même ; ouvrir un ZIP sans l'extraire ; choisir les fichiers à extraire ; ZIP contenus dans un ZIP (ils restent des fichiers).

## Limites

| Limite | Valeur |
|---|---|
| Travaux en même temps | 1 par personne, 2 sur l'instance ; les suivants attendent leur tour, 5 par personne au plus |
| Éléments | 10 000, dossiers compris (comme D-104) |
| Taille totale | 20 Gio, et l'espace restant de la personne |
| Taille d'un fichier, ZIP créé compris | Celle d'un envoi (`maxFileSizeMb`) |
| Profondeur | 64 niveaux, comme partout dans Fichiers |
| Durée | 1 h |

## Sécurité

| Menace | Règle |
|---|---|
| Bombe : petit ZIP, contenu énorme | Les octets **réellement** sortis sont comptés au fil de la lecture ; la taille annoncée n'est jamais crue. Un fichier plus gros qu'annoncé arrête tout. L'espace est réservé avant d'écrire |
| Bombe par recouvrement : plusieurs entrées lisent les mêmes octets | Entrées qui se recouvrent refusées avant toute extraction |
| Sortir du dossier (`../`, chemin absolu, `C:\`) | Archive refusée en entier. De plus, un chemin ne devient jamais un chemin de disque ni une clé S3 : seulement des noms de nœuds, sous un dossier neuf |
| Liens symboliques, fichiers spéciaux | Laissés de côté |
| Noms interdits dans Fichiers, noms qui se confondent (`a.txt` et `A.txt`) | Mêmes règles que pour un envoi : nom interdit laissé de côté et signalé, doublon renommé `(2)` |
| Archive construite pour planter ou bloquer le lecteur | Lecture et décompression dans un fil séparé, sans secret, sans base ni réseau, mémoire bornée et arrêt forcé, comme l'assainissement du mail. Le reste de l'appli continue |
| Contourner l'antivirus en passant par un ZIP | Extraire : archive saine exigée, ou trop grosse pour l'antivirus et déposée par la personne ; chaque fichier sorti est un contenu neuf, `pending`, analysé à part. Compresser : contenus sains seulement, et le ZIP créé est lui aussi analysé. Un fichier refusé ne peut donc pas ressortir sain (R12) |
| Fuite du mot de passe | Dans le corps de la requête, jamais dans une adresse. Ni base, ni journal, ni événement : en mémoire seulement, effacé à la fin. Un redémarrage abandonne le travail |
| ZIP chiffré qui cache un virus | Aucune libération automatique pour un ZIP venu d'ailleurs. Celui de NewGate ne contient que des contenus sains, et se télécharge seulement par la personne qui l'a créé |
| Agir chez quelqu'un d'autre | Lecture exigée sur la source, écriture sur le dossier d'arrivée, vérifiées au départ **et** juste avant d'afficher le résultat. Sinon 404 |
| Compte désactivé, source supprimée pendant le travail | Travail abandonné, rien n'apparaît |
| Contenus orphelins après un arrêt | Chaque clé S3 est notée avant l'écriture, puis effacée par le mécanisme de D-48 si le travail n'aboutit pas |
| Saturer l'antivirus : 10 000 fichiers d'un coup | Voie d'analyse à part (D-89), un contenu à la fois. **Reste** : les envois suivants attendent derrière. Acceptable pour l'instance personnelle ; à traiter avec l'équité entre clients (liste C de `avant-ouverture.md`) |

## Technique

- Module `drive`. Table `drive.archive_jobs` (tenant, RLS forcée) : type, état, source, dossier d'arrivée, octets et éléments faits, bilan borné à 100 noms, bail. Exécution dans `core`, qui a déjà le stockage et les droits ; le worker garde son rôle limité à l'analyse (D-89).
- `POST /api/v1/drive/compressions`, `POST /api/v1/drive/extractions` → `202` et le travail ; `GET /api/v1/drive/archive-jobs` ; `DELETE /api/v1/drive/archive-jobs/{id}` pour annuler.
- Lecture par morceaux dans S3 (`Range`), sans fichier temporaire. Les nœuds sont créés dans une seule transaction, à la fin.
- `@zip.js/zip.js` 2.27.0 (BSD-3-Clause, sans dépendance, version figée) pour lire, écrire et chiffrer. `yauzl` et `yazl`, prévus d'abord, ne chiffrent pas. Une faille de `yauzl` corrigée depuis (CVE-2026-31988, un ZIP piégé arrêtait le processus) montre l'utilité du fil séparé. `client-zip` reste pour le téléchargement.

## Étapes, une PR

1. **Fait.** Lecture sûre d'un ZIP (fil séparé), mots de passe compris, avec un jeu d'archives piégées : bombe, recouvrement, `../`, liens, chiffrée, tronquée, ZIP64, noms en CP850, vraies archives de Windows, macOS et Linux.
2. Table des travaux : file, avancement, annulation, reprise après un arrêt, espace réservé puis rendu.
3. Extraire : droits, antivirus, création en une fois.
4. Compresser, puis protéger par mot de passe (si D-114 est acceptée).
5. Écrans (ordinateur et téléphone), FR et EN, clavier et lecteur d'écran. **Captures à valider par Francis.**
6. Mesures : temps et mémoire pour 1 Gio et pour 10 000 petits fichiers ; relecture indépendante avant la fusion.
