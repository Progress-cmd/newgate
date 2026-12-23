# NewGate

Suite collaborative open source et souveraine : mail, agenda, contacts, drive, documents, tableur, présentations. Version cloud d'abord, auto-hébergement libre.

Déjà là : fichiers (analysés par un antivirus, images et PDF consultables sans téléchargement, documents Office éditables avec Collabora), agenda, contacts, mail.

> Nom de code provisoire (voir décision D-25). Statut : développement en cours (voir le [journal](docs/notes/journal.md)).

## Démarrer

Prérequis : Docker (Compose v2+), Node.js 24, pnpm.

```sh
pnpm install
pnpm dev:infra        # pile locale : Postgres, Valkey, S3, Keycloak, Caddy, Mailpit, ClamAV (signatures de test)
pnpm dev:infra:check  # vérifie chaque service
pnpm check            # qualité, frontières, licences, sécurité, tests
```

Services sur `https://*.newgate.localhost`, utilisateurs de démonstration et dépannage : [docs/dev/environnement.md](docs/dev/environnement.md).

## Documentation

- [Étude technique](docs/01-etude-technique.md) : stratégie, briques, sécurité, juridique, feuille de route
- [Architecture](docs/02-architecture.md) : composants, modules, droits, données, déploiement
- [Décisions](docs/decisions.md) : registre des choix
- [Journal](docs/notes/journal.md) : avancement session par session
- [Instance personnelle](docs/ops/instance.md) : mise en service (éditeur Office, antivirus et visionneuse compris), et [restauration](docs/ops/restauration.md) (répétition en CI comprise)

## Organisation du dépôt

| Dossier | Contenu |
|---|---|
| `apps/` | Ce qui se déploie : `web`, `core`, `realtime`, `worker` |
| `modules/` | Modules métier du backend (tenancy, identity, authz, drive, docs, mail…) |
| `packages/` | Code technique partagé (ui, platform, api-contract, i18n…) |
| `infra/` | Docker Compose, Dockerfiles, configuration des briques tierces, OpenTofu |
| `tools/` | Scripts de développement |
| `docs/` | Documentation et décisions |

## Licence

[AGPL-3.0](LICENSE). Contributions sous [DCO](CONTRIBUTING.md).
