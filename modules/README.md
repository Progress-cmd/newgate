# modules/

Un dossier par module métier, un paquet `@newgate/module-<nom>` par module.

## Couches (un module ne dépend que des couches inférieures)

```
7  admin · importer
6  meet · ai
5  pages · calendar · contacts
4  drive · mail · chat · search
3  authz · audit · notifications
2  identity
1  tenancy
```

## Structure obligatoire

```
modules/<nom>/
├── package.json        # "exports" ne publie QUE src/index.ts
├── src/
│   ├── index.ts        # API publique du module
│   ├── domain/         # règles métier pures, sans I/O
│   ├── application/    # cas d'usage : vérif des droits (authz), orchestration
│   ├── infra/          # Drizzle, S3, adaptateurs de briques tierces
│   ├── http/           # routes Fastify + schémas Zod
│   ├── jobs/           # gestionnaires d'événements et de tâches
│   ├── events.ts       # événements publiés : "<module>.<entité>.<verbe au passé>"
│   ├── schema.ts       # tables du schéma Postgres "<module>", toutes avec tenant_id + RLS forcée
│   └── migrations/     # SQL du module, appliqué par le rôle d'administration
└── test/
```

## Règles (vérifiées en CI)

1. On n'importe que `@newgate/module-x`, jamais ses fichiers internes.
2. Respect des couches, aucun cycle, aucune dépendance au sein d'une même couche.
3. `domain/` n'importe rien d'`infra/` ni d'`http/`.
4. Jamais d'accès aux tables d'un autre module (imposé par Postgres : rôle `ng_<module>` limité à son schéma).
5. Effets de bord inter-modules = événements (outbox), pas d'appel direct.
6. API publique = fonctions `async` à données sérialisables ; aucune transaction ne couvre deux modules (D-26).

## Créer un module

1. Copier la structure de `modules/tenancy` (`package.json` nommé `@newgate/module-<nom>`, `tsconfig.json`, `vitest.config.ts`) et déclarer sa couche dans `tools/boundaries/layers.ts`.
2. Migrations SQL dans `src/migrations/NNNN_nom.sql`, exécutées dans le schéma du module. Chaque table portant `tenant_id` reçoit la politique canonique : texte de `tenantIsolationSql('<schéma>.<table>')`. Pas de `grant`, de `security definer` ni de transaction : le contrôle des migrations les refuse. Les seuls droits par colonne d'un rôle d'analyse `ngw_<module>` (D-89) sont ceux de la liste blanche `packages/platform/src/db/scan-grants.ts`, posés par `migrateModule` après les migrations ; tout autre droit de `ngw_*` est refusé.
3. `index.ts` exporte une fabrique `create<Nom>Module(deps)` (dépendances injectées : `ModuleDatabase`, API des modules inférieurs), les types, les erreurs métier et `<NOM>_MIGRATIONS_DIR`.
4. Chaque cas d'usage ouvre sa propre transaction `withTenant` ; les événements partent par `publishEvent(tx, '<nom>', …)`, avec des identifiants seulement.
5. Tests d'intégration avec `startModuleTestDatabase` (`@newgate/platform/testing`) : au moins un test d'accès depuis un autre tenant (« introuvable ») et `assertRlsCoverage`.
6. Ajouter le module à `tools/devstack/modules.ts` pour `pnpm db:migrate`.

Un module **sans table** (par exemple `calendar` et `contacts` en 2.1, dont les données vivent dans Stalwart) n'a ni schéma, ni rôle `ng_<module>`, ni pool, ni outbox : il les reçoit avec sa première migration (précision de D-26, D-57). Il déclare quand même sa couche et n'importe que les `index.ts` des modules inférieurs.

## Exposer des routes HTTP

1. Écrire les routes dans `src/http/routes.ts`, dans une fonction `register<Nom>Routes(app: AnyFastifyInstance, deps)` exportée par `index.ts`. `apps/core` la monte sous `/api/v1` (`apps/core/src/modules.ts`).
2. Chaque route déclare des schémas Zod d'entrée **et de sortie** (`fastify-type-provider-zod`). La réponse ne contient que les champs du schéma de sortie. Ajouter `tags`, `operationId` et `summary` pour l'OpenAPI.
3. Le contexte vient de `requireAuth(request)` (`@newgate/platform/http`) : `subject`, `tenantId`, `email`, `name`. Ne jamais lire un tenant dans la requête.
4. Une erreur métier attendue devient une `ProblemError({ status, slug, title })`. Ne pas mettre de donnée d'un autre tenant ni de valeur reçue dans `detail`. Toute autre erreur donne un 500 générique.
5. Une route sans jeton déclare `config: { public: true }` ; c'est l'exception, à justifier en revue.
6. Tester la route de bout en bout dans `apps/core/test/` (jetons signés localement, base `startModuleTestDatabase`), dont un appel depuis un autre tenant.

Voir `docs/02-architecture.md` §4 à §7 et `docs/securite/api-core.md`.
