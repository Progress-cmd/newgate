# Sécurité de l'éditeur Office (Collabora, WOPI)

> Phase 2.3 (Collabora, hôte WOPI dans `modules/drive`, page d'édition d'`apps/web`). Décisions D-27, D-46, D-47, D-51, D-84 à D-87. Conception : `docs/notes/cadrage-2.3-office.md`. Modèle rédigé avant le code de l'hôte WOPI. Les tâches sont celles de `docs/plans/2026-12-13-phase-2.3-office.md`. Mise à jour : 2026-12-13 (tâche 4 : pile de développement).

Les parades des tâches 5 à 12 sont **prévues**, pas encore écrites. Celles de la tâche 4 sont en place et vérifiées.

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
- **Collabora compromis** par un document.

## Frontières

1. Navigateur → Caddy → Collabora : deux familles de chemins, `/browser/<empreinte>/…` et `/cool/ws`.
2. Collabora → `core` : routes `/wopi`, jamais publiées. Deux preuves à chaque demande : le jeton d'édition et la signature de Collabora.
3. Document → Collabora : frontière la plus exposée, tenue par le cloisonnement du processus.

## Document piégé

| Menace | Parade | Preuve |
|---|---|---|
| Faille de l'analyseur : le document exécute du code dans Collabora | Un processus par document, isolé par Landlock et seccomp. Conteneur sans capacité, `no-new-privileges`, racine en lecture seule, utilisateur 1001, 512 processus au plus, pas de shell. `security.capabilities` et `security.seccomp` restent à `true` : sans cloisonnement, Collabora refuse de démarrer. | Tâche 4 : `office.test.ts` (réglages de `dev.yml`). Tâche 10 : même contrôle sur la stack, et `deploy.sh` exige Landlock. Tâche 12 : Landlock actif sur le serveur |
| Macro exécutée à l'ouverture | `security.enable_macros_execution=false`. Les formats à macros (`docm`, `xlsm`, `pptm`) ne sont pas modifiables. | Tâche 4 : `office.test.ts`. Tâche 6 : `.docm` → `NotEditableError` |
| Script injecté dans la page de l'éditeur | Hôte distinct de l'appli. Iframe en `sandbox`, sans navigation de la page parente. CSP de Collabora conservée (`default-src 'none'`). L'appli ne lit un message que s'il vient de l'origine de l'éditeur **et** de cette iframe. | Tâche 4 : `pnpm dev:infra:check` (CSP). Tâche 9 : message d'une autre origine ignoré |
| Éditeur encadré par un autre site (détournement de clic) | `frame-ancestors` réduit à l'origine de l'appli. Collabora y ajoute son propre nom, sur tous les ports : Caddy réécrit la directive. | Tâche 4 : `office.test.ts`, `pnpm dev:infra:check`, et essai dans Chromium depuis une autre origine (bloqué) |

## Jeton d'édition volé ou journalisé

| Menace | Parade | Preuve |
|---|---|---|
| Jeton lu dans la base | Seule l'empreinte SHA-256 est stockée (D-86). | Tâche 6 : jeton absent de toutes les colonnes |
| Jeton lu dans un journal. **Il figure en clair dans l'adresse** de la WebSocket (`/cool/ws?…&access_token=…`) et de chaque demande WOPI : mesuré, et imposé par Collabora | Caddy : aucun journal d'accès, et une erreur 502 n'écrit pas l'adresse. Collabora : `logging.level` **et** `logging.level_startup` à `warning` ; ce dernier vaut `trace` par défaut. `core` masque la requête des adresses `/wopi`. Traefik : journal d'accès coupé sur le routeur de l'éditeur, comme pour `/api`. | Tâche 4 : session d'édition, redémarrage et panne de Collabora, jeton et nom de fichier absents des deux journaux. Tâche 7 : journaux de `core` au niveau `trace`. **Tâche 10 : étiquette de Traefik, à ajouter au plan** |
| Jeton lu dans l'historique ou un `Referer` | Remis par un formulaire `POST` vers l'iframe, donc absent des adresses de navigation. Collabora répond `Referrer-Policy: no-referrer`. | Tâche 9 |
| Jeton volé, rejoué directement | `/wopi` n'est pas publié, et `core` refuse une demande sans signature valable de Collabora, ou vieille de plus de 20 minutes. | Tâche 4 : `/wopi/files/x` → 404 sur l'hôte de l'éditeur. Tâche 5 : signature. Tâche 7 : preuve absente ou fausse → refus avant toute lecture en base |
| Jeton volé, rejoué à travers l'éditeur public | Portée limitée à un fichier, un utilisateur et un droit ; 8 h au plus. Compte actif, fichier vivant et droit revérifiés à **chaque** demande. Sur l'instance, l'éditeur n'est joignable que par le réseau privé. Risque résiduel accepté par D-86. | Tâche 6 : compte désactivé, droit retiré, jeton expiré → refus. Tâche 12 |
| Clé de preuve volée : signatures forgées | Elle ne donne rien sans jeton ni accès au réseau interne. Dev : créée une fois, dossier en 0700 hors de Git ; le fichier est en 0644, car l'utilisateur du conteneur n'est pas celui du poste. Instance : secret lisible par l'utilisateur 1001 seulement. | Tâche 4 : `office.test.ts`. Tâche 10 : `secrets.sh` |
| Clé de preuve absente : Collabora démarre sans signer et n'en dit rien | Le conteneur ne démarre pas si le fichier manque (`create_host_path: false`) ; une découverte sans `proof-key` est une erreur. | Tâche 4 : `pnpm dev:infra:check`. Tâche 5 |

## Autre tenant, autre membre

| Menace | Parade | Preuve |
|---|---|---|
| Bob ou Carol demande l'édition du fichier d'Alice | Même 404 que pour un identifiant inexistant. | Tâche 7 : chaque route, pour Bob et Carol |
| Jeton d'un fichier présenté sur l'adresse d'un autre | Le jeton est lié au fichier ; `resolve` compare les deux. | Tâche 6 |
| Document servi depuis un hôte WOPI étranger : Collabora lirait et écrirait ailleurs | `alias_groups` en mode `groups`, avec `core` pour seul hôte. Par défaut (`first`), le premier hôte venu après chaque démarrage devient l'hôte de confiance. | Tâche 4 : `office.test.ts`, et hôte retenu lu dans le journal de démarrage |
| Deux documents ouverts ensemble : l'un lit l'autre | Un processus et une zone Landlock par document. | Assuré par Collabora, non testé par NewGate (O3) |

## Chemins dangereux de Collabora

Collabora ouvre par défaut la conversion de documents, les mesures, l'administration et la découverte.

| Menace | Parade | Preuve |
|---|---|---|
| Conversion anonyme (`/cool/convert-to`), mesures, administration | Liste blanche dans Caddy (`infra/services/office/allowlist.caddy`), la même en dev et sur l'instance ; le reste répond 404. Console d'administration coupée aussi dans Collabora. | Tâche 4 : `officeProbes`, contre un faux éditeur qui accepte tout (`office.test.ts`) et contre le vrai (`pnpm dev:infra:check`). Tâche 10 : image `web` |
| Contournement par `%61dmin`, `%252e`, `//`, `..;` ou la casse | La liste juge l'adresse **brute**, celle que Collabora reçoit, et refuse `%`, `//` et tout segment commençant par un point. La version simple (chemin décodé) laissait passer des chemins détournés. | Tâche 4 : mêmes sondes |
| Nouveau chemin ajouté pour une fonction secondaire | Un chemin précis avec son test, jamais `/cool/*`. | Tâche 9 |

## Ressources externes

| Menace | Parade | Preuve |
|---|---|---|
| Image ou donnée liée : l'ouverture prévient l'expéditeur, ou sonde le réseau interne (SSRF) | `net.lok_allow` sans entrée : seul l'hôte WOPI est admis. Sur l'instance, Collabora est sur un réseau `internal`, sans Internet. `EnableInsertRemoteImage: false`. | Tâche 4 : DOCX avec trois images liées, aucune demande émise, même après « Autoriser ». Tâche 7. Tâche 11 : Internet, Postgres, S3, Keycloak et Stalwart injoignables |
| L'hôte WOPI lui-même reste admis comme source de données, **sur tous ses ports** | `core` n'expose rien sans jeton, hormis sa santé et sa description OpenAPI. | Accepté (O2) |
| Appels de Collabora vers ses éditeurs : mises à jour, Zotero, avis, images | `fetch_update_check=0`, Zotero, signature et fenêtres d'accueil coupés. L'IA et la traduction sont coupées par défaut. Caddy retire de la CSP les sites extérieurs que Collabora y laisse. | Tâche 4 : `pnpm dev:infra:check` (aucun site extérieur dans la CSP), et session dans Chromium sans demande hors de la pile |

## Épuisement de la mémoire et du disque

| Menace | Parade | Preuve |
|---|---|---|
| Document énorme ou bombe de décompression | 100 Mio au plus à l'ouverture. Conteneur à 1 536 Mio, sans échange sur disque, tmpfs compris : le reste de l'instance n'est pas touché. | Tâche 4 : `office.test.ts`. Tâches 6 et 7 : taille. Tâche 10 |
| Un document fait tomber l'éditeur de tous | Risque résiduel (O1). Le dernier enregistrement est conservé, le verrou expire en 30 minutes. | Tâche 9 : Collabora arrêté puis relancé |
| Beaucoup de documents ouverts | 10 documents et 20 connexions à la fois (`home_mode.enable`). | Réglage vérifié (tâche 4) ; limite annoncée par Collabora, non mesurée |
| Enregistrements en boucle, quota dépassé | Transferts comptés dans le sémaphore de D-51, quota vérifié et réservé avant l'écriture, 30 versions par fichier. | Tâches 6 et 7 |
| Enregistrement vide, tronqué ou tardif | Nouveau contenu entier dans S3 avant le remplacement ; taille vérifiée ; verrou revérifié dans la transaction finale. | Tâche 6 |

## Collabora compromis

On suppose qu'un document a pris le contrôle du conteneur.

| Ce que l'attaquant obtient | Limite | Preuve |
|---|---|---|
| Les documents ouverts à ce moment et leurs jetons | Lecture et écriture de ces seuls fichiers, 8 h au plus. L'ancien contenu reste une version. | Tâche 6 |
| La clé de preuve | Voir plus haut : inutile sans jeton. À remplacer après l'incident. | — |
| Le réseau `office` | Seuls `core` et `web` y répondent. Ni Internet, ni Postgres, ni S3, ni Keycloak, ni Stalwart. `/api` exige toujours un jeton Keycloak, que Collabora n'a jamais. | Tâches 10 et 11 |
| La page servie au navigateur d'Alice | Autre origine que l'appli, dans une iframe en `sandbox`. Elle peut afficher un faux formulaire : risque résiduel. | Tâche 9 |
| Persistance | Racine en lecture seule, tmpfs : un redémarrage efface tout. | Tâche 4 |

**La pile de dev n'isole pas le réseau** : Collabora y est en réseau hôte (D-39), donc joint tous les services du poste. N'y ouvrir que des documents de confiance.

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| O1 | Un seul conteneur pour tous : un document lourd peut interrompre l'édition des autres | Moyen | Acceptable pour l'instance personnelle. Avant le SaaS : limite par document (`per_document.limit_*`), plusieurs conteneurs |
| O2 | L'hôte WOPI est une source de données admise pour les documents | Faible | Ne rien exposer sans jeton sur `core` qui ait un effet ou une valeur |
| O3 | Le cloisonnement entre documents dépend de Collabora et du noyau | Moyen | Suivre ses correctifs et mettre l'image à jour |
| O4 | Le sel qui anonymise les noms dans les journaux de Collabora est public (valeur par défaut) : un nom deviné peut être confirmé | Faible | Sel secret par instance, si ces journaux sortent un jour du serveur |
| O5 | `home_mode.enable` est prévu par Collabora pour un usage personnel et borne l'usage à 10 documents | Moyen | À revoir avec l'image ou le contrat du SaaS (D-84) |
