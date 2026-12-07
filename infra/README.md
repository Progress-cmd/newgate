# infra/

| Dossier | Contenu |
|---|---|
| `compose/` | `dev.yml` (Postgres, Valkey, SeaweedFS, Keycloak, Caddy, Mailpit), puis `prod.yml` |
| `docker/` | Dockerfiles des apps (multi-stage, non-root, versions épinglées) |
| `services/` | Configuration des briques tierces : `keycloak/` (realm exporté), `caddy/`, `seaweedfs/`, puis `collabora/`, `stalwart/`, `matrix/`, `livekit/` |
| `tofu/` | OpenTofu : VM, réseau, DNS, stockage chez l'hébergeur UE |
| `helm/` | (phase 2) charts Kubernetes |

Aucun secret en clair : SOPS + age (`*.enc.yaml`).
