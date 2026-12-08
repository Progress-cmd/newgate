# Exemple de configuration d'instance

Une instance de NewGate se décrit par deux fichiers, **hors du dépôt public** (D-49) :

| Fichier | Contenu | Où |
|---|---|---|
| `instance.yaml` | Hôtes, profil d'exposition, réseau et entrée du proxy, chemins des données, proxies de confiance, plafonds de mémoire, propriétaire des images. **Aucun secret** : une clé qui ressemble à un secret est refusée au chargement. | À côté de la stack, ex. `/srv/stacks/newgate/instance.yaml` |
| Fichier de secrets | Mots de passe Postgres, secret S3, administrateur et clients Keycloak, produits par `pnpm ops:secrets` | `paths.secretsFile`, ex. `/srv/secrets/newgate.env`, mode `600`, jamais dans Git |

`instance.yaml` est validé par `tools/ops/instance.ts`. Une erreur nomme la clé en cause, jamais la valeur reçue.

Profils d'exposition :

- `traefik` : derrière un Traefik existant (réseau Docker externe, entrée dédiée, certificat déjà géré). C'est le profil de l'instance personnelle (phase 1.2).

Déploiement et restauration : `docs/ops/instance.md`, `docs/ops/restauration.md`.
