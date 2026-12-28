# Sécurité du module `drive`

> Phase 1.1 (`modules/drive`, routes `/api/v1/drive` dans `core`, effacement par `apps/worker`, appli `apps/web/src/apps/drive`). Décisions D-23, D-33, D-35, D-38, D-42 à D-48, D-87, D-129. Modèle STRIDE rédigé avec l'agent `securite` avant la tâche 2. Mise à jour : 2026-12-13 (versions, phase 2.3) ; 2026-12-23 (tri, recherche, récents et favoris, D-102) ; 2026-12-25 (partage entre membres, D-122) ; 2026-12-21 (antivirus, effacement différé et aperçus prévus en 1.3 et 1.7 : modèle `docs/securite/antivirus-visionneuse.md`, D-88 à D-96).

## Ce qu'on protège

- **Les contenus et les métadonnées** (noms, arborescence, tailles, dates). Seuls le propriétaire et ceux avec qui il partage les voient : ni un autre tenant, ni un autre utilisateur du même tenant.
- **L'origine de l'interface.** Un fichier téléversé ne doit jamais s'y exécuter. Les jetons vivent dans la mémoire de la page (D-38), et un script de même origine pourrait aussi en obtenir un par l'iframe de restauration `prompt=none`.
- **La disponibilité.** Un seul compte ne doit pas pouvoir épuiser le quota du tenant, les connexions ou la mémoire de `core`, la base ou S3.
- **La cohérence.** `used_bytes = Σ blobs.size_bytes` ; aucun objet S3 sans ligne, aucune ligne sans objet.

## Usurpation (S)

| Menace | Parade | Preuve |
|---|---|---|
| Appel sans jeton, ou avec le jeton d'un autre tenant | Toute route `drive` exige un jeton (D-35), sauf `GET /downloads/{ticket}`. Le tenant vient du jeton uniquement. Pas de CSRF possible : jeton `Bearer`, aucun cookie. | Tâche 6 : chaque route → 401 sans jeton, 404 avec un jeton du tenant B |
| Compte désactivé dans `identity` dont le jeton reste valide | `resolveActor` passe par `identity.ensureUser`. Un compte `disabled` reçoit 403 sur toutes les routes ; le statut est revérifié au retrait d'un ticket et à la finalisation d'un téléversement. | Tâche 6 : compte désactivé → 403 sur chaque route. Tâche 4 : ticket émis, puis compte désactivé → 404 |
| Ticket deviné ou forgé | 32 octets du CSPRNG (256 bits). Seule l'empreinte SHA-256 de la chaîne complète (préfixe de tenant compris) est stockée. Format vérifié par une expression régulière avant toute requête. Validité de 5 minutes. | Tâche 4 : ticket falsifié, expiré, ou préfixé par un autre tenant → 404 ; ticket en clair absent de la base |
| Ticket transmis à un tiers (le `GET` est public) | Ticket lié à (tenant, utilisateur, nœud, blob). Au retrait : compte actif, nœud vivant et `checkAny(viewer)` revérifiés. Nombre de requêtes par ticket borné (D2). Un ticket émis pour le contenu courant reste valable après un remplacement, tant que cet ancien contenu est une version du fichier (D-87) ; compte et droit sont revérifiés de la même façon. | Tâche 4 : fichier mis à la corbeille après l'émission → 404 ; 33e requête → 404 |

## Altération (T)

| Menace | Parade | Preuve |
|---|---|---|
| Cycle dans l'arbre par deux déplacements croisés simultanés | Verrou consultatif par racine ; entre deux racines, les deux verrous sont pris dans l'ordre des identifiants. Cycle et profondeur sont vérifiés dans la même transaction. | Tâche 2 : A dans B et B dans A en parallèle → un seul réussit |
| **Contournement de RLS par clé étrangère.** Un `parent_id`, `root_id`, `blob_id` ou `upload_id` désigne une ligne d'un autre tenant. Les contrôles d'intégrité référentielle de Postgres ignorent RLS : une clé étrangère simple accepterait la référence et servirait d'oracle d'existence. | Clés étrangères composites `(tenant_id, x) → (tenant_id, id)` partout. Le parent est d'abord lu sous RLS (404 avant toute écriture). Tout index unique commence par `tenant_id`. Aucune déduplication par SHA-256 (D-23). | Tâche 2 : insertion directe d'un `parent_id` du tenant B refusée par Postgres. Test de catalogue : chaque clé étrangère et chaque index unique du schéma `drive` commence par `tenant_id`. |
| Flux mensonger : plus long ou plus court que la taille annoncée, ou `chunked` sans `Content-Length` | `Content-Length` exigé (411) et égal à la taille réservée. Octets comptés en flux, `abort` dès le dépassement. Taille finale différente → 400 `upload-size-mismatch`, avec un nettoyage identique. Le SHA-256 est calculé par le serveur, jamais reçu du client. | Tâche 3 : flux trop long ou trop court → rien dans S3, réservation libérée. Tâche 6 : 411. |
| Session de téléversement d'un autre tenant ou d'un autre utilisateur, ou session finalisée deux fois | Session lue sous RLS et liée à l'utilisateur. Elle est réclamée une seule fois en transaction (`pending` → `receiving`). | Tâche 3. Tâche 6 : deux `PUT` simultanés → un seul 2xx, l'autre 409 `upload-not-pending` |
| Clé S3 dérivée du nom (`../`) | Une seule fonction, `blobKey(tenant, blob)`, et des UUID uniquement | Tâche 3 |
| Version d'un autre fichier ou d'un autre compte restaurée ou téléchargée par son identifiant (D-87) | La version est cherchée **avec** son fichier, après le contrôle du droit sur celui-ci (`viewer` pour lire, `editor` pour restaurer). Même 404 que pour un identifiant inexistant. | `versions.int.test.ts` ; `drive.int.test.ts` : chaque route → 404 pour Bob et Carol |
| Contenu effacé alors qu'une version ou un fichier le cite encore (après une restauration, ils le partagent) | Une seule fonction efface un contenu, `releaseBlobs`, et seulement s'il n'est plus cité. Clés étrangères de `nodes` et `versions` vers `blobs` en dernier rempart. | `versions.int.test.ts` |
| Chemins relatifs du téléversement de dossier (`a/../../b`) | Chaque segment passe par `normalizeName` (`.` et `..` refusés). Aucune extraction côté serveur. | Tâche 1 ; tâche 2 : `ensureFolders` avec `..` → 400 |

## Répudiation (R)

- Le module `audit` n'existe pas encore. Création, suppression, vidage de la corbeille et émission de ticket ne laissent qu'une trace technique, réduite aux identifiants, sans nom de fichier (D8).

## Divulgation (I)

| Menace | Parade | Preuve |
|---|---|---|
| Énumération d'identifiants | UUIDv7 (74 bits aléatoires). Un nœud inexistant, d'un autre tenant ou d'un autre utilisateur donne la même 404 `not-found`, avec le même corps (hors `x-request-id`). `name-taken` n'est renvoyé que dans un dossier où l'on a `editor`. | Tâche 6 : les trois réponses comparées octet pour octet. E2E : Bob colle l'URL d'un dossier d'Alice → « introuvable » |
| **Contenu actif servi dans l'origine** (HTML, SVG, XHTML, XML avec XSLT, PDF avec JavaScript) : un script de même origine pourrait voler les jetons | Au téléchargement, le type n'est jamais déduit du nom ou du contenu, ni repris du client. Les aperçus (1.7) ne passent jamais par cette route : origine de contenu, type reconnu par le worker, contenus `clean` seulement (`antivirus-visionneuse.md`, AV43 à AV64). Toujours : `application/octet-stream`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `CSP: sandbox; default-src 'none'; frame-ancestors 'none'`, `CORP: same-origin`. Les mêmes en-têtes sur 404 et 416 ; pas de `HEAD` sur cette route. | Tâche 4 : en-têtes exacts pour `page.html`, `image.svg`, `a.xhtml`, `doc.pdf`, jamais `text/html`. E2E : naviguer vers le ticket d'un HTML n'exécute rien |
| Fuite du ticket : journaux de `core` et de Caddy, `Referer`, historique, liste des téléchargements | Chemin masqué dans le journal de requêtes de `core` (sérialiseur de `req.url`) et dans celui de Caddy (filtre), aussi sur 404, 416 et 500. `Referrer-Policy: no-referrer`. Une réponse en pièce jointe ne devient pas une page, donc n'émet aucun `Referer`. La liste des téléchargements du navigateur reste un risque résiduel, borné à 5 minutes. | Tâche 6 : journaux capturés sans ticket pour 200, 206, 404 et 416. `dev:infra:check` lit le journal de Caddy. |
| Identifiant de tenant dans l'URL du ticket | Non secret, accepté pour un usage authentifié. Il n'apparaîtra jamais dans un lien public (1.9). | — |
| Erreurs et secrets | RFC 9457 sans valeur reçue ; seule la `rule` de `InvalidNameError` est exposée. Secrets S3 masqués ; une erreur de configuration ne cite aucune valeur. | Tâches 5 et 6 |
| Nom d'un autre utilisateur ou d'un autre tenant obtenu par la recherche, les récents ou les favoris (D-102) | Récents et favoris ne lisent que l'arbre de la racine de l'acteur, sous RLS. La recherche lit aussi ce qui est partagé avec lui (D-130, voir « Partage entre membres »). On ne met en favori que ce qui est à soi (404 sinon). `favorites` : RLS forcée, clé étrangère composite. | `browse.int.test.ts` : Bob et Carol, avec qui rien n'est partagé, ne trouvent rien ; `assertRlsCoverage` ; `drive.int.test.ts` : chaque route |
| Élément masqué par la corbeille retrouvé par une de ces vues | Une seule condition, `visibleIn`, commune aux trois requêtes : ni l'élément supprimé, ni ce qu'un dossier supprimé contient | `browse.int.test.ts` : présent, masqué, puis revenu après restauration |
| Texte cherché dans un journal (il est dans l'adresse, `?q=`) | `core` journalise l'adresse sans ses paramètres ; l'erreur 400 ne cite pas la valeur ; journal d'accès de Traefik coupé sur `/api`. L'adresse d'une page de l'interface, elle, y serait écrite : la PR C ne doit pas y mettre le texte. | `drive.int.test.ts` : texte absent des journaux et des erreurs ; `render.test.ts` : journal coupé |
| Oracle temporel : une 404 « autre tenant » est plus rapide qu'une 404 « sans droit » (appel à `authz`) | Il ne révèle que l'existence d'un UUID déjà connu de l'attaquant. Risque accepté. | — |

## Partage entre membres (1.8, D-122)

Une seule source dit qui a accès : les relations d'`authz` (`viewer` ou `editor` sur un élément, pour une personne ou un groupe). `drive` donne la chaîne des dossiers, `authz` répond. Preuves : `share.int.test.ts`, sauf mention contraire.

| Menace | Parade | Preuve |
|---|---|---|
| Voir un élément non partagé, ou deviner qu'il existe | Même 404 pour « inconnu », « autre espace », « pas partagé » et « lecture seule » | `drive.int.test.ts` : chaque route pour Bob et Carol, et les routes d'écriture pour un lecteur |
| Remonter au-dessus d'un partage | Le chemin commence au plus haut dossier visible, et `parentId` y est nul. Une archive d'éléments partagés ne porte pas le nom de leur dossier | Réponses relues champ par champ |
| Apprendre avec qui un élément est partagé | Liste des accès et marque `shared` réservées au propriétaire | Essai par un lecteur et par un éditeur |
| Deviner un nom voisin en renommant ce qui a été partagé (`name-taken`) | Renommer, déplacer, supprimer et restaurer exigent `editor` sur le **dossier** qui contient l'élément | « never renames, moves nor trashes what was shared itself » |
| Sortir un fichier du partage, ou s'approprier celui d'un autre | Pas de déplacement d'un arbre à l'autre, ni au-dessus du plus haut dossier où l'on peut écrire (409 `move-out-of-share`) | « takes nothing out of the shared folder » |
| Lire dans une ancienne version ce qui a été retiré avant le partage | Versions (liste, téléchargement, aperçu, restauration) réservées à `editor`, aussi au retrait d'un lien : un lien donné avant un remplacement ne vaut plus pour un lecteur | « sees no older version » ; « a link already given » |
| Trouver par la recherche ce qu'on ne peut pas ouvrir (D-130) | Elle part des éléments qu'`authz` dit ouverts à l'acteur, puis relit le droit de chaque résultat avant de le rendre : un partage retiré entre les deux ne montre rien. `within` passe par le même contrôle que l'ouverture du dossier : 404 pour « inconnu », « autre espace » et « pas partagé ». Le chemin commence au plus haut dossier visible. `owner` ne dit rien de plus : une personne inconnue ou qui ne partage rien donne une liste vide. Ce que le propriétaire a mis à la corbeille n'y est pas | `share.int.test.ts` (« search (D-130) ») ; `drive.int.test.ts` (« search filters ») ; `share.e2e.ts` |
| Transmettre un fichier que l'antivirus n'a pas accepté | On ne partage qu'un fichier sain **et** relu par NewGate. Dans un dossier partagé, chaque contenu suit son déposant (`blobs.created_by`), jamais le propriétaire du dossier : les autres le voient « en attente », sans pouvoir le télécharger, l'afficher ni le compresser. Une exception, celle de D-90 : ce que **l'éditeur** vient d'enregistrer se rouvre dans l'éditeur par tous ceux qui y ont accès, avant l'analyse. Sans elle, on ne pourrait pas écrire à plusieurs ; le contenu va à Collabora, isolé, jamais au navigateur. Un verdict infecté ferme aussi l'éditeur | « gives others only what is clean and read again » ; « opens in the editor what the editor has just written » |
| Garder l'accès après un retrait | Droit relu à chaque appel, au retrait d'un ticket, à chaque appel de l'éditeur et à la fin d'une compression | « closes everything at once: pages, links, archives and the editor » ; « keeps nothing when the access is taken back before its end » |
| Prendre par « Copier dans mes fichiers » plus que ce qu'on peut télécharger (D-124) | Mêmes contrôles que la compression : droit relu au début, à chaque fichier et à la fin, où le verrou de l'arbre copié fait passer un retrait avant ou après ; contenus sains et relus seulement (sauf le sien, sain mais pas encore relu, comme partout) ; 10 000 éléments et 20 Gio au plus ; ni versions, ni partages, ni nom du dossier parent copiés. La copie est un contenu neuf, analysé, compté dans la place et le volume du jour de la personne | `share.int.test.ts`, « copying to one's own files » |
| Bloquer un document après un retrait (verrou de l'éditeur, 30 minutes) | Le verrou tombe avec l'accès si plus personne d'autre n'a le document ouvert en modification | « leaves no lock behind » |
| Rendre ce que le propriétaire a supprimé | Un éditeur ne restaure que ce qu'il a supprimé lui-même | « restores what it trashed itself » |
| Partager hors de son espace, ou avec un compte coupé | Personne active, ou groupe, du même espace (422 `unknown-member`, la même réponse pour tous les cas) | `drive.int.test.ts` |
| Lister les membres d'un autre espace | `GET /members` ne lit que l'espace du jeton, sous RLS ; 20 réponses au plus, 120 recherches par minute. Les membres d'un espace se voient entre eux : choix P7 | `drive.int.test.ts` |
| Épuiser la base par des partages | 100 par élément, 60 changements par minute, 1 000 éléments lus dans « Partagés avec moi », les plus récents | Plafond essayé, aussi par des partages simultanés |
| Nier avoir partagé ou retiré | Ligne de journal « partage modifié », identifiants seulement. Journal d'audit : D8 | `drive.int.test.ts` |

Restent : une personne en « Modification » qui range un fichier dans un sous-dossier partagé avec d'autres le leur montre (et l'inverse) : c'est le sens de « ranger » (D-123) ; un téléchargement déjà commencé quand l'accès est retiré va à son terme ; une personne qui a pu lire a pu copier.

## Déni de service (D)

| Menace | Parade | Preuve |
|---|---|---|
| Dépassement du quota par des téléversements simultanés | Réservation atomique `used + reserved + s ≤ limite` ; la corbeille est comptée | Tâche 3 : 20 réservations simultanées ; invariant `used = Σ blobs` après chaque test |
| Réservations fantômes : `POST /uploads` en boucle sans transfert, qui bloquent 24 h le quota de tout le tenant | Plafond de sessions en attente par utilisateur ; une session sans premier octet expire plus tôt (D3) | Tâche 3, test à ajouter : 101e session en attente → 429 |
| Épuisement des connexions et de la mémoire de `core` : téléversements lents (slowloris) ou trop nombreux | Délai long sur la seule route de contenu, avec un débit minimal (coupure sous ce seuil). Sémaphore global des transferts (503 et `Retry-After` au-delà). Mémoire bornée à `queueSize × partSize` par transfert. `request_body max_size` dans Caddy ; 1 Mio et 415 sur les autres routes. | Tâche 6 : un téléversement lent réussit ; un transfert de plus que le sémaphore → 503 ; 415 hors de la route de contenu |
| Arborescence profonde | 64 niveaux ; CTE bornées | Tâche 2 : profondeur 65 → 409 `depth-limit` |
| Arborescence large, nombre de nœuds (dossiers vides et fichiers de 0 octet ne pèsent rien dans le quota) | Pagination par 200 ; `ensureFolders` limité à 500 chemins ; suffixe `(n)` borné (1 000 essais, puis `name-taken`) ; vidage de la corbeille par lots ; événements de 500 `blobIds` au plus. Nombre d'éléments par organisation, corbeille comprise : droit d'usage `maxNodes` (507 `too-many-items`), compté dans `drive.usage` avant chaque création (D-119). | Tâches 2 et 5 ; `upload.int.test.ts` : dossier, arborescence, fichier et créations simultanées ; compteur égal au nombre de lignes après chaque test |
| Remplir, vider la corbeille, recommencer : les contenus effacés restent 48 h sur le disque, hors quota (D-92) | Volume par personne et par 24 h : droit d'usage `uploadGbPerDay` (429 `daily-upload-limit` ; 413 pour l'éditeur). Tout contenu enregistré compte, extraction de ZIP et enregistrements Office compris, et les transferts en cours aussi ; effacer ne rend rien, un envoi abandonné ne compte pas (D-119). La fenêtre avance d'heure en heure : 23 à 24 h. L'éditeur enregistre jusqu'à deux fois le volume (D-121) : c'est donc la vraie borne d'une personne qui insiste. | `upload.int.test.ts`, `archive-jobs.int.test.ts`, `office.int.test.ts` ; douze envois simultanés à la limite |
| Requêtes coûteuses en boucle par un compte valide : sessions de téléversement, tickets, `ensureFolders` (D-51) | Par utilisateur (tenant et sujet), par minute : 600 sessions, 300 tickets, 60 appels à `ensureFolders` ; 429 `rate-limited` avec `Retry-After`. S'ajoutent à la limite par IP de `core` (1 200 par minute). | Tâche 3 de la 1.2 : `drive.int.test.ts`, « drive routes: limits » |
| Recherches en boucle : chacune parcourt tous les noms de l'arbre (D-102) | 60 recherches, et 120 lectures des récents et des favoris ensemble, par utilisateur et par minute. Chaque requête est coupée à 5 s (503), pour ne pas garder une connexion du pool commun à tous les tenants. 100 caractères et 8 mots au plus ; `strpos`, donc ni joker ni expression régulière. Dossiers masqués par la corbeille lus à part et passés en tableau : en sous-requête, 20 000 dossiers supprimés portaient une recherche à plus de 60 s. Mesuré avec 50 000 fichiers et un mot présent dans tous : 120 ms au plus jusqu'à 20 000 dossiers supprimés (725 ms sans statistiques Postgres), 600 ms avec 100 000. Avec les filtres et 100 000 dossiers : 74 ms au plus chez soi, 0,7 s dans un partage (D-130). Le nombre d'éléments est borné par organisation (`maxNodes`, D-119). | `drive.int.test.ts` : 429 ; `browse.int.test.ts` : 5 000 dossiers supprimés sous 2 s, requête coupée ; mesure du 2026-12-23 |
| Favoris en masse | 1 000 par utilisateur, comptés sous un verrou (422 `favorite-limit`) ; effacés avec l'élément | `browse.int.test.ts` : ajouts simultanés à la limite |
| Transferts trop nombreux ou trop lents (slowloris), en téléversement comme en téléchargement (D-51) | Sémaphore : 64 transferts sur l'instance (503 `unavailable`, `Retry-After: 5`), 8 par utilisateur en envoi et 8 par IP en retrait (429 `too-many-transfers`). Débit minimal de 64 Kio par 60 s : en envoi, 408 `transfer-too-slow`, connexion fermée, réservation rendue ; en retrait, le flux S3 passe par le même compteur, et un lecteur qui cesse de lire est coupé (contre-pression). Client S3 à 320 connexions, délais de connexion (5 s) et d'inactivité (120 s) : un S3 muet ne bloque pas une place. Les seuils ne bornent pas la durée d'un transfert au débit minimal exact, ni la part d'un tenant (D9). | Tâche 3 de la 1.2 : `transfers.test.ts`, `blob-storage.test.ts` et `drive.int.test.ts` |
| Archives ZIP : parcours d'un arbre immense, transfert de plusieurs heures, demandes en boucle (D-104) | 20 demandes par utilisateur et par minute ; 10 000 éléments, 20 Gio et 200 dossiers d'origine au plus (413 `archive-too-large`), le parcours s'arrête à la limite, un niveau de dossiers par requête, 5 s par requête. Une archive à la fois par utilisateur (429 `archive-in-progress`), dans le total de 64 transferts. Débit minimal de D-51. Rien sur le disque, un seul contenu ouvert à la fois. En mémoire, les chemins seulement : 8 Mio au plus (des dossiers très profonds en auraient fait 500 Mio, relecture du 2026-12-23). Au départ du client, lecture et contrôles s'arrêtent. La place se prend avant le parcours. | `archive.test.ts` (« cost ») ; `archive.int.test.ts` (« limits », « stops … when the client leaves ») ; `zip.test.ts` ; `drive.int.test.ts` (« one archive at a time », « stops reading ») |
| Tickets en masse : la table grossit, la bande passante S3 est consommée | Purge des tickets expirés ; une seule plage par requête (plusieurs → 200) ; plafonds d'émission et de requêtes (D2) | Tâche 1 (`range.test.ts`), tâche 4 |

## Élévation de privilèges (E)

| Menace | Parade | Preuve |
|---|---|---|
| Agir sur le nœud d'autrui | Chaîne des ancêtres calculée par `parent_id` sous RLS, dans la transaction, puis `authz.checkAny`. Une chaîne de plus de 64 nœuds ou sans racine donne un refus (404), jamais une 500. | Tâche 2 : Carol et Bob → 404 sur chaque opération ; chaîne corrompue → 404 |
| Deux sources de vérité pour l'arbre | Aucune relation `parent` sur `drive_node` dans `authz` | Tâche 2 : comptage à 0 en fin de suite |
| Déplacer ou restaurer vers le dossier d'autrui | `editor` exigé sur la source et sur la destination. Une restauration revérifie le droit sur le parent d'origine ; à défaut, le nœud revient à la racine de son propriétaire. | Tâche 2 : Alice vers un dossier de Carol → 404, aucune ligne modifiée |
| Descendant d'un dossier à la corbeille atteint par son identifiant | 404 hors des routes de corbeille | Tâche 2 |
| Racine sans propriétaire après une panne entre `drive` et `authz` | `getRoot` réécrit la relation `owner` de façon idempotente, d'après le propriétaire enregistré de la racine, jamais d'après l'acteur | Tâche 2 : relation supprimée, puis `getRoot` → réparée pour le seul propriétaire |
| Archive ZIP demandée sur le fichier d'autrui, ou gardée après la perte d'un droit (D-104) | `viewer` exigé sur le dossier d'origine de chaque élément choisi, à la demande et au retrait ; un seul élément refusé donne 404 pour tout. Compte, droit et statut relus pour chaque fichier juste avant de l'écrire ; compte désactivé en route : la connexion est coupée. Ticket propre aux archives : un ticket de fichier ne vaut pas, ni l'inverse. | `archive.int.test.ts`, « who may » et « what changes while it is written » ; `drive.int.test.ts`, Bob et Carol → 404 |
| Rôle `ng_drive` | Limité au schéma `drive`, RLS forcée | `assertRlsCoverage('drive')` |
| Worker qui écrit les verdicts d'analyse (1.3) | Rôle `ngw_drive` : colonnes d'analyse de `blobs` seulement, rien d'autre du schéma (D-89) | Prévu : tâches 3 et 6 du plan 1.3 (`antivirus-visionneuse.md`, AV73) |
| Contenu servi malgré son statut d'analyse (1.3) | Une seule fonction, `scanAccess`, à l'émission et au service de chaque ticket, de `GetFile` et de la restauration, sur le contenu servi (D-90) | Prévu : tâche 8 du plan 1.3 (AV1 à AV12) |

## Noms piégés

| Menace | Parade | Preuve |
|---|---|---|
| Noms Windows interdits, noms de périphérique, point ou espace final | Règles de D-44 | `names.test.ts` |
| Doublons visuels par NFD/NFC ou par la casse | NFC et `name_key` en minuscules | `names.test.ts`, tâche 2 |
| UTF-16 mal formé (surrogate isolé) : 500 de Postgres, ou U+FFFD qui fait différer le nom servi du nom stocké | Classe `\p{Cs}` (surrogate isolé), sinon `invalid-name` (fait en tâche 1) | `names.test.ts` : `'a\uD800'` refusé |
| DEL et contrôles C1 (U+007F à U+009F) | Refusés (fait en tâche 1) | `names.test.ts` |
| Inversion bidirectionnelle : `facture` + U+202E + `fdp.exe` s'affiche « facture exe.pdf » | Refuser U+202A à U+202E et U+2066 à U+2069 ; garder LRM et RLM, utiles en arabe et en hébreu. Affichage en `<bdi>`, extension isolée. | `names.test.ts` ; test du composant `file-list` |
| Homoglyphes, caractères invisibles (U+200B, U+FEFF), extension repoussée par des espaces | Avertissement « Nom trompeur possible » à l'écran, sans refus (D-125). Reste : un nom entier dans un autre alphabet n'est pas signalé (D6) | `name-doubt.test.ts` |
| Chemin d'archive qui sort du dossier où on l'ouvre (`../`, `/etc`, `C:`) | Chaque nom repasse par `normalizeName` en construisant le chemin, quoi que contienne la base ; doublons au premier niveau suffixés, sans casse | `archive.test.ts` |
| Injection dans l'en-tête `Content-Disposition` | Repli ASCII, `filename*` selon RFC 8187, jamais de CR ni de LF | `content-disposition.test.ts` |

## Archives sur place (D-113, D-114)

Compresser, protéger par mot de passe et extraire, en arrière-plan dans `core`. Règles complètes : `docs/plans/2026-12-24-zip-sur-place.md`.

| Menace | Parade | Preuve |
|---|---|---|
| Bombe, recouvrement, `../`, chemin absolu, lien, archive tronquée ou fabriquée pour planter | Lecture dans un fil séparé, sans variable d'environnement et à mémoire bornée ; plan d'extraction calculé avant toute écriture ; octets sortis comptés, jamais crus sur parole. Un chemin ne devient que des noms de nœuds sous un dossier neuf | `zip-reader.test.ts`, `extraction.test.ts` ; `archive-jobs.int.test.ts` (« refuses what is not a ZIP… ») |
| Faire passer un virus par un ZIP | Extraire : archive saine, ou illisible pour l'antivirus (`too_large`, `encrypted`) et déposée par la personne. Chaque fichier sorti est un contenu neuf, `pending`. Compresser : contenus sains seulement | `scan.test.ts` ; `archive-jobs.int.test.ts` (« refuses an archive the antivirus did not accept », « leaves out what is not clean ») |
| Se servir de l'origine `protected` pour éviter la libération | Elle n'est posée que par la compression avec mot de passe, sur un contenu que `core` vient d'écrire ; elle suit le contenu, pas le fichier. Seul un verdict `encrypted` s'en sert : infecté, suspect ou hors limites restent bloqués | `scan.test.ts` ; `archive-jobs.int.test.ts` (« protects with a password ») |
| Fuite du mot de passe | Corps de requête seulement. Ni base, ni réponse, ni journal ; oublié à la fin du travail. Une erreur imprévue est journalisée par son nom seul | `drive.int.test.ts` (« a password that no answer and no log ever shows ») |
| Agir chez autrui, voir ou annuler ses travaux | 404 ; droits, compte et antivirus revérifiés sous le verrou de l'arbre juste avant de montrer le résultat | `drive.int.test.ts` (Bob et Carol) ; `archive-jobs.int.test.ts` (« is 404 for someone else », « shows nothing if … ») |
| Quota dépassé, contenus orphelins | Espace réservé et clés S3 notées avant la première écriture. Échec, annulation ou arrêt : réservation rendue, contenus effacés, sauf ceux qu'un fichier utilise déjà | `archive-jobs.int.test.ts` (« refuses before writing », « leaves nothing behind », « stops its jobs ») |
| Figer `core` par une archive de noms identiques ou très longs | Le premier nom libre se cherche en reprenant où la recherche précédente s'est arrêtée ; une « extension » de plus de 100 caractères compte dans le nom | `extraction.test.ts` (« names 10,000 files without freezing the server ») ; `names.test.ts` (« still ends… ») |
| Remplir le disque par des échecs répétés | Contenus d'un travail raté effacés tout de suite, et non sous 48 h : aucune sauvegarde ne les connaît. Repli sur le worker si le stockage ne répond pas | `archive-jobs.int.test.ts` (« leaves nothing behind », « leaves to the worker… ») |
| Remplir la mémoire de `core` par des travaux finis | Dix travaux finis par personne, une heure ; chemins laissés de côté réduits à leurs 300 derniers caractères | `archive-jobs.int.test.ts` (« keeps little in memory ») |
| Mettre à la corbeille un original que l'archive n'a pas en entier | Comparé à ce qui a été écrit, contenu par contenu, sous le verrou de l'arbre ; au moindre écart, il reste | `archive-jobs.int.test.ts` (« keeps the original when… ») |
| Travaux en masse | 20 par personne et par minute, 5 en attente, 1 à la fois ; 2 sur l'instance ; une heure au plus | `archive-jobs.int.test.ts` (« runs one job at a time ») ; `drive.int.test.ts` (« limits ») |

**Ce que ça ne protège pas** : le serveur voit le mot de passe et le contenu pendant l'opération ; les noms des fichiers restent lisibles dans le ZIP ; l'original, ses versions et les sauvegardes gardent le contenu en clair jusqu'à leur effacement. Les trois sont dits à l'écran ou dans D-114. **Reste** : extraire, vider la corbeille et recommencer garde 48 h de contenus hors quota à chaque fois (point A8 d'[avant-ouverture.md](avant-ouverture.md)) ; deux personnes peuvent occuper les deux places de l'instance pendant une heure ; à traiter avec l'équité entre clients (liste C de `avant-ouverture.md`).

## Mot de passe dans un document (D-115)

Mêmes travaux et mêmes règles que les archives : 404 chez autrui, droits, corbeille et antivirus revérifiés sous le verrou, espace réservé puis rendu, mot de passe jamais écrit ni journalisé. En plus :

- **PDF hostile** : `qpdf`, dans un processus à part, sans l'environnement de `core` ; 256 Mio de mémoire, 2 minutes, 64 Mio écrits au plus. Il ne déplie pas les contenus : un PDF de 200 Mio décompressés ne prend rien à `core` (`document-cipher.test.ts`). Le mot de passe passe par l'entrée standard, jamais par la ligne de commande ; un caractère de contrôle, qui ajouterait une option, est refusé.
- **Document Office hostile** (`officecrypto-tool`) : dans un fil sans variable d'environnement, tas de 256 Mio, 2 minutes au plus. Le document chiffré n'est jamais décompressé. Les tampons hors tas ne sont bornés que par la taille d'entrée : 25 Mio, un seul document à la fois sur l'instance.
- **Copie en clair sur le disque** : le PDF passe par `/tmp`, en mémoire sur une instance (`tmpfs`), dans un dossier au nom imprévisible, lisible par `core` seul et effacé aussitôt.
- **Croire protégé ce qui ne l'est pas** : le résultat est relu avant d'être rangé. PDF : il exige un mot de passe, et a autant de pages. Office : déchiffré, il redonne l'original octet pour octet.
- **Mot de passe coupé** : un PDF n'en retient que 127 octets ; plus long, il est refusé, pas raccourci.
- **Contenu non lu par l'antivirus** : `clamd` déclare sain un document chiffré (D-88). Venu d'ailleurs, il peut donc cacher une menace : la liste le dit protégé (Office), et la copie en clair est analysée comme un envoi neuf.

## Modification des textes (D-129)

`core` lit et écrit le texte ; la page ne reçoit et ne rend que des caractères. La séance d'écriture est un jeton de l'édition Office (`edit_tokens`), au plus 8 heures, sur le verrou du fichier (`edit_locks`), 2 minutes, que la page prolonge.

| Menace | Contre-mesure | Test |
|---|---|---|
| Écrire sans droit, ou après un retrait | Compte actif et droit `editor` relus à l'ouverture, à chaque prolongation et deux fois par enregistrement. 404 dans tous les cas | Lecteur, membre sans accès, autre espace, droit retiré, compte désactivé (`text.int.test.ts`) |
| Se servir de la séance d'une autre personne | La séance s'ajoute à la connexion, elle ne la remplace pas : elle ne vaut que pour la personne, le fichier et l'espace de son ouverture. Seule son empreinte est en base, et elle ne figure ni dans une adresse ni dans un journal | Séance présentée par une collègue qui a le droit, par un autre espace, sur un autre fichier |
| Passer d'un éditeur à l'autre avec le même jeton | Empreintes calculées différemment : une séance de texte est inconnue des routes WOPI et du relais, et l'inverse | Les deux sens |
| Écrire par cette route dans un document Office, un PDF ou une image, ou y déposer un tel contenu | Le contenu en place et le nouveau doivent être reconnus comme du texte, aux octets | Archive ZIP mise sous une séance ouverte ; caractère nul, en-tête de PDF |
| Effacer le travail d'une autre personne | L'enregistrement nomme le contenu lu, comparé sous le verrou de l'arbre. Le premier d'une séance garde l'ancien contenu comme version, et tout contenu écrit entre-temps par une autre séance aussi | Deux enregistrements simultanés : un seul passe |
| Perdre des octets sans le savoir | Un texte abîmé est refusé, par la page et par `core` | Octet invalide dans un texte accentué |
| Contourner l'antivirus | Chaque enregistrement est un contenu neuf, analysé. Qui peut modifier continue pendant l'analyse, comme pour Office ; qui ne peut que lire attend le verdict | Lecteur pendant l'analyse ; contenu déclaré infecté pendant la séance |
| Bloquer un fichier | Le verrou tombe 2 minutes après la dernière prolongation, et tout de suite au retrait du partage. Le propriétaire peut toujours retirer l'accès. Une page modifiée peut prolonger sans écrire, 8 heures au plus par séance : même limite que pour Office | Verrou échu, partage retiré |
| Épuiser `core` ou l'espace | 2 Mio par texte, en UTF-8. Décoder ou encoder le pire fichier de cette taille prend 65 ms (mesuré) sur le fil unique de `core` : 30 lectures, 30 ouvertures et 30 enregistrements par minute et par personne, et le verrou est regardé avant de lire. Places de transfert des éditeurs. Quota et volume du jour (deux fois, comme Office : D-121). Reste : la limite par personne tombe après la lecture du corps (4 Mio au plus), comme pour les brouillons de Mail ; celle par adresse et la connexion passent avant | 429 par route ; envois en cours ; espace plein et volume du jour, réserve rendue |

## Risque accepté : pas d'antivirus avant la 1.3

Remplacé, à la mise en service de la 1.3, par `docs/securite/antivirus-visionneuse.md` : chaque contenu est analysé et porte un statut qui décide de son usage (D-88 à D-93). Les conditions ci-dessous restent vraies jusque-là.

Le risque est borné de la façon suivante :
- En 1.1, seul le propriétaire télécharge ses fichiers : pas de partage (1.8), pas de lien public (1.9). Un maliciel ne revient qu'à celui qui l'a déposé.
- Le serveur n'interprète aucun contenu : pas d'aperçu avant la 1.7, pas d'extraction. Tout est servi en `octet-stream`, en pièce jointe.
- Le seul vecteur résiduel est le ticket transmis à un tiers, borné par D2 et par la revérification au retrait.

Conditions :
- La 1.8 et la 1.9 ne sortent pas avant la 1.3.
- Aucun déploiement n'est ouvert à des tiers avant la 1.3 : la VM de la 1.2 reste privée.
- Les fichiers déposés avant la 1.3 sont analysés après coup (D7).

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| D1 | Objets S3 orphelins : panne entre `CompleteMultipartUpload` et la transaction de finalisation, ou multipart abandonné par un `core` arrêté. En 1.1, la clé est enregistrée avant le transfert, et l'expiration publie `drive.blobs.discarded` (`DeleteObject` et `AbortMultipartUpload`). Depuis D-92, l'effacement est différé de 48 h : un objet sans ligne est normal pendant ce délai. | Moyen | Réconciliation périodique (préfixe `t/{tenant}/drive/` comparé à `blobs`, en ignorant les 48 dernières heures) ; reportée au backlog par la 1.3 réduite |
| D2 | Le ticket est un lien public de 5 minutes : plafond de requêtes par ticket (1.1), plafond d'émission par utilisateur, purge des expirés. Domaine de téléchargement séparé de l'origine de l'interface. Le ticket d'aperçu (1.7) ne passe jamais dans une adresse (en-tête, D-94). | Moyen | Plafond de requêtes en 1.1 (tâche 4) ; émission et purge reportées au backlog par la 1.3 réduite ; domaine séparé avant l'ouverture publique, et domaine de contenu séparé ou visionneuse opaque avant tout tiers (C1 d'`antivirus-visionneuse.md`) |
| D3 | Réservations fantômes qui bloquent le quota du tenant : plafond de sessions en attente par utilisateur, expiration à 1 h sans premier octet | Moyen | 1.1, tâche 3 (à ajouter au plan) |
| D4 | ~~Pas de limitation de débit sur les routes `drive`, dont `POST /uploads` et l'émission de tickets (suite de A1)~~ | Moyen | **Traité (phase 1.2, D-51)** : voir « Déni de service ». Reste D9. |
| D5 | ~~Nombre de nœuds sans plafond : les dossiers vides et les fichiers de 0 octet échappent au quota~~ | Moyen | **Traité (D-119)** : droit d'usage `maxNodes`, voir « Déni de service ». |
| D6 | ~~Homoglyphes et caractères invisibles, une fois les noms visibles d'autrui~~ | Faible | **Traité (D-125)** : avertissement à l'affichage, sans refus. Reste un mot écrit en entier avec des lettres semblables d'un autre alphabet, et le nom vu hors de NewGate, une fois le fichier téléchargé |
| D7 | Antivirus absent ; analyse après coup des fichiers déposés avant son arrivée | Élevé (borné ci-dessus) | 1.3 réduite (D-88 à D-93, rattrapage D-93) : menaces et preuves dans `docs/securite/antivirus-visionneuse.md`. Levé à la mise en service de l'antivirus (tâche 13 du plan) |
| D9 | Le sémaphore n'a pas de plafond par tenant, et envois et retraits partagent les mêmes places. Un transfert tenu au débit minimal exact garde sa place longtemps (10 Gio à 64 Kio par minute : des mois). Le retrait est compté par IP (/64), pas par propriétaire du ticket. Un S3 lent peut faire couper un client à tort (le compteur mesure ce que S3 consomme). | Moyen | Avant l'ouverture publique : plafond par tenant, places séparées, échéance par transfert tirée de la taille, clé du retrait par propriétaire du ticket. |
| D8 | Pas de journal d'audit des actions sur les fichiers ni de l'émission de tickets | Moyen | Module `audit`, avant le premier utilisateur externe |
