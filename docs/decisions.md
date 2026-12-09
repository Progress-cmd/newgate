# Registre des décisions (ADR)

Chaque décision : **statut** (Proposée / Acceptée / Remplacée par D-xx / Rejetée), contexte, choix, alternatives, conséquences.
Une décision acceptée n'est pas rediscutée sans information nouvelle ; on la remplace par une nouvelle entrée.
Justifications détaillées : `docs/01-etude-technique.md` et `docs/02-architecture.md`.

Session 2 (2026-12-07) : Francis a répondu aux questions ouvertes. Les décisions qu'il n'a pas contestées sont passées en « Acceptée ». Celles qui concernent une brique d'une phase future restent « Proposée » et seront confirmées au début de cette phase.

| # | Sujet | Choix | Statut |
|---|---|---|---|
| D-01 | Stratégie globale | Assembler des briques open source matures derrière des standards, unifier l'expérience, remplacer plus tard | Acceptée |
| D-02 | Licence | AGPL-3.0 pour tout le dépôt ; DCO (`Signed-off-by`) pour les contributions ; pas de CLA, pas d'open core | Acceptée |
| D-03 | Langage / stack | TypeScript **côté navigateur et côté serveur** (Node.js 24 LTS) : React + Vite (SPA), Fastify, Drizzle, pnpm + Turborepo | Acceptée |
| D-04 | Architecture backend | Monolithe modulaire ; apps `web`, `core`, `realtime`, `worker` ; modules en couches, frontières vérifiées en CI | Remplacée par D-26 |
| D-05 | Multi-tenant | Base partagée, `tenant_id` partout, RLS PostgreSQL, tests d'isolation obligatoires | Acceptée |
| D-06 | Identité | Keycloak, **un seul realm** avec *Organizations* (1 organisation = 1 tenant) ; les applis ne parlent qu'OIDC | Acceptée |
| D-07 | Mail / agenda / contacts | Stalwart + webmail NewGate en JMAP | Acceptée pour l'agenda et les contacts (2026-12-08, D-59) ; webmail à confirmer en 2.2 |
| D-08 | Fichiers Office | Hôte WOPI dans `drive` ; Collabora Online par défaut, Euro-Office en alternative | Proposée (confirmer en phase 1) |
| D-09 | Documents natifs | BlockNote + Yjs + Hocuspocus | Remplacée par D-28 |
| D-10 | Visio | LiveKit + TURN avec UI NewGate | Proposée (confirmer en phase 3) |
| D-11 | Chat | **Matrix** (fédération, E2EE, applis mobiles Element X) avec UI NewGate ; serveur Synapse+MAS ou Tuwunel choisi en phase 3 ; modèle multi-tenant à instruire | Acceptée |
| D-12 | Stockage objet | API S3 ; SeaweedFS (ou S3 managé UE) ; **jamais MinIO** | Acceptée |
| D-13 | Données annexes | PostgreSQL, Valkey, file de tâches et outbox sur Postgres | Acceptée |
| D-14 | Hébergement v1 | Hébergeur UE, VM + Docker Compose ; Kubernetes en phase 2 | Acceptée |
| D-15 | Outils d'infra | OpenTofu, SOPS+age puis OpenBao, OpenTelemetry + Grafana | Acceptée |
| D-16 | IA produit | Passerelle IA multi-fournisseurs, modèles locaux/UE par défaut, RAG filtré par droits | Acceptée |
| D-17 | Forge de code | **GitHub**, avec miroir automatique sur Codeberg ; CI portable (la logique est dans des scripts `pnpm`, pas dans le YAML) | Acceptée |
| D-18 | Dépendances interdites | SSPL, BSL/BUSL, Commons Clause, « source available » ; vérification en CI | Acceptée |
| D-19 | Modèle économique | 100 % open source (AGPL), auto-hébergement libre ; **SaaS freemium** : offre gratuite pour les particuliers, offres payantes pour les pros. Tarifs et limites à définir | Acceptée (principe) |
| D-20 | Comptes | Un compte appartient à **un seul** tenant (`personal` ou `organization`) ; collaboration entre tenants par partage externe et invités | Acceptée |
| D-21 | Offres | Le code teste des **droits d'usage** (`entitlements.custom_domain`), jamais un nom d'offre | Acceptée |
| D-22 | Anti-abus de l'offre gratuite | Plafonds d'envoi progressifs, pool d'IP séparé, pas de domaine personnalisé, outils de modération et de signalement (DSA) dès la phase 2 | Acceptée |
| D-23 | Stockage des fichiers | Clés S3 préfixées par tenant ; **pas de déduplication entre tenants** | Acceptée |
| D-24 | Conventions d'API | REST `/api/v1`, OpenAPI 3.1 généré depuis Zod, erreurs RFC 9457, UUIDv7, pagination par curseur | Acceptée |
| D-25 | Marque | « NewGate » = **nom de code uniquement**. Recherche INPI du 07/12 : marques de l'UE **enregistrées** contenant NEWGATE en classe 42 (logiciels/SaaS) → **trouver un autre nom avant tout lancement public** (recommandé) | Ouverte |
| D-26 | Découpage | **Modules distincts sur un socle commun** : un paquet, un schéma Postgres, un rôle de connexion et un pool par module ; API publique asynchrone à données sérialisables ; aucune transaction entre modules ; déploiement groupé par défaut, extractible par `NEWGATE_MODULES` | Acceptée |
| D-27 | Priorités | **Compatibilité** (formats Office/Google, clients Outlook/Thunderbird/mobiles) et **sécurité** sont des critères d'acceptation de chaque appli ; banc de compatibilité et contrôles de sécurité en CI | Acceptée |
| D-28 | Documents | Les fichiers Word/Excel/PowerPoint restent dans leur format et s'éditent via WOPI (`drive`) : c'est l'éditeur principal. BlockNote + Yjs servent aux **pages** collaboratives (notes, wiki), module `pages` (ex-`docs`) | Acceptée |
| D-29 | Versions d'outillage | Node `^22.12 \|\| >=24` (cible prod : 24 LTS) ; **TypeScript 6.0.x** (pas 7 : typescript-eslint exige < 6.1) ; Postgres 18 ; pnpm 12 | Acceptée |
| D-30 | Tenant dans le jeton | Le jeton d'accès porte un claim `tenant_id` (attribut utilisateur Keycloak `newgate_tenant_id`, modifiable par un administrateur seulement) ; `core` le lit sans recherche hors RLS. Mise en œuvre en phase 0.4 | Acceptée |
| D-31 | Outbox | Une table `<schéma>.outbox` par module, créée par `provisionModule` ; le module n'y a que `insert`, le tenant vient de la session ; relais en rôle `ngr_<module>` limité à cette table ; événements sans données personnelles | Acceptée |
| D-32 | Offres | Catalogue des offres et de leurs droits d'usage dans le code (`modules/tenancy/src/domain/catalog.ts`) ; dérogations par tenant en base ; valeurs provisoires ; quotas comptés avec leur premier consommateur (phase 1) | Acceptée |
| D-33 | `authz` v1 | Relations dans `authz.relations`, `check`/`listObjects` en SQL récursif sans cache ; `owner ⊃ editor ⊃ commenter ⊃ viewer`, héritage `parent`, groupes `group:X#member` ; 16 niveaux au plus ; cycles `parent` refusés | Acceptée |
| D-34 | Migrations de données | Les migrations SQL ne touchent que le schéma ; les migrations de données seront des fonctions TypeScript exécutées tenant par tenant (`withTenant`), suivies dans `newgate_admin` (mise en œuvre au premier besoin) | Acceptée |
| D-35 | API `core` | Jetons d'accès Keycloak seulement : signature asymétrique (clés par découverte OIDC), `iss` exact, audience `newgate-api`, `typ = Bearer`, `sub`, `tenant_id` et `email` obligatoires. Toute route `/api/v1` exige un jeton sauf déclaration publique. Compte `identity` créé à la première requête authentifiée, jamais de tenant à la volée. Erreurs RFC 9457 de type `/problems/<slug>`, sans raison d'échec d'authentification ni valeur reçue. Pas de nom d'offre dans l'API | Acceptée |
| D-36 | `worker` | Un relais par module, lots de 50, bail de 60 s, interrogation toutes les secondes ; gestionnaires idempotents par type d'événement (au moins une fois) ; échec → nouvelle tentative après le bail, journalisé en `error` au-delà de 10 ; événement sans abonné acquitté ; pas de file des événements en échec avant le premier gestionnaire réel | Acceptée |
| D-37 | Interface web | React 19 + Vite 8, TanStack Router (routes en code) et Query ; `packages/ui` sur Radix + Tailwind 4, jetons en variables CSS, thèmes clair et sombre du système, police système ; i18next, français par défaut, anglais complet, langue mémorisée seulement si choisie ; accueil public avec « Se connecter » (pas de redirection automatique) ; page publique `/source` liée en pied de chaque page | Acceptée |
| D-38 | Authentification de la SPA | `oidc-client-ts`, Code + PKCE `S256`, client public `newgate-web` ; jetons en mémoire uniquement ; restauration silencieuse par iframe `prompt=none`, renouvellement par jeton de rafraîchissement avec rotation ; un 401 → un seul renouvellement puis l'accueil ; déconnexion `end_session` avec `id_token_hint`. BFF écarté pour l'instant, à réexaminer avant l'ouverture publique | Acceptée |
| D-39 | Service de l'interface en dev | Caddy en réseau hôte, à l'écoute sur `127.0.0.1` seulement ; `newgate.localhost` : `/api/*` → `core`, le reste → Vite ; CSP de la SPA définie dans `apps/web/csp.ts`, stricte en preview (et en production, 0.6), assouplie en dev pour le rechargement à chaud | Acceptée |
| D-40 | Intégration continue | GitHub Actions sur `pull_request` et `push` vers `main` (jamais `pull_request_target` ni `workflow_run`) ; tâches requises `check`, `e2e`, `images`, qui n'appellent que des scripts du dépôt ; actions épinglées par SHA, Dependabot (actions et images de base, 7 jours de délai) ; aucune permission par défaut, écriture réservée à `publish` sur `main` ; `zizmor` et un test des workflows dans `pnpm security` / `pnpm test` | Acceptée |
| D-41 | Images et publication | `core` et `worker` : `node:24-alpine`, non-root, Node exécute les sources TypeScript (effacement natif des types, `erasableSyntaxOnly`) ; `web` : Caddy non-root avec la CSP de `csp.ts` et les en-têtes de production ; GHCR, étiquettes `sha-<commit>` et `main`, déploiement par empreinte ; SBOM CycloneDX (`syft`) attesté, signature `cosign` sans clé ; miroir Codeberg poussé depuis GitHub ; limitation de débit (A1) reportée au déploiement | Acceptée |
| D-42 | Chemin des octets | - Le flux passe à travers `core` vers S3, en multipart (`@aws-sdk/lib-storage`).<br>- `POST /drive/uploads` vérifie le nom, la taille annoncée et le quota, puis réserve l'espace.<br>- `PUT /drive/uploads/{id}/content` transfère le contenu, en comptant les octets et en calculant le SHA-256 au passage. Un dépassement provoque un `abort` ; une taille finale différente donne `400 upload-size-mismatch`.<br>- **Aucune transaction ouverte pendant le transfert.**<br>- Reprise au niveau du fichier : `POST /drive/folders/ensure` est idempotent, et le client saute un fichier déjà présent (même nom, en NFC et sans casse comme `name_key`, et même taille).<br>- Seules les fonctions de contenu prennent ou rendent un `ReadableStream` (précision de D-26).<br>- **Écarté** : URL présignées vers S3. Elles imposeraient une CSP élargie, du CORS et un S3 public ; la taille ne serait plus vérifiée avant stockage ; l'objet existerait avant l'antivirus. Écarté aussi : la reprise à l'octet (tus), que le contrat permettra d'ajouter plus tard. | Acceptée |
| D-43 | Droits du drive | - L'arborescence vit dans `drive`.<br>- `authz` ne garde que les attributions : `owner` sur la racine de chaque utilisateur, puis les partages (1.8).<br>- `drive` calcule les ancêtres (CTE) et appelle `authz.checkAny(subject, permission, objects ≤ 64)`.<br>- Refus identique (404) pour un autre tenant et pour un autre utilisateur du même tenant.<br>- **Écarté** : recopier chaque `parent` dans `authz.relations` (exemple de l'architecture §6). Ce serait une écriture double sans transaction commune ; le plafond de profondeur de D-33 (16) serait trop bas pour une arborescence OneDrive ; et une écriture plus un événement par fichier. D-33 reste inchangée. | Acceptée |
| D-44 | Données du drive | - Tables `nodes` (racine, dossier, fichier ; `parent_id`, `root_id`, `name`, `name_key`), `blobs` (séparée dès maintenant pour les versions de 1.5), `uploads`, `usage`, `download_tickets`.<br>- `tenant_id`, RLS forcée et clés étrangères composites `(tenant_id, …)` partout.<br>- **Noms** : NFC ; 1 à 255 unités UTF-16 ; les règles Windows (`\ / : * ? " < > \|`, caractères de contrôle, `.`, `..`, point ou espace final, `CON PRN AUX NUL COM0-9 LPT0-9` et `¹²³`). `name_key` = NFC en minuscules ; unicité par dossier pour les éléments vivants.<br>- Profondeur limitée à 64. Mutations de l'arbre sérialisées par racine (verrou consultatif), cycle vérifié dans la même transaction.<br>- **Corbeille** : seul l'élément supprimé est marqué. On restaure au parent d'origine s'il existe encore, sinon à la racine. En cas de conflit, le nom reçoit un suffixe (`nom (2).ext`).<br>- Clé S3 `t/{tenant_id}/drive/{blob_id}` (D-23), construite par une seule fonction, jamais à partir du nom. | Acceptée |
| D-45 | Quota | - Compteur dans `drive.usage` (`used_bytes`, `reserved_bytes`) ; plafond `storageGb × 2^30` lu par `tenancy.getEntitlements()`.<br>- Réservation atomique en une seule instruction `UPDATE … WHERE used + reserved + s ≤ limite` : jamais de dépassement, même avec des téléversements simultanés.<br>- La finalisation et le vidage de la corbeille ajustent le compteur dans leur propre transaction. Les sessions expirées (24 h) sont libérées à la réservation suivante.<br>- La corbeille est comptée. Une offre qui baisse sous l'usage bloque les ajouts, sans rien supprimer.<br>- **Écarté** : le compteur dans `tenancy`, qui demanderait réservation et réconciliation entre modules. Ce choix remplace la phrase de l'architecture §2 et le risque noté dans `phase-1.md`. | Acceptée |
| D-46 | Téléchargement | - `POST /drive/nodes/{id}/download` (jeton exigé) renvoie l'URL `/api/v1/drive/downloads/{ticket}`, valable 5 minutes. Le ticket fait 32 octets aléatoires, préfixés par le tenant ; seule son empreinte SHA-256 est stockée.<br>- Le `GET` est **public** : un téléchargement natif ne peut pas porter l'en-tête `Authorization` (jetons en mémoire, D-38). C'est une exception à D-35, justifiée dans `docs/securite/api-core.md`.<br>- En-têtes : `application/octet-stream`, `Content-Disposition: attachment` (RFC 6266 et 8187), `nosniff`, `CSP: sandbox; default-src 'none'`, `CORP: same-origin`, `private, no-store`, `ETag`, `Accept-Ranges`.<br>- Une seule plage en 206, 416 si elle est invalide, `If-Range` respecté.<br>- Le ticket n'apparaît jamais dans les journaux.<br>- Un retrait de droit prend effet au plus 5 minutes après l'émission d'un ticket. | Acceptée |
| D-47 | Droits d'usage | - Nouveau droit `maxFileSizeMb`. Valeurs provisoires : `free` 250, `pro` 10240, `business` 20480, à valider par l'agent `produit`.<br>- Plafond de déploiement `NEWGATE_DRIVE_MAX_UPLOAD_BYTES` (configuration de `core` et taille de corps maximale dans Caddy). Limite effective = min(droit, plafond).<br>- `uploadGbPerDay` arrive en 1.3 avec l'anti-abus. | Acceptée |
| D-48 | Effacement des contenus | - Vider la corbeille ou expirer une session supprime les lignes et publie `drive.blobs.discarded { blobIds ≤ 500 }` (identifiants seulement, D-31).<br>- Le gestionnaire du worker efface dans S3 de façon idempotente, et `AbortMultipartUpload` si besoin.<br>- C'est le **premier gestionnaire réel**, avancé de 1.3 à 1.1. La file des événements en échec (A2) reste en 1.3 : un effacement idempotent retenté sans fin est sans danger. | Acceptée |
| D-49 | Instance personnelle | - Arbitrages C1 à C7 de la phase 1.2 : serveur personnel de Francis (hôte à choisir, PC amd64 de 8 Go envisagé), sauvegardes sur le même site, accès par Netbird seulement, domaine personnel avec certificat générique, Postgres sur le serveur, Uptime Kuma vers ntfy, configuration d'instance hors du dépôt public.<br>- Stack `/srv/stacks/newgate` au format du serveur ; aucun accès de tiers avant la 1.3.<br>- Critère « secrets en SOPS » adapté : secrets hors Git, un fichier par service en `600` dans `/srv/secrets`, tirés sur le serveur, sauvegardés chiffrés par restic. SOPS + age reviennent dès qu'une configuration d'instance entre dans un dépôt.<br>- Risques acceptés : une seule machine, sauvegardes sur le même site (RPO 24 h). | Acceptée |
| D-50 | Configuration de l'interface à l'exécution | - L'image `web` sert `/config.json`, construit au démarrage à partir de `NEWGATE_OIDC_ISSUER`, `NEWGATE_OIDC_CLIENT_ID` et `NEWGATE_SOURCE_URL` ; l'interface le lit et le valide avant le rendu.<br>- La CSP reçoit l'origine de l'émetteur par un script de démarrage, après validation stricte ; variable absente ou invalide : le conteneur s'arrête.<br>- Une seule image pour tous les environnements. | Acceptée |
| D-51 | Limitation de débit et transferts | - Dans `core`, `@fastify/rate-limit` en mémoire (une instance ; Valkey quand il y en aura plusieurs).<br>- Par IP, avant l'authentification et sur toutes les routes : 1 200 requêtes par minute ; IPv6 regroupée par /64 ; `X-Forwarded-For` lu seulement depuis `NEWGATE_TRUSTED_PROXIES`.<br>- Par utilisateur : envois 600/min, tickets 300/min, `folders/ensure` 60/min.<br>- Au-delà : `429 /problems/rate-limited` avec `Retry-After` ; l'interface le respecte (5 nouveaux essais au plus).<br>- Transferts : 64 sur l'instance (`503`), 8 par utilisateur (`429`), débit minimal de 64 Kio par 60 s dans les deux sens (`408`). Corps non lu : `connection: close`. | Acceptée |
| D-52 | Sauvegardes et restauration | - Le serveur sauvegarde : `pg_dumpall --clean --if-exists` (socket locale), `fs.meta.save` du filer SeaweedFS, puis restic sur les données sans le dossier brut de Postgres, les six fichiers de secrets et le vidage.<br>- NewGate fournit `admin verify-storage` (présence, taille et SHA-256 de chaque contenu ; écarts par identifiants, code 2) et `docs/ops/restauration.md`.<br>- Écart connu : un contenu effacé de S3 entre le vidage et la copie restic manque après restauration ; `verify-storage` le signale. La 1.3 diffère l'effacement de 48 h.<br>- Répétition complète (`pnpm ops:rehearse`, tâche `restore`) à chaque PR et sur `main` ; `publish` l'attend. Exercice réel une fois en 1.2, puis chaque mois. | Acceptée |
| D-53 | Déploiement | - `pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>` : empreintes `sha-<commit>`, `cosign verify` et `verify-attestation` liés au commit (workflow sur `main`, déclenché par un push), puis rendu de `compose.yaml` (images épinglées, durcies, réseaux internes `db` et `storage`, aucun port), `README.md`, `deploy.sh`, `secrets.sh` et du realm de production.<br>- Sur le serveur, `sudo ./deploy.sh` : contrôle des secrets, `config -q`, `pull`, relevé des ports, bases, `admin bootstrap`, `create-bucket`, `migrate`, démarrage complet, puis contrôle : toute nouvelle adresse en écoute ou port publié arrête la stack.<br>- Keycloak : console d'administration coupée, aucun compte d'administration permanent ; compte temporaire dans un conteneur ponctuel.<br>- Pas d'`update.sh` : il ne vérifie pas les signatures. | Acceptée |
| D-54 | Images multi-architecture | - `core`, `worker` et `web` en `linux/amd64` et `linux/arm64`, construites nativement, réunies en un index signé.<br>- Reportée : le Pi 5 de 4 Go est insuffisant (mémoire au repos de la stack : 1,25 Go) et le remplaçant envisagé est amd64. À faire avant la mise en service si l'hôte retenu est arm64. | Proposée (reportée) |
| D-55 | Supervision minimale | - Uptime Kuma, alertes ntfy : `https://<app>/health/ready` (routé vers `core`, Postgres et S3 compris), `https://<app>/` (`web`) et la découverte OIDC du realm (Keycloak).<br>- Journaux : pilote Docker du serveur ; aucun journal d'accès sur le routeur de l'API (tickets, D-46).<br>- OpenTelemetry et Grafana (D-15) : avant l'ouverture publique. | Acceptée |
| D-56 | Tournée de bases | - Bases de chaque appli d'abord, puis retour pour les améliorer. Ordre : 2.1 agenda et contacts, 2.2 mail, 2.3 édition Office (moteur par défaut de D-08 et noyau de versions).<br>- Les sous-phases 1.3 à 1.11 sont reportées au retour.<br>- Une sous-phase est close quand elle tourne sur l'instance personnelle et que son indicateur d'usage est mesuré. Un indicateur au rouge pendant 2 semaines interrompt la tournée pour corriger la base.<br>- Écart assumé à l'étude §9 : le critère de sortie de la phase 1 (« je co-édite ») n'est pas atteint. | Acceptée (2026-12-08) |
| D-57 | Découpage | - `@newgate/module-mail` (couche 4) : `mail.accounts`, émetteur de jetons dérivés, client JMAP interne, `ensureAccount`, mots de passe d'application, informations DAV.<br>- `@newgate/module-calendar` et `@newgate/module-contacts` (couche 5, au-dessus de `mail`, `identity` et `tenancy`) : `domain/`, `infra/stalwart/`, `http/`.<br>- Précision de D-26 : un module reçoit schéma, rôle `ng_<module>`, pool et outbox **avec sa première table**. | Acceptée (2026-12-08) |
| D-58 | Source de vérité | - Stalwart possède agendas, événements, carnets, contacts et mots de passe d'application.<br>- NewGate ne garde que `mail.accounts` (`tenant_id`, `user_id` en clé primaire, `stalwart_account_id`, `account_name`, `status`, `created_at`), sous RLS forcée.<br>- Aucun cache d'agenda dans `core`. Les écritures du web sont des **correctifs JMAP**, limités aux propriétés modifiées : les propriétés inconnues (`X-*`, `VALARM`, photos) survivent.<br>- En 2.1, c'est le dernier écrivain qui gagne, propriété par propriété : JMAP n'a pas d'ETag par objet. | Acceptée (2026-12-08) |
| D-59 | Stalwart communautaire, isolation par NewGate | - Image `newgate-stalwart` construite depuis l'étiquette épinglée (SHA du commit) par `cargo build --no-default-features --features postgres`. Elle exclut `enterprise`, `exchange`, `rocks` et `s3`.<br>- L'image est non-root, accompagnée d'un SBOM et signée par `cosign`. Un contrôle refuse toute trace `LicenseRef-SEL` ou `enterprise` dans l'image.<br>- Jamais de clé de licence. Interface d'administration de Stalwart non téléchargée et non exposée. Sorties réseau vers GitHub et `license.stalw.art` coupées.<br>- Pas de tenants Stalwart. `allowDirectoryQueries=false`, `shareFreeBusy=false`, planification iTIP désactivée.<br>- Rôle `user` en liste blanche : authentification, DAV agenda et carnets, JMAP Calendars et Contacts, gestion de ses propres mots de passe d'application.<br>- Aucune écoute SMTP, IMAP ni POP3 en 2.1. | Acceptée (2026-12-08) |
| D-60 | Chemin des données | - L'interface web appelle `/api/v1/calendar/*`, `/api/v1/contacts/*` et `/api/v1/app-passwords*`. `core` appelle `http://newgate-stalwart:8080/jmap/` sur le réseau interne `groupware` et ignore les URL publiques de la session JMAP.<br>- Délais : 5 s par requête, 30 s pour un import.<br>- Les identifiants exposés sont ceux de Stalwart. Le compte vient toujours du jeton, jamais du client. Pagination par curseur opaque (D-24). | Acceptée (2026-12-08) |
| D-61 | Jeton dérivé | - Stalwart a un annuaire OIDC dont l'émetteur est `core`, servi sur des routes internes jamais routées par Caddy ni Traefik : `/internal/stalwart-oidc/.well-known/openid-configuration` et `/internal/stalwart-oidc/jwks.json`. C'est une exception à D-35, consignée dans `api-core.md`.<br>- Jeton ES256 (avec `kid`) : `aud=newgate-stalwart`, `sub` = nom du compte, `scope` réduit à **une** portée (`calendars`, `contacts` ou `security`), `exp` à 60 s, `jti`.<br>- `unscopedTokens=reject`, `acceptedAudiences=[newgate-stalwart]`.<br>- Repli si la tâche 3 l'impose : échange de jeton Keycloak (RFC 8693).<br>- Jamais `impersonate` ni portée `full` à l'exécution. | Acceptée (2026-12-08) ; faits établis (tâche 3, `docs/notes/stalwart-1.2.md`), précisée par D-68 et D-69 |
| D-62 | Mots de passe d'application | - Générés et vérifiés par Stalwart, pilotés par `mail` (`x:AppPassword/set`, permissions `Replace` limitées au DAV agenda et carnets), créés avec un jeton de portée `security`.<br>- Le secret est montré **une fois**, avec `cache-control: no-store`, et masqué dans les journaux comme le ticket de D-46.<br>- Authentification récente exigée (`auth_time` de moins de 10 minutes, sinon `401 /problems/reauthentication-required`).<br>- Limites : 10 créations par heure et par utilisateur, `maxAppPasswords=20`.<br>- NewGate ne stocke ni empreinte ni secret.<br>- Modifie `02-architecture.md` (lignes 100 et 148) et `phase-1.md` (ligne 49). | Acceptée (2026-12-08) ; précisée par D-68 |
| D-63 | Exposition DAV | - Hôte `dav.<domaine>`. Chemins routés : `/dav/cal/`, `/dav/card/`, `/dav/pal/`, `/.well-known/caldav`, `/.well-known/carddav`. Tout le reste répond 404.<br>- Sur l'hôte de l'appli, `/.well-known/caldav` et `/.well-known/carddav` redirigent (301) vers `dav.<domaine>`.<br>- En dev : Caddy `dav.newgate.localhost`. En production : routeur Traefik `newgate-dav` (TLS 1.3, HSTS) et champ `hosts.dav` d'`instance.yaml`.<br>- L'IP cliente vient du proxy de confiance. Les adresses de `core` ne sont jamais bannies. | Acceptée (2026-12-08) |
| D-64 | Imports | - `POST /calendar/imports` (`text/calendar`) et `POST /contacts/imports` (`text/vcard`), synchrones. Limites : 10 Mio ; 5 000 événements ou contacts.<br>- Envoi du fichier comme blob JMAP, puis `CalendarEvent/parse` ou `ContactCard/parse`, puis `/set` par lots, avec `sendSchedulingMessages:false` forcé.<br>- UID déjà présent : ignoré, jamais écrasé. Contacts sans UID : comparés au contenu.<br>- Bilan `{ created, skipped, failed[≤100] { uid?, reason } }`. Limite : 10 imports par heure et par utilisateur. Aucune URL du fichier n'est récupérée.<br>- Repli si la tâche 3 montre une perte de fidélité de `parse` : `PUT` CalDAV ou CardDAV par UID avec `If-None-Match: *`. | Acceptée (2026-12-08) ; faits établis (tâche 3, `docs/notes/stalwart-1.2.md`), précisée par D-68 |
| D-65 | Dates et récurrences | - L'API NewGate expose `{ allDay, start, end, timeZone }`, avec une fin exclusive.<br>- Une journée entière s'écrit `showWithoutTime` (`VALUE=DATE`), sans fuseau.<br>- `core` valide les fuseaux par `Intl`. Une heure locale inexistante → `422 /problems/nonexistent-local-time` ; une heure ambiguë prend la première occurrence.<br>- Expansion des récurrences par Stalwart (`expandRecurrences`, fenêtre de 62 jours au plus).<br>- Interface web : `Temporal` (polyfill seulement s'il manque). Vues écrites dans `apps/web` et `@newgate/ui`, sans FullCalendar (CSP stricte, D-37). Séries en lecture seule. | Acceptée (2026-12-08) |
| D-66 | Infra Stalwart | - Base `stalwart` et rôle `stalwart` (propriétaire de sa seule base) sur le Postgres existant. Données, contenus et index dans Postgres. Ni RocksDB ni S3 en 2.1.<br>- Configuration : plan NDJSON versionné, appliqué par `stalwart-cli apply` dans un conteneur ponctuel en mode récupération (administrateur éphémère).<br>- Réseaux : `db`, `groupware` (interne : `core` et Stalwart) et `edge`. `memory.stalwart` : 384 Mio par défaut, mesurés par la répétition.<br>- Quota : 1 Gio par compte, fixé par la configuration, jusqu'au droit d'usage du mail en 2.2. | Acceptée (2026-12-08) ; précisée par D-68 |
| D-67 | Tests | - Intégration avec un vrai Stalwart : `startStalwartTestServer` dans `@newgate/testing`, sur l'image épinglée.<br>- Suite d'isolation entre comptes de tenants différents, rejouée à chaque montée de version de Stalwart.<br>- Synchronisation scriptée par `tsdav` en CI (tâche `e2e`).<br>- Corpus `tools/compat/calendar/` et `tools/compat/contacts/` : vrais exports anonymisés, dont Google Agenda et les contacts Android (vCard 2.1 `QUOTED-PRINTABLE`).<br>- E2E Playwright sous deux fuseaux (`Europe/Paris`, `America/New_York`).<br>- Grille manuelle DAVx⁵ et Thunderbird dans `docs/compat/agenda-contacts.md`. | Acceptée (2026-12-08) |
| D-68 | Précisions tirées des faits de Stalwart 1.2.4 | - Les portées des jetons dérivés (D-61) portent leurs noms complets : `urn:ietf:params:oauth:scope:calendars`, `urn:ietf:params:oauth:scope:contacts`, `urn:stalwart:oauth:scope:security`.<br>- **Création d'un mot de passe d'application** (D-62) : Stalwart n'accorde que les permissions que porte le jeton du donneur. Cette seule opération utilise donc un jeton portant les trois portées `security`, `calendars` et `contacts` (60 s, toujours sans `full`). Toutes les autres opérations gardent une portée unique.<br>- **Import** (D-64) : l'événement analysé est écrit sans sa propriété `method`, immuable pour `/set`. Un UID déjà présent est refusé par Stalwart et compté `skipped`. Lots de 500 objets au plus (`maxObjectsInSet`).<br>- **Quotas** (D-66) : il n'existe pas de quota disque par défaut hors tenants (Enterprise). Le plan fixe des quotas d'objets : 50 agendas, 100 000 événements, 20 carnets, 50 000 contacts, 20 mots de passe d'application. Le quota disque par compte reviendra avec le droit d'usage du mail (2.2).<br>- **Principal DAV** : `PROPFIND` sur `/dav/pal/<compte>/` d'un autre utilisateur répond 207 avec un 403 interne si le compte existe, 404 sinon. Aucune propriété ne sort. L'oracle d'existence est accepté : le nom de compte contient un UUID qu'on ne peut pas deviner. À reprendre au modèle de menace (tâche 4).<br>- **Sorties réseau** : l'interface web de Stalwart (téléchargée depuis GitHub) est désactivée par le plan, et le conteneur n'a pas d'accès à Internet en production. Un traceur `Stdout` est déclaré : sans lui, Stalwart n'écrit aucun journal en mode normal. | Acceptée (2026-12-08), faits de la tâche 3 du plan 2.1 ; à relire par Francis avec la PR A |
| D-69 | Émetteur des jetons dérivés : clé persistante et documents statiques | Les faits 9 et 10 (`docs/notes/stalwart-1.2.md`) montrent que Stalwart ne lit la découverte et le JWKS qu'à son démarrage, et reste cassé si l'émetteur ne répond pas à ce moment. Précise D-61 :<br>- La clé de signature ES256 des jetons dérivés est un **secret persistant** à `kid` stable (en dev : `infra/compose/.local/stalwart-issuer/signing-key.json`, hors Git ; en production : secret de l'instance, tâche 13).<br>- La découverte et le JWKS sont des **fichiers statiques**, servis par un composant sans dépendance : Caddy sur `http://127.0.0.1:18091` en dev, un petit conteneur statique sur le réseau `groupware` en production. `core` ne fait que signer ; les routes `/internal/stalwart-oidc/*` de D-61 disparaissent, et avec elles l'exception à D-35.<br>- Une sonde vérifie que Stalwart accepte un jeton dérivé : `pnpm dev:infra:check` et après chaque déploiement.<br>- **Rotation** de la clé : procédure (nouveau fichier de clé et documents, puis redémarrage de Stalwart), jamais à chaud. | Acceptée (2026-12-08) |
| D-70 | Exposition DAV : racines sans barre finale | Précise D-63. Stalwart renvoie `/.well-known/caldav` et `/.well-known/carddav` vers `/dav/cal` et `/dav/card`, **sans barre finale** ; `tsdav` et DAVx⁵ suivent cette redirection telle quelle. Les chemins routés sur l'hôte `dav` sont donc aussi `/dav/cal`, `/dav/card` et `/dav/pal` **exactement** (pas de préfixe : `/dav/calendar` reste en 404). Relevé par `pnpm dav:sync` (tâche 12 du plan 2.1), vérifié par les sondes de `pnpm dev:infra:check` ; le routeur Traefik de production (tâche 13) reprend la même liste. | Acceptée (2026-12-09) |
| D-71 | Réseau dédié Traefik ↔ NewGate avant la mise en service de la 2.1 | Revue finale de la 2.1 : sur `edge`, réseau partagé avec les autres stacks du serveur, un voisin joint Stalwart sans passer par Traefik (JMAP, `/dav/file/`, points OAuth, hors de la liste blanche de D-70), et pose son propre `X-Forwarded-For` : Stalwart retient la dernière adresse de l'en-tête quel que soit le pair (fait 11), donc le voisin échappe aux limites par adresse et aux bannissements, et peut même se présenter avec une adresse du sous-réseau `groupware` exempté. `edge` donne aussi une sortie Internet à Stalwart. Proposition : avancer I5 de `docs/securite/instance.md` et l'étendre à Stalwart.<br>- Réseau Docker externe `internal: true` (nom dans `instance.yaml`, ex. `newgate-proxy`), créé sur le serveur et rejoint par Traefik ; `web`, `core`, Keycloak et Stalwart le rejoignent **à la place** d'`edge`.<br>- Stalwart n'a plus de sortie Internet ; T21 (aucun accès direct depuis un conteneur d'une autre stack) dans la répétition.<br>- Demande une modification de la stack Traefik du serveur (hors de ce dépôt). | Acceptée (2026-12-09) ; appliquée dans le dépôt (rendu `proxy`, contrôle par `deploy.sh`, répétition). À la mise en service : créer le réseau interne et y joindre Traefik (`docs/ops/instance.md`) |

---

## Détails des décisions de la session 2

### D-11 — Chat sur Matrix
- **Contexte** : Francis veut « partir bien et fort » ; les applis sont développées l'une après l'autre, le chat arrive en phase 3.
- **Choix** : Matrix plutôt qu'un chat maison : chiffrement de bout en bout éprouvé, fédération, ponts, applis mobiles existantes.
- **Conséquences** : un composant lourd de plus à opérer ; le multi-tenant de Matrix (un seul `server_name` par serveur) est un vrai sujet d'architecture ; les salons chiffrés échappent à la recherche et à l'IA côté serveur.

### D-17 — GitHub
- **Risques identifiés** : GitHub appartient à Microsoft (incohérent avec le discours de souveraineté), droit américain (suspension de compte possible, CLOUD Act), dépendance à GitHub Actions. Le code étant public et AGPL, la confidentialité n'est pas un enjeu.
- **Parades** : miroir Codeberg, CI réduite à l'appel de scripts du dépôt, export régulier des issues, aucune donnée de production ni secret sur GitHub, 2FA et protection de `main`.

### D-19 / D-22 — Freemium et abus
- **Conséquence technique majeure** : l'offre gratuite fait de NewGate une cible pour le spam et l'hébergement de contenus illicites. Les mécanismes anti-abus font partie de l'architecture (`tenancy`, `mail`, `admin`), ce ne sont pas des options.

---

## Détails des décisions de la session 3

### D-26 — Modules distincts plutôt que monolithe ou microservices
- **Question de Francis** : ne vaut-il pas mieux des modules bien distincts avec une base commune ?
- **Réponse** : oui pour le code et les données, non (pas encore) pour le déploiement. Chaque module est isolé comme un microservice (paquet, schéma, rôle Postgres, API par contrat), mais tous tournent dans le même processus tant que rien ne justifie de les séparer. On évite ainsi le coût d'exploitation des microservices (réseau, transactions distribuées, 15 déploiements) pour un développeur seul.
- **Gain de sécurité** : le cloisonnement est imposé par Postgres, et pas seulement par des conventions de code.
- **Retour arrière** : sortir un module = le lancer avec `NEWGATE_MODULES=<module>` et remplacer ses appels par un client HTTP au même contrat.

### D-25 — Résultat de la recherche de marque (INPI, 07/12/2026)
- `SEC NEWGATE` : marque de l'UE n° 018681249, enregistrée, classes 35, 41, **42** (SEC Newgate S.p.A., groupe de communication).
- `NEW GATE INVESTMENT` : marque de l'UE n° 018825663, enregistrée, classes 35, 36, 37, 39, 41, **42**, 45.
- `TRUE` (SEC Newgate Italia) : classes **9**, 35, 42.
- `NEW GATE CONSULTING` (FR) : expirée.
- Avec Netgate (réseau et sécurité), le risque d'opposition ou de conflit sur des logiciels et services SaaS (classes 9 et 42) est réel. Recommandation : choisir un autre nom avant le lancement public et faire valider ce choix par un conseil en propriété industrielle.

## Détails des décisions de la session 6 (phase 0.3)

Décisions proposées avec le plan `docs/plans/2026-12-07-phase-0.3-modules-socle.md`, acceptées par Francis le 2026-12-07.

### D-30 — Tenant dans le jeton
- **Contexte** : chaque table est isolée par tenant (RLS forcée). Retrouver le tenant d'un utilisateur à partir de son `sub` demanderait de chercher dans tous les tenants, ce que la RLS interdit (et qu'un rôle `BYPASSRLS` contournerait, ce qui est exclu).
- **Choix** : le tenant voyage dans le jeton (`tenant_id`), issu d'un attribut Keycloak que l'utilisateur ne peut pas modifier. `core` vérifie le jeton puis ouvre `withTenant(tenant_id)`.
- **Conséquences** : la création d'un compte doit écrire cet attribut (provisioning par `identity`). Changer un compte de tenant = modifier l'attribut et migrer les données.

### D-31 — Outbox par module et rôle relais
- **Contexte** : les événements doivent être écrits dans la même transaction que les données (pas de transaction entre modules), et le worker doit les lire pour tous les tenants.
- **Choix** : table `outbox` dans le schéma de chaque module, politique `outbox_relay` réservée au rôle `ngr_<module>`, qui n'a aucun autre droit. Le contrôle d'état des migrations n'admet cette exception que sur cette table et pour ce rôle.
- **Alternatives écartées** : outbox commune (contraire à D-26) ; relais en `BYPASSRLS` (interdit) ; lecture tenant par tenant (ne passe pas à l'échelle).
- **Conséquences** : chaque module a deux rôles et deux mots de passe. Les événements ne portent que des identifiants : le relais lit tous les tenants, il ne doit rien apprendre d'autre.

### D-32 — Catalogue des offres dans le code
- **Choix** : les offres et leurs droits sont du code relu et versionné ; un tenant porte son offre et d'éventuelles dérogations (validées : clés connues, entiers positifs).
- **Conséquences** : changer une offre = un commit. Les valeurs actuelles sont provisoires (à valider avec l'agent `produit` avant ouverture).

### D-33 — `authz` v1 en SQL récursif
- **Choix** : relations façon Zanzibar dans Postgres, évaluées par requêtes récursives ; pas de cache tant qu'aucune mesure ne le justifie. Limite de 16 niveaux sur les chaînes d'héritage et d'appartenance ; cycles de `parent` refusés à l'écriture, cycles de groupes tolérés (l'évaluation termine).
- **Retour arrière** : l'interface (`check`, `listObjects`, `writeRelations`, `deleteRelations`) permet de passer à OpenFGA sans toucher aux modules appelants.

### D-34 — Migrations de données
- **Contexte** : sous RLS forcée, sans tenant défini, une migration SQL de données ne touche aucune ligne, sans erreur (point M5).
- **Choix** : migrations SQL = schéma uniquement ; migrations de données = fonctions TypeScript par tenant, via `withTenant`, avec suivi dans `newgate_admin`. Mise en œuvre au premier besoin réel.

## Détails des décisions de la session 7 (phase 0.4)

### D-35 — API `core`
- **Contexte** : `core` est la seule porte d'entrée HTTP des modules. Le tenant doit venir d'une source que le client ne contrôle pas (D-30), et les erreurs ne doivent rien apprendre à un attaquant.
- **Choix** :
  - jetons vérifiés par `@newgate/platform/http` (jose) : algorithmes RS256, PS256 ou ES256 seulement, tolérance d'horloge de 30 s, audience `newgate-api` ajoutée par un mapper Keycloak, `typ = Bearer` pour refuser les jetons d'identité ;
  - authentification par défaut sur `/api/v1` ; une route publique le déclare (`config.public`) ;
  - le compte `identity` est créé à la première requête (`ensureUser`), dans le tenant du jeton ; un tenant inconnu donne 403 sans rien créer ; un `sub` déjà rattaché à un autre tenant donne 409 sans dire lequel ;
  - erreurs RFC 9457 : `type` relatif `/problems/<slug>`, indépendant du nom de code (D-25) et du déploiement ; 401 sans raison ; validation = chemin et code de chaque problème.
- **Alternatives écartées** : création du compte par Keycloak (SPI ou webhook : une brique de plus à maintenir) ; `type` absolu (lié à un nom de domaine qui n'existe pas encore) ; routes publiques par défaut (un oubli ouvrirait une route).
- **Conséquences** : la première requête d'un utilisateur écrit en base ; changer l'e-mail dans Keycloak ne met pas encore à jour `identity` (synchronisation à prévoir avec SCIM).

### D-36 — Worker
- **Contexte** : chaque module a son outbox (D-31) ; le worker doit livrer les événements à des gestionnaires qui n'existent pas encore.
- **Choix** : boucle par lots sur chaque relais `ngr_<module>`, livraison au moins une fois ; une base de module inaccessible n'arrête pas les autres.
- **Alternatives écartées** : `LISTEN/NOTIFY` (à ajouter si la latence d'une seconde gêne) ; file des événements en échec dès maintenant (rien à y mettre).
- **Conséquences** : un gestionnaire en échec permanent est retenté indéfiniment, avec un journal `error` ; la file des événements en échec arrivera avec le premier gestionnaire réel (phase 1).

## Détails des décisions de la session 8 (phase 0.5)

### D-37 — Interface web
- **Contexte** : premier écran de NewGate. Il doit être accessible (RGAA 4.1, WCAG 2.2 AA), bilingue dès le départ et afficher le lien vers le code source (AGPL §13) avant même la connexion.
- **Choix** :
  - la pile de l'étude (React, Vite, TanStack, Radix, Tailwind) ; routes déclarées en code, sans génération de fichiers ;
  - `@newgate/ui` : jetons CSS (contraste AA testé pour chaque thème), composants sans texte en dur ; le menu est non modal, car le mode modal de Radix injecte une balise `<style>` refusée par la CSP ;
  - traductions FR/EN de clés identiques (test) ; nom du produit dans une seule clé (`product.name`, D-25) ;
  - accueil public plutôt que redirection automatique : pas de boucle de redirection, lien « Code source » visible sans compte.
- **Alternatives écartées** : routage généré par fichiers (outil de build de plus) ; détection de langue mémorisée d'office (la langue du navigateur changerait sans que l'utilisateur l'ait choisie) ; police téléchargée (requête et donnée de plus, sans gain d'accessibilité).
- **Conséquences** : la CSP stricte interdit `eval` : Zod tourne en mode `jitless`, et toute nouvelle bibliothèque doit passer le garde CSP des tests E2E.

### D-38 — Authentification de la SPA
- **Contexte** : la SPA appelle `core` avec un jeton d'accès Keycloak (D-35). Un jeton lisible par un script est exposé à toute faille XSS.
- **Choix** :
  - jetons en mémoire (`InMemoryWebStorage`) : un rechargement perd les jetons, la session est restaurée par une iframe `prompt=none` sur `/silent-renew.html` (même site que Keycloak) ;
  - seuls l'état et le vérificateur PKCE passent par `sessionStorage`, le temps de la redirection ; `code` et `state` sont retirés de l'URL au retour ;
  - rotation des jetons de rafraîchissement (`revokeRefreshToken`, `refreshTokenMaxReuse: 0`) ;
  - erreurs de retour traduites (`access_denied`, `invalid_state`, `unknown`), jamais affichées brutes.
- **Alternatives écartées** :
  - jetons en `localStorage` : lisibles par n'importe quel script de l'origine et persistants ;
  - BFF (session serveur et cookie `HttpOnly`) : plus sûr contre le vol de jeton, mais il demande un stockage de session et une protection CSRF dans `core`. À réexaminer avant l'ouverture publique.
- **Conséquences** : la restauration silencieuse dépend du cookie de session Keycloak. Si un navigateur bloque ce cookie dans une iframe (navigateurs qui isolent les cookies même entre sous-domaines du même site), l'utilisateur doit cliquer « Se connecter » à chaque rechargement ; Keycloak le reconnecte sans mot de passe.

### D-39 — Service de l'interface en dev
- **Contexte** : Caddy (conteneur) doit joindre Vite et `core`, lancés sur l'hôte et à l'écoute sur `127.0.0.1` seulement.
- **Choix** : Caddy en `network_mode: host`, `default_bind 127.0.0.1`, sans port 80 ; Keycloak, Mailpit et SeaweedFS publiés sur `127.0.0.1:18080`, `:18025`, `:18333`. Amont arrêté : `/api/*` répond 503 en `problem+json`, le reste sert la page d'attente.
- **Alternatives écartées** : Vite et `core` en conteneurs (dépendances natives liées à la plateforme de l'hôte) ; écoute sur `0.0.0.0` ou sur l'adresse du pont Docker (exposition au réseau local).
- **Conséquences** : natif sous Linux ; sous Docker Desktop, le réseau hôte s'active dans les réglages. La CSP de production (Caddy, phase 0.6) doit reprendre `contentSecurityPolicy({ mode: 'strict' })`.

## Détails des décisions de la session 9 (phase 0.6)

### D-40 — Intégration continue
- **Contexte** : le dépôt devient public. La CI exécute le code des PR, y compris celles des forks, et publie des images. D-17 exige une CI portable (logique dans les scripts du dépôt).
- **Choix** :
  - le YAML n'appelle que `pnpm <script>`, `pnpm install --frozen-lockfile`, `pnpm exec playwright install` ou `bash tools/….sh` : vérifié par `tools/ci/workflows.test.ts`, qui contrôle aussi l'épinglage, les déclencheurs, les permissions, les identifiants du checkout et l'absence d'expression `${{ }}` dans un `run:` ;
  - `zizmor` (persona *pedantic*, hors ligne) dans `pnpm security` ;
  - écriture (`packages`, `id-token`) seulement pour `publish`, seulement sur un push vers `main`, dans l'environnement `release` ; `publish` n'utilise pas le cache partagé avec les PR ;
  - Dependabot pour les actions et les images de base seulement, avec 7 jours de délai.
- **Alternatives écartées** : logique de construction dans le YAML (non portable) ; actions épinglées par étiquette (déplaçables) ; Dependabot ou Renovate pour npm (en conflit avec l'âge minimal de pnpm ; mises à jour à la main).
- **Conséquences** : protection de `main` à régler dans GitHub (`docs/dev/ci.md`). Tout nouveau `run:` passe par un script du dépôt.

### D-41 — Images et publication
- **Contexte** : `docs/02-architecture.md` §11 prévoit des images construites une fois et promues. `infra/README.md` exige des images multi-stage, non-root, épinglées.
- **Choix** :
  - Node exécute directement les sources TypeScript : le code en production est celui que les tests ont vérifié, sans transpilation. Il faut une syntaxe effaçable (`erasableSyntaxOnly`) ; un test démarre `core` et `worker` par `node` sans `tsx` ;
  - installation `--prod --filter-prod` : seules les dépendances de production de l'app et des paquets du dépôt dont elle dépend (`--filter` suivait les `devDependencies` et embarquait Testcontainers) ;
  - `.dockerignore` en liste d'autorisation : ni `.env`, ni `.git`, ni `infra/` (hors `web.Caddyfile`), ni tests ;
  - `pnpm images:check` démarre chaque image, vérifie l'utilisateur, cherche les chemins interdits et, pour `web`, compare les en-têtes servis à `csp.ts` au caractère près ;
  - `syft` et `cosign` tournent en conteneurs épinglés, avec l'utilisateur de l'hôte et `--mount` (jamais `-v`, qui crée un dossier à la place d'un fichier absent) ;
  - miroir Codeberg poussé par GitHub (Codeberg déconseille les miroirs « pull ») ; le jeton passe par la configuration git d'environnement.
- **Alternatives écartées** :
  - compilation en JavaScript (`tsc` ou bundler) : une étape et des cartes de source de plus, et du code différent de celui testé ;
  - `pnpm deploy` : il place les paquets du dépôt sous `node_modules`, où Node refuse d'effacer les types ;
  - clé de signature gérée par le projet : un secret de plus à protéger ;
  - miroir « pull » configuré sur Codeberg.
- **Conséquences** :
  - l'image `web` fixe l'émetteur OIDC et l'URL du dépôt à la construction : une image par environnement, jusqu'à une configuration au démarrage ;
  - les images `main` sont reconstruites par `publish` (mêmes sources et lockfile que celles contrôlées par `images`) ;
  - limitation de débit (A1) à faire avant toute exposition publique, au déploiement.

## Détails des décisions de la session 10 (phase 1.1)

Les choix de D-42 à D-48 sont dans le tableau ; le modèle de menace est `docs/securite/drive.md`. Précisions apportées pendant la réalisation :

- **D-42** : la session est réclamée par un seul `UPDATE … WHERE status = 'pending'` (deux `PUT` simultanés : un seul passe) ; un abandon n'efface jamais un contenu enregistré ; les dossiers d'un téléversement sont créés par lots de 500 chemins au plus ; un fichier ne peut pas être créé sous le niveau 64. Une session `pending` vit 1 h, une session `receiving` 24 h ; 100 sessions ouvertes au plus par utilisateur (`429 too-many-uploads`). Un second `PUT` du contenu donne 404, un `PUT` concurrent 409 `upload-not-pending`. Le client envoie 3 fichiers à la fois et renouvelle le jeton une seule fois sur 401.
- **D-43** : `restore` exige `editor` sur le parent de destination ; une mutation de la racine répond 404.
- **D-46** : les en-têtes de sécurité sont aussi posés sur la réponse 404 du ticket ; 32 usages au plus par ticket ; pas de `HEAD` (Fastify lirait l'objet S3 entier pour le jeter). Le journal des requêtes de `core` remplace le ticket par `[ticket]`.
- **D-47** : plafond de déploiement par défaut de 20 Gio ; les valeurs des offres restent provisoires.
- **D-48** : vider la corbeille se fait en une transaction (lignes, compteur, sessions des dossiers supprimés), sans liste de paramètres (testé avec 70 000 fichiers) et avec un index sur chaque clé étrangère ; l'événement suit par l'outbox.
- **Interface** : `<dialog>` natif pour les boîtes de dialogue (aucun style injecté, compatible avec la CSP stricte) ; une seule région live partagée ; la zone de dépôt n'est pas focusable, les boutons « Téléverser » en tiennent lieu (WCAG 2.5.7).

## Détails des décisions de la session 11 (phase 1.2)

Plan : `docs/plans/2026-12-08-phase-1.2-instance-personnelle.md` ; modèle de menace : `docs/securite/instance.md` ; exploitation : `docs/ops/instance.md` et `docs/ops/restauration.md`. Précisions apportées pendant la réalisation :

- **D-49** : six fichiers de secrets (`newgate-postgres.env`, `-keycloak.env`, `-core.env`, `-worker.env`, `-admin.env`, `-seaweedfs-s3.json`), générés une seule fois par `secrets.sh` sur le serveur, jamais affichés ni écrasés. Deux identités S3 : `newgate-app` (objets du bucket, pour `core` et le worker) et `newgate-admin` (création du bucket). Les chemins n'acceptent que `[A-Za-z0-9._/-]`.
- **D-51** : le limiteur par utilisateur a son propre magasin ; les seuils de transfert et de débit minimal ne valent que sur l'instance personnelle derrière Netbird. Échéance par transfert, plafond par tenant et corps JSON lents : avant l'ouverture publique (`docs/securite/drive.md` D9, `docs/securite/api-core.md` A6).
- **D-52** : la répétition a trouvé quatre défauts, corrigés : Keycloak se dit prêt avant la fin de l'import du realm (sonde sur la découverte du realm) ; le maître SeaweedFS peut mettre 2 minutes à être élu (sonde sur l'élection et le serveur de volumes) ; SeaweedFS dépasse 256 Mio sous charge (512 Mio par défaut) ; `comm` refusait le tri en locale française (`LC_ALL=C`). Non répétés : propriétaires root (restic et `secrets.sh` tournent sous l'utilisateur du runner), `fs.meta.load`, connexion par navigateur et OTP.
- **D-53** : `core` découvre le realm par `http://keycloak:8080` (`NEWGATE_OIDC_DISCOVERY_BASE`, Keycloak en `KC_HOSTNAME_BACKCHANNEL_DYNAMIC`) ; l'émetteur reste l'adresse publique. Postgres en SCRAM sur le réseau, socket locale sans mot de passe pour `pg_dumpall`. SeaweedFS n'expose que S3 sur son réseau. Chaque routeur Traefik porte son middleware HSTS. Réseau `newgate-proxy` dédié, uid dédié et secrets par fichier plutôt que par l'environnement : reportés.
- **D-54** : la tâche 5 du plan reste à faire si l'hôte retenu est arm64.
- **D-55** : la sonde de `core` est `/health/ready` (pas `/api/v1/health/ready`) ; Traefik la route vers `core`.

## Détails des décisions de la session 12 (tournée de bases, 2.1)

Plan : `docs/plans/2026-12-08-phase-2.1-agenda-contacts.md` ; feuille de route : `docs/plans/phase-2.md`. Conception des agents `produit`, `architecte`, `protocoles` et `juridique` (2026-12-08) ; arbitrages E1 à E9 de Francis.

- **D-26 (précision, D-57)** : un module reçoit son schéma, son rôle `ng_<module>`, son pool et son outbox avec sa première table. `calendar` et `contacts` n'en ont pas en 2.1 : ils n'ouvrent pas de base.
- **D-59** : Stalwart 1.2.x (la 1.0 ne reçoit plus de correctifs). Le dépôt amont est sous double licence AGPL-3.0 / SEL v3 ; 77 fichiers et 2 395 extraits sont sous SEL seule, tous derrière la fonction Cargo `enterprise`. L'image officielle les embarque (inactifs sans clé) : elle est écartée au titre de D-18. Une compilation sans `enterprise` a un format de données incompatible avec l'officielle : le choix est définitif pour une base donnée. Sans tenants, plusieurs chemins traversent les comptes (principaux, disponibilités, ACL, planification) : ils sont coupés par configuration et couverts par des tests d'isolation rejoués à chaque montée de version.
- **D-60, D-62** : `core` et Stalwart ne partagent que le réseau interne `groupware` ; l'interface web ne parle jamais à Stalwart. Les mots de passe d'application sont ceux de Stalwart, parce qu'IMAP et SMTP (2.2) doivent être vérifiés par Stalwart lui-même.
- **Exchange** : Stalwart 1.2 apporte EWS, MAPI over HTTP et ActiveSync sous AGPL. Non compilés en 2.1 ; la compatibilité Outlook est à instruire au retour de la tournée.
- **Cycle de vie** : un utilisateur désactivé dans Keycloak garde l'accès DAV par ses mots de passe d'application tant que son compte Stalwart n'est pas suspendu. Préalable à tout utilisateur tiers.

## Modèle pour une nouvelle décision

```
### D-xx — Titre
- Statut : Proposée | Acceptée (date) | Remplacée par D-yy
- Contexte : quel problème, quelles contraintes
- Choix : ce qu'on fait
- Alternatives écartées : et pourquoi
- Conséquences : ce que ça implique (positif et négatif), comment revenir en arrière
```
