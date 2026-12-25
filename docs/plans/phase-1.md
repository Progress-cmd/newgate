# Phase 1 : Drive + Office (+ pages) (vue d'ensemble)

Objectif de sortie (étude §9) : **je range et co-édite mes propres documents dans NewGate.**

On ne passe à la phase 2 que si c'est **utilisé au quotidien**. Définition mesurable : pendant 4 semaines consécutives, Francis utilise NewGate au moins 5 jours sur 7, aucun nouveau document ne part dans OneDrive ou Google Drive, et aucune donnée n'est perdue. Mesure par requête sur les événements `drive` de l'instance personnelle, sans télémétrie tierce.

La phase suit trois jalons, du plus petit chemin vers l'usage au plus ambitieux :
- **J1, « je range »** (après 1.2) : mes fichiers vivent dans NewGate, sur une instance sauvegardée. L'usage quotidien commence ici.
- **J2, « j'édite »** (après 1.6) : j'ouvre et modifie mes DOCX, XLSX et PPTX sans quitter NewGate.
- **J3, « je co-édite »** (après 1.8) : critère de sortie atteint. 1.9 (liens publics) termine le partage.
- Les pages (1.10, 1.11) sont **conditionnelles** : voir la question 3.

Chaque sous-plan produit un logiciel testable à lui seul et s'exécute dans l'ordre.

**Tournée de bases (D-56, 2026-12-08)** : après 1.2, Francis a choisi de poser d'abord la base de chaque appli (agenda et contacts, mail, édition Office : `docs/plans/phase-2.md`), puis de revenir les améliorer. Les sous-phases 1.3 à 1.11 sont **reportées** à ce retour ; l'édition Office de base (2.3) reprend le cœur de 1.5 et 1.6.

| # | Sous-plan | Livrable testable | Plan |
|---|---|---|---|
| 1.1 | **Fichiers** : module `drive` (couche 4, schéma, rôle `ng_drive`), stockage S3 sous `t/{tenant_id}/drive/{uuid}`, dossiers, téléversement de fichiers et de dossiers entiers, téléchargement, renommage, déplacement, corbeille (restaurer, vider), quota `storageGb` compté (D-32) et taille maximale par fichier (nouveau droit d'usage), appli « Fichiers » dans le shell | E2E Playwright : Alice crée un dossier, téléverse un dossier entier, renomme, déplace, supprime, restaure et retélécharge un fichier identique (SHA-256) ; Bob (autre tenant) obtient 404 sur chaque identifiant d'Alice | ✅ [2026-12-08-phase-1.1-fichiers.md](2026-12-08-phase-1.1-fichiers.md) |
| 1.2 | **Instance personnelle** : serveur personnel de Francis derrière son Traefik et Netbird (D-49), stack rendue au modèle `/srv/stacks` et déployée par empreinte vérifiée (`cosign`, D-53), limitation de débit (A1, D-51), sauvegardes Postgres + S3 chiffrées par restic avec restauration répétée en CI (D-52), supervision Uptime Kuma (D-55), interface utilisable sur mobile. Rattrape les sauvegardes et l'observabilité prévues en phase 0 | Répétition de restauration en CI (`pnpm ops:rehearse`) : machine vierge, mêmes fichiers, mêmes empreintes, écart provoqué signalé. Le tenant de Francis est créé : **début du J1** | [2026-12-08-phase-1.2-instance-personnelle.md](2026-12-08-phase-1.2-instance-personnelle.md) |
| 1.3 | **Antivirus et anti-abus du téléversement** : ClamAV (`clamd` sans réseau, signatures par un conteneur `freshclam` séparé), statut d'analyse par fichier, quarantaine, premier gestionnaire réel du worker et file des événements en échec (D-36), tâches planifiées (purge de la corbeille après N jours), plafond de volume téléversé par jour (droit d'usage) | Le fichier EICAR est mis en quarantaine, impossible à télécharger ; le corpus sain de `tools/compat` ne donne aucun faux positif ; un gestionnaire en échec atterrit dans la file des échecs | réduite, en service sur l'instance depuis le 2026-12-22, indicateur en cours de mesure ([plan](2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md)) |
| 1.4 | **Banc de compatibilité** `tools/compat/` : corpus (DOCX, XLSX, PPTX, ODT, ODS, ODP), rendus PDF de référence produits par Microsoft Office, aller-retour ouvrir → enregistrer → comparer pour Collabora et Euro-Office, diff visuel par page et contrôles structurels, rapport chiffré ; volet licences et exploitation (agents `juridique`, `devops`). **Tranche D-08** | `pnpm compat` produit un rapport comparatif ; D-08 passe en « Acceptée » (ou est remplacée) chiffres à l'appui | reportée (D-56) |
| 1.5 | **Versions** : retéléverser un fichier du même nom crée une version, historique, téléchargement et restauration d'une version, versions comptées dans le quota, rétention par droit d'usage. Filet de sécurité avant que l'éditeur n'écrive dans les fichiers | Test : trois téléversements successifs, restauration de la v1, contenu identique à l'original ; quota égal à la somme des versions | reportée (D-56) |
| 1.6 | **Édition Office via WOPI** : moteur retenu en 1.4 dans la pile de dev (`dev.yml`, route Caddy), hôte WOPI dans `drive` (`CheckFileInfo`, `GetFile`, `PutFile` → nouvelle version, verrous), jeton WOPI dérivé, vérification des clés de preuve, création d'un document vierge, lecture seule selon les droits, CSP de l'iframe | E2E : Alice crée un DOCX, le modifie, l'enregistre, le retélécharge et le banc confirme qu'il s'ouvre sans perte ; validateur WOPI officiel vert : **J2** | reportée (D-56) |
| 1.7 | **Aperçus, visionneuse et recherche par nom** : miniatures (images, PDF, Office par conversion du moteur) dans un worker *sandbox* sans réseau, visionneuse (images, PDF, texte, audio, vidéo, Office en lecture seule), recherche par nom dans le drive (pas le module `search`) | E2E : la miniature d'un PPTX apparaît ; un SVG piégé ne s'exécute jamais ; « facture » retrouve les fichiers dont le nom contient « Facture » ou « facture » | réduite, en service sur l'instance depuis le 2026-12-23, indicateur en cours de mesure ([plan](2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md)) |
| 1.8 | **Partage interne et co-édition** : partage d'un fichier ou d'un dossier avec un membre ou un groupe du tenant (lecteur, éditeur) via `authz`, vue « Partagés avec moi » (pagination de `listObjects`, mineur reporté de la 0.3), retrait d'accès, co-édition simultanée dans le moteur | E2E : Alice partage un XLSX avec Carol (même tenant) en édition, les deux éditent en même temps, aucune modification perdue ; après retrait, Carol obtient 404 : **J3, critère de sortie** | reportée (D-56) |
| 1.9 | **Liens publics** : lien de lecture ou de téléchargement, expiration obligatoire, mot de passe facultatif, révocation, limite de téléchargements, réservé aux fichiers analysés sains, ouvert par le droit d'usage `publicLinks` (faux en gratuit tant que le signalement DSA n'existe pas, D-22) | E2E : un lien s'ouvre sans compte dans un navigateur vierge, puis 404 après révocation ou expiration ; un tenant sans `publicLinks` reçoit 403 | reportée (D-56) |
| 1.10 | *(conditionnel)* **Temps réel et pages** : `apps/realtime` (Hocuspocus), jeton dérivé de courte durée, module `pages` (couche 5, → `drive`), persistance Yjs (journal + instantanés compactés), page rangée dans l'arborescence du drive, infra ajoutée à la pile de dev | E2E : deux navigateurs éditent la même page, les curseurs se voient, le contenu survit au redémarrage de `realtime` ; un utilisateur sans droit est déconnecté | reportée (D-56) |
| 1.11 | *(conditionnel)* **Import et export des pages** : export Markdown, PDF, DOCX et ODT (conversion par le moteur Office, en sandbox), import Markdown, copier-coller depuis Word et Google Docs | Test : une page avec titres, listes, tableau et lien exportée en DOCX s'ouvre dans le banc sans perte de structure | reportée (D-56) |

Chaque sous-plan est écrit juste avant son exécution, en s'appuyant sur ce que le précédent a réellement produit. Tout sous-plan qui touche aux fichiers non fiables, aux droits ou au partage commence par un modèle de menace dans `docs/securite/drive.md` (agent `securite`) ; tout écran passe par l'agent `designer`.

## Critères de compatibilité et de sécurité par sous-phase (D-27)

| # | Compatibilité | Sécurité |
|---|---|---|
| 1.1 | Aller-retour octet pour octet ; noms Unicode normalisés en NFC (macOS envoie du NFD) ; noms invalides sous Windows refusés (`\ / : * ? " < > \|`, `CON`, point ou espace final) ; téléversement de dossier sur Firefox, Chrome, Safari | Isolation testée sur chaque route (autre tenant → 404) ; clé S3 jamais dérivée du nom ; quota et taille vérifiés côté serveur ; téléchargement en `Content-Disposition: attachment`, `nosniff`, `CSP: sandbox` |
| 1.2 | Interface utilisable sur Firefox, Chrome, Safari (macOS, iOS) et Chrome Android ; aucun défilement horizontal à 320 px (WCAG 1.4.10) | TLS 1.3, limitation de débit (A1), accès restreint, sauvegardes chiffrées et restauration testée, images vérifiées avant déploiement, secrets hors Git en `600` (SOPS dès qu'une configuration entre dans un dépôt, D-49) |
| 1.3 | Aucun faux positif sur le corpus du banc (dont documents avec macros et archives ZIP) | `clamd` sans réseau ; fichier infecté ou « non analysable » (bombe ZIP, archive chiffrée) ni téléchargeable, ni partageable, ni prévisualisé |
| 1.4 | Seuils chiffrés par format et par catégorie (styles, sommaires, suivi des modifications, formules, tableaux croisés, graphiques, masques) ; ODF à égalité | Corpus sans donnée personnelle (documents publics ou anonymisés) ; moteurs lancés sans réseau ; licences vérifiées par l'agent `juridique` |
| 1.5 | Retéléverser un fichier modifié sur le poste crée une version, comme OneDrive | Même droit sur les versions que sur le fichier ; restauration réservée aux éditeurs ; aucune version d'un autre tenant accessible |
| 1.6 | Fichier enregistré toujours dans son format d'origine (D-28) et ouvrable dans Microsoft Office (vérifié par le banc) ; validateur WOPI vert | Jeton WOPI court, lié au fichier, à l'utilisateur et au droit, jamais le jeton Keycloak ; clés de preuve vérifiées ; le moteur n'accède ni à S3 ni à Postgres ; CSP de l'iframe testée en E2E |
| 1.7 | Miniatures JPEG, PNG, WebP, HEIC (iPhone), PDF, formats Office et ODF | Conversions en sandbox sans réseau, limites de CPU, de mémoire et de durée ; seuls les fichiers sains sont prévisualisés ; SVG jamais rendu en ligne |
| 1.8 | Co-édition simultanée de DOCX, XLSX et PPTX sans perte | Un seul modèle de droits (`authz`) ; partage impossible hors du tenant (même 404 qu'un objet inexistant) ; retrait effectif à l'expiration du jeton WOPI (durée courte, testée) |
| 1.9 | Lien ouvrable dans tout navigateur, sans compte ni installation, y compris sur mobile | Jeton de lien d'au moins 128 bits ; expiration obligatoire ; mot de passe haché (argon2id) ; limitation de débit ; `noindex` ; aucune information sur le propriétaire ni le tenant |
| 1.10 | Copier-coller depuis Word et Google Docs : titres, listes, tableaux et liens conservés | Jeton dérivé de courte durée ; droit vérifié à la connexion et à chaque retrait ; taille maximale d'un document et d'une mise à jour ; persistance sous RLS |
| 1.11 | Export DOCX et ODT ouvrable dans Microsoft Office et LibreOffice ; Markdown CommonMark | Conversions en sandbox sans réseau ; import limité en taille |

**Conditions bloquantes reportées par la 1.3** : avant tout utilisateur tiers, domaine de contenu enregistrable distinct ou visionneuse en origine opaque construite et prouvée (D-94, C1 : **satisfaite le 2026-12-23** par la visionneuse opaque), et PDF piégé qui ne gèle plus l'appli (D-95, C4) ; avant le partage (1.8), règles d'accès décidées d'après le déposant du contenu et prouvées par un test de dépôt dans le dossier partagé d'un autre (D-90, C2).

**Question ouverte pour le cadrage de la 1.8** (partage interne) : « un contenu à signature ZIP (docx, xlsx, pptx, docm, odt, archives) n'est jamais partageable sur la seule foi de `clean` ». ClamAV ignore sans alerte un membre de ZIP plus gros que `MaxFileSize` et n'analyse pas un ZIP zip64 « en flux » (`docs/notes/clamav-pdfjs-1.3.md` fait 4, risque résiduel R12 de `docs/securite/antivirus-visionneuse.md`). À trancher avec `securite` avant d'ouvrir le partage : refuser le partage de ces contenus, ajouter une seconde vérification (par exemple relire le ZIP et vérifier qu'aucun membre ne dépasse la limite), ou attendre un correctif de ClamAV. **Tranché par D-122** : seconde lecture par NewGate.

## Hors phase 1 (à verser dans `docs/produit/backlog.md`)

- **WebDAV : après la phase 2.** Il faut des mots de passe d'application (ceux de Stalwart, pilotés par `mail`, D-62), construits en 2.1 pour CalDAV et CardDAV puis en 2.2 pour IMAP et SMTP, et une grosse matrice de clients (Explorateur Windows, Finder, gvfs, rclone, mobiles). Le téléversement de dossier (1.1) couvre la migration initiale. À rouvrir si l'usage quotidien bute sur l'absence de synchronisation.
- Invités externes (autre tenant) en édition : voir la question 2.
- Import OneDrive, SharePoint et Google Drive par API (module `importer`, phase 4).
- Recherche plein texte et recherche unifiée (module `search`, phase 4) ; journal d'audit (module `audit`, avant le premier utilisateur externe).
- Notifications de partage (le lien se copie à la main), favoris, étiquettes, fil d'activité, commentaires hors du moteur Office.
- Client de synchronisation pour ordinateur, applis mobiles natives, coffre-fort chiffré de bout en bout.

## Risques

- **Licence du moteur** : l'édition CODE de Collabora n'est pas faite pour un SaaS commercial, et Euro-Office est en litige avec OnlyOffice. Le banc (1.4) doit couvrir ce volet, pas seulement la fidélité.
- **Références Microsoft Office** : le banc exige des rendus PDF produits par Microsoft Office, donc un accès à une licence Office pour les générer une fois.
- ~~**Quota entre modules**~~ : levé par D-45. Le compteur vit dans `drive.usage`, à côté des écritures, avec une réservation atomique ; `tenancy` ne fournit que le plafond.
- **Moteur Office dans la pile de dev** : il doit joindre `core` à travers Caddy (CA interne, réseau hôte) et s'afficher en iframe sous la CSP stricte (D-37). Prévoir une sonde dans `dev:infra:check`.
- **Éparpillement** : 1.7 et 1.9 sont les plus tentants à enrichir. Tout ajout passe par le backlog.

## User stories de la sous-phase 1.1

Hors périmètre de 1.1 : versions, antivirus, aperçus, partage, recherche, purge automatique de la corbeille (1.3), WebDAV.

**US-1.1.1 Créer et parcourir des dossiers** (1 à 2 jours)
En tant qu'utilisateur, je veux créer des dossiers et naviguer dans mon arborescence, afin de ranger mes fichiers comme sur mon ordinateur.
- Étant donné mon drive vide, quand je crée « Factures 2026 », alors il apparaît à la racine et le fil d'Ariane me permet d'y entrer et d'en revenir, au clavier seul.
- Étant donné un dossier « Factures 2026 » existant au même endroit, quand j'en crée un second du même nom (casse et normalisation Unicode comprises), alors la création est refusée avec un message traduit.
- Étant donné un identifiant de dossier d'un autre tenant, quand je l'ouvre, alors j'obtiens 404, comme pour un dossier inexistant.

**US-1.1.2 Téléverser des fichiers** (2 à 3 jours)
En tant qu'utilisateur, je veux téléverser un ou plusieurs fichiers par sélection ou glisser-déposer, afin de les retrouver dans NewGate.
- Étant donné un dossier ouvert, quand je dépose trois fichiers, alors je vois la progression de chacun et ils apparaissent avec leur taille et leur date.
- Étant donné un fichier plus gros que le droit d'usage de taille maximale, quand je le téléverse, alors il est refusé par le serveur avant d'être stocké, avec un message traduit.
- Étant donné un fichier nommé `CON.txt` ou `rapport?.docx`, quand je le téléverse, alors le nom est refusé et le message indique la règle (compatibilité Windows).

**US-1.1.3 Téléverser un dossier entier** (1 à 2 jours)
En tant qu'utilisateur qui quitte OneDrive, je veux téléverser mon dossier synchronisé local d'un coup, afin de migrer sans recréer mon arborescence.
- Étant donné un dossier local de 3 niveaux et 200 fichiers, quand je le téléverse depuis Firefox, Chrome ou Safari, alors l'arborescence et les noms (accents compris, en NFC) sont identiques.
- Étant donné une coupure réseau en cours de téléversement, quand je relance, alors les fichiers déjà reçus ne sont pas dupliqués.

**US-1.1.4 Télécharger un fichier** (1 jour)
En tant qu'utilisateur, je veux télécharger un fichier, afin de l'ouvrir sur mon poste.
- Étant donné un DOCX téléversé, quand je le télécharge, alors son SHA-256 est identique à l'original et son nom d'origine (Unicode) est conservé.
- Étant donné un fichier HTML ou SVG téléversé, quand je le télécharge, alors la réponse porte `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` et `Content-Security-Policy: sandbox`, et rien ne s'exécute dans l'origine de NewGate.

**US-1.1.5 Renommer et déplacer** (1 à 2 jours)
En tant qu'utilisateur, je veux renommer et déplacer fichiers et dossiers, afin de garder un rangement à jour.
- Étant donné un fichier, quand je le renomme avec un nom déjà pris dans le dossier, alors c'est refusé sans rien écraser.
- Étant donné un dossier A, quand je tente de le déplacer dans son propre sous-dossier, alors c'est refusé (cycle `parent`, D-33).
- Étant donné un déplacement réussi, quand je recharge la page, alors le fichier est au nouvel endroit et n'existe plus à l'ancien.

**US-1.1.6 Supprimer et restaurer (corbeille)** (2 jours)
En tant qu'utilisateur, je veux qu'une suppression passe par une corbeille, afin de ne jamais perdre un fichier par erreur.
- Étant donné un dossier non vide, quand je le supprime, alors il disparaît de l'arborescence avec son contenu et apparaît dans la corbeille.
- Étant donné un élément dans la corbeille, quand je le restaure, alors il revient à son emplacement d'origine ; si cet emplacement n'existe plus, à la racine.
- Étant donné la corbeille, quand je la vide après confirmation, alors les objets S3 sont effacés et l'espace est rendu au quota.

**US-1.1.7 Voir et respecter mon quota** (1 à 2 jours)
En tant qu'utilisateur, je veux voir l'espace utilisé et être prévenu avant d'atteindre la limite, afin de ne pas être bloqué par surprise.
- Étant donné un tenant dont le droit `storageGb` vaut 5, quand j'ouvre l'appli, alors je vois l'espace utilisé sur 5 Go (corbeille comprise).
- Étant donné un quota presque plein, quand un téléversement le dépasserait, alors il est refusé par le serveur avant écriture dans S3, avec un message traduit ; le code ne teste que le droit d'usage, jamais le nom de l'offre (D-21).
- Étant donné deux téléversements simultanés qui dépasseraient ensemble le quota, quand ils se terminent, alors le quota n'est jamais dépassé.

Indicateur de 1.1 (mesuré dès J1) : nombre de jours par semaine où au moins un fichier est ajouté, déplacé ou ouvert ; nombre de fichiers déjà migrés depuis OneDrive.

## Arbitrages de Francis (2026-12-07)

1. **Usage quotidien sur une VM UE privée** (sous-phase 1.2) : accès restreint, sauvegardes chiffrées et restauration testée **avant** d'y mettre le moindre fichier réel.
2. **Co-édition dans un tenant `organization`** : les co-éditeurs sont membres du tenant. Pas d'invités externes en phase 1 ; les liens publics (1.9) servent à envoyer à l'extérieur.
3. **Pages reportées après la phase 2** : 1.10 et 1.11 sortent du critère de sortie de la phase 1.
