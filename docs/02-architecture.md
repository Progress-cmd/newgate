# NewGate : architecture (v1)

> Mise à jour : 2026-12-07 · Statut : **acceptée** pour démarrer la phase 0. Toute modification passe par `docs/decisions.md`.
> Pourquoi ces choix : `docs/01-etude-technique.md`.

---

## 1. Vue d'ensemble

```
   Navigateur (SPA/PWA)         Clients standard                  Applis Matrix
   ───────────────────          (Thunderbird, Outlook,            (Element X mobile…)
          │                      iOS/Android, DAVx⁵)                    │
          │ HTTPS / WSS                │ IMAP SMTP CalDAV CardDAV        │ Matrix C-S API
          ▼                            ▼                                 ▼
 ┌─────────────────────────────── Caddy (TLS, routage par hôte/chemin) ───────────────────────────┐
 └──┬──────────────┬──────────────┬──────────────┬─────────────┬──────────────┬──────────────┬────┘
    │              │              │              │             │              │              │
 ┌──▼───┐     ┌────▼────┐    ┌────▼─────┐  ┌─────▼────┐  ┌─────▼────┐   ┌─────▼─────┐  ┌─────▼────┐
 │ web  │     │  core   │    │ realtime │  │ Keycloak │  │ Stalwart │   │ Matrix HS │  │ LiveKit  │
 │ SPA  │     │ API REST│    │ Yjs +    │  │  OIDC    │  │ mail/cal │   │ (phase 3) │  │ (phase 3)│
 │static│     │ modules │    │ notifs WS│  │          │  │(phase 2) │   │           │  │ + TURN   │
 └──────┘     └──┬───┬──┘    └──┬───────┘  └──────────┘  └──────────┘   └───────────┘  └──────────┘
                 │   │          │                ▲  Collabora Online (WOPI, phase 1) ▲
                 │   └──────┐   │                └──────── adaptateurs dans les modules ┘
          ┌──────▼──┐   ┌───▼───▼──┐   ┌──────────┐
          │PostgreSQL│  │  Valkey  │   │ S3       │◄──── worker (file de tâches Postgres :
          │ RLS      │  │ cache,   │   │ SeaweedFS│      antivirus, aperçus, indexation,
          └──────────┘  │ pub/sub  │   └──────────┘      IA, envoi de notifications…)
                        └──────────┘
```

### Processus écrits par NewGate

| App | Rôle | Pourquoi séparée |
|---|---|---|
| `apps/web` | SPA React : shell + toutes les applis chargées à la demande | Fichiers statiques, rien à opérer |
| `apps/core` | API REST du monolithe modulaire | Un seul déploiement backend |
| `apps/realtime` | Co-édition Yjs (Hocuspocus) + canal de notifications/présence en WebSocket | Connexions longues, profil de charge différent |
| `apps/worker` | Exécute les tâches asynchrones et les événements de domaine | Isole le travail lourd et les fichiers non fiables |

Les images et les PDF se consultent dans une **visionneuse** (D-94, D-95) : une page statique de `web`, servie sur l'origine de contenu (`/v/`), dans une iframe en origine opaque de l'appli ; `core` lui sert les octets (`GET /d`) sur présentation d'un ticket, et pdf.js rend les PDF. Le code qui décode un fichier non fiable n'a ainsi accès ni aux jetons ni à l'API.

Les quatre apps sont **fines** : elles assemblent des modules (`modules/*`) et des paquets (`packages/*`). Toute la logique métier est dans les modules.

### Briques tierces (intégrées, jamais modifiées)

| Brique | Standard d'intégration | Arrive en |
|---|---|---|
| Keycloak | OIDC (+ SAML/LDAP côté client, SCIM) | Phase 0 |
| SeaweedFS | API S3 | Phase 0 |
| Collabora Online | WOPI (NewGate = hôte WOPI) | Phase 1 |
| Stalwart | JMAP, IMAP, SMTP, CalDAV, CardDAV + API d'administration | Phase 2 |
| Matrix (Synapse + MAS, ou Tuwunel) | API client-serveur Matrix + Application Service | Phase 3 |
| LiveKit + TURN | WebRTC + API serveur (jetons) | Phase 3 |

Chaque brique est cachée derrière un **adaptateur** dans `modules/<module>/infra/<brique>/`. Le reste du code ne connaît que l'API du module.

---

## 2. Organisations, comptes et offres

### Tenants

- **Tout compte appartient à exactement un tenant.** Deux types :
  - `personal` : créé à l'inscription gratuite, un seul membre (offre gratuite) ;
  - `organization` : entreprise ou association, plusieurs membres, un ou plusieurs admins.
- Collaboration entre tenants par **partage externe et invités** (comme M365), jamais en mélangeant les tenants.
- Un compte `personal` peut être converti ou rattaché à une organisation (migration de données prévue dans `tenancy`).

### Offres et droits d'usage (entitlements)

Le module `tenancy` porte un **catalogue d'offres** et calcule pour chaque tenant ses droits d'usage :

```
plan (free, pro, business…) ──► entitlements { storage_gb, mail_send_per_day, custom_domain,
                                               max_members, meet_max_participants, sso_saml,
                                               ai_requests_per_month, retention_days … }
```

- Le code ne teste **jamais** le nom de l'offre (`if plan === 'free'`) : il teste un droit (`entitlements.custom_domain`). Les offres peuvent ainsi changer sans toucher au code.
- Les plafonds (droits d'usage) viennent de `tenancy` ; chaque module compte sa propre consommation et la vérifie dans ses transactions. Stockage : compteur `drive.usage` avec réservation atomique (D-45). Envois et requêtes IA : même principe dans leurs modules.

### Contraintes propres à l'offre gratuite (dès la conception)

Une offre gratuite avec mail attire spam, phishing et hébergement de fichiers illicites. Une seule vague d'abus peut faire blacklister les IP de tous les clients. D'où :
- **Plafonds d'envoi** de mails bas et progressifs (confiance qui augmente avec l'ancienneté), vérification à l'inscription, détection des comportements anormaux.
- **Pool d'IP d'envoi séparé** pour les comptes gratuits et les comptes payants.
- **Liens publics** limités et analysés (antivirus, limites de téléchargement), pas d'hébergement de site.
- **Outils de modération** dans la console d'admin interne : suspension, gel des envois, traitement des signalements (le DSA impose un mécanisme de notification et d'action à tout hébergeur).
- Pas de domaine personnalisé en gratuit : adresse `@<domaine NewGate>`.

---

## 3. Identité et authentification

- **Keycloak, un seul realm** `newgate` avec la fonction *Organizations* : 1 organisation Keycloak = 1 tenant. Pas un realm par tenant : ça ne passe pas à l'échelle au-delà de quelques centaines.
- Le SPA s'authentifie en **OIDC Authorization Code + PKCE** (client public `newgate-web`, `oidc-client-ts`). Les appels API portent un **jeton d'accès court** (5 min), renouvelé silencieusement par jeton de rafraîchissement (avec rotation). Les jetons restent **en mémoire** ; au chargement, la session est restaurée par une iframe `prompt=none` (D-38).
- `core` valide le jeton (signature asymétrique via JWKS obtenues par découverte OIDC, `iss` exact, audience `newgate-api`, `typ = Bearer`, `exp`) et en tire le `sub` et le `tenant_id` (D-35). **Le tenant ne vient jamais d'un paramètre client.** Le claim `tenant_id` provient d'un attribut utilisateur Keycloak (`newgate_tenant_id`) que seul un administrateur peut lire ou modifier (D-30) : aucune recherche du tenant hors contexte RLS.
- Le compte `identity` est créé à la première requête authentifiée, à partir du jeton (`sub`, `email`, `name`), dans le tenant du jeton. Un tenant, lui, n'est jamais créé à la volée (D-35).
- Les clients d'entreprise branchent leur propre annuaire (SAML/OIDC fédéré, LDAP) via Keycloak, avec le provisioning SCIM géré par `identity`.
- MFA : passkeys (WebAuthn) + TOTP. Mots de passe d'application pour CalDAV et CardDAV (2.1), puis IMAP et SMTP (2.2) : générés et vérifiés par Stalwart, pilotés par le module `mail`, montrés une seule fois, créés après une authentification récente (D-62).
- `realtime`, Stalwart, Matrix et LiveKit reçoivent des **jetons dérivés** à durée courte, émis par `core` ou par Keycloak, jamais le jeton principal de l'utilisateur. Pour Stalwart : un JWT ES256 signé par `core`, valable 60 s, réduit à une portée et lié au compte de l'utilisateur (D-61).

---

## 4. Modules distincts sur un socle commun (D-26)

### Le principe

On sépare deux questions qu'on confond souvent :

| | Comment le **code** est découpé | Comment c'est **déployé** |
|---|---|---|
| Monolithe classique | Un seul bloc, tout se mélange | Un seul processus |
| Microservices | Services séparés | Un processus et une base par service |
| **NewGate** | **Modules distincts** : un paquet, un schéma Postgres et un rôle de connexion par module ; communication par API et événements uniquement | **Ensemble par défaut** (un seul `core`), mais chaque module peut être sorti dans son propre processus sans réécriture |

On a donc l'isolation des microservices dans le code et dans la base, sans leur coût d'exploitation tant qu'il n'est pas justifié. Le socle commun, ce sont les paquets `packages/*` (`platform`, `testing`, `ui`…) et les modules transverses des couches 1 à 3 (`tenancy`, `identity`, `authz`, `audit`, `notifications`).

### Ce qui rend un module « distinct » (et extractible)

1. **Son propre paquet** `@newgate/module-<nom>`, qui n'exporte que `src/index.ts`.
2. **Son propre schéma Postgres** (`drive.files`, `authz.relations`…) et **son propre rôle de connexion** `ng_<nom>`, qui n'a de droits que sur ce schéma. Une injection SQL dans `drive` ne peut physiquement pas lire `identity`. C'est **Postgres** qui l'impose, pas une convention.
3. **Son propre pool de connexions**, ouvert avec ce rôle.
4. **API publique indépendante du transport** : uniquement des fonctions `async` qui prennent et renvoient des données sérialisables (validées par Zod). Pas d'objet partagé, pas de transaction passée en paramètre. Aujourd'hui c'est un appel de fonction ; demain, le même contrat peut passer par HTTP.
5. **Aucune transaction ne couvre deux modules.** La cohérence entre modules passe par les événements (outbox) et des gestionnaires idempotents.
6. **Composition au déploiement** : la variable `NEWGATE_MODULES` choisit les modules chargés par un processus (`all` par défaut). Le jour où le mail doit tourner à part, on lance un `core` avec `NEWGATE_MODULES=mail`.

Ce qui tourne **déjà** dans un processus séparé, pour des raisons de sécurité : l'analyse antivirus des contenus (D-88 à D-93) se fait dans `clamd`, un service à part sur un réseau interne sans sortie, que seul le `worker` joint ; le worker n'interprète jamais un contenu non fiable, il le passe en flux à `clamd` et écrit le verdict avec un rôle Postgres limité aux colonnes d'analyse (`ngw_drive`, en plus de `ng_drive` et du relais `ngr_drive`) ; les conversions et aperçus à venir suivront le même principe (traitement hors du processus de l'API, sans accès réseau). Les briques tierces (Keycloak, Stalwart, Collabora, Matrix, LiveKit) sont des services à part.

### Modules et dépendances autorisées

Les modules sont rangés en couches. **Un module ne peut dépendre que de modules de couches inférieures.** Il n'y a aucune dépendance entre modules d'une même couche ; si elle devient nécessaire, on passe par un événement ou on revoit le découpage (décision à noter).

```
Couche 7  admin · importer                 orchestrateurs : personne ne dépend d'eux
Couche 6  meet · ai
Couche 5  pages (→drive) · calendar (→mail) · contacts (→mail) · email (→mail)
Couche 4  drive · mail · chat · search
Couche 3  authz · audit · notifications
Couche 2  identity
Couche 1  tenancy
Couche 0  packages/platform                paquet technique (DB, config, logs, outbox, contexte tenant)
```

| Module | Responsabilité |
|---|---|
| `tenancy` | Tenants, domaines, offres, droits d'usage, quotas |
| `identity` | Utilisateurs, groupes, profils, lien Keycloak, SCIM |
| `authz` | **Modèle de droits unique** : relations, héritage, partage, liens publics, invités |
| `audit` | Journal d'audit en ajout seul, consultable par l'admin du tenant |
| `notifications` | Notifications in-app (via `realtime`), mail, push |
| `drive` | Fichiers, dossiers, versions, corbeille, aperçus, antivirus, **hôte WOPI**, WebDAV |
| `pages` | Pages collaboratives natives (notes, wiki, BlockNote + Yjs) : métadonnées, instantanés, export. **Les documents Word/Excel/PowerPoint ne sont pas ici** : ils vivent dans `drive` et s'éditent via WOPI (D-28) |
| `mail` | Adaptateur Stalwart, seul module à lui parler : comptes (`mail.accounts`), jetons dérivés, client JMAP interne, mots de passe d'application ; puis boîtes, domaines et règles anti-abus (2.2) (D-57) |
| `calendar`, `contacts` | Agenda et contacts : correspondance JSCalendar et JSContact, routes REST, imports `.ics` et `.vcf` ; données dans Stalwart (JMAP pour l'interface, CalDAV et CardDAV pour les clients), invitations plus tard (D-57, D-58) |
| `email` | Webmail (2.2, D-76, D-77) : façade REST sur JMAP Mail, `From` imposé à une identité du compte, assainissement HTML côté serveur et tickets de l'origine de contenu (`hosts.content`) ; import d'anciennes boîtes (D-106), dont il garde les empreintes (`email.imports`, `email.import_items`), jamais le contenu ; rédaction mise en forme, triée par `core`, et signature de chaque adresse (`email.signatures`, D-107) |
| `chat` | Provisioning Matrix, salons liés aux équipes et réunions, Application Service |
| `meet` | Salles LiveKit, jetons, enregistrements, transcription |
| `search` | Index unifié, requêtes **filtrées par les droits** |
| `ai` | Passerelle IA : fournisseurs, quotas, journalisation, RAG filtré par droits |
| `admin` | Console d'administration du tenant + console interne NewGate (modération) |
| `importer` | Migration depuis Microsoft 365 (Graph), IMAP, WebDAV |

### Structure interne d'un module

```
modules/drive/
├── package.json        # nom : @newgate/module-drive
├── src/
│   ├── index.ts        # API PUBLIQUE : seul point d'entrée importable par les autres
│   ├── domain/         # Entités et règles métier pures, sans I/O
│   ├── application/    # Cas d'usage (commandes/requêtes) : vérifient les droits, orchestrent
│   ├── infra/          # Dépôts Drizzle, S3, adaptateurs tiers (collabora/, wopi/)
│   ├── http/           # Routes Fastify + schémas Zod (→ OpenAPI)
│   ├── jobs/           # Gestionnaires de tâches et d'événements (exécutés par worker)
│   ├── events.ts       # Événements publiés (drive.file.uploaded…)
│   ├── schema.ts       # Tables Drizzle du module, dans le schéma Postgres `drive`
│   └── migrations/     # Migrations SQL du module (dont les politiques RLS)
└── test/
```

### Règles (vérifiées en CI avec dependency-cruiser)

1. Un module n'importe que `@newgate/module-x` (son `index.ts`), jamais `@newgate/module-x/src/...`.
2. Le sens des dépendances suit le schéma ci-dessus ; aucun cycle.
3. `domain/` n'importe ni `infra/`, ni `http/`, ni une bibliothèque d'I/O.
4. Un module ne lit ni n'écrit **jamais** les tables d'un autre module (imposé par les droits Postgres du rôle `ng_<module>`).
5. Les effets de bord inter-modules (indexer, notifier, auditer) passent par des **événements**, pas par des appels directs.

---

## 5. Cycle d'une requête

```
SPA ──HTTP + Bearer──► Caddy ──► core (Fastify)
  1. Authentification (toute route /api/v1 sauf déclarée publique) : valide le JWT
     → request.auth { subject, tenantId, email, name } ; 401 problem+json sans raison sinon
  2. Validation de l'entrée (schéma Zod) → 400 au format problem+json (RFC 9457) si invalide,
     avec le chemin et le code de chaque problème, jamais la valeur reçue
  3. Transaction ouverte sur le pool du module (rôle ng_<module>),
     puis SET LOCAL app.tenant_id = '<tenantId validé>'  (local à la transaction)
     → RLS : toute requête SQL ne voit que ce tenant, même en cas de bug applicatif
  4. Cas d'usage : authz.check(user, 'edit', file) → 403/404 si refusé
  5. Écritures métier + insertion des événements dans la table outbox (MÊME transaction)
  6. Commit → réponse
  7. worker lit l'outbox de chaque module avec le rôle relais ngr_<module> (D-31, D-36)
     → lots de 50, bail de 60 s ; exécute les gestionnaires (idempotents, au moins une fois)
     → un échec laisse l'événement, qui revient après le bail
     → search.index, audit.record, notifications.send, realtime (pub/sub Valkey)
```

Conventions d'API : REST, préfixe `/api/v1`, OpenAPI 3.1 généré depuis les schémas Zod des routes (`/api/v1/openapi.json`), pagination par curseur, clés d'idempotence sur les `POST` sensibles, erreurs RFC 9457 de type `/problems/<slug>`. Toute réponse passe par un schéma Zod de sortie : un champ qu'il ne liste pas n'est jamais envoyé. Chaque réponse porte `x-request-id` ; celles de `/api/v1`, `cache-control: no-store`. Identifiants **UUIDv7**, dates `timestamptz` en UTC.

---

## 6. Modèle de droits (`authz`)

Modèle relationnel inspiré de Zanzibar, stocké dans Postgres :

```
authz_relations(tenant_id, object_type, object_id, relation, subject_type, subject_id, subject_relation)

exemples :
  folder:F1   #owner   @ user:alice
  folder:F1   #viewer  @ group:compta#member         (tous les membres du groupe)
  file:D7     #parent  @ folder:F1                   (héritage dossier → fichier)
  file:D7     #viewer  @ link:L9                     (lien de partage)
  group:compta#member  @ user:bob
```

- Relations de base : `owner` ⊃ `editor` ⊃ `commenter` ⊃ `viewer` ; héritage par `parent`.
- API du module : `check(subject, permission, object)`, `listObjects(subject, permission, type)` (pour la recherche et l'IA), `write/delete` de relations.
- Implémentation v1 (D-33) en SQL récursif, **sans cache** tant qu'aucune mesure ne le justifie (un cache Valkey invalidé par événement viendra ensuite). Au plus 16 niveaux sur une chaîne d'héritage ou d'appartenance ; un `parent` qui créerait un cycle est refusé. Si les performances l'exigent, l'interface permet de passer à **OpenFGA** sans toucher aux modules appelants.
- Liens publics et invités externes = sujets particuliers (`link:`, `guest:`), avec expiration et révocation.
- **Drive (D-43)** : l'arborescence (`parent`) reste dans le module `drive`, qui calcule la chaîne d'ancêtres (64 niveaux au plus) et appelle `checkAny(subject, permission, objects)`. `authz` ne stocke que les attributions : `owner` sur la racine de chaque utilisateur, puis les partages (1.8). L'exemple `file:D7 #parent @ folder:F1` ci-dessus ne s'applique donc pas au drive.

---

## 7. Données et stockage

- **PostgreSQL** : une base, **un schéma et un rôle de connexion par module**, RLS activée **et forcée** sur toutes les tables portant `tenant_id`, aucun rôle applicatif avec `BYPASSRLS`. Les migrations sont exécutées par un rôle d'administration distinct, jamais par les rôles des modules. Politique RLS canonique : `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid`. Le `NULLIF` évite qu'une connexion réutilisée, dont la variable vaut une chaîne vide, provoque une erreur ou une fuite. Migrations versionnées, jamais modifiées après merge, compatibles avant/arrière.
- **Stockage objet** : un bucket par environnement. Clés `t/{tenant_id}/{module}/{uuid}`. **Pas de déduplication entre tenants** : elle révélerait l'existence d'un fichier chez un autre tenant. Chiffrement côté serveur ; clés par tenant plus tard.
- **Valkey** : cache (droits, sessions), pub/sub (`core`/`worker` → `realtime`), limitation de débit. Aucune donnée qu'on ne peut pas perdre.
- **Recherche** : Postgres FTS en v1 dans `search`, puis Meilisearch/OpenSearch derrière la même interface.

---

## 8. Temps réel

- `realtime` héberge **Hocuspocus** (Yjs). À la connexion, il vérifie auprès de `core` (jeton dérivé) le droit sur le document. Les mises à jour Yjs sont persistées par le module `pages` (journal + instantanés compactés).
- Même processus : canal WebSocket `notifications/présence`, alimenté par le pub/sub Valkey.
- Le chat n'y passe **pas** : il passe par Matrix (§9).

---

## 9. Chat : Matrix (décision D-11)

> Chat et visio sont retirés de la feuille de route (D-83). Cette section, et les mentions de Matrix, LiveKit, `chat` et `meet` ailleurs dans ce document, sont gardées pour une éventuelle reprise : rien n'est à construire ni à prévoir.

- **Serveur Matrix** auto-hébergé. Choix final en phase 3 entre **Synapse + MAS** (implémentation de référence, nécessaire pour Element X avec OIDC) et **Tuwunel** (Rust, léger, serveur OIDC intégré). Dans les deux cas, connexion via Keycloak.
- **Interface** : le chat est une appli du shell NewGate, construite sur le SDK client Matrix (crypto Rust en WASM). Les utilisateurs peuvent aussi utiliser Element X sur mobile **dès le premier jour**.
- **Module `chat`** : création des salons d'équipe, de réunion et de document ; synchronisation des membres avec les groupes `identity` via un **Application Service** ; bots (notifications, IA).
- **Point dur à trancher en phase 3 : le multi-tenant.** Un serveur Matrix a un seul `server_name`. Options : (a) un serveur partagé (`@alice.acme:chat.newgate…`) avec des règles d'isolation entre tenants (annuaire, invitations) ; (b) un serveur par tenant à domaine personnalisé (offres payantes) ; (c) un mélange des deux. À instruire avec les agents `architecte` et `securite`.
- E2EE : activé par défaut dans les messages privés, configurable par l'admin pour les salons d'équipe. Les salons chiffrés ne sont **pas** indexés côté serveur (ni recherche globale, ni IA). C'est un compromis assumé, à expliquer dans l'interface.

---

## 10. Frontend

```
apps/web/
├── csp.ts          # CSP de l'interface (stricte en preview et en production, assouplie en dev)
├── index.html, silent-renew.html
├── e2e/            # Parcours Playwright (pnpm e2e)
└── src/
    ├── shell/      # Accueil, shell, lanceur d'applis, menu de compte, pages publiques
    ├── apps/       # drive/ office/ pages/ mail/ calendar/ contacts/ chat/ meet/ admin/ …
    │               # 1 appli = 1 route chargée à la demande ; pas d'import direct entre applis
    ├── lib/        # Auth OIDC, client API, session, i18n, configuration
    ├── locales/    # fr.json, en.json (mêmes clés, test)
    └── router.tsx  # Routes déclarées en code (TanStack Router)
```

À part de la SPA, `apps/web/viewer/` construit les **pages de visionneuse** (`image.html`, `pdf.html`, D-95 ; `text.html`, D-127) : une seconde construction Vite (`vite.viewer.config.ts`), sans code de l'appli (React n'y sert qu'à mettre en forme le Markdown, chargé à la demande), avec leur propre CSP (`viewer-csp.ts`, directive `sandbox` comprise). L'image `web` les sert sur son port 8082, sous `/v/`, seulement avec les origines de l'appli et de contenu.

Une appli n'importe jamais une autre appli : elle passe par `packages/*` ou par des liens et événements du shell (ex. « ouvrir dans Docs »). `apps/web` et `packages/ui` n'importent ni les modules ni `@newgate/platform` : ils ne connaissent que l'API HTTP (règle `web-not-backend`).

- **Routes** : `/` (shell si connecté, sinon accueil public), `/auth/callback` (retour de Keycloak), `/source` (code source et licence, publique), page introuvable. Chaque route a son titre de document.
- **Design system** (`packages/ui`) : jetons CSS (`tokens.css`, thèmes clair et sombre, contraste AA testé), thème Tailwind 4 (`theme.css`), composants accessibles sur Radix. Aucun texte en dur : les libellés viennent de l'appli.
- **i18n** : i18next, français par défaut, anglais complet ; la langue suit le navigateur, puis le choix de l'utilisateur (mémorisé), et `<html lang>` suit la langue. Keycloak reçoit la langue (`ui_locales`).
- **CSP** : `script-src 'self'` et `style-src 'self'` sans `unsafe-*` sur la version construite ; seule origine externe : l'émetteur OIDC (`connect-src`, `frame-src`, `form-action`). Les tests E2E échouent sur toute violation (D-37, D-39).
- **Erreurs** : une erreur de l'API est affichée par un message traduit choisi selon son `type` RFC 9457, jamais par son texte brut.
- **Accessibilité** : lien d'évitement, repères, focus visible, tout au clavier ; axe sans violation (WCAG 2.2 AA) en tests de composants et en E2E.

---

## 11. Déploiement

**Développement** : `infra/compose/dev.yml` (Postgres, Valkey, SeaweedFS, Keycloak, Stalwart, Caddy, Mailpit), applis en mode watch, `https://newgate.localhost`, deux tenants de démonstration.

**Production v1** (hébergeur UE) :

| Machine | Rôle |
|---|---|
| `app-1` | Caddy, web, core, realtime, worker (Docker Compose) |
| `db-1` | PostgreSQL + pgBackRest (ou Postgres managé) |
| S3 managé UE ou SeaweedFS | Objets |
| `mail-1` (phase 2) | Stalwart, IP dédiées avec bonne réputation, rDNS |
| `meet-1` (phase 3) | LiveKit + TURN (UDP public) |
| `office-1` (phase 1) | Collabora Online |

Environnements `dev` → `staging` → `prod`, images construites une seule fois et promues. Kubernetes en phase 2, quand la charge ou la haute disponibilité le justifient.

**Images** (D-41, `docs/dev/ci.md`) :
- `newgate-core` et `newgate-worker` : `node:24-alpine`, non-root, Node exécute les sources TypeScript sans compilation ;
- `newgate-web` : Caddy non-root sur le port 8080, la SPA construite, la CSP stricte et les en-têtes de sécurité ; la configuration (émetteur OIDC, lien du code source) est lue au démarrage (D-50), une seule image sert partout ; le TLS est porté par le proxy de bord.

Publiées sur GHCR par la CI à chaque commit de `main` (`sha-<commit>`, `main`), avec un SBOM CycloneDX attesté et une signature `cosign` sans clé. On déploie par empreinte (`@sha256:…`), après `cosign verify`.

**Instance personnelle** (phase 1.2, D-49 à D-55) : la stack est **rendue** par `pnpm ops:stack <commit> --instance <instance.yaml>`, après vérification `cosign` liée au commit. La configuration d'une instance (`instance.yaml`, hors du dépôt public ; exemple fictif dans `infra/instance.example/`) choisit un **profil d'exposition** ; seul `traefik` existe pour l'instant : derrière un Traefik existant, sur son réseau externe, avec ses options TLS 1.3 et HSTS, aucun port publié. Le rendu produit `compose.yaml` (images épinglées, services durcis, réseaux internes `db` et `storage`), le realm Keycloak de production, `secrets.sh` (secrets tirés sur le serveur, un fichier par service), `deploy.sh` (migrations, démarrage, contrôle des ports) et un README d'exploitation. Les commandes d'administration passent par `core admin …` (`bootstrap`, `migrate`, `create-bucket`, `create-tenant`, `verify-storage`). Sauvegarde, restauration et répétition en CI : `docs/ops/restauration.md` ; mise en service : `docs/ops/instance.md`.

**Stalwart** (2.1, D-59, D-63, D-66) : image `newgate-stalwart` compilée par NewGate sans la partie Enterprise, signée comme les autres. Données dans une base `stalwart` du même Postgres (couverte par `pg_dumpall`), configuration par un plan NDJSON appliqué en mode récupération. Réseaux `db` et `groupware` (avec `core` seulement) ; les clients CalDAV et CardDAV passent par l'hôte `dav.<domaine>`, limité aux chemins DAV et `.well-known`. Mail (2.2, D-72 à D-80) : SMTP (25, 465, 587) et IMAP (993) par Traefik en TCP avec PROXY v2 ; sortie par un réseau `mail-out` réservé à Stalwart et à un résolveur Unbound ; adresses lisibles en alias appliqués en mode récupération ; messages HTML affichés depuis l'origine de contenu `hosts.content`.

**Antivirus** (1.3, D-88 à D-96) : toute instance rendue reçoit `clamd` (image officielle ClamAV, branche LTS, épinglée par empreinte, non-root, racine en lecture seule, 1 cœur, 1 536 Mio) sur le réseau interne `scan`, qu'il partage avec le `worker` seul, et `freshclam` sur `scan-out`, seul réseau à sortir, limité à TCP 443 (et au DNS vers un résolveur nommé) par un pare-feu de l'hôte (`scan-firewall.nft`, chargé avant Docker). `freshclam` écrit les signatures dans un volume que `clamd` lit en lecture seule ; ni ce volume ni les temporaires de `clamd` (sur disque : `INSTREAM` recopie le flux entier) ne sont sauvegardés, `deploy.sh` retélécharge les signatures sur une machine neuve. Le worker consomme `drive.blob.stored` sur une voie à part (lot de 1), exige `NEWGATE_CLAMD_URL` et le rôle d'analyse au démarrage, et ne marque jamais un contenu sain par défaut : `clamd` absent ou muet laisse `pending`, et une reprise espacée (1, 2, 4… 60 min) puis la file des échecs de l'outbox se chargent du reste. `deploy.sh` rattrape les contenus existants (`admin drive scan-backfill`), refuse de démarrer sans la mémoire de `clamd` plus 512 Mio, et une unité systemd de l'hôte (`scan-host.sh health`, toutes les 15 minutes) contrôle la file des échecs, l'âge des signatures, un canari EICAR (qui redémarre `clamd` après un rechargement raté) et appelle une sonde « push » de supervision. Le serveur applique une règle d'accès unique par statut (`scanAccess`, fonction pure de `drive`). Exploitation : `docs/ops/instance.md`, section 8 ; modèle de menace : `docs/securite/antivirus-visionneuse.md`. La répétition de restauration joue tout cela avec les signatures de test (la CI ne télécharge jamais les officielles, D-96) : verdicts conservés par la restauration, EICAR toujours refusé, rattrapage, `clamd` arrêté pendant un dépôt, effacement différé de 48 h (D-92), isolement des deux services et réparation d'un rechargement raté.

**Visionneuse** (1.7 réduite, D-94, D-95) : avec `hosts.content`, le rendu ajoute deux routeurs sur l'origine de contenu, `/v/` → `web:8082` et `/d` → `core`, chacun limité en débit par adresse, sans journal d'accès ni trace ; tout autre chemin répond 404 (hors `/m/` et `/a/` avec le mail). La page lit `/d` en CORS sans cookie, ticket de 10 minutes et 512 demandes dans l'en-tête `Authorization`, jamais dans l'adresse ; `core` relit le statut d'analyse à chaque demande. La répétition de restauration joue tout cela à travers un vrai Traefik (octets identiques, refus, routes, CSP, débit, journaux sans ticket). Exploitation : `docs/ops/instance.md`, section 10.

**Éditeur Office** (2.3, D-84 à D-87) : Collabora, facultatif (`hosts.office`), sans capacité ni sortie, sur le seul réseau interne `office` avec `core` (hôte WOPI) et `web`. Le navigateur l'atteint par Traefik → `web:8081` (liste blanche de chemins) ; Collabora signe ses demandes avec une clé de preuve tirée par `secrets.sh`. La répétition de restauration écrit un document par le vrai Collabora, le retrouve avec ses versions, vérifie que l'éditeur ne joint que `core` et `web`, et joue la procédure d'incident (`docs/ops/instance.md`, section 7).

---

## 12. Compatibilité : axe prioritaire (D-27)

Personne ne quitte Microsoft 365 ou Google Workspace si ses fichiers, ses outils et ses habitudes cassent. La compatibilité n'est pas une fonctionnalité parmi d'autres : c'est un **critère d'acceptation** de chaque appli.

**Formats de fichiers**
- Les fichiers Word, Excel et PowerPoint restent **dans leur format** (DOCX/XLSX/PPTX) : pas de conversion silencieuse vers un format maison. Édition via WOPI (`drive`) par le moteur le plus fidèle.
- **Banc de compatibilité** (`tools/compat/`, dès la phase 1) : un corpus de vrais documents (contrats, rapports avec styles, sommaires, en-têtes, suivi des modifications, commentaires ; tableurs avec formules, tableaux croisés, graphiques ; présentations avec masques et animations), des rendus PDF de référence produits par Microsoft Office, et une comparaison automatique (aller-retour ouvrir → enregistrer → comparer, plus un diff visuel des rendus). **Le choix entre Collabora et Euro-Office (D-08) se fera sur ce banc, chiffres à l'appui.**
- Google Workspace : import via l'API Drive (export Google Docs/Sheets/Slides → DOCX/XLSX/PPTX) dans `importer`.
- ODF pris en charge à égalité (exigé par le secteur public).

**Clients et protocoles**
- Mail : IMAP/SMTP/JMAP pour tous les clients.
- Agenda et contacts : CalDAV/CardDAV couvrent Thunderbird, Apple et Android. **Outlook ne parle pas nativement CalDAV/CardDAV** : il attend Exchange (ActiveSync, EWS ou MAPI). Stalwart 1.2 implémente ces trois protocoles sous AGPL (désactivés par défaut, non compilés en 2.1) : à instruire au retour de la tournée de bases avec l'agent `protocoles` (D-56).
- Invitations iCalendar (iTIP/iMIP) interopérables avec Outlook et Gmail, fuseaux horaires et récurrences compris.
- Visio : liens rejoignables depuis un simple navigateur, sans compte ni installation.

## 13. Sécurité : axe prioritaire (D-27)

La sécurité est intégrée à chaque étape, pas vérifiée à la fin.

| Moment | Ce qui est fait |
|---|---|
| Avant de coder un module | Modèle de menace STRIDE dans `docs/securite/<module>.md` (agent `securite`) |
| Dans chaque plan | Une section de critères de sécurité testables |
| Dans le code | Défense en profondeur : JWT validé → `authz` → RLS forcée → droits Postgres par module → workers sandbox pour le contenu non fiable |
| À chaque commit (CI) | Tests d'isolation multi-tenant, contrôle de couverture RLS, frontières de modules, secrets (gitleaks), vulnérabilités des dépendances (osv-scanner), analyse statique (Semgrep), licences |
| À chaque tâche sensible | Revue obligatoire par l'agent `securite` pour toute tâche des couches 0 à 3, toute authentification, tout partage et tout traitement de contenu non fiable |
| Avant l'ouverture publique | Pentest externe, `SECURITY.md` actif, processus CRA de gestion des vulnérabilités |
