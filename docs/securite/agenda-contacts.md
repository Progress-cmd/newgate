# Sécurité de l'agenda et des contacts (Stalwart)

> Phase 2.1 (`modules/mail`, `modules/calendar`, `modules/contacts`, image `newgate-stalwart`, hôte `dav.<domaine>`, applis web « Agenda », « Contacts » et page « Synchronisation »). Décisions D-31, D-35, D-37, D-46, D-49 à D-53, D-56 à D-68. Faits de Stalwart 1.2.4 : `docs/notes/stalwart-1.2.md`. Modèle STRIDE rédigé avec l'agent `securite` avant le code (tâche 4 du plan `docs/plans/2026-12-08-phase-2.1-agenda-contacts.md`). Mise à jour : 2026-12-08.

> **Mise à jour D-69 (tâche 4).** Les faits 9 et 10 de Stalwart ont changé l'émetteur des jetons dérivés : la découverte et le JWKS ne sont plus servis par `core` (routes `/internal/stalwart-oidc/*` abandonnées) mais par des fichiers statiques (Caddy sur `http://127.0.0.1:18091` en dev, un conteneur statique sur `groupware` en production). `core` garde seulement la clé privée, persistante, à `kid` stable. Les lignes ci-dessous qui citent ces routes se lisent avec l'émetteur statique ; T16 vise désormais ces fichiers (vérifié par `pnpm dev:infra:check`). G5 est en partie levé : le cache du JWKS est établi (fait 9), la rotation est une procédure avec redémarrage de Stalwart.

> **Mise à jour tâche 13 et revue finale (2026-12-09).**
> - **G1 n'est pas fermé.** Stalwart est sur `db`, `groupware` et `edge` (D-66) : Traefik le joint par `edge`. Un conteneur d'une autre stack sur `edge` le joint aussi, sans liste blanche, et peut poser son propre `X-Forwarded-For` (fait 11) : il échappe aux limites par adresse et aux bannissements. L'assertion de T9 « un `X-Forwarded-For` envoyé sans passer par le proxy est ignoré » est fausse dans cette configuration. Correction proposée : D-71 (réseau dédié Traefik ↔ NewGate, avant la mise en service de la 2.1). Tant qu'aucune stack tierce ne partage `edge`, le risque reste théorique ; il devient réel dès qu'une autre stack y entre.
> - `core` joint Stalwart par un alias propre au réseau `groupware` (sous-réseau fixe), exempté des limites et des bannissements (`AllowedIp`, fait 13 de `docs/notes/stalwart-1.2.md`) : sans cela, la limite des requêtes non authentifiées était partagée par tous les utilisateurs.
> - T7 est écrit (`tools/compat/dav/sync.int.test.ts`) ; T13 aussi (`modules/calendar/test/calendar.int.test.ts`) : Stalwart borne lui-même l'expansion (fait 14). Les recherches de contacts ne sont plus dans les journaux de `core` (chemin seul).
> - Stalwart attend son émetteur à chaque démarrage, et `deploy.sh` vérifie qu'il accepte un jeton dérivé (`core admin check-stalwart`, D-69).

> **Mise à jour D-71 (2026-12-09).** G1 est fermé : Stalwart, `core`, `web` et Keycloak quittent `edge` pour un réseau dédié interne (`newgate-proxy`), partagé avec Traefik seul ; `deploy.sh` refuse un réseau absent ou non interne. La répétition (`pnpm ops:rehearse`, tâche CI `restore`) pose un conteneur sur le réseau partagé : il joint Traefik, et aucun service de NewGate, ni par nom ni par adresse ; Stalwart et `core` n'ont pas de sortie Internet. Les autres stacks ne peuvent plus envoyer de `X-Forwarded-For` à Stalwart sans passer par Traefik ; T9 (non écrit, G2) reste faux pour les pairs de `newgate-proxy` : `web`, `core` et Keycloak y joignent toute la surface de Stalwart (JMAP, `/dav/file/`, points OAuth, hors de la liste blanche de D-70) et Stalwart croit leur `X-Forwarded-For` (fait 11). Cela suppose un conteneur de NewGate déjà compromis : accepté, à réduire au besoin par un réseau réservé à Traefik et Stalwart. T21 n'est plus prouvé par `render.test.ts` seul (le réseau `proxy` est externe dans `compose.yaml`) mais par `deploy.sh` (réseau interne exigé) et par la répétition.

## Verdict sur le plan

**OK avec réserves.** Le plan est sain : le compte vient du jeton, Stalwart n'est joint que par un réseau interne, le rôle `user` est en liste blanche, le DAV passe par une liste blanche de chemins avec des mots de passe restreints, et les faits de Stalwart sont figés par des tests de contrat. Trois réserves :

- **Tests d'isolation.** Plusieurs chemins qui traversent les comptes n'ont pas de test : disponibilités avec un vrai événement de Bob, iTIP interne, `ACL`, `COPY`/`MOVE` et unicité des UID. Voir T1 à T6. Ces tests sont **bloquants pour la fusion de la PR B** : un défaut d'isolation n'est jamais acceptable.
- **Réseaux de Stalwart en production.** Le plan se contredit (G1) : D-66 met Stalwart sur `edge`, alors que la tâche 13 l'interdit. Rien ne dit comment Traefik joindra Stalwart. À trancher avant la tâche 13.
- **Bannissement d'IP de Stalwart.** D-63 l'exige (IP cliente lue derrière le proxy de confiance, `core` jamais banni), mais le plan NDJSON ne le configurait pas et aucun test ne le prouvait. **Fermé par D-118** : réglage `Security` du plan, `packages/testing/src/stalwart-ban.int.test.ts` (G2, T9).

## Contexte et périmètre

- **Utilisateurs.** Un seul en 2.1 : Francis, sur l'instance personnelle joignable seulement par Netbird (D-49). Les comptes de test Alice (tenant A), Carol (tenant A) et Bob (tenant B) servent aux tests d'isolation.
- **Stalwart.** C'est la source de vérité des agendas, des événements, des carnets, des contacts et des mots de passe d'application (D-58). NewGate ne garde que `mail.accounts`.
- **Isolation.** Il n'y a **aucun tenant Stalwart**, mais un compte Stalwart par utilisateur NewGate. Le nom du compte vaut `<userId>@<domaine technique>`. L'isolation entre tenants repose donc entièrement sur trois éléments :
  - la liaison du compte au jeton ;
  - la liste blanche du rôle `user` ;
  - la coupure des fonctions qui traversent les comptes (annuaire, disponibilités, partage, planification).
- **Deux chemins vers les mêmes données** :
  - **web** : navigateur → `core` → Stalwart (JMAP). Toutes les parades de `core` s'y appliquent : validation, limites par utilisateur, 404 uniformes, journaux maîtrisés ;
  - **DAV** : client → proxy → Stalwart. **`core` n'est pas sur ce chemin.** Seuls le proxy (liste blanche, TLS, taille des corps) et Stalwart (authentification, rôle, permissions du mot de passe, bannissement) protègent. Toute parade que le plan place dans `core` ne vaut pas pour le DAV.
- **Bob et Carol vus par Stalwart.** Stalwart n'a pas de tenants : il ne fait aucune différence entre eux. Un test d'isolation entre deux comptes Stalwart couvre donc les deux cas côté Stalwart. Côté `core`, il faut tester Carol à part : la RLS de `mail.accounts` ne la protège pas, car elle est dans le même tenant.
- **Hors périmètre** : iTIP/iMIP, partage, Exchange (non compilé), SMTP, IMAP et POP3 (aucun écouteur), export, `webcal`, tâches (VTODO).

## Ce qu'on protège

- **Les données d'agenda et de contacts** (titres, lieux, descriptions, participants, coordonnées, photos, alarmes, propriétés `X-*`). Confidentialité stricte entre utilisateurs, y compris dans le même tenant (aucun partage en 2.1). Intégrité : une écriture du web ne détruit pas ce qu'un autre client a posé (D-58).
- **L'existence même d'un compte** d'un autre utilisateur. Le plan exige que Bob n'apprenne rien d'Alice. Voir l'écart accepté par D-68 plus bas.
- **Les secrets** :
  - clé privée ES256 de l'émetteur des jetons dérivés (`NEWGATE_STALWART_TOKEN_KEY`). Qui la détient peut agir sur **tous** les comptes Stalwart ;
  - secrets des mots de passe d'application ;
  - mot de passe du rôle Postgres `stalwart` (`config.json`) ;
  - administrateur éphémère du mode récupération.
- **L'origine de l'interface** : aucun champ venu d'un fichier importé ou d'un client DAV ne doit s'y exécuter. Les jetons vivent en mémoire (D-38).
- **La disponibilité** de `core`, de Stalwart, de Postgres (partagé entre NewGate et Stalwart) et du serveur.
- **La chaîne de livraison** : seule l'image `newgate-stalwart`, construite sans `enterprise`, signée et épinglée par empreinte, tourne (D-53, D-59).

## Acteurs et frontières de confiance

Acteurs :
- **Francis**, utilisateur légitime : navigateur, DAVx⁵ et Thunderbird ;
- **Bob**, utilisateur d'un autre tenant, et **Carol**, utilisatrice du même tenant : authentifiés, malveillants ou curieux ;
- **pair Netbird compromis ou appareil perdu** : rejoue un mot de passe d'application ;
- **auteur d'un fichier `.ics` ou `.vcf` piégé**, ou d'une invitation reçue ailleurs puis importée ;
- **conteneur d'une autre stack du serveur** sur un réseau partagé (I4 et I5 de `instance.md`) ;
- **amont** : GitHub, `license.stalw.art`, dépendances Cargo.

```
  Navigateur (SPA, jeton Keycloak         DAVx⁵ / Thunderbird
  en mémoire)                             (mot de passe d'application, Basic)
       |  HTTPS <app>/api/v1/...               |  HTTPS dav.<domaine> (TLS 1.3)
  =====|========== FC1 : proxy (Caddy en dev, Traefik `private` en prod) ===|=====
       |                                       |  liste blanche : /dav/cal, card, pal (et
       v                                       v  sous-chemins), /.well-known/caldav, carddav
     core ---- FC2 : réseau interne `groupware` ----> Stalwart (écoute HTTP unique :
       ^       HTTP, jeton dérivé ES256, 60 s           JMAP, DAV, API d'admin, santé)
       |                                                   |
       +-- émetteur statique (découverte, JWKS, D-69) <--+  (lu par Stalwart à son démarrage)
       |                                                   |
  FC3 : réseau `db`, rôles ng_<module>, RLS       FC4 : réseau `db`, rôle `stalwart`
       v                                                   v
           Postgres : base newgate          |  base stalwart  --> pg_dumpall --> restic
                                                           |
                                      FC5 : sorties Internet de Stalwart (GitHub,
                                            license.stalw.art) : coupées
  FC6 (transverse) : contenus non fiables (fichier importé, objet écrit en DAV)
       --> analyseurs de Stalwart --> core --> affichage dans l'interface
```

- **FC1** : authentification de l'utilisateur. Jeton Keycloak côté web ; mot de passe d'application côté DAV.
- **FC2** : Stalwart fait confiance à **tout** jeton signé par la clé de `core`. `core` est le seul garant du compte visé.
- **FC4** : dans la base `stalwart`, il n'y a ni RLS ni séparation par tenant. L'isolation y est purement applicative.
- **FC6** : les données lues dans Stalwart sont **non fiables** pour `core` et pour l'interface, même quand elles viennent du même utilisateur (un client DAV peut écrire n'importe quoi).

## Faits de Stalwart utilisés, et ce qui reste à vérifier

Établis par les tests de contrat (`packages/testing/src/stalwart.int.test.ts`) :
- **Jetons** :
  - jeton ES256 d'un émetteur en `http://` accepté ;
  - refusés (401) : sans portée, autre audience, expiré ;
  - un jeton `calendars` ne voit pas les contacts.
- **Comptes et isolation** :
  - agenda et carnet par défaut créés au premier accès ;
  - `Principal/query` refusé ;
  - `PROPFIND` d'Alice sur `/dav/cal/` et `/dav/card/` de Bob → 403 ou 404 ;
  - les racines DAV ne listent pas Bob ;
  - `/dav/pal/<Bob>/` répond 207 avec un 403 interne si le compte existe, 404 sinon, sans propriété.
- **Mots de passe d'application** :
  - mot de passe `Replace` limité au DAV : accepté en DAV, refusé en JMAP et sur `/dav/file/` ;
  - 401 dès la révocation ;
  - la création exige un jeton à trois portées (D-68).
- **Import** :
  - `parse` puis `/set` fidèles sur le corpus ;
  - `method` immuable ;
  - un UID déjà présent est refusé (`notCreated`).
- **Divers** :
  - téléchargement de `webui.zip` depuis GitHub au premier démarrage, même en mode récupération ;
  - journaux `info` sans contenu, mais avec les noms de compte et les IP ;
  - pas de quota disque par défaut (posé compte par compte, D-120) ;
  - `/jmap/session` anonyme répond 200, sans compte ;
  - `maxSizeUpload = 50 Mo` ;
  - secret au format `app_` suivi de 36 caractères alphanumériques.

**À vérifier** (rien dans les notes ne l'établit ; chaque point a un test proposé plus bas) :
- **Fonctions qui traversent les comptes** :
  - livraison iTIP interne vers un compte local quand la planification est coupée ;
  - méthode DAV `ACL` ;
  - `COPY`/`MOVE` vers la collection d'un autre compte ;
  - `REPORT principal-property-search` et `principal-match` ;
  - unicité des UID par compte ou sur toute l'instance ;
  - `POST` VFREEBUSY sur la boîte d'envoi CalDAV.
- **Authentification** :
  - effet de revendications supplémentaires (`roles`, `groups`, portée `full`) dans un jeton signé ;
  - rejeu d'un jeton (`jti`), cache du JWKS et rotation de clé ;
  - réponse anonyme sur `/dav/pal/<compte>/` ;
  - points de terminaison OAuth propres à Stalwart et accès par mot de passe d'application ;
  - réglages de bannissement et de proxy de confiance dans le modèle de configuration 1.2.
- **Ressources et stockage** :
  - bornes de l'expansion des récurrences ;
  - taille maximale d'un `PUT` DAV ;
  - expiration des blobs téléversés ;
  - taille du pool Postgres de Stalwart ;
  - destination de la tâche planifiée `backup` ;
  - format de stockage des secrets d'application.
- **Protocole HTTP** :
  - en-têtes CORS ;
  - bannière `Server` ;
  - traitement des entités XML ;
  - prévisibilité des identifiants d'objets. On suppose qu'ils sont **devinables** : la sécurité ne repose que sur la liaison au compte.

## F1 : interface web → `core`

Routes `/api/v1/calendar/*`, `/api/v1/contacts/*` et `/api/v1/app-passwords*`, imports `.ics` et `.vcf`.

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Appel sans jeton, ou avec le jeton d'un autre tenant | Authentification par défaut sur `/api/v1` (D-35) ; `ctx = { tenantId, userId }` vient du jeton seulement ; Bearer sans cookie, donc pas de CSRF | Tâches 7, 9 et 6 : Bob et Carol → 404 sur chaque route. **Absent du plan : T10** (401 sans jeton et aucune route publique) |
| S | Compte désactivé dans `identity` dont le jeton Keycloak reste valide | Les routes résolvent le compte par `resolveAccount`, comme le drive (`api-core.md`) : 403 `account-disabled` | **Absent du plan : T10** |
| S | Création d'un mot de passe d'application avec une session volée ou ancienne (poste laissé ouvert) | `auth_time` de moins de 10 minutes, lu dans un jeton dont la signature est vérifiée ; sinon `401 /problems/reauthentication-required`. Reconnexion `max_age=0` (le renouvellement silencieux `prompt=none` ne rafraîchit pas `auth_time`) ; `auth_time` absent → même refus | Tâche 6 : plus de 10 minutes → 401. Tâche 11 : reprise après `max_age=0`. **Absent du plan : T11** (`auth_time` absent). Recette manuelle : `max_age=0` redemande aussi l'OTP |
| T | Le client désigne le compte, l'agenda d'autrui ou un `accountId` | Le compte est calculé par `mail` à partir du jeton ; `mail` refuse un `methodCall` portant un autre `accountId` avant l'envoi ; Stalwart refuse en plus (jeton lié au compte) | Tâche 5 : `methodCall` avec l'`accountId` de Bob → refusé avant l'envoi |
| T | Injection de chemin dans un correctif JMAP : un `calendarId` ou un `addressBookId` qui contient `/` ou `~` modifie la clé du correctif (`calendarIds/<id>`) | Identifiants validés par une expression régulière stricte avant toute construction de correctif ; correctifs construits à partir d'une liste fermée de champs | **Absent du plan : T27** |
| T | Écriture web qui détruit `VALARM`, `X-*` ou `PHOTO` (D-58) | Correctifs limités aux propriétés modifiées | Tâches 7 et 9 : aller-retour DAV → web → DAV, propriétés identiques |
| T | Modification d'une série récurrente par le web (D-103, D-133, D-134) | Dates d'une série changées seulement si NewGate sait récrire sa règle à l'identique ; sinon titre, lieu, description et rappels (`409 /problems/read-only-recurrence`). Une date se change ou se supprime par son identifiant, lu dans le compte de la personne : 404 pour toute autre. Ce qui effacerait des dates changées une à une est refusé (`409 /problems/changed-dates`) tant que la demande ne le confirme pas | `event.test.ts`, `calendar.int.test.ts` |
| E | Création, nom ou couleur d'un agenda qui ouvrirait le partage (`shareWith`) | Écrits en CalDAV (`calendar-collections.ts`), pas en JMAP : `jmapCalendarUpdate` accepterait `shareWith` (constaté : T3 échoue avec cette permission). Adresse toujours construite sous le compte du jeton ; nom et couleur échappés. Accepté : l'agenda est retrouvé par son nom et sa couleur, donc un autre logiciel qui échangerait ceux de deux agendas au même instant ferait changer le mauvais (nom et couleur seulement) | T3 ; `calendar-collections.test.ts` ; `calendar.int.test.ts` : un autre compte ne change rien |
| R | Création ou révocation d'un mot de passe d'application, imports et suppressions sans trace | Aucun module `audit` (D8). Seuls restent les journaux techniques réduits aux identifiants, et `lastUsedAt` dans Stalwart | Point ouvert G8 |
| I | IDOR : l'identifiant d'un événement, d'un contact ou d'un mot de passe d'Alice, utilisé par Bob ou Carol | Les identifiants Stalwart sont supposés devinables : seule la liaison au compte protège. Toute erreur de Stalwart (`notFound`, `forbidden`) devient la même 404 `not-found` | Tâches 6, 7, 9 et 11 : Bob et Carol → 404. **Absent du plan : T26** (corps identiques à ceux d'un identifiant inexistant) |
| I | Secret d'un mot de passe d'application qui fuit : journaux de `core`, liste, cache HTTP, stockage du navigateur | Montré une fois ; `cache-control: no-store` ; jamais en URL ni dans `sessionStorage` ou `localStorage` ; motif `app_[A-Za-z0-9]{36}` masqué par les journaux de `core` (filet de sécurité : le client JMAP ne journalise aucun corps) ; NewGate ne stocke ni secret ni empreinte | Tâche 6 : absent des journaux capturés et de la liste. Tâche 11 : absent après rechargement. **Absent du plan : T14** (absent du journal de Stalwart) |
| I | Message d'erreur de Stalwart relayé au client (valeurs, noms internes) | Erreurs RFC 9457 sans valeur reçue ; `failed[].reason` est un code de la liste fermée, jamais le texte de Stalwart | **Absent du plan : T14** (marqueur de contenu absent des réponses d'erreur et des journaux) |
| D | Écritures en boucle | 300 écritures par minute et par utilisateur sur `calendar` et `contacts` (D-51) ; 1 200 requêtes par minute et par IP. À préciser : compteur commun ou par module | **Absent du plan : T12** (301e écriture → 429) |
| D | Imports en boucle, gros fichiers | 10 imports par heure et par utilisateur ; 10 Mio comptés en flux par `uploadBlob` et bornés par Caddy et Traefik sur ces seules routes ; 5 000 objets ; délai de 30 s | Tâche 8 : 10 Mio + 1 → 413 ; 5 001 → `import-too-large`. **Absent du plan : T12** (11e import → 429) |
| D | Exports en boucle, agenda énorme (D-117) | 30 exports par heure et par utilisateur ; réponse de Stalwart plafonnée à 32 Mio, délai de 30 s ; un objet refusé ou coupé fait échouer tout l'export | `calendar.int.test.ts` (31e export → 429), `calendar-collections.test.ts`, `export.test.ts` |
| I | Agenda d'un autre compte exporté, ou contenu gardé par un cache | Agenda cherché dans la liste du compte du jeton, adresse CalDAV construite sous ce compte ; `no-store`, pièce jointe, `nosniff` | `calendar.int.test.ts` : Bob et Carol → 404 |
| D | Explosion des récurrences : `FREQ=SECONDLY` sans fin, importé ou posé en DAV, puis vue de 62 jours (plus de 5 millions d'occurrences) qui sature Stalwart et le client | Fenêtre de 62 jours ; réponse JMAP plafonnée à 5 Mio par `core` ; bornes de l'expansion de Stalwart (à vérifier) ; erreur propre plutôt qu'une 500 | **Absent du plan : T13** |
| D | Lectures coûteuses en boucle (`occurrences`) | Seulement la limite par IP aujourd'hui | Point ouvert G4 (limite par utilisateur sur `occurrences`) |
| E | Un module de couche 5 obtient plus que sa portée par le passe-plat générique `mail.jmap()` | Portée dans une liste fermée ; liste blanche de méthodes par portée dans `mail` (défense en profondeur, en plus du rôle Stalwart) ; le jeton à trois portées n'est accessible qu'à `createAppPassword`, jamais exporté par `MailApi` | Tâche 5 : portée hors liste → erreur. **Absent du plan : T17** |

## F2 : `core` → Stalwart

JMAP sur `groupware`, jeton dérivé, routes `/internal/stalwart-oidc/*`.

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Jeton forgé pour le compte d'un autre utilisateur | ES256 avec `kid` ; clé privée seulement dans `newgate-core.env` (`600`, tirée sur le serveur) ; `aud=newgate-stalwart`, `exp − iat = 60`, `jti` ; `unscopedTokens=reject`, `lenientIssuerMatch=false`, `allowIdTokenClaims=false` | Tâche 5 (unitaire) : `aud`, `sub`, une portée, 60 s, `kid`. Contrat, fait 1 : sans portée, autre audience ou expiré → 401. Tâche 13 : `secrets.test.ts`, clé en `600` |
| S | `sub` fabriqué à partir d'une saisie (nom, e-mail), ou compte `admin` | `sub = <userId>@<domaine technique>` calculé par `mail` à partir d'`identity`, jamais d'une saisie | **Absent du plan : T17** (l'émetteur refuse tout `sub` hors de `^<uuid>@<domaine>$`) |
| S | Faux émetteur : un conteneur se fait passer pour `core` et sert un JWKS à lui | Découverte et JWKS en `http://` sur `groupware`, partagé par `core` et Stalwart seuls. En dev, l'émetteur est `127.0.0.1:18091` (Caddy, D-69) : un processus local qui prendrait ce port avant Caddy pourrait servir sa clé (accepté en dev) | Tâche 13 : `render.test.ts`, « seul `core` partage `groupware` ». Voir G1 |
| S | Clé Keycloak, ou jeton d'accès Keycloak, accepté par Stalwart | Annuaire OIDC unique dont l'émetteur est `core` ; audience `newgate-stalwart` absente des jetons Keycloak | **Absent du plan : T7** (jeton Keycloak en Bearer sur le DAV → 401) |
| T | Revendications supplémentaires (`roles`, `groups`, portée `full` ou `impersonate`) qui élèvent les droits | `core` ne les émet jamais (liste fermée) ; Stalwart attribue le rôle `user` par défaut (`defaultUserRoleIds`). L'effet de revendications inconnues est à vérifier | Tâche 5 : portée hors liste → erreur. **Absent du plan : T18** |
| T | URL publiques de la session JMAP détournées (SSRF depuis `core`) | `core` réécrit `apiUrl` sur la base interne et ignore les autres URL (D-60) | Tâche 5 (unitaire) |
| T | Rejeu d'un jeton intercepté sur `groupware` (HTTP en clair) | Validité de 60 s. Seuls `core` et Stalwart sont sur ce réseau. Le contrôle du `jti` par Stalwart est à vérifier | Risque accepté R4 |
| R | — | Les journaux de Stalwart portent le nom du compte : ils relient une action JMAP à l'utilisateur | — |
| I | Jeton dérivé ou en-tête `Authorization` dans les journaux de `core` | Le client JMAP ne journalise ni en-têtes ni corps | **Absent du plan : T14** (aucun `eyJ` dans les journaux capturés pendant `mail.int.test.ts`) |
| I | Routes `/internal/stalwart-oidc/*` exposées par le proxy (clés publiques et noms d'hôtes internes) | Hors de `/api/v1` et de l'OpenAPI ; jamais routées par Caddy ni Traefik. Clés publiques seulement : impact faible | Tâche 5 : absentes de `/api/v1` et de l'OpenAPI. **Absent du plan : T16** (non routées sur l'hôte de l'appli) |
| D | Stalwart lent ou arrêté : `core` bloqué | Délais de 5 s et 30 s ; erreur 503 propre ; moniteur `https://dav.<domaine>/.well-known/caldav` (tâche 13) | Tâche 5. Tâche 13 : `README.md.tmpl` |
| D | **Stalwart bannit l'IP de `core`** après une rafale d'échecs (horloge, clé changée, bogue), et l'appli web perd agenda et contacts pour tous | `core` est sur la liste « jamais bannie » de Stalwart (`AllowedIp`, D-63) | T9 : 150 échecs depuis son réseau, toujours servi |
| E | Rôle `user` trop large | Liste blanche explicite (`plan.ndjson.tmpl`) : pas de `jmapCalendarCreate`, `Update` ni `Destroy` (donc pas de `shareWith`), pas d'`AddressBook/set`, pas de `Principal/*`, pas de permission `sysApiKey*`. `maxApiKeys: 1` reste à ramener à 0 si Stalwart l'accepte (G11) | Tâche 4 : `stalwart.test.ts` (contenu du plan rendu). Contrat, fait 3. **Absent du plan : T18** (création d'une clé d'API refusée avec la portée `security`) |
| E | Administrateur de récupération resté actif | `STALWART_RECOVERY_*` seulement dans le conteneur ponctuel qui applique le plan, à l'écoute sur `127.0.0.1` ; démarrage normal sans administrateur | **Absent du plan : T21** (le service `stalwart` rendu n'a aucune variable `STALWART_RECOVERY_*`) |
| E | Jeton à trois portées (`security`, `calendars`, `contacts`) utilisé hors de la création d'un mot de passe | Fonction interne dédiée, non exportée ; 60 s ; jamais `full` (D-68) | **Absent du plan : T17**. Le test unitaire « une seule portée » de la tâche 5 doit être adapté à D-68 |

## F3 : clients DAV → `dav.<domaine>` → Stalwart

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Mot de passe d'application deviné | Environ 214 bits si le tirage est uniforme (à vérifier dans le code amont) ; bannissement d'IP par Stalwart ; hôte joignable par Netbird seulement (D-49) | Contrat, fait 4 |
| S | Mot de passe Keycloak, jeton Keycloak ou jeton dérivé présenté au DAV | Comptes sans mot de passe (annuaire OIDC) ; seuls les mots de passe d'application sont vérifiés. US-2.1.10 : « le mot de passe principal n'ouvre jamais le DAV » | **Absent du plan : T7** |
| S | Secret de Bob présenté avec l'identifiant d'Alice | Secret lié à son compte (à vérifier en Basic) | **Absent du plan : T7** (seul « mot de passe de Bob sur les URL d'Alice » est prévu, tâche 12) |
| S | Mot de passe révoqué, ou appareil perdu | 401 dès la révocation ; liste avec `lastUsedAt` | Tâche 6 et tâche 12 : révocation → 401. Contrat, fait 4 |
| T | Contournement de la liste blanche par normalisation de chemin (`/dav/cal/../../jmap/`, `%2e%2e`, `..%2f`, `//jmap`) vers JMAP, l'API d'administration ou `/dav/file/` | Liste blanche dans Caddy et Traefik ; tout le reste → 404 du proxy. Stalwart refuse en plus JMAP et `/dav/file/` aux mots de passe d'application | Tâche 4 : `/jmap/` → 404. **Absent du plan : T8** (variantes encodées, `curl --path-as-is`, comme dans `instance.md`) |
| T | Écriture dans la collection d'un autre compte par `COPY` ou `MOVE` (en-tête `Destination`) | Permissions `davCalCopy` et `davCalMove` limitées à son compte (à vérifier) | **Absent du plan : T4** |
| T | Partage d'un agenda à Bob par la méthode `ACL`, ou `PROPPATCH` sur son principal | Aucune permission ACL dans la liste blanche ; partage coupé (D-59) | Tâche 5 : `isolation.int.test.ts` cite « ACL » sans préciser le cas. **Absent du plan : T3** |
| T | Objet piégé écrit en DAV (hors de toute validation de `core`), puis lu par le web | `core` traite toute donnée lue dans Stalwart comme non fiable : schémas tolérants, tailles bornées, aucune 500 | **Absent du plan : T29** |
| R | — | Journaux de Stalwart (compte et IP) ; `lastUsedAt` | — |
| I | Découverte des autres comptes : listes `PROPFIND` des racines, `principal-property-search`, `principal-match` | `allowDirectoryQueries=false` | Contrat, fait 3 : racines. **Absent du plan : T6** |
| I | Disponibilités de Bob lues par Alice (`Principal/getAvailability`, `POST` VFREEBUSY sur la boîte d'envoi) | `shareFreeBusy=false` ; planification coupée | Contrat, fait 3 : `getAvailability` → aucune période. **Mais Bob n'y a aucun événement : le test passe à vide.** **Absent du plan : T1** |
| I | Oracle d'existence `/dav/pal/<compte>/` | Accepté par D-68, sous conditions (voir la section dédiée) | Contrat, fait 3 : aucune propriété. **Absent du plan : T19** (requête anonyme) |
| I | Lecture d'un agenda par une page web tierce (CORS) avec des identifiants Basic mémorisés par le navigateur | Pas de CORS (US-2.1.11). Le proxy retire les en-têtes CORS de Stalwart s'il en émet (à vérifier) | **Absent du plan : T23** |
| I | TLS faible, rétrogradation | TLS 1.3 et HSTS sur le routeur `newgate-dav` | Tâche 13 : `render.test.ts`. Recette manuelle : `openssl s_client -tls1_2` refusé |
| I | Journal d'accès de Traefik : noms de compte et UID dans les chemins, IP | `observability.accessLogs=false` sur `newgate-dav`, comme sur `/api` | `stalwart.test.ts` (T21) |
| D | Recherches répétées, qui lisent chacune tous les événements, dont les descriptions peuvent être très longues (D-133) | Par recherche : 5 000 événements, 10 millions de caractères comparés, 40 lectures et 100 résultats au plus ; au-delà, l'écran le dit. Lots lus et oubliés l'un après l'autre ; `core` rend la main tous les 25 événements ; une recherche à la fois par personne, 60 par minute ; demande de 200 caractères au plus. Reste : une personne peut occuper une bonne part d'un processeur ; à revoir avant l'ouverture publique | `calendar.test.ts`, `search.test.ts` |
| D | Corps énormes, objets innombrables, disque plein | Quotas d'objets (50 agendas, 100 000 événements, 20 carnets, 50 000 contacts) ; taille des corps bornée par le proxy sur `dav` ; 10 requêtes par seconde et par adresse en continu, 600 d'avance, 32 à la fois (D-119) ; place de chaque boîte bornée par personne (D-120), alerte au-delà d'un seuil (instance avec mail) ; taille d'un `PUT` dans Stalwart (à vérifier) | `stalwart.test.ts`, `mail-host.test.ts` ; `mail.int.test.ts` : « limite de place » |
| D | **Bannissement de l'IP du proxy** : un DAVx⁵ qui rejoue un mot de passe révoqué fait bannir l'IP de Traefik, donc tous les clients DAV | Stalwart lit l'IP cliente dans `X-Forwarded-For`, seulement depuis l'adresse du proxy (D-63) ; le bannissement prend fin seul au bout d'une heure (D-118) | T9 : l'adresse fautive seule est refusée |
| D | Entités XML (expansion exponentielle, entités externes) dans `PROPFIND` ou `REPORT` | Analyseur XML de Stalwart (à vérifier) | **Absent du plan : T25** |
| E | Mot de passe d'application qui ouvre plus que le DAV agenda et carnets | Permissions `Replace` limitées au DAV ; JMAP et `/dav/file/` refusés | Contrat, fait 4. Tâche 6 : « le secret ne donne pas accès à JMAP » |
| E | Points de terminaison OAuth de Stalwart joints avec un mot de passe d'application pour obtenir un jeton plus large | Non routés par le proxy. Comportement à vérifier en accès direct, qui ne doit pas exister (G1) | **Absent du plan : T18** |

## F4 : Stalwart → Postgres, sauvegarde, sorties réseau, image

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Usurpation du rôle `stalwart` | SCRAM ; mot de passe dans `config.json` tiré sur le serveur, en `600` | Tâche 13 : `secrets.test.ts` |
| T | Le rôle `stalwart` lit le catalogue de la base `newgate` (`CONNECT` reste accordé à `PUBLIC` : le bootstrap ne révoque que `TEMPORARY`), ou un rôle `ng_*` se connecte à la base `stalwart` | `20-stalwart-db.sh` reproduit `10-keycloak-db.sh` (`revoke all on database stalwart from public`). `revoke connect on database newgate from public` puis accord explicite aux rôles de NewGate | **Absent du plan : T22**. Point ouvert G9 |
| T | Isolation entre comptes dans la base `stalwart` : ni RLS ni tenant, une seule barrière applicative | Choix assumé (D-59) : tests d'isolation rejoués à chaque montée de version | Risque résiduel R1. Point ouvert G7 |
| T | Image falsifiée, code Enterprise réintroduit, dépendance vulnérable | Commits épinglés et vérifiés (`git rev-parse`) ; `cargo build --locked` ; images de base épinglées par empreinte ; garde `cargo tree` sans `enterprise` ; contrôle `LicenseRef-SEL` dans le binaire ; SBOM, `cosign` et empreinte dans `compose.yaml` (D-53) | Tâche 2 : `stalwart.test.ts`, `checks.test.ts`, `workflows.test.ts`. Tâche 13 : `verify.ts`. À confirmer : un examen des vulnérabilités (osv-scanner ou Trivy) du SBOM de l'image dans `stalwart.yml` |
| T | Plan de configuration partiellement appliqué | Plan idempotent ; un plan en échec ne démarre rien | Tâche 13 : `deploy.test.ts` |
| I | Le vidage `pg_dumpall` contient tous les agendas, contacts et vérificateurs de mots de passe | Restic chiffré (D-52) ; données vives non chiffrées (I1) | `instance.md` I1 et I2 |
| I | **Une restauration ressuscite un mot de passe d'application révoqué après la sauvegarde** | Étape obligatoire de `docs/ops/restauration.md` : lister puis révoquer les mots de passe créés avant la sauvegarde et non confirmés ; Francis les recrée | **Absent du plan : T24**. Point ouvert G6 |
| I | Sortie vers GitHub (`webui.zip`) ou `license.stalw.art` : fuite d'informations et code téléchargé à l'exécution | Application `Stalwart Web Interface` désactivée par le plan ; `spamFilterRulesUrl: null` ; pas d'`enterprise` ; en production, aucun accès Internet. **En dev**, Stalwart en réseau hôte télécharge `webui.zip` en mode récupération (accepté en dev) | Tâche 4 : `stalwart.test.ts`. **Absent du plan : T21** (réseaux `internal: true`). Recette manuelle : depuis le conteneur, `curl https://github.com` échoue. Voir G1 |
| I | Journaux de Stalwart : contenus en `debug` ou `trace` ; noms de compte et IP en `info` (données personnelles) | Traceur `Stdout` au niveau `info` | **Absent du plan : T30** (niveau jamais `debug` ni `trace`). Point ouvert G10 (rétention) |
| I | Tâche planifiée `backup` de Stalwart qui écrit une copie hors du périmètre sauvegardé ou chiffré | Désactivée, ou confinée et documentée (tâche 13) | **Absent du plan : T30**. Point ouvert G14 |
| D | Stalwart sature Postgres (connexions, disque) et fait tomber NewGate | `memory.stalwart` = 384 Mio, `pids_limit` ; `ALTER ROLE stalwart CONNECTION LIMIT n` ; surveillance du disque (`instance.md`) | Tâche 13 : `render.test.ts` (durcissement). Point ouvert G4 |
| E | Évasion du conteneur | uid 2000, `cap_drop: [ALL]`, `no-new-privileges`, `read_only` si Stalwart le permet (à vérifier) ; `curl` présent dans l'image pour la sonde : outil utile à un attaquant (G15) | Tâche 13 : `render.test.ts` |

## F5 : contenus non fiables (imports, objets DAV, affichage)

| | Menace | Parade | Preuve |
|---|---|---|---|
| T | Un import envoie des invitations (`METHOD:REQUEST`, 30 participants) | `sendSchedulingMessages:false` forcé ; planification et `httpRsvpEnable` coupés ; aucun écouteur SMTP ; `method` retiré | Tâche 8 : aucun message sortant (journal de Stalwart) ; `METHOD:REQUEST` accepté |
| T | **Livraison iTIP interne** : un participant égal au compte local de Bob ou de Carol fait apparaître l'événement chez eux | Planification coupée (comportement à vérifier pour la livraison locale) | **Absent du plan : T2** |
| T | Doublons, ou écrasement d'un événement existant | UID présent → `skipped`, jamais écrasé ; contacts sans UID comparés au contenu | Tâche 8 et tâche 9 : second import → `created=0` |
| I | **Oracle par UID** : si l'unicité des UID couvre toute l'instance, Bob sonde les UID d'Alice ou bloque ses imports | Unicité par compte (à vérifier) | **Absent du plan : T5** |
| I | XSS par le titre, le lieu, la description, la note ou les noms ; HTML de `X-ALT-DESC` | Affichage comme du texte (React) ; aucun rendu HTML en 2.1 ; `dangerouslySetInnerHTML` interdit par le lint ; CSP stricte (D-37) | Tâche 10 : `<script>` dans `DESCRIPTION` affiché comme du texte. Tâche 11 : champs en texte. **Absent du plan : T28** (règle de lint) |
| I | Lien piégé : une valeur `javascript:` dans un e-mail ou un téléphone ; paramètres injectés dans `mailto:` | `href` construit avec un schéma fixe (`mailto:` ou `tel:`) et la valeur encodée ; aucun autre champ (`IMPP`, liens JSCalendar) rendu comme lien ; `URL` d'une fiche : voir la ligne « Site web » (D-135) | **Absent du plan : T20** |
| I | Ressource distante chargée : `PHOTO` par URL, `ATTACH`, `URL`, `SOURCE` (pistage, SSRF côté serveur) | Rien n'est récupéré, ni par `core` ni par l'interface ; CSP `img-src` en défense en profondeur. Photos intégrées, si elles sont affichées : `data:` en types raster seulement, en `<img>` | Tâches 8 et 9 : serveur témoin non contacté par le serveur. **Absent du plan : T20** (aucune requête du navigateur) |
| I, T | Photo d'une fiche (D-135) : fichier piégé, page servie sur l'origine de l'appli, photo d'autrui | JPEG ou PNG de 256 Kio au plus à l'envoi, reconnus à leurs premiers octets, jamais au type annoncé (SVG refusé). Rendue en JSON (`data:` de type JPEG, PNG, GIF ou WebP), jamais comme un fichier sur l'origine de l'appli ; affichée en `<img>`, CSP inchangée. L'adresse d'une photo distante n'est pas donnée à l'interface. Lue par la fiche, dans le compte de la personne : 404 pour toute autre. Le lieu de la prise de vue (EXIF) est retiré par le navigateur ; un client qui écrit en CardDAV peut l'y laisser | `contacts.int.test.ts` (module et `core`), `contacts.e2e.ts` |
| T | Fiche écrasée par une modification faite en même temps ailleurs (D-135) | La version lue est renvoyée : 409 si la fiche a changé. Entre la lecture et l'écriture du serveur, `ifInState` | `contacts.int.test.ts` |
| T | Site web d'une fiche en `javascript:` | Seuls `http` et `https` deviennent un lien, en `noopener noreferrer` ; le reste est du texte | `contacts.test.tsx` |
| I | Données d'agenda ou de contact dans les journaux ou l'outbox (D-31) | Seul événement : `mail.account.provisioned { userId }` ; aucun corps ni valeur journalisés | **Absent du plan : T14 et T15** |
| I | Inversion bidirectionnelle ou homoglyphes dans les noms | Affichage en `<bdi>` ; seul le propriétaire voit ses données en 2.1 | Faible, comme D6 de `drive.md` |
| D | Fichier piégé : lignes immenses, milliers de propriétés, photo énorme, vCard 2.1 aux jeux de caractères exotiques | 10 Mio ; 5 000 objets ; lots de 500 (`maxObjectsInSet`) ; photo de plus de 1 Mio refusée ; analyse par Stalwart (Rust) ; réponse JMAP plafonnée à 5 Mio (un `parse` de 10 Mio doit échouer proprement) | Tâches 8 et 9. Fichier malformé → 422, rien importé |
| D | Récurrence explosive (voir F1) | — | **Absent du plan : T13** |

## Isolation multi-tenant : synthèse

Exigence (contraintes globales du plan) : chaque route renvoie 404 à Bob (autre tenant) et à Carol (même tenant). En DAV, le mot de passe de Bob reçoit 403 ou 404 sur les URL d'Alice. Bob et Carol n'apprennent rien d'Alice.

| Chemin | Bob | Carol | Preuve |
|---|---|---|---|
| Routes REST `calendar`, `contacts`, `app-passwords` | 404 | 404 | Tâches 6, 7, 9 et 11 ; T26 (corps identiques) |
| `accountId` d'autrui dans un `methodCall` | refusé par `mail` | refusé par `mail` | Tâche 5 |
| `PROPFIND` `/dav/cal/` et `/dav/card/` d'Alice | 403 ou 404 | idem | Contrat, fait 3 ; tâche 12 |
| Racines DAV, `Principal/query` | rien | rien | Contrat, fait 3 |
| `principal-property-search`, `principal-match` | **non testé** | **non testé** | T6 |
| Disponibilités (JMAP et VFREEBUSY CalDAV) | **test à vide** | **test à vide** | T1 |
| iTIP interne (participant local) | **non testé** | **non testé** | T2 |
| `ACL`, `shareWith` | **non testé** | **non testé** | T3 |
| `COPY` et `MOVE` vers autrui | **non testé** | **non testé** | T4 |
| Unicité des UID | **non testé** | **non testé** | T5 |
| `/dav/pal/<Alice>/` | 207/403 sans propriété (oracle accepté) | idem | Contrat, fait 3 ; T19 |
| Secret de Bob avec l'identifiant d'Alice | **non testé** | **non testé** | T7 |
| `mail.accounts` | RLS forcée, `assertRlsCoverage` | même tenant : protégé par la liaison au jeton seulement | Tâche 5 |

Toute la suite d'isolation (tâche 5 et contrat de la tâche 3) est rejouée à chaque montée de version de Stalwart, dans `stalwart.yml` (D-67).

## Oracle d'existence du principal DAV (D-68)

**Constat.** Une requête authentifiée `PROPFIND /dav/pal/<compte>/` sur le compte d'un autre utilisateur répond :
- 207 avec un 403 interne, sans propriété, si le compte existe ;
- 404 sinon.

**Qui peut interroger.** Tout détenteur d'un mot de passe d'application valide de l'instance, **quel que soit son tenant**, puisque Stalwart n'en a pas. `core` aussi, sans intérêt. La réponse à une requête anonyme est à vérifier (T19).

**Ce qu'il faut connaître.** Le nom du compte, `<userId>@<domaine technique>` :
- le domaine technique est public : il figure dans les réglages DAV de chaque utilisateur ;
- le `userId` est un UUID d'`identity` (`newId()`, UUIDv7 : 74 bits aléatoires). On ne peut pas le deviner, même en connaissant la date de création.

**Qui connaît le `userId` d'un autre** :
- en 2.1 :
  - personne, par l'interface : `GET /me` ne renvoie que le sien, et le drive n'a pas de partage ;
  - l'opérateur, par les journaux de Stalwart ;
  - le worker, par l'outbox ;
- demain :
  - **partage du drive (1.8)** et sélecteur de membres : Carol verra les identifiants des membres de son tenant ;
  - annuaire ou SCIM, chat ;
  - et surtout **2.2**, si l'identifiant DAV devient l'adresse lisible (arbitrage E6). Le nom deviendrait alors devinable.

**Ce que l'oracle révèle.** Seulement qu'un compte Stalwart existe pour cet identifiant, c'est-à-dire que l'utilisateur a déjà ouvert l'agenda ou les contacts (comptes créés à la demande). Il ne révèle ni le tenant, ni les données, ni les propriétés.

**Avis.** L'acceptation **tient en 2.1** : gravité faible. Elle repose sur les conditions suivantes, toutes vérifiables :
1. Le nom de compte ne dérive jamais d'une donnée devinable. Preuve : T17, l'émetteur refuse tout `sub` hors de `^<uuid>@<domaine>$`.
2. Le 207 ne contient aucune propriété. Preuve : test de contrat existant (« returns no property of Bob's principal »), rejoué à chaque montée de version. Une régression qui laisse sortir une propriété est **bloquante**.
3. La requête anonyme ne distingue pas un compte existant d'un compte inexistant. Preuve : T19. Si ce n'est pas le cas, l'oracle devient non authentifié et l'acceptation tombe : il faudra alors filtrer `/dav/pal/<autre>/` au proxy.
4. Décision à reprendre :
   - avant la 2.2 si l'identifiant DAV ou le nom du compte devient l'adresse e-mail. L'existence d'une adresse sera alors de toute façon observable par SMTP : l'oracle n'apprendra rien de plus, mais l'appréciation doit être consignée ;
   - avant la 1.8 (identifiants visibles dans le tenant) ;
   - avant tout utilisateur tiers.

## Mots de passe d'application : cycle de vie

- **Création** (D-62, D-68) :
  - authentification de moins de 10 minutes ;
  - jeton à trois portées, 60 s ;
  - permissions `Replace` limitées au DAV agenda et carnets ;
  - libellé de 64 caractères au plus, affiché comme du texte ;
  - 10 créations par heure, 20 mots de passe au plus.
- **Secret** :
  - réponse unique, `no-store` ;
  - jamais stocké par NewGate ;
  - motif `app_` suivi de 36 caractères masqué dans les journaux de `core`.

  Le presse-papiers et l'affichage à l'écran restent un risque résiduel (R8).
- **Révocation** : 401 à la requête suivante (fait 4, tâches 6 et 12). Révoquer n'exige pas d'authentification récente : cela réduit les droits.
- **Changement du mot de passe Keycloak** (après compromission) : il ne révoque pas les mots de passe d'application. La page « Synchronisation » le dit et propose « Tout révoquer » (D-119).
- **Restauration** : elle ressuscite les mots de passe révoqués après la sauvegarde (G6, T24).

## Limitation de débit et bannissement

| Où | Règle | Preuve |
|---|---|---|
| `core`, par IP | 1 200 par minute, IPv6 par /64, `X-Forwarded-For` seulement depuis `NEWGATE_TRUSTED_PROXIES` (D-51) | Phase 1.2 |
| `core`, par utilisateur | 300 écritures par minute (`calendar` et `contacts`) ; 10 imports par heure ; 10 créations de mots de passe par heure | Tâche 6 : 11e création → 429. **T12** pour les écritures et les imports |
| Stalwart, échecs d'authentification DAV | Bannissement par IP ; IP cliente lue derrière le proxy de confiance seulement ; adresses de `core` jamais bannies (D-63). 100 par heure, puis une heure de refus (D-118) | **T9** |
| Chemin DAV | 10 requêtes par seconde et par adresse au proxy en continu, 600 d'avance, 32 à la fois (des salves séparées de 2 s dépassent ce débit) ; pas de limite par utilisateur ; quotas d'objets de Stalwart ; taille des corps au proxy | `stalwart.test.ts` ; point ouvert G4 |

- **En dev**, `core`, Caddy et les tests arrivent tous de `127.0.0.1`. Un bannissement couperait tout : le plan de dev doit exempter `127.0.0.1` ou couper le bannissement, et le dire dans `docs/dev/environnement.md`.
- **Bannissements persistants.** Stalwart les conserve, même après un redémarrage, jusqu'à leur fin (D-118). Ceux d'avant D-118 n'en ont pas : `docs/ops/instance.md`.

## Cycle de vie des comptes

- **Ce qui marche déjà.** Un utilisateur désactivé dans `identity` perd l'accès web (T10). Un utilisateur désactivé dans Keycloak perd l'accès web à l'expiration de son jeton d'accès.
- **`account.sh disable` coupe tout** (D-119) : Keycloak, `identity`, puis le compte Stalwart et ses mots de passe d'application. Essayé avec les vrais services dans la répétition de restauration (`rehearseAccountCut`).
- **Désactivé ou supprimé seulement dans Keycloak** : coupé de même par `account.sh sync`, toutes les 15 minutes. D'ici là, ses mots de passe d'application ouvrent encore.
- **Mot de passe Keycloak changé** : les mots de passe d'application restent valables. La page « Synchronisation » le dit et propose « Tout révoquer ».
- **Ce qui ne marche pas encore.** Un utilisateur supprimé laisse aussi toutes ses données dans Stalwart (effacement RGPD non assuré).
- **Pourquoi c'est accepté.** Sur l'instance personnelle, Francis est le seul utilisateur (R5).
- **Préalable à tout utilisateur tiers.** Il faut :
  - suspendre le compte Stalwart et révoquer ses mots de passe d'application quand l'utilisateur est désactivé (fait, D-119) ;
  - effacer le compte quand l'utilisateur est supprimé ;
  - prouver les deux par un test : utilisateur désactivé → DAV 401 dans le délai annoncé ; utilisateur supprimé → compte Stalwart absent.

## Incohérences du plan à trancher

1. **Réseaux de Stalwart (G1)** :
   - D-66 cite `db`, `groupware` et `edge` ;
   - la tâche 13 exige « Stalwart ni sur `edge` » et « seul `core` partage `groupware` » ;
   - or Traefik doit joindre Stalwart pour `dav.<domaine>`.

   Mettre Stalwart sur `edge` le rendrait joignable en entier par les autres stacks : JMAP, API d'administration, `/dav/file/`, `/jmap/session` anonyme, sans la liste blanche (I4 de `instance.md`). Il aurait aussi une sortie vers Internet. Recommandation : un réseau dédié `internal: true` partagé par Traefik et Stalwart seuls, puis le test T21.
2. **Test unitaire « une seule portée »** (tâche 5) : il contredit D-68. Il faut l'adapter, et prouver que la combinaison à trois portées n'est atteignable que par `createAppPassword` (T17).
3. **Quota de 1 Gio par compte** : D-66 l'annonce encore, alors que D-68 l'a retiré. Le texte de D-66 est à corriger.
4. **Test de contrat des disponibilités** : il passe à vide, car Bob n'a aucun événement (T1).
5. **Bannissement et proxy de confiance** : exigés par D-63 ; réglés par D-71 et D-118 (G2).
6. **`mail.accounts`** : la clé primaire `user_id` ne commence pas par `tenant_id`, contrairement à la règle de catalogue de `drive.md`. Le risque est faible, car `user_id` est unique sur toute l'instance et jamais choisi par le client, mais l'écart doit être documenté. Sinon, utiliser `(tenant_id, user_id)` (G13).

## Tests absents du plan

Gravité selon l'impact si la menace se réalise. « Bloquant » : à écrire avant la fusion de la PR B.

| # | Gravité | Fichier | Assertion |
|---|---|---|---|
| T1 | Critique, bloquant | `modules/mail/test/isolation.int.test.ts` | Bob a un événement dans la fenêtre ; `Principal/getAvailability` d'Alice sur Bob et `POST` VFREEBUSY CalDAV d'Alice nommant Bob ne renvoient aucune période ni aucune donnée de Bob |
| T2 | Critique, bloquant | `modules/mail/test/isolation.int.test.ts` | Un événement d'Alice (JMAP et `PUT` CalDAV) avec `ATTENDEE` égal au compte de Bob ou de Carol n'apparaît dans aucun agenda ni aucune boîte de réception de planification de Bob ou de Carol |
| T3 | Critique, bloquant | `modules/mail/test/isolation.int.test.ts` | `ACL` d'Alice accordant sa collection au principal de Bob → 403, et le `PROPFIND` de Bob reste à 403 ou 404 ; `Calendar/set` et `AddressBook/set` avec `shareWith` → `forbidden` |
| T4 | Élevé, bloquant | `modules/mail/test/isolation.int.test.ts` | `COPY` et `MOVE` d'Alice avec `Destination` dans `/dav/cal/<Bob>/default/` → 403 ou 404, et aucune ressource créée chez Bob |
| T5 | Élevé, bloquant | `modules/mail/test/isolation.int.test.ts` | Bob importe l'UID X ; Alice importe le même UID X → `created=1`, `skipped=0` |
| T6 | Élevé, bloquant | `modules/mail/test/isolation.int.test.ts` | `REPORT` `principal-property-search` (sur le nom d'affichage et l'adresse) et `principal-match` d'Alice ne renvoient ni le compte ni le `userId` de Bob |
| T7 | Élevé, bloquant | `tools/compat/dav/sync.int.test.ts` | Basic avec le mot de passe Keycloak d'Alice → 401 ; secret de Bob avec l'identifiant d'Alice → 401 ; jeton d'accès Keycloak en Bearer → 401 |
| T8 | Élevé, bloquant | `tools/devstack/checks.test.ts` et recette manuelle Traefik (`curl --path-as-is`) | Sur `dav.<domaine>`, `/dav/cal/../../jmap/session`, `/dav/cal/%2e%2e/%2e%2e/jmap/session`, `/dav/cal/..%2f..%2fjmap/`, `//jmap/`, `/dav/file/`, `/admin` et `/api/` → 404 du proxy |
| T9 | Élevé | `packages/testing/src/stalwart-ban.int.test.ts` | N échecs DAV derrière le proxy avec l'IP cliente A → A refusée, l'IP B servie, et `core` toujours servi ; A revient une fois le temps passé. (Joindre Stalwart sans passer par le proxy : fermé par D-71, `pnpm ops:rehearse`) |
| T10 | Élevé | `modules/calendar/test/calendar.int.test.ts`, `modules/contacts/test/contacts.int.test.ts`, `modules/mail/test/app-passwords.int.test.ts` | Chaque route → 401 sans jeton, et 403 `account-disabled` pour un compte `identity` désactivé |
| T11 | Moyen | `modules/mail/test/app-passwords.int.test.ts` | Jeton sans `auth_time` → `401 /problems/reauthentication-required` |
| T12 | Moyen | `modules/calendar/test/calendar.int.test.ts`, `modules/calendar/test/import.int.test.ts`, `modules/contacts/test/import.int.test.ts` | 301e écriture dans la minute → 429 `rate-limited` avec `Retry-After` ; 11e import dans l'heure → 429 |
| T13 | Élevé | `modules/calendar/test/calendar.int.test.ts` | Un événement `FREQ=SECONDLY` sans fin (importé, puis posé en DAV), puis `GET occurrences` sur 62 jours → réponse bornée ou erreur RFC 9457 en moins de 5 s ; `core` et Stalwart répondent encore |
| T14 | Moyen | `modules/calendar/test/import.int.test.ts`, `modules/contacts/test/import.int.test.ts`, `modules/mail/test/app-passwords.int.test.ts` | Un marqueur placé dans le titre, la note ou le lieu (import réussi ou en échec) est absent des journaux de `core`, des réponses d'erreur et de la sortie de Stalwart ; aucun `eyJ` ni `app_` dans ces journaux |
| T15 | Moyen | `modules/mail/test/mail.int.test.ts` | La charge de `mail.account.provisioned` a exactement les clés `['userId']` |
| T16 | Moyen | `tools/devstack/checks.test.ts` et `tools/ops/stack/render.test.ts` | `https://newgate.localhost/internal/stalwart-oidc/jwks.json` ne renvoie pas le JWKS ; aucune règle Traefik ne route `/internal` |
| T17 | Moyen | `modules/mail/src/infra/token-issuer.test.ts` | `sub` hors de `^<uuid>@<domaine>$` → erreur ; une combinaison de portées hors de `createAppPassword` → erreur ; `ContactCard/*` avec la portée `calendars` → refusé avant l'envoi |
| T18 | Moyen | `packages/testing/src/stalwart.int.test.ts` (contrat) | Un jeton signé avec `roles`, `groups` ou la portée `full` n'ouvre pas l'API d'administration ; `x:ApiKey/set` avec la portée `security` → refusé ; un mot de passe d'application ne permet pas d'obtenir un jeton OAuth de Stalwart |
| T19 | Moyen | `packages/testing/src/stalwart.int.test.ts` (contrat) | `PROPFIND` anonyme sur `/dav/pal/<compte existant>/` et sur `/dav/pal/<compte inexistant>/` → même statut et même corps |
| T20 | Moyen | tests des composants `apps/web/src/apps/contacts/`, `apps/web/e2e/contacts.e2e.ts` et `apps/web/e2e/calendar.e2e.ts` | Un e-mail `javascript:alert(1)` donne un `href` qui commence par `mailto:` et dont la valeur est encodée ; une `PHOTO` par URL et un `ATTACH` vers un serveur témoin ne déclenchent aucune requête du navigateur |
| T21 | Moyen | `tools/ops/stack/render.test.ts`, `tools/ops/stack/deploy.test.ts`, `pnpm ops:rehearse` | Le service `stalwart` n'a aucune variable `STALWART_RECOVERY_*` ; ses réseaux de la stack sont `internal: true` et `proxy`, externe, est exigé interne par `deploy.sh` (D-71) ; la répétition prouve qu'aucun voisin du réseau partagé ne le joint et qu'il n'a pas de sortie Internet ; le routeur `newgate-dav` a une limite de corps et `accessLogs=false` |
| T22 | Moyen | `tools/devstack/stalwart.test.ts` et `tools/ops/stack/deploy.test.ts` | Le rôle `stalwart` ne peut pas se connecter à la base `newgate` ; `ng_drive` ne peut pas se connecter à la base `stalwart` |
| T23 | Faible | `tools/devstack/checks.test.ts` | `OPTIONS` avec un `Origin` étranger sur l'hôte `dav` → aucun `Access-Control-Allow-Origin` |
| T24 | Moyen | `tools/ops/rehearsal/scenario.ts` | Un mot de passe révoqué après la sauvegarde et rouvert par la restauration est signalé ; l'étape de révocation du runbook le referme |
| T25 | Faible | `packages/testing/src/stalwart.int.test.ts` (contrat) | Un `PROPFIND` avec `DOCTYPE` et des entités (externes ou en expansion) → refusé ou non expansé ; le serveur répond encore |
| T26 | Moyen | `modules/calendar/test/calendar.int.test.ts` et `modules/contacts/test/contacts.int.test.ts` | La 404 sur l'identifiant d'un objet d'Alice, vue par Bob, a le même corps (hors `x-request-id`) que la 404 sur un identifiant inexistant |
| T27 | Moyen | `modules/calendar/test/calendar.int.test.ts` | `calendarId` ou `addressBookId` contenant `/` ou `~` → 400 avant tout appel JMAP |
| T28 | Faible | configuration du lint de `apps/web` et de `packages/ui` | `dangerouslySetInnerHTML` est une erreur de lint |
| T29 | Moyen | `tools/compat/dav/sync.int.test.ts` | Un événement posé en DAV avec un titre de 1 Mio, 10 000 propriétés `X-*` et un `TZID` inconnu → `GET` web sans 500, et réponse bornée |
| T30 | Faible | `tools/devstack/stalwart.test.ts` | Le plan rendu a un traceur au niveau `info` ou plus haut, jamais `debug` ni `trace`, et la tâche planifiée `backup` est coupée ou documentée |

## Risques résiduels acceptés

| # | Risque | Justification | Jusqu'à quand |
|---|---|---|---|
| R1 | Isolation entre comptes purement applicative dans Stalwart : ni tenant ni RLS ; un défaut de Stalwart serait une fuite entre tenants | Choix D-59 : Enterprise exclu (D-18) ; fonctions transverses coupées et testées ; suite rejouée à chaque version | Avant l'ouverture SaaS multi-tenant : décision à reprendre (G7) |
| R2 | Oracle d'existence `/dav/pal/` | Nom de compte non devinable ; aucune propriété ne sort ; authentification requise (à prouver par T19) | 1.8, 2.2 ou premier tiers |
| R3 | Le dernier écrivain gagne, propriété par propriété | JMAP n'a pas d'ETag par objet (D-58) ; intégrité, pas confidentialité | Retour de la tournée |
| R4 | Rejeu d'un jeton dérivé pendant 60 s sur `groupware`, en HTTP | Réseau interne réservé à `core` et Stalwart, sur le même hôte | Plusieurs hôtes |
| R5 | Utilisateur désactivé qui garde le DAV | Un seul utilisateur | Premier tiers (préalable) |
| R6 | Place bornée par compte (D-120) ; sur le DAV, limite par adresse et non par utilisateur | Un seul utilisateur ; quotas d'objets ; alerte de place ; Netbird | Premier tiers (préalable) |
| R7 | Noms de compte et IP dans les journaux de Stalwart | Nécessaire à l'exploitation ; aucun contenu au niveau `info` | Rétention à fixer avec l'agent `juridique` (G10) |
| R8 | Secret visible à l'écran et dans le presse-papiers | Saisie à la main sur un téléphone (US-2.1.10) | — |
| R9 | HTTP en clair entre Traefik, `core` et Stalwart | Même hôte (comme `instance.md`) | Plusieurs hôtes |
| R10 | Une restauration ressuscite des mots de passe révoqués | Étape du runbook (G6) | — |
| R11 | Pas d'audit des créations, révocations, imports et suppressions | D8 ; un seul utilisateur | Module `audit` |
| R12 | En dev : Stalwart en réseau hôte (`127.0.0.1:18090`), émetteur statique sur `127.0.0.1:18091` (D-69), téléchargement de `webui.zip` en mode récupération | Poste de développement ; aucune donnée réelle | — |

## Préalables avant tout utilisateur tiers

1. Cycle de vie des comptes : suspension, révocation et effacement, avec leurs tests (G3).
2. Réseaux de Stalwart : aucun accès direct par les autres stacks, aucune sortie Internet (G1, T21), puis I4 et I5 de `instance.md`.
3. Bannissement configuré et prouvé : IP cliente derrière le proxy, `core` jamais banni (G2, T9).
4. Ressources : ~~quota disque par compte~~ (fait, D-120), limite de corps et limite par utilisateur sur le chemin DAV (G4).
5. Tests T1 à T8 verts et rejoués à chaque version.
6. Module `audit` : création et révocation des mots de passe, imports, suppressions en masse (G8).
7. Procédure de rotation de la clé ES256 (G5).
8. Rétention des journaux de Stalwart et des journaux de Traefik sur `dav` (G10, agent `juridique`).
9. Réévaluation de l'oracle (R2) et du modèle d'isolation (R1, G7).
10. Préalables existants : W1 (BFF), I1 (chiffrement au repos), I2 (sauvegarde hors site), D8.

## À revérifier à chaque montée de version de Stalwart

Tout ce qui suit passe par `stalwart.yml` (contrat et isolation) avant la publication de l'image. Un test qui casse rouvre la décision liée.

- **Jetons** (D-61, D-68) :
  - refus sans portée, avec une autre audience ou expiré ;
  - cloisonnement par portée ;
  - noms complets des portées ;
  - effet des revendications supplémentaires (T18).
- **Isolation** :
  - suite complète T1 à T6 et fait 3 ;
  - forme exacte de l'oracle `/dav/pal/` (aucune propriété dans le 207) ;
  - réponse anonyme (T19).
- **Rôle `user`** : noms des permissions de la liste blanche. Une permission renommée peut disparaître sans bruit, ou une nouvelle fonction peut arriver sans permission dédiée. Il faut aussi vérifier que l'application du plan échoue sur une clé inconnue (à vérifier).
- **Nouvelles surfaces** : nouveaux chemins sous `/dav/` ou à la racine ; nouvelles fonctions activées par défaut (Exchange, partage, planification) ; écouteurs créés par défaut.
- **Mots de passe d'application** :
  - permissions `Replace` respectées ;
  - JMAP et `/dav/file/` refusés ;
  - 401 dès la révocation ;
  - **format du secret** (motif de masquage).
- **Sorties réseau** :
  - téléchargement de l'interface web ;
  - nouvelle télémétrie ou vérification de version ;
  - URL de règles ;
  - appels à `license.stalw.art` ;
  - contrôle `LicenseRef-SEL` et `enterprise`.
- **Journaux** : rien de nouveau au niveau `info` (contenu, en-têtes `Authorization`, secrets).
- **Import** : fidélité de `parse`, comportement des UID en double, immuabilité de `method`, `maxObjectsInSet`, `maxSizeRequest`.
- **Ressources** : bornes de l'expansion des récurrences (T13) ; mémoire au repos ; tâches planifiées par défaut.
- **Bannissement et proxy de confiance** : vérifiés (T9, fait 59).
- **Données** : format de stockage. Une compilation sans `enterprise` a un format propre (D-59). Faire une sauvegarde et une répétition de restauration avant chaque montée.
- **Avis de sécurité amont** et vulnérabilités des crates (SBOM de l'image).

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| G1 | ~~Réseaux de Stalwart en production contradictoires~~ | Levé (D-71) | Réseau dédié interne `newgate-proxy` ; contrôle par `deploy.sh` ; voisin et sortie Internet vérifiés par la répétition |
| G2 | Bannissement d'IP et proxy de confiance absents de `plan.ndjson.tmpl` ; risque de bannir Traefik ou `core` ; en dev, tout vient de `127.0.0.1` | Élevé | **Fermé** : D-71 (proxy), D-118 (bannissement), T9 |
| G3 | Cycle de vie : compte Stalwart non effacé (suspension et « Tout révoquer » : faits, D-119) | Élevé (borné à l'instance personnelle) | Préalable à tout tiers |
| G4 | ~~Place de chaque boîte~~ (bornée, D-120 ; la file d'attente du mail ne l'est pas, voir `mail.md`) ; sur le DAV, limite par adresse et non par utilisateur ; pas de limite par utilisateur sur `occurrences` ; `CONNECTION LIMIT` du rôle `stalwart` | Moyen | Limite de corps sur `dav` en tâche 13 ; le reste avant tout tiers (droit d'usage en 2.2) |
| G5 | Rotation de la clé ES256 : aucune procédure ; cache du JWKS par Stalwart à vérifier | Moyen | Runbook avant tout tiers, avec un test : ancien `kid` retiré → refusé |
| G6 | La restauration rouvre les mots de passe révoqués après la sauvegarde | Moyen | Tâche 13 : étape de `docs/ops/restauration.md` ; T24 |
| G7 | Isolation purement applicative dans Stalwart pour un SaaS multi-tenant | Élevé (structurel) | Décision à reprendre avant l'ouverture SaaS : surveillance des avis amont, suite d'isolation élargie, voire une instance Stalwart par tenant pour les offres sensibles |
| G8 | Aucun audit des mots de passe d'application ni des imports | Moyen | Module `audit` (D8) |
| G9 | `CONNECT` reste accordé à `PUBLIC` sur la base `newgate` ; la base `stalwart` doit être fermée comme `keycloak` | Moyen | Tâche 4 (`20-stalwart-db.sh`) et bootstrap ; T22 |
| G10 | Rétention des journaux de Stalwart et de Traefik (`dav`) : noms de compte et IP | Faible | Agent `juridique`, avant tout tiers |
| G11 | `maxApiKeys: 1` sans usage prévu | Faible | Passer à 0 si Stalwart l'accepte ; T18 |
| G12 | Oracle d'existence `/dav/pal/` | Faible | Réévaluation en 1.8 et 2.2 |
| G13 | Clé primaire de `mail.accounts` sans `tenant_id` en tête | Faible | Tâche 5 : `(tenant_id, user_id)` ou exception documentée |
| G14 | Tâche planifiée `backup` de Stalwart : destination inconnue | Faible | Tâche 13 : coupée ou confinée ; T30 |
| G15 | `curl` présent dans l'image pour la sonde de santé | Faible | Sonde par le binaire, ou image sans `curl`, au prochain durcissement |
