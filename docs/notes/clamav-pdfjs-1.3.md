# Faits ClamAV et pdf.js (tâche 2 de la 1.3 et de la 1.7)

Mesures faites le 2026-12-21, avant tout code, pour confirmer ou corriger D-88, D-89, D-94 et D-95. Les scripts jetables de pdf.js sont dans `tools/spikes/pdfjs/` (hors `pnpm check`) ; ceux de ClamAV ont été retirés à la tâche 5 (ils restent dans l'historique Git, commit `b4eaf01`), sauf les deux générateurs d'archives repris dans `tools/compat/antivirus/` ; les fichiers de mesure, les signatures réelles et les corpus sont dans `infra/compose/.local/` (ignoré par git). Aucun fichier de test binaire ni EICAR en clair n'est dans le dépôt : EICAR est assemblé à l'exécution (`packages/testing/src/eicar.ts`).

Machine de mesure : Intel Core Ultra 7 155H, 14 Gio. `clamd` était limité à `--cpus 1 --memory 1536m`. **Le portable de D-81 (8 Gio) n'a pas été mesuré** : tout chiffre de débit ci-dessous est à reprendre sur l'instance (tâche 13).

Versions : ClamAV 1.4.7 (LTS, support jusqu'au 2027-08-15 d'après endoflife.date ; clamav.net refuse les accès automatisés), signatures `daily` v28218, `main` v63, `bytecode` v339 (3 628 217 signatures chargées). pdf.js 5.7.284 (dernière 5.x) et 6.5.438 (dernière 6.x). Playwright 1.65.2 : Chromium, Firefox, WebKit.

## Synthèse : ce qui change dans les décisions

| Fait | Effet |
|---|---|
| F3 | **Un rechargement raté avec `ConcurrentDatabaseReload no` laisse `clamd` vivant mais sans moteur** : `PING` répond `PONG`, `INSTREAM` répond `ERROR`, et rien ne le répare sauf un redémarrage. La santé se fait par une analyse d'EICAR, jamais par `PING`, et un redémarrage doit être fait par l'unité de santé (Docker ne redémarre pas un conteneur `unhealthy`). D-88 précisée. |
| F4 | Deux limites de `AlertExceedsMax` : un membre de ZIP plus gros que `MaxFileSize` est ignoré sans alerte ; un membre dont la taille est renvoyée à l'extension zip64 n'est pas analysé du tout. Compensé par la seconde lecture de NewGate (D-122, AV16). |
| F11 | **64 Kio ne suffisent pas pour lire les dimensions d'un JPEG** : 3 photos de téléphone sur 32 ont leur SOF au-delà (jusqu'à 522 761 octets). D-89 corrigée : lecture par segments, bornée à 1 Mio. |
| F12 | L'origine opaque tient sur les trois moteurs, **mesurée mais pas construite**. Conditions : CORS sur `/v/` et `/d`, requête préalable sans ticket, CSP à origines explicites (WebKit refuse `'self'` en origine opaque), directive CSP `sandbox` sur toute réponse de `/v/` (sinon une navigation directe garde l'origine réelle), `e.origin === 'null'` plus contrôle de `e.source`. D-94 précisée ; C1 reste ouverte jusqu'aux tâches 15 et 17. |
| F8 | `useWasm: false` suffit (0 violation de CSP) mais coûte jusqu'à ×7 sur une page de JPEG 2000. D-95 confirmée avec cette réserve. |
| F8 | Un PDF mal construit fait ouvrir jusqu'à 11 transferts simultanés : au-delà des 8 par utilisateur de D-51. Décidé : plafond d'aperçu dédié de 16 par utilisateur, décompté dans les 64 de l'instance (tâche 14). |
| F9 | `freshclam` a besoin de TCP 443 plus DNS ; le chemin DNS dépend de l'hôte. D-88 précisée. |
| F1, F10 | L'image officielle `1.4.7_base` suffit : pas de repli `newgate-clamav`. |

## F1. L'image officielle tourne-t-elle sans root, en lecture seule, sans capacités ?

**Oui, en remplaçant le point d'entrée.** `clamav/clamav:1.4.7_base` (Alpine, 41 Mo, sans signatures) tourne avec :

```
--user 100:101 --read-only --cap-drop ALL --security-opt no-new-privileges
--entrypoint clamd  ...  --foreground
-v <signatures>:/var/lib/clamav:ro  -v <volume>:/var/log/clamav  -v clamd.conf:/etc/clamav/clamd.conf:ro
```

sur un réseau `--internal` (aucune sortie, aucune résolution DNS). Le dossier temporaire est un volume nommé monté sur `/var/log/clamav` (créé avec le propriétaire `clamav` par recopie du dossier de l'image). L'hôte atteint l'IP du conteneur sur ce réseau.

Points de friction constatés :

- Le script d'entrée par défaut `/init` échoue sans root (`install -d /run/clamav`, `chown -R /var/lib/clamav`). Les variables `CLAMAV_NO_*` ne marchent qu'avec `/init-unprivileged` ; on les évite en lançant `clamd --foreground` directement.
- `LogFile /dev/stdout` échoue (« Symbolic link loop ») : ne pas écrire de `LogFile`, avec `Foreground yes` `clamd` journalise sur la sortie standard.
- La sonde de santé de l'image (`nc localhost 3310`) échoue : `localhost` résout en IPv6 d'abord et `clamd` n'écoute qu'en IPv4. Écrire une sonde qui analyse un EICAR (voir F3 : ni `PING`, ni lecture de `VERSION`).
- `/init-unprivileged` attend indéfiniment `/tmp/clamd.sock` si `clamd` est mort alors que le conteneur paraît « Up ».

Conclusion : pas de `newgate-clamav`. Preuves : `infra/services/clamav/clamd.conf` (repris du banc d'essai), commandes `docker run` ci-dessus.

## F2. Mémoire de `clamd` et de `freshclam`

Mesures lues dans le cgroup v2 (`memory.current`, `memory.stat` anon/file, `memory.peak` ; échantillonneur retiré, commit `b4eaf01`).

| Situation | `clamd` |
|---|---|
| Au repos, signatures chargées | 941 Mio anonymes (946 Mio `current`), pic au chargement 958 Mio |
| Analyse de 100 Mio | 959 Mio anonymes ; 100 Mio dans le dossier temporaire |
| Analyse de 1 Gio | pic anonyme 1 042 Mio ; dossier temporaire 1 024 Mio |
| ZIP de 946 Mo de binaires ELF | pic anonyme 1 119 Mio ; dossier temporaire 1 045 Mio |
| Rechargement, `ConcurrentDatabaseReload no` | environ 28 s ; la mémoire tombe à 3 Mio puis remonte à 941 Mio (pas de doublement) ; `PING` et analyses attendent |
| Rechargement, `ConcurrentDatabaseReload yes` | environ 10 s ; pic 1 970 Mio (doublement) ; analyses servies par l'ancienne base |

- Le plafond de 1 536 Mio de D-88 tient avec environ 400 Mio de marge pour le pire cas mesuré (1 119 Mio anonymes). Avec `yes`, il faudrait environ 2 Gio.
- Le cache de pages du fichier temporaire sature le cgroup pendant une grosse analyse : `memory.peak` y est égal à la limite et ne signifie rien ; c'est la mémoire **anonyme** qu'il faut surveiller. Il n'y a pas eu de OOM.
- `freshclam` : démon au repos 10,5 Mio (pic 17 Mio) ; vérification sans mise à jour 9 Mio ; mise à jour avec `TestDatabases no` pic 120 Mio ; avec le réglage par défaut (`yes`) pic 704 Mio. Les lignes « Testing database » s'impriment quand même avec `no` (c'est une vérification de signature, pas un chargement).

## F3. Que fait `clamd` si le rechargement échoue ?

**Cela contredit l'hypothèse « garde l'ancienne base ou s'arrête ».** Essai : `daily.cvd` tronqué, puis `RELOAD`, avec `ConcurrentDatabaseReload no` (valeur de D-88).

- Le journal dit « keeping the previous instance », mais le moteur est nul.
- `clamd` reste vivant : `PING` → `PONG` ; `VERSION` → `ClamAV 1.4.7/4294967295/invalid timestam` ; `INSTREAM` → `Error writing to temporary file ERROR` ; mémoire environ 2 Mio.
- Il **ne se rétablit pas** quand on remet le bon fichier, même avec `RELOAD` (« Invalid arguments, unable to load signature databases ») : seul un redémarrage répare.
- Des fichiers temporaires restent dans le dossier temporaire quand le moteur est nul.
- Avec `ConcurrentDatabaseReload yes` : l'ancien moteur est conservé et le rechargement suivant réussit.

Conséquences pour D-88 : (1) la sonde de santé analyse un EICAR assemblé à l'exécution (pas de lecture du texte de `VERSION`) ; (2) la mise à jour atomique des signatures par `freshclam` doit rester la seule écriture (pas de fichier tronqué), et un `clamd` en échec est redémarré par l'unité systemd de santé (Docker et Compose ne redémarrent pas un conteneur `unhealthy`) ; (3) le dossier temporaire est vidé à chaque démarrage (déjà dans D-88). Le worker traite `ERROR` comme un échec à rejouer (D-91), jamais comme `clean` : c'est déjà le cas dans D-89.

## F4. Noms de détection et limites de `AlertExceedsMax`

Liste complète des 83 chaînes `Heuristics.*` extraites de `libclamav.so.12` (scratchpad `heur-names.txt`). Pour la régénérer à chaque montée de version de l'image (la correspondance nom → raison est dans `modules/drive/src/domain/verdict.ts`) : `docker run --rm --entrypoint sh "$CLAMAV_IMAGE" -c 'grep -ao "Heuristics\.[A-Za-z0-9._:-]*" /usr/lib/libclamav.so | sort -u'` (`CLAMAV_IMAGE` : `packages/testing/src/clamav.ts`). Observés :

| Cas | Nom renvoyé | Réglage |
|---|---|---|
| ZIP chiffré (ZipCrypto et AES) | `Heuristics.Encrypted.Zip` | `AlertEncryptedArchive yes` |
| 7z chiffré (contenu ou en-têtes) | `Heuristics.Encrypted.7Zip` | idem |
| RAR 4 et 5 chiffrés (noms clairs ou chiffrés ; fichiers publics de libarchive) | `Heuristics.Encrypted.RAR` | idem |
| ZIP à entrées recouvrantes (`zbsm.zip`, bamsoftware.com) | `Heuristics.Zip.OverlappingFiles` | `HeuristicAlerts yes` |
| 20 ZIP imbriqués | `Heuristics.Limits.Exceeded.MaxRecursion` | `MaxRecursion 16`, `AlertExceedsMax yes` |
| 10 001 fichiers dans un ZIP | `Heuristics.Limits.Exceeded.MaxFiles` | `MaxFiles 10000` |
| 4 entrées de 600 Mio de zéros | `Heuristics.Limits.Exceeded.MaxScanSize` | `MaxScanSize` abaissé à 100 Mio pour l'essai |
| Délai dépassé (limite de 2 s pour l'essai) | `Heuristics.Limits.Exceeded.MaxScanTime` | `MaxScanTime` |
| Fichier de premier niveau plus gros que la limite | `Heuristics.Limits.Exceeded.MaxFileSize` | `MaxFileSize` |
| PDF chiffré (mot de passe d'ouverture) | `Heuristics.Encrypted.PDF` | **seulement** avec `AlertEncryptedDoc yes` ; propre avec `no` |
| docx, xlsx, odt chiffrés ; PDF avec mot de passe propriétaire seul | aucune détection | `AlertEncryptedDoc` sans effet |
| Macros VBA réelles (`SimpleMacro.docm` et `.xlsm`, Apache POI) | `Heuristics.OLE2.ContainsMacros.VBA` | avec `AlertOLE2Macros yes` ; `OK` avec `no` (D-88 garde `no`) |
| Signature locale de test | `NewGate.Test.Marker.UNOFFICIAL` | suffixe `.UNOFFICIAL` à connaître pour la validation du nom |

Autres noms de limites : `Heuristics.Limits.Exceeded.Email*` (EmailHeaderBytes, EmailHeaders, EmailLineFoldCnt, EmailMIMEArguments, EmailMIMEPartsPerMessage). Tous respectent `[A-Za-z0-9._:-]{1,128}` : la validation de D-89 les accepte.

**Limites constatées (elles contredisent la prémisse « tout dépassement alerte »)** :

1. Un membre de ZIP plus gros que `MaxFileSize` est **ignoré sans alerte** (le périmètre est tout contenu à signature ZIP, donc aussi les fichiers OOXML et ODF que Collabora ouvre) : un marqueur placé après 120 Mio de zéros dans un ZIP, avec `MaxFileSize 50M`, donne `OK` ; un ZIP à un membre de 1,1 Gio avec la limite de 1 Gio donne `OK` (mesuré une seconde fois après coup : 114 s, `stream: OK`).
2. Un membre dont l'en-tête local renvoie sa taille à l'extension zip64 (`0xFFFFFFFF`), sans descripteur, **n'est pas analysé** : un marqueur dedans donne `OK`. C'est ce qu'écrivent `commande | zip archive.zip -`, `zip -fz` et `ZipFile.open(..., force_zip64=True)` de Python vers un fichier. Reproduction : `tools/compat/antivirus/zip64-stream.py`.

   Corrigé le 2026-12-25 : cette note parlait de « zip64 en flux », avec un descripteur de 64 bits. Ce cas-là, lui, est lu. `zip -fz` semblait détecté parce que son contenu d'essai, trop court, n'était pas compressé.
3. Mesuré le 2026-12-25 (clamd 1.4.7, `MaxFileSize 1M`), aussi `OK` sans lecture : tailles mensongères ; méthodes LZMA (14), AES (99) et inconnues ; méthode locale différente de la table ; taille compressée locale nulle ; deux flux deflate à la suite dans un membre ; table ou fin de table absente ; indicateurs inhabituels dans l'en-tête ; fin de table renvoyant à une extension zip64 absente ; archive suivie d'une autre. Tous passent aussi à l'intérieur d'un autre ZIP.

4. Mesuré le même jour, aussi `OK` sans lecture : tailles ou positions renvoyées à l'extension zip64 dans la table seulement ; archive placée dans le commentaire d'une autre ; fin zip64 mensongère ; taille de table fausse. **Archive accrochée derrière un autre contenu** : lue derrière un programme Windows, un document OLE, un PDF, une image ou du texte, mais jamais ses entrées dont les tailles viennent après les données ; et pas lue du tout derrière un gzip, un tar ou un MP3 (d'un tar, `clamd` lit bien les membres).

5. Mesuré le 2026-12-29, aussi `OK` sans lecture : **un ZIP ordinaire dont un nom d'entrée place « ustar » à l'octet 257** (ou « EFI PART » à l'octet 512). ClamAV compare dans l'ordre des signatures à place fixe, et celles-là passent avant celle du ZIP (`filetypes_int.h` de la 1.4.7, et `daily.ftm` des signatures officielles, qui la remplace) : il croit lire un tar ou un disque. De même, un programme ou un document OLE qui porte « ustar » à cette place n'est plus fouillé. À revérifier à chaque version : lister dans ces tables les signatures de type 0 dont la place n'est pas 0.

6. Mesuré le 2026-12-29, aussi `OK` sans lecture : **un gzip ou un mail** (`.eml`) qui porte « ustar » à l'octet 257, « EFI PART » à 512 ou un en-tête OLE2 (`d0cf11e0a1b11ae1`) à 4. Lus malgré ces marques : PDF, 7z et RTF. Sans effet sur un mail : la somme de contrôle d'un vieux tar sans « ustar », LHA à 2, SIS à 8, `55aa` à 510 (ces types-là ne sont cherchés que si le début n'en a donné aucun). bz2 et xz : non mesurés, refusés de même.

7. Lu dans `untar.c` de la 1.4.7 : ClamAV saute les données des noms longs et des attributs (genres `L`, `K`, `x`, `g`…), n'en cherche pas derrière un dossier ou un lien même si la taille en annonce, saute 512 octets de trop quand un en-tête étendu est vide, ignore une taille redéfinie par un attribut, et s'arrête au premier bloc qui commence par un octet nul. Il cherche tout de même les signatures dans les octets bruts : seul un contenu compressé ou encodé lui échappe. 7-Zip 26, devant un nom long qui contient un en-tête, y retrouve l'entrée cachée.

8. Mesuré le 2026-12-29, `OK` sans lecture sur des tar **bien formés** : premier nom qui commence comme un TIFF (`MM`, `II*`), un GIF, un PNG, un JPEG, un SWF, un PostScript ou une base SQLite. Entre signatures à place fixe, la **dernière** de la liste l'emporte : toutes celles qui suivent « ustar » dans `filetypes_int.h` passent avant lui, et celles qui le précèdent (`MZ`, `Rar!`, `BM`, `ID3`) non. Aussi : fichier à trous au format pax (`GNU.sparse.*`), `size` précédé d'un blanc (GNU tar l'accepte), fichier d'ancien genre au nom de dossier (Python en relit les données comme des en-têtes), et les mêmes pièges dans un tar sans « ustar », que ClamAV reconnaît à sa seule somme de contrôle sans signe.

**Parade (D-122)** : `modules/drive/src/infra/zip-check.ts` relit le ZIP en entier et n'admet que ce qui concorde partout : en-têtes, données, table, fin, sans aucune valeur zip64 dans la table ni la fin. Dans un contenu qui n'est pas un ZIP, chaque entrée est relue à part (D-126, D-131).

Essai aléatoire jetable (en-têtes, table et fin abîmés, blocs zip64 ajoutés, archives dans un commentaire, contenu devant et derrière) : 112 669 archives, 45 025 sautées par ClamAV. NewGate en admet 31, qu'aucun de `unzip`, 7-Zip et Python n'ouvre : elles sont cassées et accrochées derrière un autre contenu. C'est un sondage, pas une preuve : la première version de l'essai, moins large, n'avait rien vu là où une relecture indépendante a trouvé huit contournements.

**Archives morcelées dans un document OLE (D-126)**, mesuré le 2026-12-28 (clamd 1.4.7). `clamd` reconstitue les flux du document : une archive dont les secteurs sont mélangés y est lue en entier. Dans le fichier brut, il lit toute entrée entière d'après son propre en-tête, sans table, même derrière de faux en-têtes. Il ne rend **rien** d'une entrée dont la décompression casse en route, alors que `unzip` et 7-Zip laissent sur le disque ce qui précède la cassure. Les deux continuent aussi où zlib s'arrête : 7-Zip accepte des jeux de codes incomplets, lit une longueur de 3 aux codes 286 et 287, et finit le dernier symbole par des bits à 1 (pendant un octet) ; `unzip` met des zéros (ou des restes du fichier précédent) à la place d'une copie d'avant le début. `unzip` refuse aussi un bloc sans aucune distance, que zlib admet, et n'écrit d'un contenu cassé que ses blocs pleins de 64 Kio ; 7-Zip s'arrête à la taille annoncée, même si les données continuent. Une signature qui porte sur un fichier entier ne reconnaît que la longueur exacte : `partial-inflate.ts`, tolérant, rend donc la lecture la plus longue, puis celle qui s'arrête au premier écart de chaque sorte. Comparé à `unzip` et 7-Zip, à l'octet près, sur 250 000 sorties de blocs **construits** avec ces écarts (abîmer au hasard des données valides ne les produit presque jamais) : 7-Zip concorde toujours ; chez `unzip`, seuls ces restes (0,5 %) et un zéro final (0,03 %) diffèrent.

Sur 660 documents d'essai d'Apache POI, la seconde lecture en refusait 32 (22 `.ppt` sur 121, 8 `.xls` sur 397, 2 `.doc` sur 142) ; elle n'en refuse plus qu'un, un `.xlsb` abîmé. Essai au hasard jetable, documents piégés et morcelés : 27 972 essais, 11 843 admis, dont 969 infectés vus seulement grâce aux morceaux ; aucun n'échappe à la fois à NewGate et à ClamAV tout en s'ouvrant avec `unzip`, 7-Zip ou Python. C'est un sondage, pas une preuve.

**Archive cachée loin de la fin d'un autre contenu (D-131)**, mesuré le 2026-12-28 avec 7-Zip 26.00, `unzip` et Python. 7-Zip cherche une première entrée n'importe où dans une photo, un PDF ou un texte, sans table ; `unzip` et Python ne suivent qu'une table proche de la fin. 7-Zip écarte un en-tête, en première entrée, dans trois cas : tout à zéro ; un octet nul dans le nom suivi d'autre chose ; un champ de l'extension qui déborde, avec un nom vide ou plus de 512 octets restants. Il ne fait plus ces contrôles pour l'entrée qui suit une autre, ni pour celles auxquelles une table le ramène : parti de la seconde entrée, il lit la table derrière elle, même loin de la fin, et remonte à la première. Une entrée dont les tailles viennent après elle s'arrête pour lui au premier descripteur plausible, même au milieu de ses données. `unzip`, envoyé par une table hors du fichier, relit ce qu'il avait en mémoire et peut y trouver une entrée. NewGate n'ignore donc un en-tête illisible, comme apparu par hasard, que si 7-Zip l'écarterait **et** que le fichier ne porte ni entrée plausible ni table. Des indicateurs inconnus ne l'arrêtent pas, même sur une entrée chiffrée.

Sur environ 205 000 fichiers système (programmes, images, polices, documentation), 260 portent la signature d'une entrée sans être des ZIP ; huit sont refusés, tous des programmes ou des paquets de développeur : deux `.jmod` de Java qui contiennent une archive de plus de 10 000 entrées ; `7z.so` et une bibliothèque de compression, où 7-Zip voit lui aussi une archive ; une version de Chromium, `docker-buildx` et deux autres, où la signature apparaît plusieurs fois. Aucune photo, aucun PDF n'en porte. Coût mesuré avec les vraies signatures : 11 ms par entrée donnée à part, soit moins de deux minutes pour 10 000. Essais au hasard jetables contre 7-Zip, `unzip`, Python et `clamd` : la première version laissait passer 15 archives sur 2 400 ; la version retenue, aucune sur 38 000. C'est un sondage, pas une preuve : le cas de « ustar » et celui d'une fausse fin placée avant la vraie ont été trouvés par une relecture indépendante, pas par l'essai.

**Faux tar et faux disques (D-132)**, mesuré le 2026-12-29. Aucun refus sur 170 tar ordinaires (GNU en cinq formats, Python en trois, 7-Zip, `git`, npm, paquets Ruby, archives du système) ni sur les 179 fichiers porteurs d'une des trois marques parmi 592 412 fichiers système. Essai au hasard jetable contre `clamd`, `tar`, 7-Zip et Python : la première version laissait passer le cas du nom long ; la version retenue, rien sur 37 000. C'est un sondage, pas une preuve : les cas du point 8 ont été trouvés par une relecture indépendante, pas par l'essai. Restent admis les contenus dont le premier bloc n'est pas un en-tête (ni marque, ni somme juste) et qui cachent un tar plus loin : GNU tar l'extrait en signalant une erreur, 7-Zip seulement si on lui impose le type. Non essayés : bsdtar, Go, Java, Docker, WinRAR.

Faux refus à connaître, que le déposant peut libérer pour lui : une image disque GPT ; un tar de plus de 10 000 fichiers, à trous, étendu sur plusieurs volumes, ou dont le premier nom imite un autre format ; les ZIP du point 2 et tout ZIP à fin zip64 (plus de 4 Gio ou de 65 535 entrées) ; un APK signé (bloc placé avant la table) ; une archive tronquée ; un ZIP qui contient un installateur portant lui-même un ZIP ; quelques programmes qui manipulent des ZIP ; un `.tar` non compressé ou une image disque qui porte plus de 10 000 entrées d'archive (quelques centaines de documents Office), un ZIP chiffré, ou de gros ZIP morcelés.

Ce qui reste (autres archives, macros) est porté par le risque résiduel R12 de `docs/securite/antivirus-visionneuse.md`. À faire : signaler ces cas en amont à ClamAV.

## F5. `INSTREAM`

- Le dossier temporaire est celui de `TemporaryDirectory` ; il reçoit une copie du flux, taille 1:1.
- Exactement 1 Gio (`StreamMaxLength 1024M`) : `OK`. 1 Gio plus 1 octet : réponse `INSTREAM size limit exceeded. ERROR`, connexion fermée (journal « Size limit reached »). Le worker n'envoie jamais plus de `NEWGATE_SCAN_MAX_BYTES` (D-89), donc cette réponse n'arrive que si la configuration diverge : l'adaptateur la traite comme un échec.
- Flux interrompu sans terminateur : après 120 s (`ReadTimeout`), `COMMAND READ TIMED OUT`, fichier temporaire nettoyé.
- Connexion inactive : 30,5 s (`CommandReadTimeout 30`), `COMMAND READ TIMED OUT`.
- Client qui coupe en cours de flux : fichier temporaire nettoyé.
- Deux flux bloqués (`MaxThreads 2`) n'empêchent ni une analyse neuve ni `PING`.
- Client lent (arrêt de 3 s) : sans effet.

Le délai de lecture du client NewGate doit rester inférieur à 120 s entre deux morceaux (le worker lit S3 en flux, donc il envoie en continu).

## F6. Débit (1 cœur)

| Contenu | Débit |
|---|---|
| 100 Mio aléatoires | 5,7 s (17,5 Mio/s) |
| 1 Gio aléatoire | 58 s (17,6 Mio/s) |
| PNG, JPG, TTF (petits échantillons, surcoût par fichier) | 5 à 8 Mio/s |
| ZIP « stocké » de bibliothèques ELF, 100 Mio | 65 s |
| ZIP « stocké » de bibliothèques ELF, 946 Mo | 126 s (7,2 Mio/s) |
| Nouvelle analyse d'un contenu identique | 170 à 200 Mio/s (cache des résultats par empreinte) |

« 100 Mio en moins de 30 s » tient pour un contenu ordinaire, pas pour une archive d'exécutables (65 s). `MaxScanTime` de 5 min est atteignable sur un portable plus lent. Seuil proposé pour la répétition et la mise en service : au moins 5 Mio/s par cœur sur des documents bureautiques ; à remesurer sur l'instance de D-81. Les contenus aléatoires (1 Gio) tiennent dans 60 s, donc le bail de 15 min de D-89 couvre le pire cas à 1 Gio même à un tiers de ce débit.

## F7. Faux positifs

Signatures officielles, `HeuristicAlerts yes`, `AlertOLE2Macros no`, `AlertEncryptedDoc no` :

- `tools/compat` : 40 fichiers suivis, **0 détection**.
- Les 771 fichiers suivis du dépôt (hors `graphify-out`, PNG et polices WOFF) : **0 détection**.
- docx, xlsx, odt, PDF et ZIP de test générés (LibreOffice, Python) : `OK`, hormis les détections voulues du tableau F4.

À poursuivre sur l'instance réelle (D-96) : le corpus personnel de Francis, que cette tâche ne peut pas utiliser.

## F8. pdf.js dans la page de visionneuse

Page minimale écrite pour la mesure (`PDFViewer`, `EventBus`, `PDFLinkService`), CSP de départ de D-95, 20 PDF du corpus de test de pdf.js (JPX, ICC, CJK non incorporé, XFA, JavaScript, pièces jointes, formulaires…) plus des PDF propres, sur Chromium, Firefox et WebKit, en iframe d'origine commune et en iframe sans `allow-same-origin`.

- **0 violation de CSP, tous les PDF s'affichent** (taux d'encre cohérents d'un moteur à l'autre). Première page : médiane environ 250 ms (Chromium), 390 ms (Firefox), 300 à 370 ms (WebKit). Un PDF à mot de passe s'ouvre avec le rappel `onPassword` sur les trois moteurs.
- `useWasm: false` : JPX et profils ICC s'affichent de façon identique. pdf.js essaie quand même de compiler les fonctions PostScript en wasm (« Failed to compile PostScript function to wasm, falling back to JS »), sans effet. Coût sur `perf_codecs_jpx.pdf` : première page 4,8 s (Chromium), 4,2 s (WebKit), 2,2 à 2,6 s (Firefox), contre 0,62 s et 0,9 s avec `useWasm: true` plus `'wasm-unsafe-eval'`. Le repli suffit ; D-95 garde `useWasm: false`, avec la réserve que les PDF riches en JPEG 2000 s'ouvrent plus lentement.
- Avec `useWasm: true` et sans `'wasm-unsafe-eval'` : la compilation échoue et pdf.js retombe proprement sur le JavaScript.
- pdf.js 6.5.438 : mêmes essais sur 8 PDF, Chromium et Firefox, deux variantes : tout passe, 0 violation. Le correctif de CVE-2024-4367 est dans les deux lignes ; licence Apache-2.0 des deux.
- **PDF de 50 Mio, débit limité à 2 Mio/s par requête.**
  - Disposition pathologique (dictionnaire de page après chaque image de 1 Mio) : le document ne s'ouvre qu'après avoir lu presque tout (première page 5,2 s, dernier octet 5,8 s) ; 51 requêtes GET dont 50 à plage ; **7 transferts simultanés au plus sur Chromium, 11 sur Firefox et WebKit** (au-delà des 8 par utilisateur de D-51). `rangeChunkSize` de 4 Mio : 13 à 14 GET mais toujours 7 à 11 simultanés et première page plus lente (7,3 s) ; `disableAutoFetch` n'aide pas ici. Sans limitation de débit : 5 à 6 simultanés.
  - Disposition réaliste (index groupé) : 3 à 5 GET (un complet et des plages), 3 simultanés au plus, première page en 1,2 s (Chromium) et 1,5 s (Firefox, WebKit) avant la fin du chargement.
- `Sec-Fetch-Dest` vaut toujours `empty` pour les requêtes de la page, et il n'y a pas de `Referer` : aucune requête n'est refusée par la règle de D-94. Le ticket est retiré du fragment par `history.replaceState` ; la page refuse de fonctionner hors d'un cadre.

Conséquence, décidée : `GET /d` a son propre plafond d'aperçu, 16 requêtes simultanées par utilisateur (11 mesurées au pire), décompté dans les 64 transferts de l'instance de D-51 et hors des 8 par utilisateur ; sans cela un PDF mal construit se bloque lui-même. Posé par la tâche 14.

## F9. Chemin réseau de `freshclam`

- Il lui faut HTTPS (TCP 443) vers `database.clamav.net` (CDN, pas d'adresse fixe) et DNS : enregistrement A du miroir, et TXT `current.cvd.clamav.net` (`DNSDatabaseInfo`). `DNSDatabaseInfo` est un nom de domaine, pas un booléen : `no` donne « Can't query no » et un repli sur HTTP ; garder la valeur par défaut.
- Dans un réseau Docker ordinaire, la résolution passe par le résolveur intégré (127.0.0.11). Avec `--dns <ip>`, les requêtes montantes partent de l'adresse propre du conteneur (donc soumises au filtrage FORWARD de l'hôte). Sur cette machine (`resolv.conf` en 127.0.0.53, vu comme `ExtServers: [host(127.0.0.53)]`) elles partent de l'espace réseau de l'hôte, hors des règles du pont.
- Dans un réseau `--internal` : aucune résolution du tout.
- `scan-out` doit donc admettre TCP 443 plus, selon l'hôte, rien pour le DNS (résolveur local en bouclage) ou UDP et TCP 53 vers l'unique résolveur amont. **Le résolveur de l'hôte de D-81 n'est pas établi** : à vérifier à la mise en service (`resolv.conf` de l'hôte). Le résolveur Unbound de `mail-out` n'est pas nécessaire.

## F10. Variante d'image

La variante `_base` existe pour la branche LTS : `1.4.7_base`, `1.4_base`, et `_base-debian13-slim`. À utiliser, épinglée par l'empreinte de l'index OCI :

```
clamav/clamav:1.4.7_base@sha256:6a9f4d117ac4a9714276effa0ef72e9569c70960c3c97a290d891832f02685c7
```

D'autres étiquettes existent (1.5.5 stable, 1.0.9) ; la 1.4 reste la LTS retenue.

## F11. Position de la fin du SOF dans les JPEG de téléphone

32 photos publiques de téléphones (jeux drewnoakes/metadata-extractor-images : iPhone 4 à 6+, Pixel 2, Galaxy S à S8 et Note, HTC, LG G3, Moto G, OnePlus 8, Lumia, Xperia, Nexus 4, Oppo, BlackBerry, carte de profondeur Android). Script retiré (commit `b4eaf01`) : l'analyse des segments est écrite pour de bon à la tâche 14.

**3 fichiers sur 32 (9,4 %) ont la fin du SOF au-delà de 64 Kio** : LG G3 (64 680), Moto G (151 397), OnePlus 8 (169 804) ; la carte de profondeur Android est à 522 761. Beaucoup d'autres tombent entre 40 et 64 Kio (Nexus 4 54 056, Galaxy S II 52 613, Note 8 51 186). Cause : segments APP1 (Exif et miniature) et APP2 (profil ICC, MPF) volumineux.

**Cela contredit D-89** (« garder les 64 premiers Kio »). Correction : analyser les segments JPEG au fil du flux, en sautant les longueurs déclarées, jusqu'au premier SOF, avec une borne de 1 Mio ; les 32 fichiers sont atteints dans cette borne. Dimensions inconnues (borne dépassée ou JPEG mal formé) : pas d'aperçu, jamais d'estimation. Le tampon retenu au passage reste de 64 Kio pour les autres formats (PNG, GIF, WebP, AVIF, PDF : octets de signature et en-tête).

## F12. Visionneuse en origine opaque

**Tient sur Chromium, Firefox et WebKit.** `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` (sans `allow-same-origin`) donne `self.origin === 'null'` et `Sec-Fetch-Site: cross-site`, même rendu et mêmes performances que la variante d'origine commune. Conditions établies :

- Un vrai `Worker` est bloqué : pdf.js utilise son faux worker (fil principal) sur les trois moteurs. Avec `isEvalSupported: false` c'est sans effet de sécurité supplémentaire, et le document ne s'exécute toujours pas.
- Les fichiers de `/v/` (scripts de module) et `/d` doivent répondre avec CORS (`Access-Control-Allow-Origin: *`) ; `/d` autorise les en-têtes `authorization` et `range`. La requête préalable `OPTIONS` ne porte **pas** le ticket : elle est répondue sans ticket (`Access-Control-Max-Age: 600`). Chromium envoie un `OPTIONS` par `GET` (51 sur 51 sur le gros PDF) ; Firefox et WebKit un seul au total.
- WebKit refuse `'self'` dans la CSP d'un document d'origine opaque : la CSP doit nommer les origines. Variante testée, qui passe sur les trois moteurs (`<origine>` = l'origine de contenu ; passé au banc par `--csp`, texte dans `tools/spikes/pdfjs/csp-explicit.txt`) :

```
default-src 'none'; script-src <origine>/v/; worker-src <origine>/v/;
connect-src <origine>/d <origine>/v/; img-src <origine>/v/ blob: data:;
style-src <origine>/v/; font-src <origine>/v/; frame-ancestors <appli>;
base-uri 'none'; form-action 'none'; object-src 'none'
```

- L'appli lit les messages avec `e.origin === 'null'` (origine opaque) et le contrôle `e.source === iframe.contentWindow`.
- Sur `/d` le ticket reste en en-tête `Authorization` ; pas de cookie.

Navigation directe : sans la directive `sandbox` dans l'en-tête CSP, un onglet ouvert sur `https://<contenu>/v/` s'exécute avec l'origine réelle de l'hôte de contenu (mesuré le 2026-12-21 avec `tools/spikes/pdfjs/toplevel.mjs` : `http://localhost:…` sur Chromium, Firefox et WebKit) ; avec `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`, `self.origin` vaut `null` sur les trois. La directive ajoutée à la CSP de départ ne produit aucune violation et ne change ni le rendu ni les temps (pdf.js 5.7.284, trois moteurs, PDF et images, variante opaque).

On retient donc l'origine opaque, **mesurée mais pas construite** : V1 et C1 restent ouverts jusqu'aux tâches 15 et 17 (C1 satisfaite quand elles l'ont prouvé). Résidu non mesuré : dans Chrome, l'appli et la visionneuse restent sous le même site, donc dans le même processus (AV47, AV62) : l'origine opaque protège les jetons, pas l'isolation de processus. Un domaine séparé reste prescrit en SaaS (D-77).

## F13. En-tête `Authorization` et images

- `getDocument({ url, httpHeaders: { Authorization } })` envoie l'en-tête sur la requête complète **et sur chaque requête à plage**, sur les trois moteurs (0 GET sans en-tête sur plus de 124 essais ; 51 sur 51 pour le gros PDF).
- Images par `fetch` puis `blob:` dans un `<img>` : l'orientation EXIF (6) est respectée (taille naturelle 200×400, marqueur déplacé), PNG et WebP s'affichent, un GIF animé reste animé (3 couleurs distinctes sur 6 captures, trois moteurs). AVIF n'a pas pu être essayé (l'outil de génération n'en écrit pas). En origine opaque les images marchent aussi (`blob:null`), sauf sur WebKit avec une CSP en `'self'` (voir F12).

## Ce qui n'a pas pu être établi

- Débit et mémoire sur le portable de D-81 (8 Gio) et son résolveur DNS (F6, F9).
- AVIF dans la visionneuse (F13).
- Exécution du binaire `rar` de rarlab (refusé par le contrôle d'exécution) et `msoffcrypto-tool` par pip (refusé) : les cas RAR viennent des fichiers publics de libarchive, les cas Office chiffrés de LibreOffice.
- WebKit demandait cinq bibliothèques système absentes (libevent, libavif, libmanette, libgav1, libhidapi) : elles ont été prises dans les paquets Ubuntu officiels et posées dans une copie privée de l'archive Playwright (le cache partagé n'a pas été modifié). L'essai WebKit en CI aura besoin de `playwright install --with-deps webkit`.
