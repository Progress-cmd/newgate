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
- Les quotas (stockage, envois, requêtes IA) sont comptés dans `tenancy` et vérifiés par les modules.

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
- Le SPA s'authentifie en **OIDC Authorization Code + PKCE**. Les appels API portent un **jeton d'accès court** (5 min), renouvelé silencieusement.
- `core` valide le jeton (signature via JWKS, `iss`, `aud`, `exp`) et en tire `user_id` et `tenant_id`. **Le tenant ne vient jamais d'un paramètre client.**
- Les clients d'entreprise branchent leur propre annuaire (SAML/OIDC fédéré, LDAP) via Keycloak, avec le provisioning SCIM géré par `identity`.
- MFA : passkeys (WebAuthn) + TOTP. Mots de passe d'application pour IMAP, SMTP et CalDAV.
- `realtime`, Stalwart, Matrix et LiveKit reçoivent des **jetons dérivés** à durée courte, émis par `core` ou par Keycloak, jamais le jeton principal de l'utilisateur.

---

## 4. Le monolithe modulaire `core`

### Modules et dépendances autorisées

Les modules sont rangés en couches. **Un module ne peut dépendre que de modules de couches inférieures.** Il n'y a aucune dépendance entre modules d'une même couche ; si elle devient nécessaire, on passe par un événement ou on revoit le découpage (décision à noter).

```
Couche 7  admin · importer                 orchestrateurs : personne ne dépend d'eux
Couche 6  meet · ai
Couche 5  docs (→drive) · calendar (→mail) · contacts (→mail)
Couche 4  drive · mail · chat · search
Couche 3  authz · audit · notifications
Couche 2  identity
Couche 1  tenancy
Couche 0  packages/platform                paquet technique (DB, config, logs, outbox, contexte tenant)
```

| Module | Responsabilité |
|---|---|
| `tenancy` | Tenants, domaines, offres, droits d'usage, quotas |
| `identity` | Utilisateurs, groupes, profils, lien Keycloak, SCIM, mots de passe d'application |
| `authz` | **Modèle de droits unique** : relations, héritage, partage, liens publics, invités |
| `audit` | Journal d'audit en ajout seul, consultable par l'admin du tenant |
| `notifications` | Notifications in-app (via `realtime`), mail, push |
| `drive` | Fichiers, dossiers, versions, corbeille, aperçus, antivirus, **hôte WOPI**, WebDAV |
| `docs` | Documents natifs (Yjs) : métadonnées, instantanés, export DOCX/ODT/PDF |
| `mail` | Adaptateur Stalwart : provisioning des boîtes et domaines, proxy JMAP, règles anti-abus |
| `calendar`, `contacts` | Agenda et contacts via Stalwart (JMAP/CalDAV/CardDAV), invitations |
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
│   └── schema.ts       # Tables Drizzle du module (préfixe drive_)
└── test/
```

### Règles (vérifiées en CI avec dependency-cruiser)

1. Un module n'importe que `@newgate/module-x` (son `index.ts`), jamais `@newgate/module-x/src/...`.
2. Le sens des dépendances suit le schéma ci-dessus ; aucun cycle.
3. `domain/` n'importe ni `infra/`, ni `http/`, ni une bibliothèque d'I/O.
4. Un module ne lit ni n'écrit **jamais** les tables d'un autre module.
5. Les effets de bord inter-modules (indexer, notifier, auditer) passent par des **événements**, pas par des appels directs.

---

## 5. Cycle d'une requête

```
SPA ──HTTP + Bearer──► Caddy ──► core (Fastify)
  1. Middleware auth : valide le JWT → ctx { userId, tenantId, requestId }
  2. Validation de l'entrée (schéma Zod) → 400 au format problem+json (RFC 9457) si invalide
  3. Transaction Postgres ouverte avec  SET LOCAL app.tenant_id = '<tenantId>'
     → RLS : toute requête SQL ne voit que ce tenant, même en cas de bug applicatif
  4. Cas d'usage : authz.check(user, 'edit', file) → 403/404 si refusé
  5. Écritures métier + insertion des événements dans la table outbox (MÊME transaction)
  6. Commit → réponse
  7. worker lit l'outbox → exécute les gestionnaires (idempotents, au moins une fois)
     → search.index, audit.record, notifications.send, realtime (pub/sub Valkey)
```

Conventions d'API : REST, préfixe `/api/v1`, OpenAPI 3.1 généré, pagination par curseur, clés d'idempotence sur les `POST` sensibles, erreurs RFC 9457. Identifiants **UUIDv7**, dates `timestamptz` en UTC.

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
- Implémentation v1 en SQL récursif avec cache Valkey invalidé par événement. Si les performances l'exigent, l'interface permet de passer à **OpenFGA** sans toucher aux modules appelants.
- Liens publics et invités externes = sujets particuliers (`link:`, `guest:`), avec expiration et révocation.

---

## 7. Données et stockage

- **PostgreSQL** : une base, tables préfixées par module, RLS sur toutes les tables portant `tenant_id`, rôle applicatif **sans** `BYPASSRLS`. Migrations Drizzle versionnées, jamais modifiées après merge, compatibles avant/arrière.
- **Stockage objet** : un bucket par environnement. Clés `t/{tenant_id}/{module}/{uuid}`. **Pas de déduplication entre tenants** : elle révélerait l'existence d'un fichier chez un autre tenant. Chiffrement côté serveur ; clés par tenant plus tard.
- **Valkey** : cache (droits, sessions), pub/sub (`core`/`worker` → `realtime`), limitation de débit. Aucune donnée qu'on ne peut pas perdre.
- **Recherche** : Postgres FTS en v1 dans `search`, puis Meilisearch/OpenSearch derrière la même interface.

---

## 8. Temps réel

- `realtime` héberge **Hocuspocus** (Yjs). À la connexion, il vérifie auprès de `core` (jeton dérivé) le droit sur le document. Les mises à jour Yjs sont persistées par le module `docs` (journal + instantanés compactés).
- Même processus : canal WebSocket `notifications/présence`, alimenté par le pub/sub Valkey.
- Le chat n'y passe **pas** : il passe par Matrix (§9).

---

## 9. Chat : Matrix (décision D-11)

- **Serveur Matrix** auto-hébergé. Choix final en phase 3 entre **Synapse + MAS** (implémentation de référence, nécessaire pour Element X avec OIDC) et **Tuwunel** (Rust, léger, serveur OIDC intégré). Dans les deux cas, connexion via Keycloak.
- **Interface** : le chat est une appli du shell NewGate, construite sur le SDK client Matrix (crypto Rust en WASM). Les utilisateurs peuvent aussi utiliser Element X sur mobile **dès le premier jour**.
- **Module `chat`** : création des salons d'équipe, de réunion et de document ; synchronisation des membres avec les groupes `identity` via un **Application Service** ; bots (notifications, IA).
- **Point dur à trancher en phase 3 : le multi-tenant.** Un serveur Matrix a un seul `server_name`. Options : (a) un serveur partagé (`@alice.acme:chat.newgate…`) avec des règles d'isolation entre tenants (annuaire, invitations) ; (b) un serveur par tenant à domaine personnalisé (offres payantes) ; (c) un mélange des deux. À instruire avec les agents `architecte` et `securite`.
- E2EE : activé par défaut dans les messages privés, configurable par l'admin pour les salons d'équipe. Les salons chiffrés ne sont **pas** indexés côté serveur (ni recherche globale, ni IA). C'est un compromis assumé, à expliquer dans l'interface.

---

## 10. Frontend

```
apps/web/src/
├── shell/          # Lanceur d'applis, recherche globale, notifications, compte, routing racine
├── apps/           # drive/ docs/ mail/ calendar/ contacts/ chat/ meet/ admin/ …
│                   # 1 appli = 1 route chargée à la demande ; pas d'import direct entre applis
└── lib/            # Auth OIDC, client API, connexion realtime, store minimal
```

Une appli n'importe jamais une autre appli : elle passe par `packages/*` ou par des liens et événements du shell (ex. « ouvrir dans Docs »).

---

## 11. Déploiement

**Développement** : `infra/compose/dev.yml` (Postgres, Valkey, SeaweedFS, Keycloak, Caddy, Mailpit), applis en mode watch, `https://newgate.localhost`, deux tenants de démonstration.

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
