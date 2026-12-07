# apps/

Ce qui se déploie. Chaque app est **fine** : elle assemble des modules (`modules/*`) et des paquets (`packages/*`) et ne contient pas de logique métier.

| App | Paquet | Rôle |
|---|---|---|
| `web/` | `@newgate/web` | SPA React + Vite : shell + applis (`src/apps/<appli>/`) chargées à la demande. Connexion OIDC + PKCE (D-38), CSP stricte (`csp.ts`), FR/EN |
| `core/` | `@newgate/core` | Serveur Fastify : monte les routes HTTP de chaque module, auth, OpenAPI |
| `realtime/` | `@newgate/realtime` | Hocuspocus (co-édition Yjs) + WebSocket de notifications/présence |
| `worker/` | `@newgate/worker` | Exécute l'outbox (événements) et les tâches asynchrones des modules |

Voir `docs/02-architecture.md` §1, §8 et §10.

## Configuration de `core` et du worker

Variables d'environnement, validées au démarrage. Une erreur liste les variables en cause, sans leur valeur. Sur la pile de dev, `pnpm dev:core` et `pnpm dev:worker` les fournissent (`tools/devstack/dev-env.ts`).

| Variable | App | Défaut | Rôle |
|---|---|---|---|
| `NEWGATE_MODULES` | les deux | `tenancy,identity,authz` | Modules activés. `core` refuse `identity` sans `tenancy`. |
| `NEWGATE_DATABASE_URL_<MODULE>` | `core` | (obligatoire) | Connexion du module, rôle `ng_<module>`. |
| `NEWGATE_RELAY_DATABASE_URL_<MODULE>` | `worker` | (obligatoire) | Connexion du relais, rôle `ngr_<module>`. |
| `NEWGATE_OIDC_ISSUER` | `core` | (obligatoire, `https:`) | Émetteur des jetons (realm Keycloak). |
| `NEWGATE_OIDC_AUDIENCE` | `core` | `newgate-api` | Audience exigée dans les jetons. |
| `NEWGATE_HTTP_HOST`, `NEWGATE_HTTP_PORT` | `core` | `127.0.0.1`, `3000` | Adresse d'écoute. |
| `NEWGATE_WORKER_POLL_MS` | `worker` | `1000` | Attente entre deux passages quand rien n'a été livré. |
| `NEWGATE_LOG_LEVEL` | les deux | `info` | Niveau de journalisation (pino). |

## Configuration de `web`

Variables de build `VITE_*` (publiques, intégrées au code livré : jamais de secret) : `VITE_OIDC_ISSUER`, `VITE_OIDC_CLIENT_ID`, `VITE_NEWGATE_SOURCE_URL`. Voir `docs/dev/environnement.md`. Commandes : `pnpm dev:web` (Vite, rechargement à chaud), `pnpm --filter @newgate/web build`, `pnpm e2e`.

`core` expose `/api/v1/*` (authentifié sauf exception déclarée), `/api/v1/openapi.json`, `/health/live` et `/health/ready` (qui interroge chaque base). Les deux apps s'arrêtent proprement sur `SIGTERM` et `SIGINT`.
