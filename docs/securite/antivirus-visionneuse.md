# Sécurité de l'antivirus et de la visionneuse

> Sous-phases 1.3 et 1.7 réduites : ClamAV (`clamd`, `freshclam`), gestionnaire d'analyse du worker (`modules/drive/src/jobs/scan-blob.ts`), statuts et règles d'accès (`modules/drive/src/domain/scan.ts`), outbox à reprise espacée, effacement différé, rattrapage, tickets d'aperçu (`GET /d` sur l'hôte de contenu, ticket en en-tête), pages de visionneuse (`/v/`, pdf.js). Décisions D-88 à D-96, qui amendent ou précisent D-26, D-31, D-36, D-46, D-48, D-52, D-71, D-73, D-77. Plan : `docs/plans/2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md` (les « tâches » citées sont les siennes). Modèle rédigé par l'agent `securite` avant le code (tâche 1), le 2026-12-21 ; arbitrages V1 à V4 de Francis le même jour (décisions acceptées).

Antivirus en service depuis le 2026-12-22 ; visionneuse construite et prouvée en dev (tâches 14 à 17), pas encore en service. La preuve de chaque parade est le test de la tâche citée.

## Verdict sur le plan

**OK avec réserves.** Le principe tient : jamais « sain » par défaut, une seule fonction de décision, `clamd` sans réseau, pdf.js hors de l'origine des jetons, ticket jamais dans une adresse. Les défauts trouvés en relecture sont corrigés dans D-88 à D-96 et dans le plan. Arbitrages de Francis (2026-12-21) :

- **V1** : les pages `/v/` exécutent des scripts avec l'origine réelle de l'hôte de contenu, sous le même domaine enregistrable que l'appli ; la justification de D-77 (« sans script ») ne vaut plus pour elles. **Accepté pour l'instance personnelle.** La visionneuse en origine opaque est **mesurée** (tâche 2, fait 12, sur Chromium, Firefox et WebKit), puis **construite et prouvée** (tâches 15 et 17, 2026-12-23) : C1 est satisfaite pour l'instance personnelle. Elle ne couvre pas l'isolation de processus (AV47, AV62, AV87).
- **V2** : le worker reçoit un rôle d'analyse dédié, `ngw_drive`, limité aux colonnes d'analyse de `drive.blobs` (PR B et tâche 6), à la place de `ng_drive`.
- **V3** : le ticket de `/d` passe dans l'en-tête `Authorization`, jamais dans l'adresse. La CSP des pages change (tâche 2) : origines explicites au lieu de `'self'` (WebKit refuse `'self'` dans un document d'origine opaque) et directive `sandbox`.
- **V4** : les règles de D-90 décident d'après le déposant du contenu ; condition avant le partage (C2).

## Conditions avant d'aller plus loin

Bloquantes au même titre que O6 et O7 de `docs/securite/office.md` :

| # | Condition | Échéance | Décision |
|---|---|---|---|
| C1 | Domaine de contenu enregistrable distinct de celui de l'appli, ou visionneuse en origine opaque. **Satisfaite le 2026-12-23** : les tâches 15 et 17 ont prouvé l'invariant sur les trois moteurs (attribut `sandbox` de l'iframe sans `allow-same-origin` **et** en-tête CSP `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox` sur chaque réponse de `/v/`, CORS sans cookie, pré-requête sans ticket, `e.origin === 'null'` plus `e.source === iframe.contentWindow`) | **Avant tout utilisateur tiers** | D-94 (V1) |
| C2 | `scanAccess` décide d'après le déposant (`blobs.created_by`), prouvé par un test de dépôt dans le dossier partagé d'un autre | **Avant le partage (1.8)** | D-90 (V4) |
| C3 | `uploadGbPerDay` (R6) et équité par tenant dans la voie d'analyse (R5) ; équité par tenant dans les vérifications et les transferts d'aperçu, avant le SaaS (AV88) | Avant tout utilisateur tiers (R6) ; avant le SaaS (R5, aperçu) | Backlog |
| C4 | Un PDF piégé ne gèle plus l'appli (AV87) : domaine de contenu sur un autre site, **effet à mesurer sur ordinateur et sur mobile**, ou décodage hors du fil principal | **Avant tout utilisateur tiers** | D-94, D-95 |

## Ce qu'on protège

- **La vérité du statut.** Un faux `clean` vaut une absence d'antivirus, et ouvre l'aperçu, l'éditeur et plus tard le partage. Un faux `infected` prive d'un fichier (moins grave, mais doit pouvoir se corriger).
- **L'origine de l'appli et ses jetons** (en mémoire, D-38). Aucune image, aucun PDF ne s'y décode ni ne s'y interprète.
- **Les contenus de tous les tenants**, qui passent tous par `clamd` et par le worker.
- **Le réseau interne et l'hôte** : `clamd` et `freshclam` analysent ou téléchargent des données hostiles avec du code en C.
- **La disponibilité de la machine de 8 Go** : mémoire de `clamd` à côté de Collabora, disque des temporaires et des effacements différés, file d'analyse.
- **Les sauvegardes et la restauration** : statuts restaurés, aucun contenu manquant (D-52, D-92).

## Acteurs

- **Alice**, qui dépose, consulte et libère ses propres fichiers.
- **Bob** (autre tenant) et **Carol** (même tenant), authentifiés, curieux ou malveillants.
- **L'auteur d'un fichier piégé** que reçoit Alice (pièce jointe, téléchargement) : maliciel connu, archive chiffrée, bombe, image ou PDF visant le navigateur, fichier visant ClamAV.
- **Alice malveillante envers l'instance** (en SaaS : un tenant qui vise les autres) : elle cherche à faire passer un fichier pour sain, à saturer l'analyse ou le disque.
- **Un attaquant réseau** entre `freshclam` et le miroir des signatures, ou qui compromet le miroir.
- **`clamd` ou `freshclam` compromis**, et **une page de visionneuse compromise** (exploit de pdf.js ou d'un décodeur d'image).

## Frontières

```
 Navigateur : appli (jetons)  ──iframe sandbox──>  page /v/ (origine de contenu, scripts)
    | POST /api/v1/drive/…/preview                     | GET /d + Authorization (fetch)
 ===|============== Traefik (réseau privé : Netbird) ===|==========================
    v                                                  v
  core (ng_drive) ─────── outbox drive ──────>  worker (ngr_drive + ng_drive, S3)
                                                       | INSTREAM (réseau `scan`, interne)
                                                       v
                                                     clamd  ── volume clamav-db (lecture) ──┐
                                                       (aucune sortie, tmp privé)           │
                                                     freshclam ── scan-out (443) ──> miroir │
                                                       └──────── volume clamav-db (écriture)┘
```

1. **Fichier → `clamd`** : frontière la plus exposée côté serveur ; tenue par le cloisonnement du conteneur.
2. **`clamd` → worker** : la réponse de `clamd` est une donnée non fiable (nom de signature, longueur).
3. **Miroir → `freshclam` → `clamd`** : les signatures sont du code de détection, et pour partie du bytecode exécuté par `clamd`.
4. **Fichier → navigateur** : pages `/v/` sur l'origine de contenu, dans une iframe de l'appli.
5. **Worker → base** : le worker écrit le verdict ; il devient un écrivain du schéma `drive`.

## Contournement de la quarantaine

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV1 | E | Statut écrit par l'API ou par le client (`PATCH` d'un nœud, champ `scan` dans un corps) | Aucune route n'écrit un statut ; seul le gestionnaire d'analyse le fait. `DriveNode.scan` est en lecture seule dans le schéma Zod (champ inconnu refusé). | Tâche 6 : aucune requête de `routes.ts` ne touche `scan_*` (test de catalogue des écritures) ; tâche 8 : corps avec `scan` → 400 |
| AV2 | E | **Course entre téléversement et analyse** : servir le contenu pendant `pending` | Le contenu naît `pending` par la valeur par défaut de la colonne, dans la transaction de finalisation qui publie l'événement : aucun instant où il existe sans statut. `pending` n'ouvre que le téléchargement par le déposant (D-90). | Tâche 6 : contenu tout juste finalisé → `pending` ; tâche 8 : aperçu, éditeur (origine `upload`) → 409 `scan-pending` |
| AV3 | E | **Ticket émis sur un contenu sain, servi après une détection** (rescan, nouvelles signatures) | `scanAccess` est rappelée à chaque requête du ticket, sur **le contenu du ticket** (`download_tickets.blob_id`), pas sur le contenu courant du fichier. | Tâche 8 : ticket émis, rescan qui trouve une menace → 404 ; tâche 14 : même chose pour l'aperçu |
| AV3 bis | E | **Archive ZIP** (D-104) : fichier refusé glissé parmi d'autres, ou détecté pendant une archive de plusieurs heures | `scanAccess(…, 'archive')` à la demande, puis pour chaque fichier **au moment de l'écrire**. Comme un téléchargement, sauf un `infected` libéré, toujours exclu : l'avertissement n'existe que pour un fichier seul. Ce qui manque est nommé à l'écran et dans l'archive, sans le nom de la menace. | `archive.int.test.ts`, « scan status » |
| AV4 | E | **Version** : télécharger, restaurer ou prévisualiser une ancienne version infectée ; ticket de version | Le statut est porté par le contenu, donc par la version. Restaurer un `infected` est refusé ; télécharger une version passe par `scanAccess` sur son contenu. Restaurer un contenu le rend courant avec **son** statut (pas de copie, pas de remise à zéro). | Tâche 8 : version `infected` → téléchargement et restauration refusés ; version `clean` restaurée → fichier utilisable |
| AV5 | E | **Éditeur qui réécrit** : un enregistrement de Collabora produit un contenu neuf, que l'appli rouvre avant le verdict (exception `origin = 'editor'`) | L'exception ne vaut que pour l'éditeur, jamais pour l'aperçu ni le partage. Le contenu écrit par l'éditeur n'est **pas** « tiré d'un contenu sain » : une image insérée (`insertfile`) ou un collage y mettent des octets jamais analysés. L'exception reste acceptable parce qu'elle ne renvoie ces octets qu'à Collabora, qui les a déjà analysés à l'insertion, dans son cloisonnement (`docs/securite/office.md`). `origin` est posé par le chemin de code (finalisation, `save`, `create`), jamais reçu. | Tâche 6 : `origin` par chemin ; tâche 8 : `pending` d'origine `editor` → éditeur accepté, aperçu refusé |
| AV6 | E | `GetFile` ou `CheckFileInfo` avec un jeton d'édition émis avant une détection | `info` et `read` appellent `scanAccess(…, 'edit')` sur le contenu qu'ils lisent, à chaque demande. | Tâche 8 : contenu devenu `infected`, jeton valable → 404 |
| AV7 | E | **Téléchargement direct** par un ticket émis avant le déploiement de la 1.3 | Les tickets vivent 5 minutes ; au service, `scanAccess` s'applique aussi aux tickets anciens (le contenu est `pending` par défaut). | Tâche 8 : ticket inséré avant la migration, servi après → règle de `pending` |
| AV8 | E | Nouveau chemin de création de contenu (futur : « enregistrer dans Fichiers » depuis le mail, import) qui oublie de publier l'analyse | Le contenu reste `pending` (sûr) ; `admin health` signale un `pending` **jamais mis en file** de plus de 10 minutes (d'après `created_at`, pas seulement `scan_queued_at`). Revue : tout `insertBlob` publie `drive.blob.stored`. | Tâche 9 : contenu inséré sans événement → `health` = 1 après 10 min |
| AV9 | E | **Partage futur et liens publics** (1.8, 1.9) qui serviraient un contenu non sain, ou la nouvelle version `pending` d'un fichier partagé | `scanAccess(…, 'share')` : `clean` seulement, libéré jamais. Le lien est lié à un contenu, revérifié à chaque requête (comme AV3). Ce qu'un lien sert pendant qu'une nouvelle version attend son verdict est à décider en 1.8. | Tâche 6 : `scan.test.ts` (tableau complet) ; 1.8 |
| AV10 | E | **Libération abusive** : Alice libère une archive piégée puis tente de la faire voir à d'autres (aperçu, partage, éditeur) | Libéré = téléchargement par le déposant seul (C2) ; jamais d'aperçu, d'édition ni de partage (D-90). Libération sur le contenu (pas le fichier) : une nouvelle version repart de zéro. Une nouvelle analyse dont le verdict change **efface la libération** (sinon une archive libérée, puis reconnue `infected`, resterait téléchargeable sans l'administrateur). | Tâche 6 : `scan.test.ts` (libéré × usages) ; tâche 8 : libération puis rescan `infected` → téléchargement refusé |
| AV11 | E | Libération d'une version d'un autre fichier, d'un autre membre ou d'un autre tenant (`versionId` du corps) | La version est cherchée avec son fichier, après le contrôle `owner` (comme `versionOf`) ; même 404 que pour un identifiant inexistant. | Tâche 8 : version d'un autre fichier, Bob, Carol → 404 |
| AV12 | E | **Rescan qui ouvre la quarantaine** : `rescan --status infected` remettait le contenu `pending`, donc téléchargeable par son propriétaire, et indéfiniment si la nouvelle analyse échoue | Un rescan ne change pas le statut : il incrémente la génération d'analyse (`scan_seq`) et republie. L'ancien verdict s'applique jusqu'au nouveau (D-93 corrigée). | Tâche 9 : rescan d'un `infected` → toujours refusé pendant l'analyse, puis nouveau verdict |

## Vérité du verdict (faux « sain »)

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV13 | T | **Sain par défaut** : `clamd` absent, en erreur, muet, en rechargement | Seules deux réponses écrivent un verdict : `stream: OK` et `stream: <nom> FOUND`, analysées par une grammaire stricte ; tout le reste (`ERROR`, délai, connexion coupée, réponse de plus de 1 Kio) est un échec à reprendre. Jamais de verdict écrit dans un `catch`. | Tâche 7 : `clamd.ts` contre un faux serveur ; `scan-job.int.test.ts` : `clamd` arrêté → `pending`, puis `clean` au retour |
| AV14 | T | **Octets analysés différents des octets servis** : flux S3 tronqué, objet incohérent, fin de flux envoyée trop tôt par un défaut du client (`clamd` répond `OK` à un flux vide) | Le worker compte les octets et calcule le SHA-256 en flux ; il n'envoie la fin `INSTREAM` (longueur nulle) que si taille **et** empreinte égalent `blobs.size_bytes` et `blobs.sha256`. Sinon : connexion coupée, échec. Le verdict porte ainsi sur l'empreinte enregistrée. | Tâche 7 : flux S3 coupé, objet remplacé par d'autres octets de même taille → échec, jamais `clean` |
| AV15 | T | **Verdict périmé qui écrase un rescan** : une analyse lancée avec les anciennes signatures finit après le rescan, puis le rescan est acquitté comme « déjà jugé » | Génération dans l'événement (`{ blobId, seq }`) ; verdict écrit seulement si `scan_seq` vaut encore `seq` ; acquittement sans rien faire si `scanned_seq ≥ seq`. | Tâche 7 : deux générations en vol, la plus ancienne finit en dernier → ignorée |
| AV16 | T | **Analyse partielle déclarée saine** : limites de taille, de récursion, de temps atteintes sans alerte, **et deux contournements mesurés** (tâche 2, fait 4) : (a) un **membre de ZIP plus gros que `MaxFileSize`** est ignoré sans alerte ; (b) un **ZIP zip64 « en flux »** (extra zip64 dans l'en-tête local plus descripteur de 64 bits) n'est pas analysé du tout. Périmètre : tout contenu à signature ZIP, donc aussi docx, xlsx, pptx, docm, odt ouverts par Collabora ; `AlertOLE2Macros no` laisse de plus passer les macros | `AlertExceedsMax yes` donne `Heuristics.Limits.Exceeded.{MaxRecursion,MaxFiles,MaxScanSize,MaxScanTime,MaxFileSize}` (observés, donc `unscannable/limits`) pour les limites **de premier niveau et d'archive hors membres surdimensionnés**, mais **pas** pour (a) ni (b). Au-delà de `NEWGATE_SCAN_MAX_BYTES`, rien n'est envoyé : `too_large`. `NEWGATE_SCAN_MAX_BYTES` ≤ `StreamMaxLength` (test sur `CLAMD_SETTINGS`). **Aucune parade** contre (a) et (b) : risque résiduel **R12** ; l'analyse ne prouve pas l'innocuité d'un contenu à signature ZIP. | Tâche 2 (faits 4, `zip64-stream.py`), tâche 5 (réglages), tâche 7 ; R12 |
| AV17 | T | **Maliciel caché derrière une alerte heuristique** (archive avec une entrée chiffrée et une entrée connue), pour obtenir `unscannable` libérable plutôt qu'`infected` | `HeuristicScanPrecedence no` (l'analyse continue après une alerte heuristique, une vraie signature l'emporte) ; un nom `Heuristics.*` inconnu de la liste de la tâche 2 vaut `infected`. Noms observés (fait 4) : `Heuristics.Encrypted.{Zip,7Zip,RAR}` (+ `PDF` seulement avec `AlertEncryptedDoc yes`), `Heuristics.Zip.OverlappingFiles`, `Heuristics.Limits.Exceeded.*`, `Heuristics.OLE2.ContainsMacros.VBA` (si `AlertOLE2Macros yes`) ; une signature locale porte le suffixe `.UNOFFICIAL`. | Tâche 5 : ZIP avec marqueur et entrée chiffrée → `FOUND NewGate.Test.Marker` ; tâche 7 : `verdict.ts` |
| AV18 | T | **Base de signatures vide ou incomplète** : seul `bytecode.cvd` présent, signatures de test sur l'instance, `daily` disparu : presque tout passe `clean` | `deploy.sh` refuse de démarrer `clamd` sans `main` et `daily` officiels, et refuse les signatures de test hors dev et répétition. L'unité de santé exige la version de `daily` et une date de moins de 3 jours, et fait analyser un EICAR toutes les 15 min (canari : `FOUND` attendu). `scan_engine` garde la version par verdict : un rescan ciblé reste possible. | Tâche 11 : `deploy.test.ts` (base vide, signatures de test) ; `scan.test.ts` (canari) |
| AV19 | T | Faux positifs (macros OLE2, PDF et Office protégés) qui poussent à affaiblir les réglages | `AlertOLE2Macros no` (mesuré : de vraies macros VBA donnent `OK`, donc **passent**, voir R12), `AlertEncryptedDoc no` (docx, xlsx, odt chiffrés sont de toute façon propres) ; mesuré à la tâche 2 : 0 détection sur `tools/compat` (40 fichiers) et sur 771 fichiers du dépôt ; corpus `tools/compat` et vrais fichiers de Francis analysés avec les vraies signatures avant de clore ; un faux positif `infected` ne se libère que par l'administrateur. | Tâches 2, 5 (`test:antivirus:corpus`), 13 |
| AV20 | R | Verdict contesté (« ce fichier était sain hier ») | `scanned_at`, `scan_engine`, `scan_signature` par contenu ; journaux du worker par identifiants. | Tâche 7 |

## `clamd` comme surface d'attaque

libclamav analyse en C des dizaines de formats ; ses failles sont régulières (exemples récents : analyseurs HFS+, DMG, OLE2, PDF). On suppose `clamd` compromis un jour par un fichier.

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV21 | E | Fichier qui exécute du code dans `clamd` | Non-root, racine en lecture seule, `cap_drop: [ALL]`, `no-new-privileges`, processus et mémoire plafonnés, signatures en lecture seule ; aucun secret, aucune base, aucun S3 : `clamd` ne reçoit que des octets. Aucune commande système : ni `VirusEvent` (injection de commande, CVE-2024-20328), ni `OnAccess`. | Tâche 5 : conteneur de test non-root et en lecture seule ; tâche 11 : `render.test.ts` |
| AV22 | E | `clamd` compromis joint Internet, Postgres, S3, Keycloak, Stalwart ou `core` | Réseau `scan` interne, partagé avec le seul worker ; aucune sortie. Le worker n'écoute aucun port. | Tâche 12 : sonde depuis l'espace réseau de `clamd` (Internet, Postgres, S3, Keycloak, Stalwart, `core` injoignables) |
| AV23 | I | `clamd` compromis lit **tous les fichiers de tous les tenants** qui passent ensuite, et les garde | Pas de sortie, donc pas d'exfiltration directe. Résidu : canal caché par le nom de signature renvoyé (128 caractères `[A-Za-z0-9._:-]`, affichés au propriétaire du fichier analysé, donc potentiellement à un autre tenant que celui dont les octets fuient). Accepté (R4) ; redémarrage et image saine en cas d'incident. | Tâche 7 : nom hors grammaire → `unknown` |
| AV24 | T | `clamd` compromis répond `OK` à tout | Indétectable fichier par fichier ; le canari EICAR (AV18) détecte un `clamd` qui ne détecte plus rien. Accepté (R4). | Tâche 11 |
| AV25 | T | Réponse piégée vers le worker : nom démesuré, octets de contrôle, réponse sans fin | Lecture bornée à 1 Kio et à un délai ; nom validé par la grammaire, sinon `unknown` ; affiché comme texte par React. `VERSION` validé de même avant d'aller dans `scan_engine`. | Tâche 7 |
| AV26 | I | **Temporaires** : `INSTREAM` recopie chaque fichier en clair sur disque ; un arrêt brutal les laisse | Volume `clamd-tmp` privé à `clamd`, vidé à chaque démarrage, `LeaveTemporaryFiles no`, **exclu des sauvegardes restic** (rien de nouveau à protéger : les mêmes octets sont dans S3, mais pas de copie de plus). | Tâche 11 : `render.test.ts` (volume, exclusion) |
| AV27 | D | Commandes de `clamd` autres qu'`INSTREAM` (`SCAN <chemin>`, `SHUTDOWN`, `RELOAD`) | Seul le worker joint le port ; le client n'émet qu'`INSTREAM`, `PING`, `VERSION`. En dev, port publié sur `127.0.0.1` seulement. | Tâche 7 (client), tâche 11 (réseau) |

## `freshclam` et la chaîne des signatures

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV28 | T | Miroir usurpé ou compromis, ou réseau intercepté | HTTPS vers le miroir officiel ; fichiers CVD et `cdiff` signés par Talos et vérifiés par `freshclam`. Aucune source tierce : ni `DatabaseCustomURL` ni `PrivateMirror` (une source tierce n'est pas signée). | Tâche 5 : `freshclam.conf` (test : aucune de ces clés) |
| AV29 | E | **`freshclam` compromis** (son analyseur `cdiff` lit des données d'Internet) écrit une base piégée : `.ign2` ou `.fp` qui blanchissent tout (faux sain), base qui vise l'analyseur de signatures de `clamd`, bytecode | `freshclam` n'a qu'Internet et le volume des signatures : rien à voler. `clamd` : `BytecodeSecurity TrustSigned`, `BytecodeUnsigned no`. L'unité de santé refuse tout fichier du volume hors des noms officiels (`main`, `daily`, `bytecode` en `.cvd` ou `.cld`, `freshclam.dat`) et fait le canari. | Tâche 11 : fichier `x.ign2` déposé → `health` en échec |
| AV30 | E | `freshclam` compromis joint le réseau du domicile (box, machine des sauvegardes) ou l'hôte sur 443 | `scan-out` : TCP 443 et résolution DNS seulement, **adresses privées, locales et de l'hôte refusées** (comme `mail-out`). Chemin DNS établi (tâche 2, fait 9) : `freshclam` a besoin de TCP 443 vers `database.clamav.net` (CDN, pas d'adresse fixe), de l'enregistrement A du miroir et du TXT `current.cvd.clamav.net` (`DNSDatabaseInfo` gardé par défaut) ; aucune résolution dans un réseau `internal` ; selon l'hôte, rien à ouvrir (résolveur local en bouclage, requêtes parties de l'hôte) ou UDP et TCP 53 vers l'unique résolveur amont (requêtes parties de l'adresse du conteneur, donc filtrées). Le résolveur de l'hôte de D-81 est à relever à la mise en service. | Tâche 12 : depuis `scan-out`, adresse privée sur 443 → refusée ; Internet 443 → joint |
| AV31 | D | Signatures périmées (miroir bloqué, quotas du miroir, panne) | 4 vérifications par jour ; alerte au-delà de 3 jours (unité de santé, sonde « push »). | Tâche 11 |
| AV32 | D | Rechargement qui double la mémoire, ou **base corrompue au rechargement** | `ConcurrentDatabaseReload no` (pas de doublement, rechargement de 28 s pendant lequel les analyses attendent). **Comportement mesuré d'un rechargement raté (tâche 2, fait 3)** : `clamd` reste vivant **sans moteur** : `PING` répond `PONG` (trompeur), `VERSION` donne une date `invalid`, `INSTREAM` répond `ERROR`, et seul un redémarrage le rétablit (même avec le bon fichier remis et `RELOAD`). Aucun `clean` n'est écrit (AV13) mais l'analyse est arrêtée. Parades : sonde de santé = analyse d'un **EICAR assemblé à l'exécution** (jamais `PING`) dans le conteneur et dans l'unité de santé ; Docker et Compose ne redémarrent pas un conteneur `unhealthy` : l'unité systemd `newgate-scan-health` (tâche 11) redémarre `clamd` quand le canari échoue encore après une seconde tentative 60 s plus tard ; dossier temporaire vidé à chaque démarrage (restes laissés quand le moteur est nul). `TestDatabases no` : contrepartie acceptée, la base n'est plus essayée par `freshclam`. | Tâche 2 (faits 2, 3) ; tâche 11 (unité, redémarrage, canari) ; tâche 12 (rehearsal : base tronquée, `clamd` redémarré) |
| AV33 | T | Image ClamAV remplacée | Épinglée par l'empreinte de l'index OCI `clamav/clamav:1.4.7_base@sha256:6a9f4d117ac4a9714276effa0ef72e9569c70960c3c97a290d891832f02685c7` (mesuré : la variante `_base` existe pour la 1.4 LTS) : pas de base vieillie dans l'image. | Tâche 11 : `render.test.ts` |

## Déni de service

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV34 | D | Bombe ZIP, imbrication profonde, archive à 10 000 entrées | `MaxRecursion 16`, `MaxFiles 10 000`, `MaxScanSize 2 Gio`, `MaxScanTime 5 min`, chevauchements (`Heuristics.Zip.OverlappingFiles`) : observés sur 20 ZIP imbriqués, 10 001 fichiers, 4 × 600 Mio de zéros, délai de 2 s. Réserve : ces limites alertent, **sauf** pour un membre plus gros que `MaxFileSize` (ignoré sans alerte) et un ZIP zip64 en flux (non analysé) : voir AV16 et R12, pas de « chaque limite donne une alerte ». Mémoire et disque de `clamd` plafonnés (pic mesuré 1 119 Mio anonymes). | Tâche 2 (fait 4), tâche 7 ; R12 |
| AV35 | D | Fichier de 1 Gio, ou beaucoup | Une analyse à la fois (voie à lot de 1) ; `clamd` sur 1 cœur ; `MaxThreads 2` ; au-delà de 1 Gio rien n'est envoyé. Mesuré (1 cœur, poste de développement, pas le portable de D-81) : 17,5 Mio/s sur contenu aléatoire (1 Gio en 58 s), 7 Mio/s sur une archive d'exécutables (946 Mo en 126 s), 5 à 8 Mio/s sur petits fichiers ; mémoire anonyme au pic 1 042 Mio (1 Gio) et 1 119 Mio (archive), donc 1 536 Mio tient ; flux bloqué coupé à 120 s, connexion inactive à 30 s, sans reste. À remesurer sur l'instance (seuil proposé : 5 Mio/s par cœur). | Tâches 2 (débit), 7, 13 |
| AV36 | D | **Fichier poison qui fait tomber `clamd`** à chaque essai : 10 redémarrages (et rechargements) par fichier ; plusieurs fichiers bloquent toute l'analyse | Reprise espacée (1 à 60 min), puis file des échecs à la 10e ; le contenu reste `pending` (sûr) ; alerte. Résidu : quelques fichiers suffisent à ralentir l'analyse de tous (R5). | Tâche 3 ; tâche 12 (`clamd` arrêté) |
| AV37 | D | **Rattrapage qui affame les nouveaux dépôts** : tout le drive mis en file devant un fichier qu'on vient de déposer (l'éditeur attend « quelques secondes ») | Le rattrapage et le rescan publient `drive.blob.rescan`, réclamé **après** `drive.blob.stored` dans la même voie : un dépôt n'attend au plus que l'analyse en cours. Contenus courants avant les versions. | Tâche 9 : dépôt pendant le rattrapage → verdict avant la fin du rattrapage |
| AV38 | D | Disque rempli par les temporaires de `clamd` ou par 48 h d'effacements différés : un utilisateur remplit son quota, vide la corbeille, recommence | Temporaires bornés par une analyse à la fois (taille plus extraction). 48 h de contenus effacés hors quota : sans plafond tant que `uploadGbPerDay` n'existe pas (R6, avant tout utilisateur tiers). 3 Go libres vérifiés à la mise en service. | Tâche 13 |
| AV39 | D | Analyse en boucle d'un même tenant qui retarde ceux des autres (SaaS) | Aucune équité par tenant dans la voie d'analyse (R5). | Avant le SaaS |
| AV40 | D | File des échecs qui grossit sans que personne le sache | `admin health` = 1 dès un événement en échec ; unité toutes les 15 min ; sonde « push » muette 60 min → ntfy. | Tâches 3, 9, 11, 13 (recette : `clamd` coupé 15 min) |
| AV41 | D | Mémoire : `clamd` à côté de Collabora sur 8 Go | `memory.clamd` 1 536 Mio ; `deploy.sh` refuse de démarrer sous le seuil ; rechargement non concurrent. | Tâches 2, 11, 13 |
| AV42 | D | Image démesurée qui épuise le navigateur (bombe de décompression : 20 000 × 20 000) | Dimensions lues dans l'en-tête par le worker (le décodeur alloue d'après elles) ; au-delà de 100 mégapixels ou de 50 Mio, pas d'aperçu. Dimensions inconnues (JPEG dont le `SOF` est au-delà de 1 Mio de segments, AVIF sans `ispe`) → pas d'aperçu. AVIF : plus grand `ispe` rencontré. Résidu : GIF, WebP ou APNG à milliers d'images, bornés par les 50 Mio et par le seul onglet. | Tâche 7 (`media.ts`), tâche 17 (PNG géant) |

## Aperçus : type et contenu

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV43 | E | **Type menteur** : extension, type déclaré, SVG renommé `.png` | Type reconnu par le worker sur les premiers octets, liste fermée ; jamais l'extension ni le type du client. Aucune correspondance → pas d'aperçu. | Tâche 7 : `media.ts` ; tâche 17 : SVG renommé → « format non disponible », aucune requête vers `/d` |
| AV44 | E | **SVG** (script, `foreignObject`, ressources distantes) | Jamais en aperçu ; téléchargement en `attachment`, `octet-stream`, `CSP: sandbox` (D-46). | Tâche 17 |
| AV45 | E | **Polyglottes** : PNG qui est aussi du HTML, PDF qui est aussi un ZIP ou du HTML | Servi avec le seul type reconnu, `nosniff`, `CSP: sandbox; default-src 'none'`, et lu par pdf.js ou par `fetch` puis `blob:`, jamais comme document. Le ticket ne voyage que dans l'en-tête `Authorization`, qu'une navigation ne peut pas porter ; `/d` refuse en plus toute demande dont `Sec-Fetch-Dest` n'est pas `empty` : jamais rendu par le lecteur natif du navigateur (scripts du PDF dans Firefox, CVE-2024-4367 dans sa version intégrée). | Tâche 14 : `Sec-Fetch-Dest: document` ou `image` → 404 ; ticket dans le chemin → 404 ; en-têtes au caractère près |
| AV46 | E | Lecture des premiers octets dans le worker : un analyseur de plus (JPEG, PNG, GIF, WebP, AVIF) sur du contenu non fiable | Fonctions pures en TypeScript (mémoire sûre), bornées aux octets lus, boucles bornées, jamais d'exception. Essais sur octets aléatoires et tronqués. Résidu accepté (R3). | Tâche 7 : `media.test.ts` (aléatoire, tronqué, boucles) |
| AV47 | E | Image piégée visant le décodeur du navigateur (type libwebp CVE-2023-4863) | Décodage dans l'iframe de l'origine de contenu, jamais dans l'appli ; contenu `clean` seulement. Résidu **non mesuré** : l'appli et la visionneuse restent sous le même site, donc, dans Chrome, dans le même processus ; l'origine opaque (C1) protège les jetons de l'appli mais **pas l'isolation de processus**, et une faille de décodeur exploitée dans le processus de rendu n'est pas arrêtée par elle. Seul un domaine de contenu enregistrable distinct sépare les processus (SaaS, D-77). | Tâche 16 : aucune `<img>` de contenu dans l'appli ; tâche 17 |
| AV48 | I | HEIC, TIFF, BMP, ICO, formats exotiques | Hors liste : téléchargement seulement. | Tâche 7 |
| AV49 | E | Orientation EXIF, profils ICC, métadonnées | Interprétés par le navigateur dans l'iframe ; rien n'est réécrit côté serveur. | Tâche 17 (photo EXIF) |

## pdf.js

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV50 | E | **Exécution de JavaScript par une police** (CVE-2024-4367 : `FontMatrix` compilé par `new Function`) et failles suivantes | Version épinglée postérieure au correctif ; `isEvalSupported: false` **et** CSP sans `unsafe-eval` (double barrière) ; `osv-scanner` échoue sur un avis ; corpus rejoué à chaque montée. | Tâche 15 : options transmises ; tâche 17 : police de CVE-2024-4367, aucun script |
| AV51 | E | JavaScript du PDF (`/OpenAction`, actions de champ), XFA | `enableScripting: false`, `enableXfa: false` ; aucun `pdf.sandbox`. | Tâche 17 |
| AV52 | E | Actions `/Launch`, `/GoToR`, `/GoToE`, fichiers incorporés, `/URI` automatique | Pièces jointes jamais proposées ; actions autres que les liens ignorées ; `PDFLinkService` limité à `http`, `https`, `mailto`, au clic, nouvel onglet, `noopener noreferrer`. | Tâche 17 : aucune navigation, aucun onglet sans clic |
| AV53 | I | **Formulaire qui s'envoie** (`SubmitForm`), champs interactifs | Formulaires rendus non interactifs (`AnnotationMode.ENABLE`), édition d'annotations coupée ; `form-action 'none'`, `connect-src 'self'`. | Tâche 17 : aucune requête hors de l'origine de contenu |
| AV54 | E | **`viewer.html`** : `file=` arbitraire, préférences, impression, édition | Jamais servi ; page minimale de NewGate. | Tâche 15 : `dist-viewer` sans `viewer.html` |
| AV55 | D | PDF qui gèle l'onglet (calcul, images JBIG2 ou JPX démesurées) | Limité à l'iframe et au processus de rendu ; 200 Mio au plus. Résidu accepté. | — |
| AV56 | E | Ressources de pdf.js chargées de l'extérieur (polices, cMaps, `wasm`) | Servies sous `/v/` ; aucune URL externe dans le code construit ; WebAssembly seulement si la tâche 2 l'exige (`'wasm-unsafe-eval'` sur cette page seule). La CSP d'un worker vient de la réponse de son script : Caddy la pose sur **toutes** les réponses de `/v/`, `.mjs` compris. | Tâche 15 : CSP sur `pdf.worker.*.mjs` ; aucune URL externe |

## Origine de contenu et cadre isolé

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV57 | E | Page de visionneuse compromise qui atteint l'appli | Origine distincte de l'appli (vérifiée au rendu de l'instance **et** au démarrage de `core`) ; iframe **en origine opaque** (tâche 2, prévue) : `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"`, **sans** `allow-same-origin`, sans navigation de l'onglet, ni formulaires, ni téléchargements, ni boîtes modales ; **même directive en en-tête CSP `sandbox` de toute réponse de `/v/`** (sinon une navigation directe garde l'origine réelle, mesuré). Messages vers l'appli : liste fermée, lus avec `e.origin === 'null'` **et** `e.source === iframe.contentWindow`. | Tâche 15 : en-tête `sandbox` sur chaque réponse de `/v/` ; tâche 16 : message d'une autre fenêtre ignoré ; tâche 17 : `top.location` échoue, navigation directe vers `/v/` → origine `null` |
| AV58 | E | **`ServiceWorker` enregistré sur l'origine de contenu**, qui intercepterait ensuite tous les tickets et messages | Aucune réponse de l'origine n'a un type JavaScript que l'utilisateur contrôle (`/d` : image ou PDF, `/m/` : HTML assaini sous `sandbox`, `/a/` : pièce jointe) ; `worker-src` limité à `/v/`, qui ne sert que des fichiers construits par NewGate. | Tâche 17 : `register('/d')`, `register('/v/…')` échouent |
| AV59 | I | **Exfiltration** par une page compromise | `connect-src <origine>/d <origine>/v/`, `img-src <origine>/v/ blob: data:`, `default-src 'none'` (origines explicites, pas `'self'` : WebKit) : rien ne part vers un autre hôte par requête. Résidu : l'iframe peut **se naviguer elle-même** vers un site extérieur (aucune directive ne l'empêche) ; elle n'emporte que son propre fichier et l'adresse IP. L'appli ferme la visionneuse au deuxième événement `load` de l'iframe. | Tâche 16 : deuxième `load` → visionneuse fermée ; tâche 17 |
| AV60 | I | Lecture d'autres contenus de l'origine (messages, autres fichiers, autres tickets) | Tout passe par un ticket ; `no-store` partout ; pages `/m/` et `/a/` en origine opaque (`sandbox` sans `allow-same-origin`). La visionneuse ne lit ni n'écrit aucun stockage (rien à empoisonner). **`/v/` est ajouté à ce qui est servi en origine opaque** : directive CSP `sandbox` sur toute réponse de `/v/` (une navigation directe n'y a plus l'origine réelle). | Tâche 15 : aucun accès à `localStorage`, `indexedDB`, `caches` dans `dist-viewer` |
| AV61 | S | Hameçonnage dans l'iframe (faux formulaire dessiné dans le PDF) | Pas de formulaire interactif ; le cadre de l'appli porte le nom du fichier. Résidu accepté (tout lecteur PDF l'a). | — |
| AV62 | E | **Scripts avec l'origine réelle sous le même domaine enregistrable** que l'appli et Keycloak : cookies posés pour le domaine parent (`Domain=example.org`), même site donc même processus dans Chrome | Accepté pour l'instance personnelle (V1) : réseau privé, fichiers du seul propriétaire, et Keycloak refuse d'être encadré. Atténuation : `Origin-Agent-Cluster: ?1` sur `/v/`, et non sur l'appli : l'éditeur Office y perd l'ordre du texte tapé pendant une coupure (Chromium, 3 essais sur 3 avec l'en-tête, 0 sur 3 sans). Domaine enregistrable distinct, ou visionneuse en origine opaque **construite et prouvée** : **avant tout utilisateur tiers** (C1). Résidu même avec l'origine opaque, **non mesuré** : même site donc même processus que l'appli sous Chrome (AV47) ; elle protège les jetons, pas l'isolation de processus . | Tâche 15 : en-tête ; tâche 17 ; tâche 2 (fait 12, mesure seulement) ; tâche 17 : en-tête sur `/v/` ; Chromium signale que l’origine de contenu était déjà rangée par site, l’atténuation n’y est donc peut-être pas effective (observé, non analysé) |
| AV63 | E | Page `/v/` ouverte hors de l'appli (lien direct) ou encadrée par un autre site | `frame-ancestors <appli>` ; la page refuse de fonctionner hors d'un cadre (`window.top === window`) et n'envoie ses messages qu'à l'origine de l'appli. | Tâche 15 |
| AV64 | I | Historique et retour arrière qui rejouent une adresse de visionneuse | Une iframe neuve par fichier (pas d'entrée d'historique) ; ticket retiré du fragment par `history.replaceState`. | Tâche 16 ; tâche 17 |

## Ticket d'aperçu

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV65 | S | Ticket deviné ou forgé, préfixe d'un autre tenant | 32 octets aléatoires, empreinte seule stockée, préfixé par le tenant (D-46) ; RLS du tenant du préfixe. | Tâche 14 : ticket falsifié, préfixe changé → 404 |
| AV66 | E | Ticket d'aperçu présenté au téléchargement, ou l'inverse | `purpose` vérifié dans la requête du ticket. | Tâche 14 |
| AV67 | I | **Fuite par les journaux** (Traefik, `web`, `core`), le cache, l'historique | Ticket dans le **fragment** de l'adresse de `/v/` (jamais envoyé), puis seulement dans l'en-tête `Authorization` des demandes à `/d` (V3) : il n'est dans **aucune** adresse demandée. `core` ne journalise jamais `Authorization` ; journaux d'accès coupés sur les routeurs de contenu ; port 8082 sans journal. | Tâche 14 : journaux de `core` au niveau `trace` ; tâche 15 : ticket absent des adresses, plages comprises ; tâche 17 : écoute des requêtes ; tâche 18 : `accessLogs: false` |
| AV68 | I | **Fuite par `Referer`**, historique, cache | Le fragment ne part jamais dans `Referer` ; `Referrer-Policy: no-referrer` sur `/v/` et `/d` ; liens `noreferrer` ; `no-store` sur `/d` **et** sur la réponse de `POST …/preview`. | Tâche 14 ; tâche 17 : lien cliqué sans `Referer` |
| AV69 | I | Fragment lu par un script de l'origine de contenu | Seules les pages de NewGate y exécutent du code ; une page compromise n'a que son propre ticket (lié à un fichier, 10 min, 512 requêtes). | Tâche 15 |
| AV70 | E | Ticket encore valable après un retrait de droit, une désactivation, une détection | Compte, droit, nœud vivant et statut revérifiés à chaque requête ; 10 min au plus. Résidu : ce qui est **déjà affiché** reste à l'écran (octets livrés, comme après un téléchargement) jusqu'à la fermeture ou « Réessayer » ; une menace détectée le retire quand la liste est relue, ce qu'une coupure peut retarder. À revoir au cadrage du partage (1.8), où retirer un droit concerne une autre personne. | Tâche 14 |

## Multi-tenant et rôles

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV71 | I | Bob ou Carol lit le statut, la signature ou l'aperçu d'un fichier d'Alice | Toutes les routes nouvelles : même réponse que pour un identifiant inexistant (404 ; `422 disabled` pour tous quand les aperçus sont coupés, avant toute lecture) ; RLS forcée sur chaque table touchée (`assertRlsCoverage`). | Tâches 6, 8, 14 |
| AV72 | E | **Événement d'un tenant qui désigne le contenu d'un autre** | Le tenant de l'événement vient de la session à l'insertion (D-31), pas du payload ; le gestionnaire lit le contenu sous RLS de ce tenant : un `blobId` étranger est introuvable, donc acquitté. | Tâche 7 : événement du tenant A, `blobId` du tenant B → rien d'écrit |
| AV73 | E | **Worker compromis** qui lirait ou écrirait le schéma `drive` de tous les tenants (il pose lui-même `app.tenant_id`) | Rôle d'analyse `ngw_drive` (V2) : `select` des seules colonnes d'analyse de `blobs`, `update` des seules colonnes du verdict, rien d'autre (ni noms, ni arbre, ni tickets, ni outbox), RLS forcée. Il peut encore mentir sur un verdict, et garde l'identité S3 de l'effacement (résidu R10). | Tâche 3 : rôle provisionné sans aucun droit ; tâche 6 : isolation du rôle (tables, colonnes, tenants) ; tâche 7 : gestionnaire connecté en `ngw_drive` |
| AV74 | E | Le relais gagne des droits au-delà de la reprise | `update (claimed_until, attempts, available_at, failed_at, last_error)` seulement ; contrôle d'état des migrations. | Tâche 3 |
| AV75 | E | SaaS : origine de contenu commune à tous les tenants | Rien n'y est lisible sans ticket ; aucun stockage, aucun `ServiceWorker`. | AV58, AV60 |

## Journaux, file des échecs, données personnelles

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV76 | I | Nom de fichier, contenu ou message d'erreur (qui peut citer un chemin) dans `last_error` ou un journal | `last_error` = nom de la classe d'erreur, 128 caractères ; journaux par identifiants ; le nom d'une signature est permis. `clamd` : `LogClean no`, `LogVerbose no`, pas de `Debug`. | Tâche 3 : marqueur absent ; tâche 7 : nom de fichier absent |
| AV77 | I | `--reason` libre de `admin drive release` qui recopie un nom de fichier dans le journal | Raison dans une liste fermée (`false-positive`, `owner-request`, `test`). | Tâche 8 |
| AV78 | R | Libérations sans trace | Journal `info` (tenant, utilisateur, nœud, contenu) pour l'utilisateur ; raison et identifiants pour l'administrateur. Pas de module `audit` (D8 de `drive.md`). | Tâche 8 |
| AV79 | I | **Effacement différé et RGPD** : un fichier effacé reste 48 h dans S3, plus la rétention des sauvegardes | Non servi (plus de ligne, donc aucun ticket) ; durée à écrire dans la politique de confidentialité (D-92). | Tâche 4 |
| AV80 | I | Statistiques d'usage (`daily_stats`) | Compteurs par tenant et par jour, sans identifiant de fichier ni d'utilisateur, sous RLS. | Tâche 14 |

## Rattrapage, déploiement et restauration

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV81 | E | Rattrapage interrompu : des contenus jamais mis en file, donc jamais analysés | `scan_queued_at` ; reprise sans doublon ; `health` signale un `pending` jamais mis en file (AV8). | Tâche 9 |
| AV82 | D | Déploiement de la PR C sans `clamd` (la PR D l'ajoute) : worker qui refuse de démarrer, effacements arrêtés ; ou contenus `pending` sans fin | Aucun déploiement de l'instance entre la fusion de C et celle de D (règle du plan). | Plan, « Cinq PR » |
| AV83 | T | **Restauration d'une sauvegarde antérieure à une détection** : le contenu revient `clean` | Verdicts restaurés à la date de la sauvegarde ; `docs/ops/restauration.md` : relancer `rescan` des contenus jugés avant la dernière détection connue. Résidu accepté. | Tâche 12 |
| AV84 | D | Restauration sans signatures (non sauvegardées) | `deploy.sh` télécharge les signatures avant `clamd` ; sans Internet, tout reste `pending`. | Tâche 12 |
| AV85 | E | Retour arrière (retrait de ClamAV) qui laisserait passer | Les nouveaux contenus restent `pending` : jamais `clean` sans analyse. | Tâche 13 |

## Faits mesurés à la tâche 2 : lignes ajoutées

| # | | Menace | Parade | Preuve |
|---|---|---|---|---|
| AV86 | D | **Analyseur JPEG du worker** : lire les dimensions oblige à suivre les segments jusqu'au `SOF` (3 photos de téléphone sur 32 ont leur `SOF` au-delà de 64 Kio, jusqu'à 522 761 octets) ; boucle sans fin, longueur de segment démesurée, lecture au-delà du tampon | Parcours des segments au fil du flux, **borné à 1 Mio** et par un nombre maximal de segments, longueurs vérifiées contre les octets disponibles, jamais d'exception ; dimensions introuvables → pas d'aperçu ; essais sur octets aléatoires, tronqués et sur segments APP1 et APP2 géants (D-89) | Tâche 7 : `media.test.ts` (JPEG à `SOF` après 64 Kio, segment de 65 535 octets répété, tronqué, aléatoire) |
| AV87 | D | **pdf.js sans worker** : en origine opaque, un vrai `Worker` est bloqué et pdf.js fait tout dans le fil principal de la page (mesuré sur Chromium, Firefox, WebKit) ; un PDF piégé (images démesurées) gèle **l'appli entière**, pas seulement le cadre, sur Firefox et en émulation mobile (mesuré ; pas sur Chromium de bureau) | Images de plus de 40 Mpx non décodées, dimensions réelles relues devant les décodeurs JPEG 2000 et JBIG2, avis visible et téléchargement. **Résidu accepté pour l'instance personnelle** (fichier ouvert par son propriétaire, onglet refermable, aucune donnée exposée), bloquant avant tout tiers (C4). Voies restantes, gel sur Firefox puis en émulation mobile : une image JPEG 2000 de 39,7 Mpx, 9,9 s et 7,8 s ; quatre, 37,2 s et 21,7 s (nombre non borné, et jusqu'à 8 composantes par image) ; JPEG de 20 000² annoncé plus petit, 0,7 s et 11,8 s ; masque Flate de 20 000² (390 Kio), 8,0 s et 13,8 s, avec un risque de manque de mémoire sur téléphone pour un masque plus grand ; dictionnaires de symboles JBIG2, non mesurés | Tâche 17 : PDF à JPEG 2000 démesuré, dictionnaire menteur et masque ; « Fermer » répond en moins de 2 s |
| AV88 | D | **Transferts simultanés d'un PDF mal construit** : jusqu'à 11 `GET /d` à la fois mesurés (Firefox, WebKit), au-delà des 8 par utilisateur de D-51 : la visionneuse se bloquerait elle-même (`429`), ou un PDF hostile occuperait les 64 transferts de l'instance | Plafond d'aperçu dédié : **16 `GET /d` simultanés par utilisateur**, décomptés dans les 64 de l'instance et hors des 8 par utilisateur ; au-delà `429` avec `Retry-After`. Avant la base, les vérifications de ticket sont bornées en mémoire : 16 en cours ou en attente par adresse (`429`), 64 sur l'instance (`503`), 3 à la fois ; une attente de plus de 5 s sort de la file (`503` avec `Retry-After`, place rendue) ; un client parti pendant son attente ne déclenche ni vérification ni usage du ticket. Ces bornes et ces plafonds sont communs à tous les tenants : un tenant peut retarder les aperçus des autres (C3) | Tâche 14 : 17e requête simultanée → 429, 16 passent, les 64 de l'instance restent le total. Tâche 15 : attente de 5 s → 503 et place rendue ; client parti, aucune vérification |
| AV89 | I | **CORS ouvert sur `/v/` et `/d`** (nécessaire à l'origine opaque : `Access-Control-Allow-Origin: *`, `authorization` et `range` autorisés, pré-requête répondue sans ticket) | Aucun cookie ni `Access-Control-Allow-Credentials` ; `/v/` ne sert que des fichiers construits, publics ; `/d` exige le ticket en en-tête, de sorte qu'une page tierce n'obtient rien sans ticket, et `Sec-Fetch-Dest` ≠ `empty` refusé. La pré-requête ne révèle rien (réponse identique pour tout chemin) | Tâche 14 : `OPTIONS /d` sans ticket → 204 sans corps ; réponse sans `Access-Control-Allow-Credentials` ; tâche 15 : `/v/` idem |

## Risques résiduels acceptés

| # | Risque | Justification | Jusqu'à quand |
|---|---|---|---|
| R1 | `pending`, `too_large` et une archive libérée se téléchargent par leur déposant | Il les a déposés ; validé par Francis (cadrage, question 1) | Permanent pour le déposant |
| R2 | Pas de réanalyse périodique des fichiers `clean` | `rescan` à la main après une alerte ; backlog | Avant le partage (1.8) |
| R3 | Lecture des premiers octets (types, dimensions) dans le worker | TypeScript, bornée, essayée sur octets aléatoires | Convertisseur isolé des miniatures |
| R4 | `clamd` compromis : lit les fichiers qui passent, peut tout déclarer sain, canal caché par le nom de signature | Aucune sortie, aucun secret ; canari EICAR | Permanent (suivre les correctifs) |
| R5 | Un fichier poison ou un tenant bavard ralentit l'analyse de tous | Instance personnelle, un seul utilisateur | Avant le SaaS : équité par tenant, quarantaine automatique des fichiers poison |
| R6 | 48 h de contenus effacés hors quota | `uploadGbPerDay` au backlog | Avant tout utilisateur tiers |
| R7 | La page de visionneuse compromise peut se naviguer vers l'extérieur (balise de lecture) | Aucune directive ne l'empêche ; l'appli ferme la visionneuse | Permanent |
| R8 | Origine de contenu partagée par le mail et le drive | Tout passe par un ticket, rien n'est persistant | Permanent |
| R9 | Restauration d'une sauvegarde antérieure à une détection | Procédure de rescan | Permanent |
| R10 | Worker compromis : faux verdicts, lecture et effacement des objets S3 de tous les tenants | Identité S3 unique de l'application ; `ngw_drive` limite la base | Identités S3 par usage, avant le SaaS |
| R11 | Pages `/v/` sous le même domaine enregistrable que l'appli (V1) : origine opaque construite et prouvée ; même processus que l'appli sous Chrome (non mesuré), gel de l'appli par un PDF piégé (AV87) | Instance personnelle sur réseau privé | C1 satisfaite le 2026-12-23 ; C4 avant tout tiers |
| R12 | **Contournements d'`AlertExceedsMax`** : membre de ZIP plus gros que `MaxFileSize` ignoré sans alerte ; ZIP zip64 en flux non analysé ; macros non signalées (`AlertOLE2Macros no`). Un contenu à signature ZIP (OOXML, ODF compris) peut être déclaré `clean` sans avoir été analysé | Instance personnelle : contenus du seul propriétaire, jamais prévisualisés tant que ZIP, Collabora cloisonné (`docs/securite/office.md`). **Propriétaire : `securite`** ; signaler les deux cas en amont à ClamAV (rapport de bogue, avec `zip64-stream.py`) ; vérifier à chaque version de ClamAV si la lacune demeure | **Avant le partage (1.8)** ; question ouverte du cadrage de la 1.8 : « un contenu à signature ZIP n'est jamais partageable sur la seule foi de `clean` » (`docs/plans/phase-1.md`) |

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| V1 | Scripts avec l'origine réelle de l'hôte de contenu, même domaine enregistrable que l'appli | Moyen (instance) ; bloquant avant tout tiers | **Tranché** : accepté pour l'instance ; origine opaque **construite et prouvée** (tâches 15 et 17, 2026-12-23) : C1 satisfaite (invariant : attribut `sandbox` de l'iframe sans `allow-same-origin` **et** en-tête CSP `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox` sur chaque réponse de `/v/`, CORS sans cookie, pré-requête sans ticket, `e.origin === 'null'` plus `e.source === iframe.contentWindow`) |
| V2 | Worker avec `ng_drive` entier | Faible (instance), moyen (SaaS) | **Tranché** : `ngw_drive` limité par colonnes, PR B et tâche 6 |
| V3 | Ticket dans le chemin de `/d/` | Faible | **Tranché** : en-tête `Authorization: Ticket …` ; pdf.js par `httpHeaders` (fait 13), images par `fetch` puis `blob:` ; CSP à origines explicites avec directive `sandbox` (fait 12) |
| V4 | Règles de D-90 d'après le propriétaire du fichier plutôt que le déposant | Moyen (1.8) | **Tranché** : déposant (`blobs.created_by`) ; condition C2 avant la 1.8 |
| V5 | Renvois dans `drive.md` et `api-core.md` | — | Fait (PR A) |
