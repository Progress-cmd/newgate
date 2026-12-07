# packages/

Code technique partagé, sans logique métier.

| Paquet | Contenu |
|---|---|
| `platform/` | Config (12-factor), logs structurés, OpenTelemetry, connexion Postgres + contexte tenant (`SET LOCAL app.tenant_id`), outbox, file de tâches, erreurs RFC 9457 |
| `api-contract/` | Schémas Zod partagés et génération OpenAPI 3.1 |
| `api-client/` | Client TypeScript généré depuis l'OpenAPI (utilisé par `web`) |
| `ui/` | Design system : primitives Radix + Tailwind, tokens, thèmes, accessibilité |
| `editor/` | Extensions BlockNote/Tiptap |
| `i18n/` | Traductions FR/EN et formatage localisé |
| `testing/` | Fabriques de données, helpers Testcontainers, suite de tests d'isolation multi-tenant |
| `config/` | ESLint, Prettier, tsconfig, règles dependency-cruiser |

Un paquet n'importe jamais un module (`modules/*`).
