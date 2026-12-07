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
2. Migrations SQL dans `src/migrations/NNNN_nom.sql`, exécutées dans le schéma du module. Chaque table portant `tenant_id` reçoit la politique canonique : texte de `tenantIsolationSql('<schéma>.<table>')`. Pas de `grant`, de `security definer` ni de transaction : le contrôle des migrations les refuse.
3. `index.ts` exporte une fabrique `create<Nom>Module(deps)` (dépendances injectées : `ModuleDatabase`, API des modules inférieurs), les types, les erreurs métier et `<NOM>_MIGRATIONS_DIR`.
4. Chaque cas d'usage ouvre sa propre transaction `withTenant` ; les événements partent par `publishEvent(tx, '<nom>', …)`, avec des identifiants seulement.
5. Tests d'intégration avec `startModuleTestDatabase` (`@newgate/platform/testing`) : au moins un test d'accès depuis un autre tenant (« introuvable ») et `assertRlsCoverage`.
6. Ajouter le module à `tools/devstack/modules.ts` pour `pnpm db:migrate`.

Voir `docs/02-architecture.md` §4 à §7.
