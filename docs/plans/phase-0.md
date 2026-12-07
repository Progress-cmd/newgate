# Phase 0 : Fondations (vue d'ensemble)

Objectif de sortie (étude §9) : **je me connecte en SSO, je vois le shell vide, la CI est verte, les tests d'isolation passent.**

La phase est découpée en sous-plans. Chacun produit un logiciel testable à lui seul et s'exécute dans l'ordre.

| # | Sous-plan | Livrable testable | Plan |
|---|---|---|---|
| 0.1 | **Socle** : outillage, contrôles qualité/sécurité/licences, `packages/platform` (config, logs, base de données cloisonnée par module et par tenant), `packages/testing` | `pnpm check` vert : lint, types, frontières, licences, secrets, vulnérabilités, tests d'isolation Postgres | [2026-12-07-phase-0.1-socle.md](2026-12-07-phase-0.1-socle.md) ✅ |
| 0.2 | **Infra de dev** : `infra/compose/dev.yml` (Postgres 18, Valkey, SeaweedFS, Keycloak + realm, Caddy, Mailpit), `pnpm dev:infra` | `https://newgate.localhost` répond ; connexion Keycloak d'un utilisateur de démonstration | [2026-12-07-phase-0.2-infra-dev.md](2026-12-07-phase-0.2-infra-dev.md) ✅ |
| 0.3 | **Modules socle** : `tenancy` (tenants, offres, droits d'usage), `identity` (utilisateurs liés à Keycloak), `authz` (relations, `check`, `listObjects`), outbox | Tests d'isolation et de droits sur deux tenants | [2026-12-07-phase-0.3-modules-socle.md](2026-12-07-phase-0.3-modules-socle.md) ✅ |
| 0.4 | **apps/core et apps/worker** : Fastify, validation JWT, contexte tenant, erreurs RFC 9457, OpenAPI, `NEWGATE_MODULES`, exécution de l'outbox | API `/api/v1/me` testée de bout en bout | [2026-12-07-phase-0.4-core-worker.md](2026-12-07-phase-0.4-core-worker.md) ✅ |
| 0.5 | **apps/web** : shell React, connexion OIDC + PKCE, `packages/ui` (tokens, thème, composants de base accessibles), i18n FR/EN, lien vers le code source (AGPL §13) | Parcours E2E Playwright : connexion → shell | [2026-12-07-phase-0.5-web.md](2026-12-07-phase-0.5-web.md) ✅ |
| 0.6 | **CI/CD** : GitHub Actions appelant `pnpm check`, miroir Codeberg, images Docker signées avec SBOM | PR verte sur GitHub | [2026-12-07-phase-0.6-ci.md](2026-12-07-phase-0.6-ci.md) ✅ |

Chaque sous-plan est écrit juste avant son exécution, en s'appuyant sur ce que le précédent a réellement produit.
