# modules/

Un dossier par module métier, un paquet `@newgate/module-<nom>` par module.

## Couches (un module ne dépend que des couches inférieures)

```
7  admin · importer
6  meet · ai
5  docs · calendar · contacts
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
│   └── schema.ts       # tables, toutes préfixées "<module>_", toutes avec tenant_id + RLS
└── test/
```

## Règles (vérifiées en CI)

1. On n'importe que `@newgate/module-x`, jamais ses fichiers internes.
2. Respect des couches, aucun cycle, aucune dépendance au sein d'une même couche.
3. `domain/` n'importe rien d'`infra/` ni d'`http/`.
4. Jamais d'accès aux tables d'un autre module.
5. Effets de bord inter-modules = événements (outbox), pas d'appel direct.

Voir `docs/02-architecture.md` §4 à §7.
