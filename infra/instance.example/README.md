# Exemple de configuration d'instance

Une instance de NewGate se décrit par deux fichiers, **hors du dépôt public** (D-49) :

| Fichier | Contenu | Où |
|---|---|---|
| `instance.yaml` | Hôtes, profil d'exposition, réseau et entrée du proxy, chemins des données, proxies de confiance, plafonds de mémoire, propriétaire des images. **Aucun secret** : une clé qui ressemble à un secret est refusée au chargement. | À côté de la stack, ex. `/srv/stacks/newgate/instance.yaml` |
| Fichiers de secrets | Un fichier `newgate-<rôle>.env` par rôle (chaque service ne reçoit que ses secrets ; ceux d'administration ne servent qu'aux commandes `admin`), produits une seule fois sur le serveur par `sudo ./secrets.sh` (rendu avec la stack par `pnpm ops:stack`) | `paths.secretsDir`, ex. `/srv/secrets`, mode `600`, jamais dans Git |

`instance.yaml` est validé par `tools/ops/instance.ts`. Une erreur nomme la clé en cause, jamais la valeur reçue. Sont aussi refusés : une URL qui contient des identifiants, un proxy de confiance hors des plages privées (RFC 1918) ou plus large que /8, un profil `traefik` sans option TLS 1.3, un dossier de secrets dans le dossier de données.

Profils d'exposition :

- `traefik` : derrière un Traefik existant (réseau Docker externe, entrée dédiée, certificat déjà géré). C'est le profil de l'instance personnelle (phase 1.2).

Déploiement et restauration : `docs/ops/instance.md`, `docs/ops/restauration.md`.
