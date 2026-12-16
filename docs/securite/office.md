# Sécurité de l'éditeur Office (Collabora, WOPI)

> Phase 2.3 (Collabora, hôte WOPI dans `modules/drive`, page d'édition d'`apps/web`). Décisions D-27, D-46, D-47, D-51, D-84 à D-87. Conception : `docs/notes/cadrage-2.3-office.md`. Modèle rédigé avant le code de l'hôte WOPI. Les tâches sont celles de `docs/plans/2026-12-13-phase-2.3-office.md`. Mise à jour : 2026-12-13 (tâche 7 : hôte WOPI, niveau de journal de Collabora).

Les parades des tâches 4 à 7 sont en place et vérifiées. Celles des tâches 8 à 12 sont **prévues**, pas encore écrites.

## Ce qu'on protège

- **Le contenu des fichiers.** L'éditeur ne doit atteindre que le fichier ouvert, au nom de la personne qui l'a ouvert.
- **L'intégrité des fichiers.** Aucun contenu n'est remplacé sans que l'ancien reste une version (D-87).
- **L'origine de l'appli.** Les jetons Keycloak vivent dans sa mémoire (D-38). L'éditeur est sur un autre hôte et ne les reçoit jamais.
- **Le réseau interne.** Collabora analyse des fichiers non fiables avec un très gros code en C++ : on le suppose compromis un jour.
- **La disponibilité.** Un document ne doit pas faire tomber le reste de l'instance.

## Acteurs

- **Alice**, qui ouvre ses propres fichiers.
- **Bob** (autre tenant) et **Carol** (même tenant), authentifiés, curieux ou malveillants.
- **L'auteur d'un document piégé**, reçu par mail ou téléchargé, puis ouvert par Alice.
- **Un voleur de jeton d'édition** : journal, historique, capture réseau.
- **Un anonyme qui joint l'hôte de l'éditeur**, sans compte ni jeton.
- **Collabora compromis** par un document.

## Frontières

1. Navigateur → Caddy → Collabora : la page `cool.html` et ses fichiers sous `/browser/<empreinte>/`, l'ouverture de la WebSocket `/cool/ws` et la copie du document ouvert.
2. Collabora → `core` : routes `/wopi`, jamais publiées. Deux preuves à chaque demande : le jeton d'édition et la signature de Collabora. La signature prouve que **Collabora a émis la demande, pas qu'une session d'édition l'a voulue**.
3. Document → Collabora : frontière la plus exposée, tenue par le cloisonnement du processus.

## Document piégé

| Menace | Parade | Preuve |
|---|---|---|
| Faille de l'analyseur : le document exécute du code dans Collabora | Un processus par document, isolé par Landlock et seccomp. Conteneur sans capacité, `no-new-privileges`, racine en lecture seule, utilisateur 1001, 512 processus au plus, pas de shell. `security.capabilities` et `security.seccomp` restent à `true` : sans cloisonnement, Collabora refuse de démarrer. | Tâche 4 : `office.test.ts` (réglages de `dev.yml`). Tâche 10 : même contrôle sur la stack, et `deploy.sh` exige Landlock. Tâche 12 : Landlock actif sur le serveur |
| Macro exécutée à l'ouverture | `security.enable_macros_execution=false` : c'est la vraie parade. Refuser `docm`, `xlsm` et `pptm` ne fait que réduire les cas. | Tâche 4 : `office.test.ts`. Tâche 6 : `.docm` → `NotEditableError` |
| Autre format renommé (`.doc`, `.rtf` ou `.docm` nommé `.docx`) : il atteint un analyseur qu'on croyait écarté. **L'extension n'est pas une parade** | Signature ZIP vérifiée à l'ouverture et à l'enregistrement. Risque résiduel : un ZIP valable peut contenir autre chose que le format annoncé, macros comprises ; elles restent inertes et l'analyseur est isolé. | Tâche 6 : contenu sans signature ZIP → refus, à l'ouverture et à l'enregistrement |
| Script injecté dans la page de l'éditeur | Hôte distinct de l'appli. Iframe en `sandbox`, sans navigation de la page parente. CSP de Collabora conservée (`default-src 'none'`). L'appli ne lit un message que s'il vient de l'origine de l'éditeur **et** de cette iframe. | Tâche 4 : `pnpm dev:infra:check` (CSP). Tâche 9 : `editor-session.test.ts` et `editor-page.test.tsx` (message d'une autre origine ou d'une autre fenêtre ignoré, destinataire exact, attributs de l'iframe) |
| Éditeur encadré par un autre site (détournement de clic) | Caddy ajoute une seconde CSP, `frame-ancestors <origine de l'appli>`. Le navigateur exige les deux : Collabora admet aussi son propre nom et l'hôte WOPI, et l'ajout tient même si sa CSP disparaît. | Tâche 4 : `office.test.ts` (éditeur avec et sans CSP), `pnpm dev:infra:check` (avec et sans document), et essai dans Chromium depuis une autre origine (bloqué) |
| Éditeur compromis qui lit le presse-papiers | L'iframe reçoit `clipboard-write` et `fullscreen`, pour la seule origine de l'éditeur. `clipboard-read` n'est pas accordé : copier et coller au clavier marchent sans lui. | Tâche 9 : `editor-page.test.tsx` (droits de l'iframe) ; copier puis coller dans `office.e2e.ts` |

## Jeton d'édition volé ou journalisé

| Menace | Parade | Preuve |
|---|---|---|
| Jeton lu dans la base | Seule l'empreinte SHA-256 est stockée (D-86). | Tâche 6 : jeton absent de toutes les colonnes |
| Jeton lu dans un journal. **Il figure en clair dans l'adresse** de la WebSocket (`/cool/ws?…&access_token=…`) et de chaque demande WOPI : mesuré, et imposé par Collabora | Caddy : aucun journal d'accès, et un `handle_errors` livré avec la liste blanche, sans lequel une erreur 502 écrirait l'adresse. Collabora : `logging.level=fatal`. Mesuré : dès `error`, un refus de `core` écrit l'adresse avec son jeton (5 cas essayés sur 6) ; dès `warning`, tous le font, et un document abandonné écrit en plus le nom du fichier. Un navigateur peut demander un journal plus bavard ; `logging.most_verbose_level_settable_from_client=fatal` l'en empêche (mesuré : sans cette borne, la fuite revient). `logging.level_startup=warning` : aucun document n'est encore ouvert ; `trace` par défaut. Contrepartie : les erreurs de Collabora en marche ne sont plus journalisées ; `core` écrit donc le motif de chaque refus, sans jeton ni nom. `core` masque la requête des adresses `/wopi`. Traefik : journal d'accès coupé sur le routeur de l'éditeur, comme pour `/api`. | Tâche 4 : session d'édition, redémarrage et panne de Collabora, jeton et nom de fichier absents des deux journaux ; `office.test.ts` : amont arrêté, jeton absent du journal de Caddy. Tâche 7 : `wopi.int.test.ts` (journaux de `core` au niveau `trace`) ; `pnpm test:office` (journal du vrai Collabora après un refus 404, 409 et 500, à l'ouverture et à l'enregistrement, avec un client qui demande un journal plus bavard). **Tâche 10 : étiquette de Traefik, à ajouter au plan** |
| Jeton lu dans l'historique ou un `Referer` | Remis par un formulaire `POST` vers l'iframe, donc absent des adresses de navigation. Collabora répond `Referrer-Policy: no-referrer`. Le formulaire est retiré de la page aussitôt envoyé ; le jeton n'est ni dans le stockage du navigateur ni dans le cache des requêtes. | Tâche 9 : `editor-page.test.tsx` ; `office.e2e.ts` (adresses demandées par le navigateur et stockage, sans le jeton) |
| Jeton volé, rejoué par simple HTTP | `/wopi` n'est pas publié, et `core` refuse une demande sans signature valable de Collabora, ou vieille de plus de 20 minutes. Collabora ne doit pas signer pour le voleur : voir « Collabora comme relais signé ». Limite du protocole : la signature ne couvre ni la méthode, ni l'opération, ni le corps ; une demande captée reste rejouable 20 minutes sur la même adresse, par qui atteint déjà le réseau interne. | Tâche 4 : `/wopi/files/x` → 404 sur l'hôte de l'éditeur. Tâche 5 : signature. Tâche 7 : preuve absente ou fausse → refus avant toute lecture en base |
| Jeton volé, rejoué à travers l'éditeur public | Portée limitée à un fichier, un utilisateur et un droit ; 8 h au plus. Compte actif, fichier vivant et droit revérifiés à **chaque** demande. Sur l'instance, l'éditeur n'est joignable que par le réseau privé. Risque résiduel accepté par D-86. | Tâche 6 : compte désactivé, droit retiré, jeton expiré → refus. Tâche 12 |
| **Historique effacé** : avec un jeton, 31 cycles verrou, enregistrement, déverrouillage chassent toutes les versions saines (30 gardées) | Au plus une version archivée par verrou **et** par jeton d'édition. Un jeton qui a déjà archivé ne peut pas remplacer, sous un nouveau verrou, le contenu écrit par un autre : refus (409), pour ne jamais effacer sans trace le travail d'une autre session. Restaurer une version supprime les jetons d'édition du fichier. | Tâche 6 : 31 cycles avec un même jeton, puis avec deux jetons qui alternent, le contenu d'origine reste restaurable ; travail d'un autre onglet intact ; jeton refusé après une restauration |
| Clé de preuve volée : signatures forgées | Elle ne donne rien sans jeton ni accès au réseau interne. Dev : créée une fois, dossier en 0700 hors de Git ; le fichier est en 0644, car l'utilisateur du conteneur n'est pas celui du poste. Instance : secret lisible par l'utilisateur 1001 seulement. | Tâche 4 : `office.test.ts`. Tâche 10 : `secrets.sh` |
| Clé de preuve absente : Collabora démarre sans signer et n'en dit rien | Le conteneur ne démarre pas si le fichier manque (`create_host_path: false`) ; une découverte sans `proof-key` est une erreur. | Tâche 4 : `pnpm dev:infra:check`. Tâche 5 : `discovery.test.ts` |

## Autre tenant, autre membre

| Menace | Parade | Preuve |
|---|---|---|
| Bob ou Carol demande l'édition du fichier d'Alice | Même 404 que pour un identifiant inexistant. | Tâche 7 : chaque route, pour Bob et Carol |
| Jeton d'un fichier présenté sur l'adresse d'un autre, du même tenant ou non | Le jeton est lié au fichier et au tenant ; `resolve` compare. | Tâche 6. Tâche 7 : jeton d'Alice sur un fichier de Bob, pour chaque route → 404 |
| Document servi depuis un hôte WOPI étranger : Collabora lirait et écrirait ailleurs | `alias_groups` en mode `groups`, avec `core` pour seul hôte. Par défaut (`first`), le premier hôte venu après chaque démarrage devient l'hôte de confiance. | Tâche 4 : `office.test.ts`, et hôte retenu lu dans le journal de démarrage |
| Deux documents ouverts ensemble : l'un lit l'autre | Un processus et une zone Landlock par document. | Assuré par Collabora, non testé par NewGate (O3) |

## Chemins dangereux de Collabora

Collabora ouvre par défaut la conversion de documents, les mesures, l'administration et la découverte.

| Menace | Parade | Preuve |
|---|---|---|
| Conversion anonyme (`/cool/convert-to`), mesures, administration | Liste blanche dans Caddy (`infra/services/office/allowlist.caddy`), la même en dev et sur l'instance ; le reste répond 404. Console d'administration coupée aussi dans Collabora. | Tâche 4 : `officeProbes`, contre un faux éditeur qui accepte tout (`office.test.ts`) et contre le vrai (`pnpm dev:infra:check --office`). Tâche 10 : image `web` |
| **Collabora comme relais signé.** Sous `/browser/<empreinte>/`, `fetch-settings-file`, `upload-settings` et d'autres noms lui font émettre vers `core` une demande **signée**, au chemin et au jeton choisis par l'appelant, puis rendent la réponse. Mesuré : `/wopi` était atteignable du navigateur | Caddy : extension connue exigée (`css`, `gif`, `js`, `json`, `png`, `svg`), `cool.html` pour seule page. `core` : `/wopi` n'accepte que les routes, méthodes et opérations prévues, et **rien d'autre ne se fie à la signature**. | Tâche 4 : les six noms, en GET et en POST → 404. Tâche 7 : toute autre route, méthode ou opération sous `/wopi` → refus, signature valable comprise |
| Contournement par `%61dmin`, `%252e`, `//`, `..;` ou la casse | La liste juge l'adresse **brute** et refuse `%`, `//` et tout segment commençant par un point. | Tâche 4 : mêmes sondes |
| Adresse que Collabora réinterprète après Caddy : `cool/0x<hexa>/` décodé où qu'il soit, `/remote/static/` relayé. Mesuré : le premier rouvrait le relais signé | Tout `/0x` et tout `/remote/` refusés, requête comprise, casse ignorée. À relire dans la source de Collabora à chaque changement d'image. | Tâche 4 : mêmes sondes |
| Nouveau chemin ajouté pour une fonction secondaire | Un chemin précis avec son test, jamais `/cool/*`. Trois familles ouvertes : la copie ci-dessous, le presse-papiers et l'image insérée (lignes suivantes), plus `cool-help.html`, page d'aide sans script servie en `sandbox`. `GET /cool/<document>/download/<identifiant>` : la copie ou l'export PDF du document ouvert, seul moyen de garder un texte que `core` refuse. L'identifiant (64 caractères tirés au hasard par Collabora) ne sert qu'une fois et ne désigne que cette copie ; ni corps, ni autre méthode, ni affichage dans le navigateur (`attachment=0`), ni cache (`no-store`), ni type deviné (`nosniff`). | Tâche 9 : sondes d'`office.test.ts` et de `pnpm dev:infra:check --office` ; `office.e2e.ts` (texte relu dans la copie) |
| Presse-papiers de l'éditeur (`/cool/clipboard`) : lire ce qu'un autre a copié | La clé de 16 caractères hexadécimaux (64 bits au hasard, propre à une vue) fait foi : clé fausse → 400 ; clé valable → contenu copié, même demandé pour une autre vue. Elle figure dans l'adresse des demandes de l'éditeur (ne pas écrire ces adresses dans un journal) **et dans le HTML copié** (`data-coolorigin="…/cool/clipboard?WOPISrc=…&Tag=<clé>"`) : coller ailleurs, dans un mail par exemple, la transmet. Un destinataire qui atteint l'éditeur peut alors lire ce qui sera copié ensuite dans la même session : risque ouvert, O7. Forme de l'adresse imposée, formats limités aux deux que l'éditeur demande, réponse en `no-store`, `nosniff` et `sandbox`. | Tâche 9 : mêmes sondes ; mesures directes sur Collabora (clé, serveur et vue falsifiés) |
| Image insérée (`insertfile`) : faire émettre une demande à Collabora (SSRF) ou écrire sans droit | Mesuré : une adresse à la place du fichier est refusée (400) et n'émet rien ; jeton faux → 403 ; sans jeton ou document non ouvert → 400. | Tâche 9 : mêmes sondes ; mesures directes avec un serveur témoin |
| Gros corps envoyé à `insertfile` ou au presse-papiers : Collabora le garde en mémoire **avant** de vérifier la clé ou le jeton | 20 Mio au plus par demande, dans Caddy ; plafond de mémoire du conteneur. Reste ouvert : beaucoup de demandes en parallèle, sans compte. À borner à l'entrée de l'instance (nombre de demandes simultanées par adresse). | Tâche 9 : sonde à 20 Mio + 1 octet → 413. Tâche 10 : limite à l'entrée, à écrire |

## Ressources externes

| Menace | Parade | Preuve |
|---|---|---|
| Image ou donnée liée : l'ouverture prévient l'expéditeur, ou sonde le réseau interne (SSRF) | `net.lok_allow` sans entrée : seul l'hôte WOPI est admis. Sur l'instance, Collabora est sur un réseau `internal`, sans Internet. `EnableInsertRemoteImage: false`. | Tâche 4 : DOCX avec trois images liées, aucune demande émise, même après « Autoriser ». Tâche 7. Tâche 11 : Internet, Postgres, S3, Keycloak et Stalwart injoignables |
| L'hôte WOPI lui-même reste admis comme source de données, **sur tous ses ports** | `core` n'expose rien sans jeton, hormis sa santé et sa description OpenAPI. Ces demandes ne portent pas de jeton d'édition. | Tâche 7 : sans jeton valable, `/wopi` refuse (O2) |
| Appels de Collabora vers ses éditeurs : mises à jour, Zotero, avis, images | `fetch_update_check=0`, Zotero, signature et fenêtres d'accueil coupés. L'IA et la traduction sont coupées par défaut. Caddy retire de la CSP les sites extérieurs que Collabora y laisse. | Tâche 4 : `pnpm dev:infra:check` (aucun site extérieur dans la CSP), et session dans Chromium sans demande hors de la pile |

## Épuisement de la mémoire et du disque

| Menace | Parade | Preuve |
|---|---|---|
| Document énorme ou bombe de décompression | 100 Mio au plus à l'ouverture. Conteneur à 1 536 Mio, sans échange sur disque, tmpfs compris : le reste de l'instance n'est pas touché. | Tâche 4 : `office.test.ts`. Tâches 6 et 7 : taille. Tâche 10 |
| Un document fait tomber l'éditeur de tous | Risque résiduel (O1). Le dernier enregistrement est conservé, le verrou expire en 30 minutes. | Tâche 9 : Collabora arrêté puis relancé |
| Beaucoup de documents ouverts | 10 documents et 20 connexions à la fois (`home_mode.enable`). Contrepartie : ces places peuvent être occupées par un tiers (ligne suivante). | Réglage vérifié (tâche 4) ; limite annoncée par Collabora, non mesurée |
| **Anonyme qui envoie un gros corps** : Collabora le garde en entier avant de choisir sa route ; le conteneur est tué et les éditions en cours perdues | Un corps n'est admis que sur `cool.html`, sous 64 Kio. `/cool/ws` n'admet que l'ouverture d'une WebSocket, sans corps. | Tâche 4 : `POST`, `PUT`, `GET` simple ou avec corps sur `/cool/ws` → 404 ; plus de 64 Kio sur `cool.html` → 413 |
| **Anonyme qui occupe les 20 connexions ou les 10 documents** | Éditeur joignable par le réseau privé seulement. Limite de débit et de connexions par adresse, posée par Traefik. | Tâche 10 : étiquettes de Traefik. Tâche 12 : injoignable d'Internet |
| **Faux jetons en masse.** Toutes les demandes `/wopi` viennent de l'adresse de Collabora : une limite par IP serait commune à tous, et des WebSockets ouvertes avec des jetons inventés bloqueraient les enregistrements des autres (429) | Pas de limite par IP sur `/wopi`. Une limite par session d'édition (600 demandes par minute), comptée après la reconnaissance du jeton : un jeton inconnu ne crée aucun compteur et ne prend la part de personne. Reste le coût de chaque faux jeton, une vérification de signature et une lecture par index, borné en amont par la limite de Traefik (tâche 10). | Tâche 7 : `wopi.int.test.ts` (1 201 jetons inconnus mais signés, puis enregistrement d'Alice ; session trop bavarde seule refusée). Tâche 10 : étiquettes de Traefik |
| Calcul sans fin dans un document | Conteneur plafonné en processeurs (4 en dev). | Tâche 4 : `office.test.ts`. Tâche 10 |
| Enregistrements en boucle, quota dépassé | Transferts comptés dans le sémaphore de D-51, quota vérifié et réservé avant l'écriture, 30 versions par fichier. | Tâches 6 et 7 |
| Enregistrement vide, tronqué ou tardif | Nouveau contenu entier dans S3 avant le remplacement ; taille vérifiée ; verrou revérifié dans la transaction finale. | Tâche 6 |
| Enregistrement lent, terminé après un plus récent sous le même verrou | Numéro croissant pris par chaque enregistrement et gardé sur le fichier ; un enregistrement dépassé est refusé. | Tâche 6 |
| Jeton volé qui garde le fichier verrouillé | Le propriétaire ne peut alors ni le mettre à la corbeille ni en restaurer une version, 8 h au plus. Risque résiduel : seule la révocation par l'administrateur le débloque avant. | Tâche 7 : `core admin office revoke` |

## Texte perdu sans avertissement

Quand `core` refuse un enregistrement (428, 409, 404, 413), Collabora annonce quand même à l'appli un succès, puis « document non modifié » : sa copie locale est à jour. Tué net, il n'annonce rien (mesuré sur l'image épinglée).

| Menace | Parade | Preuve |
|---|---|---|
| L'utilisateur croit son texte enregistré | L'appli ne croit que la date donnée par `core`, strictement plus récente que la précédente. Sans elle sous 10 secondes : bandeau durable hors de l'iframe, copie du document ouvert et nouvel essai. Texte modifié depuis 30 secondes : enregistrement demandé, ce qui révèle aussi un éditeur arrêté. | Tâche 9 : `editor-session.test.ts`, `office.e2e.ts` (428 et 404) |
| L'éditeur ouvre une nouvelle session (arrêt, relance, « Abandonner »), annoncée par `Frame_Ready`. Ce message ne dit pas que le document a été relu : le texte peut avoir disparu ou être encore là, et la date peut être plus récente | La date lue alors ne prouve rien. Avis affiché jusqu'à « J'ai compris » ; il ne masque jamais un refus. Simple reconnexion : texte gardé, enregistrement forcé. | Tâche 9 : mêmes fichiers |
| Collabora propose d'« abandonner » le texte refusé | Une session dépassée reçoit 428, pas 409 : la fenêtre ne s'affiche plus. Elle revient si un autre onglet rejoint le document après un changement ailleurs : le bandeau prévient, avec le libellé exact du bouton. | Tâche 7 : `wopi.int.test.ts`. Tâche 9 : `office.e2e.ts` |
| Onglet ouvert après un refus : il affiche le texte refusé comme s'il était enregistré | Les onglets d'un même navigateur se préviennent (`BroadcastChannel`, un mot sans jeton ni nom), et l'onglet rechargé s'en souvient, si le navigateur l'admet. Sans stockage, l'onglet rechargé n'est pas prévenu : seule la question à la fermeture protège. Un message reçu ne peut que lever une alerte. Risque résiduel : un autre navigateur ou un autre poste n'est pas prévenu. | Tâche 9 : mêmes fichiers |
| Départ avant l'enregistrement | « Retour » enregistre et attend ; sans confirmation, question avant de quitter. Fermeture de l'onglet : question du navigateur. Page cachée : enregistrement demandé, car Safari sur iOS ne pose pas de question. | Tâche 9 : `editor-page.test.tsx`, `office.e2e.ts` |
| Texte tapé que l'éditeur n'a pas mis dans le document, sans le dire : cellule de tableur en cours de saisie, nouveau commentaire ouvert. Un enregistrement l'oublie et réussit (mesuré) | Après chaque action de l'utilisateur, une fois par seconde au plus, l'appli cherche une saisie ouverte : la sélection copiée n'est pas un tableau, ou la liste des commentaires en contient un nouveau. Si oui, question à la fermeture. « Retour » valide la cellule, puis la rouvre pour savoir si une fenêtre de correction retient une formule fausse : dans ce cas, question. Les commentaires ouverts sont gardés par « Retour » (mesuré). L'appli lit donc la sélection du tableur, sans la garder. Risque résiduel, à la fermeture de l'onglet : dans un tableur, action faite moins de 250 ms avant (un sondage de l'éditeur) : perdue, l'enregistrement envoyé à la fermeture n'aboutit jamais. L'appli demande quatre fois par seconde à la page de l'éditeur si l'utilisateur vient d'agir, et retient l'onglet jusqu'à la réponse de la copie suivante. Mesuré : touche puis fermeture immédiate, perdue (Chromium 6 sur 6, Firefox 3 sur 3) ; après 150 ms, question (Chromium 4 sur 4, Firefox 2 sur 3) ; frappe de quelques touches, question (6 sur 6 dans chaque navigateur) ; réponse à un commentaire, commentaire modifié, ou commentaire d'un tableur (O8) ; formule fausse dont la fenêtre de correction est ouverte, si l'appli n'avait pas vu la cellule ouverte. | Tâche 9 : `editor-session.test.ts`, `office.e2e.ts` et `office-coverage.e2e.ts` (cellule, commentaire, formule fausse) |
| Réseau coupé pendant la frappe dans un document déjà enregistré : l'éditeur n'annonce rien, et rien n'est « modifié » | Trois secondes après une action sans signe du serveur de l'éditeur, question à la fermeture et avec « Retour ». Elle se lève seule au retour du réseau. Très grande sélection, de cellules ou de texte (300 Ko mesurés), à laquelle l'éditeur ne répond jamais : l'appli vérifie d'abord que son propre serveur répond, et n'envoie qu'une copie de sonde par action. Risque résiduel : les premières secondes de la coupure, et une panne de l'éditeur seul, quand l'appli répond encore : rien n'est demandé tant que l'éditeur ne la signale pas. | Tâche 9 : `editor-session.test.ts`, `office-coverage.e2e.ts` (DOCX, XLSX) |
| Jeton **expiré** pendant l'édition | À l'échéance, à 5 minutes près, l'appli demande un nouveau jeton, une seule fois, et le remet à l'éditeur ; jamais deux fois en moins d'une heure, car l'échéance se compare à l'heure du poste. `core` revérifie alors le compte, le fichier et le droit. La fin de la session de l'appli ne retire pas l'éditeur. | Tâche 9 : `editor-session.test.ts` |
| Jeton **retiré** avant son échéance (révocation, restauration d'une version, compte désactivé) | Aucun autre jeton n'est demandé : il annulerait la révocation, et la règle d'une version par jeton. Bandeau, copie du texte, et réouverture si l'utilisateur la demande. Risque résiduel : sur un poste dont l'horloge avance de X, un jeton retiré dans les X + 5 minutes qui précèdent son échéance passe pour expiré, et l'appli en demande un autre ; une fois par heure au plus, si `core` accorde encore l'accès. | Tâche 9 : `editor-session.test.ts`, `office.e2e.ts` (aucune demande partie) |

## Collabora compromis

On suppose qu'un document a pris le contrôle du conteneur.

| Ce que l'attaquant obtient | Limite | Preuve |
|---|---|---|
| Les documents ouverts à ce moment, **puis tous ceux qu'on ouvre jusqu'au redémarrage**, et leurs jetons, valables 8 h au-delà | Lecture et écriture de ces seuls fichiers. L'ancien contenu reste une version. Commande d'administration qui révoque tous les jetons et verrous d'édition. Procédure d'incident : arrêter Collabora, révoquer, remplacer la clé de preuve, redémarrer. | Tâche 6 (versions). Tâche 7 : commande, jeton refusé ensuite. Tâche 11 : procédure écrite et jouée |
| La clé de preuve | Inutile sans jeton, donc utile à l'attaquant tant que des jetons vivent : rotation **et** révocation vont ensemble. | Tâche 11 |
| Le réseau `office` | Seuls `core` et `web` y répondent. Ni Internet, ni Postgres, ni S3, ni Keycloak, ni Stalwart. `/api` exige toujours un jeton Keycloak, que Collabora n'a jamais. | Tâches 10 et 11 |
| La page servie au navigateur d'Alice | Autre origine que l'appli, dans une iframe en `sandbox`. Elle peut afficher un faux formulaire, ou mentir sur ses enregistrements : risque résiduel. Elle peut aussi réclamer un nouveau jeton, mais l'appli n'en demande un qu'à l'échéance de l'ancien. Par le bouton ajouté à sa barre, elle peut déplacer le focus du clavier vers l'appli quand elle veut, sur le premier bouton du bandeau ou sur « Retour » ; une touche tapée à ce moment peut donc l'actionner, et faire écarter l'avis « interrompu » avant qu'il soit lu. « Retour » enregistre et demande confirmation si le texte ne l'est pas ; les boutons du bandeau n'effacent rien sans question. | Tâche 9 : `sandbox` exact (`editor-page.test.tsx`) |
| Persistance | Racine en lecture seule, tmpfs : un redémarrage efface tout. | Tâche 4 |

**La pile de dev n'isole pas le réseau** : Collabora y est en réseau hôte (D-39), donc joint tous les services du poste. N'y ouvrir que des documents de confiance.

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| O1 | Un seul conteneur pour tous : un document lourd peut interrompre l'édition des autres | Moyen | Acceptable pour l'instance personnelle. Avant le SaaS : limite par document (`per_document.limit_*`), plusieurs conteneurs |
| O2 | L'hôte WOPI est une source de données admise pour les documents : un document peut faire émettre des demandes vers `core` | Faible | Ne rien exposer sans jeton sur `core` qui ait un effet ou une valeur, et n'accorder aucun droit sur la seule signature de Collabora (tâche 7) |
| O3 | Le cloisonnement entre documents dépend de Collabora et du noyau | Moyen | Suivre ses correctifs et mettre l'image à jour |
| O4 | Le sel qui anonymise les noms dans les journaux de Collabora est public (valeur par défaut) : un nom deviné peut être confirmé | Faible | Sel secret par instance, si ces journaux sortent un jour du serveur |
| O5 | `home_mode.enable` est prévu par Collabora pour un usage personnel et borne l'instance à 10 documents et 20 connexions | Moyen | Limite à lever avant le SaaS, avec l'image ou le contrat (D-84) |
| O6 | Après un refus, le même document ouvert dans un autre navigateur ou sur un autre poste montre le texte refusé sans alerte | Faible | Acceptable tant qu'un fichier n'a qu'un utilisateur. **Avant le partage de fichiers** : `core` note le refus sur le verrou et l'annonce à l'ouverture |
| O7 | La clé du presse-papiers part avec le HTML copié (`data-coolorigin`), avec l'adresse interne de `core` et l'identifiant du fichier (`WOPISrc`). Qui reçoit ce contenu, dans un mail par exemple, et atteint l'éditeur peut lire les copies suivantes de la session, et sans doute, par un `POST` avec la clé, remplacer ce que la personne collera ensuite (non mesuré) | Moyen pour l'instance personnelle ; **bloquant avant le SaaS** | Durée de vie de la clé, mesurée sur la pile de dev : elle lit la copie tant que le document est ouvert dans l'éditeur, et quelques secondes après la fermeture du dernier onglet ; moins de 40 s après, la réponse est vide. Une ancienne clé ne lit pas la copie d'une session ouverte ensuite sur un autre document, même avec le même numéro de vue. Non mesuré : le même fichier rouvert. Avant le SaaS : fermer le `GET` sans `MimeType` et le `POST`, ou exiger un cookie propre à l'hôte de l'éditeur ; retirer l'adresse interne du HTML copié |
| O8 | Fermer l'onglet sans question perd une réponse à un commentaire, un commentaire en cours de modification, ou un commentaire neuf de tableur : l'éditeur ne les signale pas (`Get_Comments` rend une liste vide dans un tableur) | Faible | « Retour » les garde. À remesurer à chaque changement d'image |

Risques acceptés par Francis le 2026-12-16 pour l'instance personnelle : O6 (à corriger avant le partage de fichiers), O7 (à corriger avant le SaaS), O8 et la frappe des 250 dernières millisecondes avant la fermeture d'un onglet.
