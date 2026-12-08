# infra/

| Dossier | Contenu |
|---|---|
| `compose/` | `dev.yml` (Postgres, Valkey, SeaweedFS, Keycloak, Caddy, Mailpit), puis `prod.yml` |
| `docker/` | Dockerfiles des apps (multi-stage, non-root, images de base épinglées par empreinte). `node-app.Dockerfile` sert `core` et `worker` : Node exécute les sources TypeScript, sans compilation. Le contexte est la racine du dépôt, filtré par la liste d'autorisation de `.dockerignore`. Construire et contrôler : `pnpm images:build`, `pnpm images:check`. |
| `services/` | Configuration des briques tierces : `keycloak/` (realm de dev `realm-newgate.json`, modèle de production `realm-prod.json`), `caddy/`, `seaweedfs/`, puis `collabora/`, `stalwart/`, `matrix/`, `livekit/` |
| `stack/` | Modèles de la stack d'une instance : `deploy.sh`, `README.md.tmpl`. Rendus avec `compose.yaml` et `secrets.sh` par `pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>` (D-53), après vérification `cosign` des images |
| `instance.example/` | Modèle de configuration d'une instance (`instance.yaml`), à copier hors du dépôt (D-49) |
| `tofu/` | OpenTofu : VM, réseau, DNS, stockage chez l'hébergeur UE |
| `helm/` | (phase 2) charts Kubernetes |

Aucun secret dans le dépôt. Une instance garde ses secrets hors de Git (`instance.example/README.md`) ; SOPS + age (`*.enc.yaml`) quand une configuration d'instance entrera dans un dépôt (D-49).
