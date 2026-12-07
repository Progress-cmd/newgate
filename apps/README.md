# apps/

Ce qui se déploie. Chaque app est **fine** : elle assemble des modules (`modules/*`) et des paquets (`packages/*`) et ne contient pas de logique métier.

| App | Paquet | Rôle |
|---|---|---|
| `web/` | `@newgate/web` | SPA React + Vite : shell + applis (`src/apps/<appli>/`) chargées à la demande |
| `core/` | `@newgate/core` | Serveur Fastify : monte les routes HTTP de chaque module, auth, OpenAPI |
| `realtime/` | `@newgate/realtime` | Hocuspocus (co-édition Yjs) + WebSocket de notifications/présence |
| `worker/` | `@newgate/worker` | Exécute l'outbox (événements) et les tâches asynchrones des modules |

Voir `docs/02-architecture.md` §1, §8 et §10.
