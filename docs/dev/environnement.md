# Environnement de développement

La pile locale fait tourner les services tiers de NewGate (base de données, cache, stockage, identité, courriel) derrière `https://*.newgate.localhost`. Tout est décrit dans `infra/compose/dev.yml`.

## Prérequis

- `qpdf` (`sudo apt install qpdf`) : mot de passe d'un PDF dans Fichiers (D-115), et ses tests.
- Docker avec Compose v2 ou plus récent (`docker compose version`).
- Node.js 24 et pnpm (`corepack enable`), puis `pnpm install` à la racine.
- Le port 443 libre sur `127.0.0.1`. Sinon, choisir un autre port : `export NEWGATE_HTTPS_PORT=8443` avant toutes les commandes ci-dessous. Les URL deviennent alors `https://newgate.localhost:8443`, etc.
- Les ports `127.0.0.1` 465, 587 et 993 (mail), 9980 (Collabora, si démarré), 2019 (administration de Caddy), 3000 (`core`), 5173 (Vite), 18080 (Keycloak), 18025 (Mailpit) et 18333 (S3) libres.
- **Réseau hôte de Docker** : Caddy tourne en `network_mode: host` pour joindre `core` et Vite, lancés sur l'hôte (D-39). C'est natif sous Linux. Sous Docker Desktop (macOS, Windows), l'activer dans Settings → Resources → Network → « Enable host networking ».

## Commandes

| Commande | Effet |
|---|---|
| `pnpm dev:infra` | Démarre la pile, attend que chaque service soit prêt, prépare la base (`pnpm db:bootstrap`), installe les modules (`pnpm db:migrate`), exporte la CA de Caddy, crée les tenants de démonstration (`pnpm db:seed`), puis prépare Stalwart : base `stalwart`, plan appliqué en mode récupération, service démarré (`tools/devstack/stalwart.ts`). Relançable sans risque. |
| `pnpm dev:office` | Démarre l'éditeur Office (Collabora), facultatif : crée sa clé de preuve au premier lancement, puis attend qu'il soit sain. À lancer après `pnpm dev:infra`. Image de 1,9 Go et jusqu'à 1,5 Go de mémoire : voir « Collabora ». |
| `pnpm dev:infra:check` | Vérifie chaque service et affiche `✓` ou `✗` par vérification. Code de sortie 1 si une seule échoue. L'éditeur n'est contrôlé que si `pnpm dev:office` l'a démarré ; sinon une ligne le signale. S'il est tombé depuis, la vérification échoue. `pnpm dev:infra:check --office` le rend obligatoire. |
| `pnpm dev:infra:down` | Arrête la pile, Stalwart et Collabora compris. Les données sont conservées (volumes Docker). |
| `pnpm db:migrate` | Provisionne et migre les modules du socle (`tenancy`, `identity`, `authz`) en `newgate_owner`. Idempotent ; lancé par `pnpm dev:infra`. |
| `pnpm db:bootstrap` | Prépare la base `newgate` (rôles `newgate_owner` et `newgate_backup`, durcissement). Idempotent. |
| `pnpm db:seed` | Crée le tenant de chaque organisation de démonstration et écrit son identifiant dans l'attribut `newgate_tenant_id` de ses membres. Ouvre la création d'adresses à Acme (`infra/compose/.local/mail-open-to`, lu par `pnpm dev:core` au démarrage). Idempotent. |
| `pnpm dev:core` | Lance l'API (`apps/core`) sur `http://127.0.0.1:3000`, rechargée à chaque modification. |
| `pnpm dev:worker` | Lance le worker (`apps/worker`), qui lit l'outbox de chaque module. |
| `pnpm dev:web` | Lance l'interface web (`apps/web`, Vite) sur `127.0.0.1:5173`, servie par Caddy sur `https://newgate.localhost`, avec rechargement à chaud. |
| `pnpm e2e` | Construit l'interface et lance les parcours Playwright (`apps/web/e2e/`) contre la pile : connexion, shell, langue, clavier, déconnexion, accessibilité (axe), CSP. Démarre `core` et `vite preview` s'ils ne tournent pas déjà. Prérequis : `pnpm dev:infra`, **`pnpm dev:worker` dans un autre terminal** (sans lui, `antivirus.e2e.ts` n'obtient jamais de verdict : les fichiers restent « Analyse en cours »), et une fois `pnpm --filter @newgate/web exec playwright install chromium`. Arrêter `pnpm dev:web` avant : sinon le serveur de dev (CSP assouplie) est réutilisé et le test de CSP échoue. |
| `pnpm dev:realm:reset` | Supprime le realm `newgate`, redémarre Keycloak (qui réimporte `realm-newgate.json`), puis relance `pnpm db:seed`. Les autres données sont conservées. |

### Plafond de CPU et de mémoire

`pnpm check`, `test`, `test:mail`, `test:office`, `test:stalwart`, `e2e`, `e2e:office`, `dav:sync` et `ops:rehearse` passent par `tools/limits/run.ts` : 90 % des processeurs et 90 % de la mémoire disponible au lancement, sans échange sur disque (portée `systemd-run`). Le nombre de processus de test suit la mémoire disponible. Une commande qui dépasse la mémoire est tuée, pas le reste du poste.

- Chaque conteneur démarré par `@newgate/testing` a son propre plafond (2 processeurs, 1 Gio) : Docker échappe à la portée systemd. Les conteneurs de la pile de dev (sauf Collabora, 1,5 Gio) et de `ops:rehearse` ne sont pas plafonnés.
- Pour une autre commande lourde : `pnpm exec tsx tools/limits/run.ts '<commande>'`.
- Sans systemd, seul le parallélisme est borné. En CI, aucun plafond.

### Remise à zéro

Pour repartir de données vierges (base, Keycloak, agendas et contacts, fichiers S3, CA de Caddy, clé de l'émetteur des jetons dérivés, clé de preuve de l'éditeur) :

```sh
docker compose -f infra/compose/dev.yml --profile stalwart --profile office down --volumes
rm -rf infra/compose/.local
pnpm dev:infra
```

Keycloak n'importe `infra/services/keycloak/realm-newgate.json` que si le realm `newgate` n'existe pas encore. Pour réimporter le realm après l'avoir modifié, lancer `pnpm dev:realm:reset`. Les comptes de démonstration sont recréés avec de nouveaux identifiants ; les anciens tenants restent en base, sans membre.

## Services

| Service | URL ou adresse | Rôle |
|---|---|---|
| Interface web et API | https://newgate.localhost | `/api/*` → `core` (`127.0.0.1:3000`), le reste → Vite (`127.0.0.1:5173`). Si Vite est arrêté : page d'attente. Si `core` est arrêté : `/api/*` répond 503 en `application/problem+json` |
| Keycloak | https://auth.newgate.localhost | Identité (OIDC), realm `newgate` |
| Mailpit | https://mail.newgate.localhost | Boîte de réception de tous les courriels envoyés en développement |
| S3 (SeaweedFS) | https://s3.newgate.localhost | Stockage objet, en adressage par chemin (`forcePathStyle`). Les contenus du drive sont dans le bucket `newgate-dev`, créé par `pnpm db:seed`, sous `t/{tenant}/drive/{blob}` |
| PostgreSQL 18 | `127.0.0.1:54320`, base `newgate` | Données des modules |
| Valkey | `127.0.0.1:63790` | Cache, files, verrous |
| SMTP (Mailpit) | `127.0.0.1:1025` | Envoi de courriels de test |
| CalDAV et CardDAV (Stalwart) | https://dav.newgate.localhost | Clients tiers (Thunderbird, DAVx⁵) avec un mot de passe d'application. Seuls `/dav/cal/`, `/dav/card/`, `/dav/pal/`, `/.well-known/caldav` et `/.well-known/carddav` atteignent Stalwart ; le reste répond 404 (D-63). `https://newgate.localhost/.well-known/caldav` et `carddav` redirigent ici |
| Origine de contenu (webmail et aperçus) | https://content.newgate.localhost | D-77 et D-94 : `/m/<ticket>`, `/a/<ticket>` et `/d`, servis par `core`, et les pages de visionneuse sous `/v/` (voir « Visionneuse ») ; le reste répond 404. Ouvrir une fois `https://newgate.localhost` avec la CA de Caddy importée suffit, les deux hôtes ont la même CA |
| Éditeur Office (Collabora), si démarré | https://office.newgate.localhost | Seuls `cool.html`, ses fichiers sous `/browser/<empreinte>/`, et la copie du document ouvert atteignent Collabora, et la WebSocket `/cool/ws` y passe par `core` (D-128 : `pnpm dev:core` doit tourner) ; le reste répond 404 (D-85). Accès direct : `http://127.0.0.1:9980` |
| Antivirus (`clamd`) | `127.0.0.1:13310` | ClamAV (D-88) avec les **signatures de test** du dépôt, jamais celles de la CI ni d'une instance. Protocole `INSTREAM`, sans Caddy. Appelé par le worker (`pnpm dev:worker`, `NEWGATE_CLAMD_URL`) |
| Stalwart, accès direct | `http://127.0.0.1:18090` | Amont de Caddy ; `core` y appelle JMAP avec des jetons dérivés (D-60, D-61) |
| Émetteur des jetons dérivés | `http://127.0.0.1:18091` | Découverte et JWKS statiques servis par Caddy, lus par Stalwart à son démarrage (D-69) |

`core` et le worker, lancés sur l'hôte, joignent S3 directement par `http://127.0.0.1:18333` (variables `NEWGATE_S3_*` posées par `tools/devstack/dev-env.ts`). La taille maximale d'un fichier téléversé vaut 20 Gio par défaut (`NEWGATE_DRIVE_MAX_UPLOAD_BYTES` pour `core` ; le Caddyfile de dev a la même valeur par défaut) ; l'envoi d'une pièce jointe de mail (`/api/v1/email/attachments`) ou d'un lot d'import accepte 50 Mio, les imports `.ics` et `.vcf` 10 Mio, les autres routes de l'API 1 Mio au plus.

Les ports ne sont ouverts que sur `127.0.0.1`. Il n'y a pas de port 80 : tout passe en HTTPS. Keycloak, Mailpit et SeaweedFS sont aussi publiés en HTTP sur `127.0.0.1:18080`, `:18025` et `:18333` : ce sont les amonts de Caddy. Passer par les URL `https://` ci-dessus, seules connues de Keycloak et des clients OIDC.

### Stalwart (agenda et contacts)

Stalwart tourne sous le profil Compose `stalwart` : `pnpm dev:infra` le démarre seulement après avoir créé sa base et appliqué son plan. Son image est celle que publie le workflow `stalwart.yml`, épinglée par empreinte (`PUBLISHED_STALWART_IMAGE` dans `packages/testing/src/stalwart.ts`, même valeur dans `infra/compose/dev.yml`). Pour éprouver une nouvelle version construite localement (`pnpm images:build stalwart`, longue compilation Rust), poser `NEWGATE_STALWART_IMAGE=newgate-stalwart:local`.

- **Base** : rôle et base `stalwart` sur le Postgres de la pile (mot de passe `dev-stalwart-db-password`, variable `NEWGATE_STALWART_DB_PASSWORD`), fermée aux autres rôles. La configuration de démarrage est `infra/services/stalwart/config.json` ; le reste vient du plan `infra/stalwart/plan.ndjson.tmpl` (D-66), rendu pour le dev par `devStalwartPlan()`.
- **Comptes** : `<userId>@dav.newgate.localhost`, créés au premier jeton dérivé.
- **Clé de l'émetteur** : `infra/compose/.local/stalwart-issuer/signing-key.json`, créée au premier `pnpm dev:infra` et gardée ensuite. Stalwart ne relit la clé publique qu'à son démarrage (D-69) : après avoir remplacé ou supprimé ce fichier, relancer `pnpm dev:infra`, qui réécrit les documents publics et redémarre Stalwart.
- **Bannissements** : Stalwart lit l'adresse du client dans `X-Forwarded-For`. Caddy y met `192.0.2.10` pour tous les clients DAV du poste, qui peuvent donc être bannis ensemble après une rafale d'échecs ; `core`, en direct sur `127.0.0.1`, ne l'est jamais.

Mail (IMAP, SMTP, Mailpit, tests) : `docs/dev/mail.md`.

### Collabora (éditeur Office)

Collabora tourne sous le profil Compose `office`, absent de `pnpm dev:infra`. Image épinglée par empreinte et réglages : `tools/devstack/office.ts`, mêmes valeurs dans `infra/compose/dev.yml` (un test compare les deux). Modèle de menace : `docs/securite/office.md`.

- **Clé de preuve** : `infra/compose/.local/office/proof_key`, créée une fois et jamais écrasée. Collabora signe avec elle ses demandes à `core`. Un fichier vide ou tronqué est refusé : le supprimer. Ensuite, relancer `pnpm dev:office` puis redémarrer le conteneur.
- **Réseau** : réseau hôte, écoute sur `127.0.0.1:9980`, hôte WOPI `http://127.0.0.1:3000`. Collabora joint donc tous les services du poste : n'y ouvrir que des documents de confiance.
- **Noyau** : Landlock doit être actif (`landlock` dans `/sys/kernel/security/lsm`), sinon Collabora refuse de démarrer.
- **Journal** : des `ERR` au démarrage (`enterMountingNS`, `coolmount`, `coolforkit-caps`) et un `WRN` sur `alias_groups` sont attendus. Collabora essaie d'abord les cloisonnements qui demandent des privilèges, puis retient Landlock. Une fois démarré, il ne journalise plus que les arrêts fatals : au-dessus, un refus de `core` écrirait le jeton d'édition. Pour chercher une panne, relever le niveau dans une copie des réglages, jamais sur une instance.
- **Parcours de l'interface** : `pnpm e2e:office`, à part de `pnpm e2e` qui n'a pas besoin de Collabora. Comme lui, il exige que `pnpm dev:web` soit arrêté. Navigateurs : `pnpm e2e:office:install`. WebKit ne se lance pas sur tous les postes : `--project` choisit les autres, ou `PW_TEST_CONNECT_WS_ENDPOINT` vise un serveur Playwright dans son image officielle. Ces parcours arrêtent Collabora, coupent Caddy quelques secondes et créent un dossier par essai chez Alice : au-delà de cent dossiers, les mettre à la corbeille, sinon le nouveau n'est plus sur la première page.
- **Changer d'image** : mettre à jour les deux empreintes, revérifier chaque réglage dans le `coolwsd.xml` de la nouvelle image (`docker create`, puis `docker cp`), relire dans sa source ce qu'elle sert sous `/browser/` et `/cool/ws` (`FileServer.cpp`, `RequestDetails.cpp`, `ClientRequestDispatcher.cpp`), puis `pnpm dev:office && pnpm dev:infra:check --office && pnpm e2e:office` (les messages de Collabora à l'appli peuvent changer). Une clé inconnue est ignorée sans erreur.
- **Ressources** : 1,5 Gio de mémoire et 4 processeurs au plus. Sur un poste qui en a moins de 4, baisser `cpus` dans `infra/compose/dev.yml`.

### ClamAV (antivirus)

`clamd` tourne dans la pile (`pnpm dev:infra` l'inclut) avec l'image officielle `clamav/clamav` `1.4.7_base`, épinglée par empreinte (`CLAMAV_IMAGE` dans `packages/testing/src/clamav.ts`, même valeur dans `infra/compose/dev.yml` ; un test compare les deux, avec `infra/services/clamav/clamd.conf` et `CLAMD_SETTINGS`). Il est durci comme sur une instance, **sauf le réseau** : sur le réseau Compose ordinaire, avec un port publié sur `127.0.0.1`, il a accès à Internet, alors qu'une instance le met sur un réseau interne sans sortie (D-88). Durcissement : non-root (`100:101`), racine en lecture seule, `cap_drop: [ALL]`, 1 cœur, 1 536 Mio, dossier temporaire sur un volume disque vidé au démarrage. Modèle : `docs/notes/clamav-pdfjs-1.3.md`, D-88.

- **Signatures de test** : `pnpm dev:infra` écrit `infra/compose/.local/clamav-test-signatures/` (hors Git) : `NewGate.Test.EICAR` (empreinte et taille d'EICAR, **assemblé à l'exécution**, jamais écrit en clair dans le dépôt) et `NewGate.Test.Marker` (`infra/services/clamav/test-signatures/`). Pas de `freshclam` dans la pile ni en CI (D-96). ClamAV ajoute `.UNOFFICIAL` au nom d'une signature locale.
- **Santé** : `pnpm dev:infra:check` fait analyser un EICAR et attend `FOUND`. Jamais `PING` : après un rechargement raté, `clamd` répond `PONG` sans moteur (D-88). Le conteneur est « healthy » sur la même épreuve.
- **Tests** : `startClamdTestServer()` de `@newgate/testing` lance la même image, sur un réseau Docker interne (aucune sortie), non-root, en lecture seule ; il est joint par l'adresse du conteneur (aucun port publié). Les tests d'intégration de `@newgate/testing` l'utilisent en CI avec les signatures de test seulement.
- **Signatures officielles (poste seulement)** : `pnpm dev:clamav:signatures` lance `freshclam` une fois vers `infra/compose/.local/clamav-db` (accès Internet, plusieurs centaines de Mo). `pnpm test:antivirus:corpus` analyse alors les fichiers suivis de `tools/compat` et les modèles Office du drive (`modules/drive/src/office/templates/`, docx, xlsx, pptx, odt, ods, odp) avec elles et échoue sur toute détection : faux positifs, D-96. Jamais en CI.

### Visionneuse (images et PDF)

Les pages (`apps/web/viewer/`, D-95) sont des fichiers statiques, construits à part de l'appli dans `apps/web/dist-viewer` et servis par Caddy sous `https://content.newgate.localhost/v/`. `pnpm dev:web` ne les construit pas : lancer `pnpm --filter @newgate/web build` après une modification (pas de rechargement à chaud). La construction y écrit l'origine de l'appli (`https://newgate.localhost`, avec `NEWGATE_HTTPS_PORT` s'il est donné). La CSP des pages est écrite dans le Caddyfile de dev ; `tools/devstack/viewer.test.ts` la compare à `apps/web/viewer-csp.ts`.

Caddy monte `apps/web` en lecture seule : une pile démarrée avant ce montage doit recréer son conteneur (`pnpm dev:infra` le fait).

Dans l'image `web`, les pages sont servies sur le port 8082, seulement si `NEWGATE_APP_ORIGIN` et `NEWGATE_CONTENT_ORIGIN` sont donnés et différents ; le port 8080 de l'appli répond 404 sous `/v/`.

**Navigateurs.** La visionneuse PDF embarque le build `legacy` de pdf.js 6.5.438, dont le projet annonce la prise en charge à partir de **Chrome et Edge 125**, **Safari 18** (« Mostly ») et **Firefox ESR** (et Opera), sans test automatisé de sa part : [FAQ de pdf.js](https://github.com/mozilla/pdf.js/wiki/Frequently-Asked-Questions) et `ENV_TARGETS` de [`gulpfile.mjs` en v6.5.438](https://github.com/mozilla/pdf.js/blob/v6.5.438/gulpfile.mjs). Ce sont ses annonces, pas nos mesures : nous avons vérifié l'affichage sur Chromium 159 et Firefox 159, et, sur Chromium, après avoir retiré une à une du fil principal `Map.getOrInsertComputed`, `Math.sumPrecise`, `RegExp.escape`, `URL.parse` et `Promise.try` ; WebKit n'a pas pu être lancé sur le poste. Une API qui manque au démarrage affiche « impossible d'afficher » ; une syntaxe que le navigateur ne sait pas lire laisserait la page sur « Chargement… ».

Les polices de repli sont Liberation Sans 2.1.5 (`apps/web/viewer/fonts/`) ; les composants tiers des pages sont listés dans `THIRD-PARTY-NOTICES.md`, livré avec elles.

## Identifiants de développement

Ce sont des valeurs volontairement simples, valables **uniquement** sur cette pile. Chacune peut être remplacée par la variable d'environnement indiquée.

| Usage | Identifiant | Mot de passe ou secret | Variable |
|---|---|---|---|
| Postgres, superutilisateur (bootstrap seulement) | `postgres` | `dev-postgres-password` | `NEWGATE_PG_SUPERUSER_PASSWORD` |
| Postgres, propriétaire (provisioning, migrations) | `newgate_owner` | `dev-owner-password` | `NEWGATE_PG_OWNER_PASSWORD` |
| Postgres, rôles des modules | `ng_<module>`, `ngr_<module>` (relais) | `dev-ng-<module>-password`, `dev-ngr-<module>-password` | (`tools/devstack/dev-env.ts`) |
| Postgres, sauvegarde (lecture seule) | `newgate_backup` | `dev-backup-password` | `NEWGATE_PG_BACKUP_PASSWORD` |
| Valkey | (aucun) | `dev-valkey-password` | `NEWGATE_VALKEY_PASSWORD` |
| S3 | `newgate-dev` | `dev-s3-secret-key` | (fichier `infra/services/seaweedfs/s3.json`) |
| Postgres, Stalwart (sa seule base `stalwart`) | `stalwart` | `dev-stalwart-db-password` | `NEWGATE_STALWART_DB_PASSWORD` |
| Console d'administration Keycloak (realm `master`) | `admin` | `dev-keycloak-admin-password` | `NEWGATE_KEYCLOAK_ADMIN_PASSWORD` |

### Tenants et utilisateurs de démonstration

Dans le realm `newgate`, une organisation Keycloak correspond à un tenant NewGate.

| Organisation | Domaine | Utilisateur | Mot de passe |
|---|---|---|---|
| `acme` | `acme.test` | `alice@acme.test` | `dev-alice-password` |
| `acme` | `acme.test` | `carol@acme.test` (créée par `pnpm db:seed`, pour essayer le partage) | `dev-carol-password` |
| `globex` | `globex.test` | `bob@globex.test` | `dev-bob-password` |

Clients OIDC :

- `newgate-web` : client public de l'interface web, Authorization Code + PKCE (`S256`), redirections vers `https://newgate.localhost/*`. Pas de connexion par mot de passe direct.
- `newgate-devtools` : client **réservé à ce realm de développement** (secret `dev-devtools-secret`, connexion par mot de passe direct). Il sert aux vérifications automatiques et **ne doit jamais exister ailleurs**.

Les jetons portent le claim `organization` (alias des organisations de l'utilisateur).

Les jetons d'accès des deux clients portent aussi (D-30, D-35) :

- l'audience `newgate-api`, exigée par `core` ;
- le claim `tenant_id`, copié de l'attribut utilisateur `newgate_tenant_id`. Seul un administrateur peut lire ou modifier cet attribut : l'utilisateur ne le voit pas dans son espace compte et ne peut pas le changer. `pnpm db:seed` l'écrit pour les membres d'`acme` et de `globex`.

### Appeler l'API à la main

Avec `pnpm dev:core` lancé :

```sh
TOKEN=$(curl -s --cacert infra/compose/.local/caddy-root.crt \
  https://auth.newgate.localhost/realms/newgate/protocol/openid-connect/token \
  -d grant_type=password -d client_id=newgate-devtools -d client_secret=dev-devtools-secret \
  -d username=alice@acme.test -d password=dev-alice-password -d scope=openid \
  | python3 -c 'import sys, json; print(json.load(sys.stdin)["access_token"])')
curl -s -H "authorization: Bearer $TOKEN" http://127.0.0.1:3000/api/v1/me
```

Le jeton expire après 5 minutes. La description OpenAPI de l'API est sur `http://127.0.0.1:3000/api/v1/openapi.json`. L'API est aussi servie par Caddy, sur `https://newgate.localhost/api/v1/…`, comme le voit l'interface web.

## Interface web

1. `pnpm dev:infra` (une fois), puis `pnpm dev:core` et `pnpm dev:web` dans deux terminaux.
2. Ouvrir https://newgate.localhost, cliquer « Se connecter » : Keycloak demande l'identifiant (`alice@acme.test`), puis le mot de passe (`dev-alice-password`).

Les identifiants de la pile peuvent être rassemblés dans un fichier `.env` à la racine (ignoré par git, lu par aucun outil : `set -a; source .env; set +a` pour les charger dans un terminal).

Configuration de l'interface en dev (`apps/web/.env.local`, facultatif). Vite la sert en `/config.json`, comme l'image `web` en production, où les mêmes valeurs viennent des variables `NEWGATE_OIDC_ISSUER`, `NEWGATE_OIDC_ORIGIN`, `NEWGATE_OIDC_CLIENT_ID` et `NEWGATE_SOURCE_URL` du conteneur (D-50) :

| Variable | Défaut | Rôle |
|---|---|---|
| `VITE_OIDC_ISSUER` | `https://auth.newgate.localhost/realms/newgate` | Émetteur OIDC (`https:` obligatoire) |
| `VITE_OIDC_CLIENT_ID` | `newgate-web` | Client OIDC public |
| `VITE_NEWGATE_SOURCE_URL` | (aucune) | URL du dépôt public, affichée sur `/source` (`https:` obligatoire) |

## Commandes d'administration de l'image `core`

Sur une instance, la base, les migrations, le bucket et les tenants se préparent par l'image `core` elle-même : `docker compose run --rm core admin <commande>`. La pile de dev n'en a pas besoin : `pnpm db:bootstrap`, `db:migrate` et `db:seed` font le même travail depuis l'hôte.

| Commande | Rôle | Variables lues |
|---|---|---|
| `admin bootstrap` | Base `newgate`, rôles `newgate_owner` et `newgate_backup`, base et rôle `keycloak` (idempotent ; seule commande en superutilisateur) | `NEWGATE_PG_SUPERUSER_URL` (base de maintenance), `NEWGATE_PG_OWNER_URL`, `NEWGATE_PG_BACKUP_URL`, `NEWGATE_PG_KEYCLOAK_PASSWORD` |
| `admin migrate` | Provisionne et migre chaque module, en `newgate_owner` | `NEWGATE_PG_OWNER_URL`, `NEWGATE_PG_PASSWORD_<MODULE>` et `NEWGATE_PG_RELAY_PASSWORD_<MODULE>` pour `TENANCY`, `IDENTITY`, `AUTHZ`, `DRIVE` ; facultatif : `NEWGATE_PG_WORKER_PASSWORD_<MODULE>` (rôle d'analyse `ngw_<module>`, D-89 ; absent, le rôle n'est ni créé ni modifié ; `secrets.sh` de toute stack rendue le pose pour `DRIVE` et `deploy.sh` le refuse absent, et le worker exige `NEWGATE_WORKER_DATABASE_URL_DRIVE` et `NEWGATE_CLAMD_URL` quand `drive` est activé) |
| `admin create-bucket` | Crée le bucket S3 des contenus | `NEWGATE_S3_*` |
| `admin create-tenant --org <alias> --name <nom> --plan <free\|pro\|business>` | Tenant de l'organisation Keycloak, écrit sur ses membres (D-30) ; idempotent | `NEWGATE_DATABASE_URL_TENANCY`, `NEWGATE_KEYCLOAK_URL`, `NEWGATE_KEYCLOAK_REALM` (`newgate`), `NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID` (`newgate-admin`), `NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET` |
| `admin events failed list\|retry\|discard` | File des échecs de l'outbox (D-91) : `list [--module <m>] [--limit <n>]`, `retry <id…>\|--all --module <m>`, `discard <id…> --confirm` ; une ligne de journal JSON par événement, sans contenu | `NEWGATE_RELAY_DATABASE_URL_<MODULE>` (rôle relais `ngr_<module>`) |
| `admin drive scan-backfill` | Rattrapage de l'analyse des contenus d'avant la 1.3 (D-93) : publie `drive.blob.rescan` pour chaque contenu `pending` jamais mis en file, tenant par tenant, par lots de 500 ; reprenable, noté dans `newgate_admin.data_migrations` | `NEWGATE_DATABASE_URL_DRIVE`, `NEWGATE_PG_OWNER_URL`, `NEWGATE_PG_BACKUP_URL` |
| `admin drive scan-status [--check]` | Nombres par statut, identifiants des `infected` et `unscannable` (jamais de nom de fichier) ; `--check` : code 1 si une analyse attend depuis plus de 10 min | `NEWGATE_PG_BACKUP_URL` |
| `admin drive usage [--days <n>]` | Aperçus (images, PDF) et téléchargements par jour UTC, tous tenants, puis le total et la part de la visionneuse (un minimum : les téléchargements comptent tous les formats) ; 28 jours par défaut | `NEWGATE_PG_BACKUP_URL` |
| `admin health` | Un problème par ligne, code 1 s'il y en a : événements dans la file des échecs de chaque module, analyses en attente depuis plus de 10 min (D-91) | `NEWGATE_PG_BACKUP_URL`, `NEWGATE_RELAY_DATABASE_URL_<MODULE>` |
| `admin verify-storage [--tenant <uuid>]` | Chaque ligne `drive.blobs` a son objet S3, de même taille et de même SHA-256 (D-52). Écarts sur la sortie standard, une ligne JSON `{tenantId, blobId, problem}` par écart | `NEWGATE_PG_BACKUP_URL`, `NEWGATE_S3_*` |

Les mots de passe de `newgate_owner` et `newgate_backup` sont lus dans leurs URL. Codes de sortie : 0 réussite, 1 erreur (variable absente ou invalide, nommée sans sa valeur), 2 écarts trouvés par `verify-storage`. Une erreur imprévue n'affiche que son type et son code, jamais son message.

## Faire confiance à la CA de Caddy dans le navigateur

Caddy signe les certificats de `*.newgate.localhost` avec sa propre CA. `pnpm dev:infra` en exporte le certificat racine dans `infra/compose/.local/caddy-root.crt` (fichier ignoré par git). Les scripts de `tools/devstack/` l'utilisent directement. Pour le navigateur, il faut l'importer une fois :

- **Firefox** : Paramètres → Vie privée et sécurité → Certificats → Afficher les certificats → Autorités → Importer, choisir `caddy-root.crt`, cocher « Confirmer cette AC pour identifier des sites web ».
- **Chrome, Chromium, Edge** : Paramètres → Confidentialité et sécurité → Sécurité → Gérer les certificats → Autorités → Importer, choisir `caddy-root.crt`, cocher la confiance pour les sites web.

Cette CA n'est utile qu'en local. Après une remise à zéro des volumes, Caddy crée une nouvelle CA : il faut réimporter le certificat.

## Dépannage

**`*.newgate.localhost` ne répond pas dans le navigateur.** Firefox et Chrome résolvent `*.localhost` vers `127.0.0.1` d'eux-mêmes. Avec un autre outil (curl, certains navigateurs), ajouter dans `/etc/hosts` :

```
127.0.0.1 newgate.localhost auth.newgate.localhost mail.newgate.localhost s3.newgate.localhost
```

Les scripts de `tools/devstack/` n'en ont pas besoin : ils forcent eux-mêmes la résolution vers `127.0.0.1`.

**Exemple avec curl**, sans toucher au système :

```sh
curl --cacert infra/compose/.local/caddy-root.crt \
  --resolve auth.newgate.localhost:443:127.0.0.1 \
  https://auth.newgate.localhost/realms/newgate/.well-known/openid-configuration
```

**Un service reste « unhealthy ».** `pnpm dev:infra:check` désigne le service en échec. Ensuite : `docker compose -f infra/compose/dev.yml logs <service>`. Keycloak est le plus lent à démarrer (jusqu'à une minute la première fois).

**Après un changement de branche git, la page d'attente renvoie 404 ou Caddy est « unhealthy ».** Le changement de branche a supprimé puis recréé un dossier monté dans un conteneur (`infra/services/...`), qui reste attaché à l'ancien. Recréer les conteneurs : `docker compose -f infra/compose/dev.yml up -d --wait --force-recreate`.

**Le port 443 est déjà pris.** Utiliser `NEWGATE_HTTPS_PORT` (voir Prérequis). Limite : le client `newgate-web` n'accepte que les redirections vers `https://newgate.localhost/*`, sans port. Pour se connecter à l'interface web sur un autre port, ajouter l'URL avec ce port aux `redirectUris`, `webOrigins` et `post.logout.redirect.uris` de `newgate-web` dans `realm-newgate.json`, puis `pnpm dev:realm:reset`.

**Après le passage à la phase 0.5, Caddy ne démarre pas ou un port est pris.** Caddy est désormais en réseau hôte : recréer la pile (`docker compose -f infra/compose/dev.yml up -d --wait --force-recreate`), puis vérifier qu'aucun autre programme n'écoute sur les ports listés dans les prérequis (`ss -ltnp`).
