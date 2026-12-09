# Sécurité de l'instance personnelle

> Phase 1.2 : NewGate déployé comme une stack d'un serveur personnel (`/srv/stacks/newgate`), derrière le Traefik du serveur, joignable seulement par Netbird. Décisions D-49 à D-55. Modèle STRIDE rédigé avec les agents `securite` et `devops` avant la tâche 2. Mise à jour : 2026-12-08.

## Contexte

- **Un seul utilisateur, Francis.** Aucun accès de tiers avant la 1.3 (antivirus) ; aucune exposition à Internet avant W1 (BFF), D8 (audit) et un pentest.
- **Un serveur partagé** avec d'autres stacks (Nextcloud, Immich, sites publics…). Traefik les sert toutes, sur deux entrées :
  - `public` : Internet, ports 80 et 443 de la box ;
  - `private` : seulement l'adresse Netbird.

  NewGate n'utilise que `private`.
- **Sauvegardes du serveur** : `pg_dumpall` quotidien et restic vers un disque USB local. Le dépôt restic est chiffré (mot de passe dans `/srv/secrets/restic.pass`).
- **Valeurs de l'instance hors du dépôt public.** `instance.yaml` ne contient aucun secret (refusé au chargement). Les secrets vont dans `/srv/secrets/newgate-<rôle>.env`, en `600`, hors Git : **un fichier par rôle**, pour que chaque service ne reçoive que ses secrets.

## Ce qu'on protège

- **Les fichiers et les métadonnées de Francis** : confidentialité, intégrité, et surtout **pas de perte** (critère de sortie de la phase 1).
- **Les secrets** : mots de passe Postgres, secret S3, administrateur et clients Keycloak.
- **Le serveur et ses autres stacks.** NewGate ne doit ni les exposer, ni les priver de mémoire.
- **La chaîne de livraison** : seule une image construite par la CI de `main` tourne sur le serveur.

## Usurpation (S)

| Menace | Parade | Preuve |
|---|---|---|
| Connexion depuis Internet ou le réseau local | Routeurs sur l'entrée `private` seulement ; aucun `ports:` dans la stack ; CNAME vers `private.<domaine>` (adresse Netbird) | Tâche 6 : le rendu n'a aucun `ports:`, chaque routeur est sur `instance.traefik.entrypoint`, et `deploy.sh` vérifie `ss -tlnp` **et** les `PortBindings` de `docker inspect`. Tâche 9 : `curl --resolve <app>:443:<IP publique>` et `<IP du réseau local>` → pas de réponse NewGate (le DNS seul ne prouverait rien) |
| Console d'administration de Keycloak et realm `master` joignables par l'hôte `auth`, sans second facteur : ils contourneraient celui du realm `newgate` | Le routeur `auth` ne sert que `/realms/newgate/` et `/resources/` ; le reste donne 404. Ce filtrage ne vaut que pour le trafic qui passe par Traefik : sur le réseau dédié `newgate-proxy` (D-71), Keycloak et `core` restent joignables par Traefik et par les autres services exposés de NewGate (`web`, Stalwart), mais plus par les autres stacks. D'où la console coupée (`KC_FEATURES_DISABLED=admin`), aucun compte admin d'amorçage, et un compte temporaire (`kc.sh bootstrap-admin`) supprimé dès l'opération finie. | Tâche 6 : `render.test.ts`. Tâche 9 : `curl --path-as-is` sur `/realms/newgate/../master/`, `/resources/../admin/` et variantes encodées → 404 |
| Pair Netbird compromis, ou appareil perdu, qui joue les identifiants | Keycloak : inscription fermée, protection contre la force brute, mot de passe d'au moins 12 caractères, **second facteur obligatoire** (OTP à configurer à la première connexion), pas de *direct grant* | Tâche 6 : `realm.test.ts` |
| Image falsifiée sur GHCR, ou étiquette déplacée | `ops:stack` vérifie la signature `cosign` (identité du workflow sur `main` **et** émetteur `https://token.actions.githubusercontent.com`) et l'attestation SBOM, puis écrit l'**empreinte** dans `compose.yaml`. Le serveur ne tire que cette empreinte. `update.sh` n'est pas utilisé pour NewGate. | Tâche 6 : étiquette sans empreinte, autre dépôt ou autre branche → refus, et rien n'est écrit |
| Autre conteneur qui se fait passer pour Traefik (`X-Forwarded-For`) | Les autres stacks ne joignent plus NewGate (réseau dédié interne `newgate-proxy`, D-71). Sur ce réseau, `core` ne lit `X-Forwarded-For` que si le pair est dans `trustedProxies` (l'adresse fixe de Traefik en /32, plage privée vérifiée au chargement) ; Keycloak de même (`KC_PROXY_TRUSTED_ADDRESSES`) : `web` n'est pas cru. `trustedProxies` n'accepte qu'une adresse en /32, et `deploy.sh` arrête la stack si un service de NewGate la porte. Risque résiduel : depuis `newgate-proxy`, `web`, `core` et Keycloak joignent toute la surface de Stalwart (JMAP, `/dav/file/`, points OAuth, hors de la liste blanche de D-70) et Stalwart croit leur `X-Forwarded-For` (fait 11) ; cela suppose un conteneur de NewGate déjà compromis. Accepté ; à réduire au besoin par un réseau réservé à Traefik et Stalwart. L'hôte et les conteneurs en réseau hôte joignent aussi les services directement (root, accepté). | Tâche 3 ; D-71 : `instance.test.ts` (/32 seul), `deploy.test.ts` (réseau absent, non interne, adresse de Traefik absente ou prise, conteneur étranger), répétition (voisin sur le réseau partagé, aucun accès ; tous ouverts depuis `proxy`) |

## Altération (T)

| Menace | Parade | Preuve |
|---|---|---|
| Modification de la stack sur le serveur | `/srv/stacks` est un dépôt Git ; `hote.sh etat` détecte la dérive de l'hôte ; `deploy.sh` rappelle le commit | Routine mensuelle du serveur |
| Altération d'un fichier stocké (disque, SeaweedFS) | SHA-256 de chaque contenu en base (D-42) ; `admin verify-storage` le recalcule | Tâche 4 : `storage.int.test.ts`. Tâche 7 : répétition |
| Restauration incohérente (base plus ancienne ou plus récente que les objets) | `verify-storage` liste les écarts par identifiants. La 1.3 diffère l'effacement S3 de 48 h. | Tâche 7 : objet retiré avant la copie → signalé |

## Répudiation (R)

- Pas de journal d'audit (D8), accepté tant que Francis est seul. Les journaux techniques restent ceux de Docker sur le serveur.

## Divulgation (I)

| Menace | Parade | Preuve |
|---|---|---|
| Secret dans le dépôt public, dans `compose.yaml` ou dans `/srv/stacks` | `instance.yaml` refuse toute clé qui ressemble à un secret et toute URL avec identifiants ; `compose.yaml` ne contient que des `env_file` ; les secrets sont tirés **sur le serveur** par `secrets.sh` (rendu sans aucune valeur), en `600`, jamais affichés ni écrasés : ils ne transitent ni par le poste de développement ni par un terminal ; gitleaks en CI | Tâche 1 : `instance.test.ts`. Tâche 6 : `render.test.ts`, `secrets.test.ts` |
| Secret dans un message d'erreur ou un journal | Les erreurs de configuration nomment la clé, jamais la valeur ; une erreur de syntaxe YAML ne donne que la position. Secrets S3 masqués dans les journaux de `core` (1.1). `health/ready` ne renvoie aucun détail interne. | Tâche 1, tâche 4 (`cli.test.ts`) |
| `NEWGATE_OIDC_ORIGIN` mal formé qui élargit la CSP (`;`, `*`, espace) | L'image `web` refuse de servir l'interface si la valeur n'est pas une origine `https://` stricte | Tâche 2 : `checks.ts` |
| Ticket de téléchargement dans le journal d'accès de Traefik (D-46) | Routeur `/api` avec `observability.accessLogs=false` ; journal d'accès vérifié à la mise en service | Tâche 6 (label), tâche 9 |
| Vol du disque NVMe ou du disque de sauvegarde | Le dépôt restic est chiffré. **Les données vives ne le sont pas** (ni Postgres, ni SeaweedFS) : risque accepté pour un serveur à domicile, à revoir avant toute donnée de tiers (chiffrement du disque). | — |
| `core` compromis qui lit les secrets d'administration (superutilisateur Postgres, propriétaire de la base, administrateur Keycloak) et contourne la RLS | Un fichier de secrets par rôle : `core`, `worker`, `web`, `keycloak`, `postgres`, `seaweedfs` ne reçoivent que leurs variables. Les secrets d'administration (`newgate-admin.env`) ne sont lus que par le service `admin` (profil `admin`, jamais démarré par `up`) : `docker compose run --rm admin …`. | Tâche 6 : `render.test.ts` vérifie les `env_file` de chaque service |
| Lecture des données par une autre stack | Postgres et SeaweedFS seulement sur le réseau `internal` de NewGate, sans port publié | Tâche 6 : `render.test.ts` |
| TLS faible entre le client et Traefik | Option TLS 1.3 de Traefik, **obligatoire** dans `instance.yaml` ; HSTS | Tâche 9 : `openssl s_client -tls1_2` refusé |
| Trafic en clair entre Traefik et les conteneurs | Réseau Docker local de la machine, non chiffré. Accepté (même hôte). | — |

## Déni de service (D)

| Menace | Parade | Preuve |
|---|---|---|
| NewGate épuise la mémoire du serveur et fait tomber les autres stacks | `mem_limit` et `pids_limit` sur chaque service ; tas de Keycloak borné ; mémoire au repos mesurée avant de choisir l'hôte (règle des 800 Mo) | Tâche 6 (rendu), tâche 7 (mesure) |
| Flood ou slowloris par un pair Netbird | Limitation par IP et par utilisateur, sémaphore des transferts, débit minimal (D-51) | Tâche 3 |
| Gros téléversement coupé par Traefik (`readTimeout` de 60 s en v3) | `readTimeout` de l'entrée `private` **fini**, 4 h : une valeur nulle exposerait toutes les stacks privées au slowloris. `core` protège en plus avec son débit minimal. | Tâche 9 |
| Disque plein (contenus, journaux, sauvegardes) | Quota par tenant (D-45) ; rotation des journaux Docker du serveur ; surveillance du disque par la routine mensuelle et Beszel | Tâche 9 |

## Élévation de privilèges (E)

| Menace | Parade | Preuve |
|---|---|---|
| Évasion d'un conteneur | Non-root quand l'image le permet, `no-new-privileges`, `cap_drop: [ALL]` (exceptions commentées), `read_only` quand c'est possible, aucun `privileged` ni `network_mode` | Tâche 6 : `render.test.ts` |
| Rôle Postgres trop puissant pour l'appli | Inchangé : un rôle `ng_<module>` par module, RLS forcée. Le superutilisateur ne sert qu'à `admin bootstrap` et à la sauvegarde du serveur. | Tâche 4 |

## Disponibilité des données (perte)

| Menace | Parade | Preuve |
|---|---|---|
| Panne du NVMe ou erreur de manipulation | `pg_dumpall` quotidien et restic (7 jours, 4 semaines, 3 mois). RPO 24 h. | Tâche 7 (répétition), tâche 9 (exercice réel) |
| Sinistre sur le site (vol, incendie) : serveur et disque USB perdus ensemble | **Non couvert** : risque accepté par Francis (C2), pas de données de clients. Une copie hors site sera exigée avant toute donnée de tiers. | — |
| Perte du mot de passe restic ou du fichier de secrets | Ils sont dans `/srv/secrets`, lui-même sauvegardé par restic : le mot de passe restic doit **aussi** exister hors du serveur (gestionnaire de mots de passe), sinon la sauvegarde est illisible | Runbook `docs/ops/instance.md` |
| Restauration jamais essayée | Répétition en CI à chaque PR ; exercice réel en 1.2, puis dans la routine mensuelle | Tâches 7 et 9 |

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| I1 | Données vives non chiffrées sur le disque du serveur | Moyen | Avant toute donnée de tiers |
| I2 | Sauvegardes sur le même site que le serveur | Moyen | Copie hors site chiffrée avant toute donnée de tiers |
| I3 | Écart entre vidage et copie restic (objet effacé entre les deux) | Faible | Effacement S3 différé de 48 h en 1.3 |
| I4 | ~~Autres conteneurs du réseau `edge` dans le sous-réseau de confiance~~ | Levé (D-71) | Réseau dédié interne ; `trustedProxies` = adresse fixe de Traefik en /32 (`docs/ops/instance.md`) |
| I5 | ~~Réseau dédié `newgate-proxy`~~ | Levé (D-71) | Rendu (`proxy`), contrôle par `deploy.sh`, répétition (voisin sur le réseau partagé, aucune sortie Internet). Reste sur le serveur : créer le réseau et y joindre Traefik (`docs/ops/instance.md`, section 1) |
