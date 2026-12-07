# Journal de travail

Mémoire de travail entre les sessions. **Ajouter une entrée à la fin de chaque session** : ce qui a été fait, ce qui reste, ce qu'on a appris. Plus récent en haut.

---

## 2026-12-07 — Sessions 3-4 : décisions D-26 à D-29 et phase 0.1 (socle)

**Fait**
- Décisions : modules distincts sur socle commun (D-26), priorités compatibilité et sécurité (D-27), fichiers Office édités via WOPI et module `pages` (D-28), TypeScript 6.0 (D-29), recherche de marque (D-25).
- Phase 0.1 exécutée sur la branche `feat/phase-0.1-socle` (plan : `docs/plans/2026-12-07-phase-0.1-socle.md`) :
  - outillage : pnpm 12, TypeScript 6.0.3, ESLint 10, Prettier, Vitest 5, Turborepo ;
  - contrôles : frontières de modules (`pnpm boundaries`), licences (`pnpm licenses:check`), secrets, vulnérabilités et analyse statique (`pnpm security`, via gitleaks, osv-scanner et Semgrep dans Docker) ;
  - `@newgate/platform` : configuration validée, logs masqués, schéma et rôle par module, migrations, `withTenant` (RLS forcée) ;
  - `@newgate/testing` : Postgres 18 via Testcontainers, `assertRlsCoverage` ;
  - **`pnpm check`** lance tout.
- Revue de l'agent `securite` : 3 défauts élevés corrigés, chacun avec un test (changement de tenant par injection de `set_config`, référence de transaction réutilisée, historique des migrations modifiable), ainsi que noms réservés et tables temporaires. Points restants : `docs/securite/socle-base-de-donnees.md`.

**Appris**
- pnpm 12 bloque les scripts d'installation : on les autorise au cas par cas dans `pnpm-workspace.yaml` (`allowBuilds`).
- drizzle enveloppe les erreurs Postgres (`Failed query: …`) : dans les tests, vérifier `error.cause`.
- `pg` n'utilise le protocole étendu que s'il y a des paramètres : on l'impose (`queryMode: 'extended'`).
- `tsconfig` hérité à travers un lien de paquet : Vitest résout `../../` depuis `node_modules`. La base est donc dans `packages/config`.

**Reste à faire**
1. ~~Fusionner `feat/phase-0.1-socle` dans `main`~~ : fait, `pnpm check` vert sur `main` après fusion.
2. Phase 0.2 (infra de dev) : écrire le plan, puis traiter le rôle d'administration non superutilisateur, le SCRAM côté client (M2, M4) et le droit `set_config` du rôle de sauvegarde (R4).
3. Créer le dépôt GitHub (+ miroir Codeberg) avant la phase 0.6, activer le signalement privé de vulnérabilités.

---

## 2026-12-07 — Session 2 : décisions et architecture

**Réponses de Francis**
- Modèle économique flou, mais avec un accès gratuit → freemium (D-19), avec l'anti-abus dans l'architecture (D-22).
- TypeScript accepté, y compris côté serveur (D-03).
- Chat : « partir bien et fort » → Matrix (D-11).
- GitHub, avec miroir Codeberg (D-17).
- Marque : incertain → « NewGate » reste un nom de code (D-25).

**Fait**
- `docs/02-architecture.md` réécrit (v1 acceptée) : apps `web/core/realtime/worker` (`collab` renommé `realtime`), tenants `personal`/`organization`, offres et droits d'usage, Keycloak un seul realm + Organizations, modules en 8 couches, cycle d'une requête (JWT → RLS → authz → outbox), modèle de droits Zanzibar dans Postgres, Matrix, déploiement.
- `docs/decisions.md` : D-01 à D-25, la plupart acceptées.
- `git init`, squelette du monorepo (README par dossier), `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, LICENSE AGPL-3.0, SECURITY.md, CONTRIBUTING.md (DCO), backlog produit.

**Appris**
- Versions du registre npm (déc. 2026) : pnpm 12.26.0, turbo 2.11.14, typescript 7.0.2 (compilateur natif en Go : vérifier la compatibilité de typescript-eslint et des outils avant de l'adopter, sinon rester en 6.x).
- Node installé sur le poste : 22.23 ; le projet vise Node 24 LTS (`.nvmrc`), à installer (fnm ou nvm).
- Matrix : Element X exige MAS (Matrix Authentication Service) pour l'OIDC avec Synapse ; Tuwunel a un serveur OIDC intégré compatible Keycloak.
- Risque de marque : Netgate (éditeur réseau et sécurité, marques déposées) est proche de « NewGate » ; une demande « NEWGATE » est en cours aux États-Unis (logiciels de paiement et SaaS).

**Reste à faire / prochaine session**
1. Francis : recherche d'antériorité de la marque (data.inpi.fr, TMview, classes 9, 38, 42) ; décider de la réutilisation du code de La Suite numérique.
2. Installer Node 24 et activer pnpm via corepack.
3. Phase 0, dans l'ordre : outillage (TypeScript, ESLint, Prettier, Vitest, dependency-cruiser) → `packages/platform` → `infra/compose/dev.yml` → modules `tenancy`, `identity`, `authz` avec tests d'isolation → `apps/core` → `apps/web` (shell + login OIDC) → CI GitHub + miroir Codeberg.

---

## 2026-12-07 — Session 1 : étude initiale

**Fait**
- Étude technique : `docs/01-etude-technique.md` (stratégie, à faire / à ne pas faire, briques, stack, sécurité, juridique, IA, feuille de route).
- Architecture et rangement du dépôt : `docs/02-architecture.md`.
- Registre des décisions : `docs/decisions.md` (D-01 à D-18, toutes « Proposées » ou « Ouvertes »).
- 8 agents IA spécialisés dans `.claude/agents/` : architecte, securite, juridique, designer, qa, devops, produit, protocoles.
- `CLAUDE.md` à la racine (mémoire projet).

**Faits vérifiés pendant la recherche (déc. 2026)**
- MinIO Community : maintenance depuis déc. 2025, dépôt archivé début 2026 → SeaweedFS ou Garage.
- Stalwart 1.0 stable le 26/10/2026 (migration obligatoire depuis 0.x).
- Euro-Office : fork d'OnlyOffice (Nextcloud, IONOS, Proton), première version sortie en 2026, litige AGPL avec OnlyOffice.
- Zitadel en AGPL depuis la v3 (2025) ; Keycloak reste Apache-2.0.
- LiveKit server en Apache-2.0, E2EE disponible en auto-hébergé.
- CRA : signalement des vulnérabilités depuis le 11/09/2026 pour les fabricants ; stewards open source probablement le 11/12/2027 (à confirmer).
- La Suite numérique (DINUM) : Docs = Django + Next.js + BlockNote + Yjs ; Visio sur LiveKit ; code MIT/AGPL.

**Reste à faire / prochaine session**
1. Francis valide ou modifie les décisions D-01 à D-18 (surtout D-02 licence, D-03 stack, D-11 chat, D-17 forge) et répond aux questions ouvertes de l'étude (§10).
2. `git init` + premier commit.
3. Vérifier la marque « NewGate » (INPI/EUIPO) et les noms de domaine.
4. Phase 0 : scaffolding du monorepo, CI, Docker Compose de dev, module tenancy/identity/authz, shell web.
