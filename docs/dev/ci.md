# Intégration continue et publication

> Décisions D-17, D-40, D-41. Workflow : `.github/workflows/ci.yml`.

Le YAML ne contient aucune logique : il installe l'outillage et appelle des scripts du dépôt. Chaque tâche se rejoue en local avec la même commande (D-17). Le test `tools/ci/workflows.test.ts` et l'audit `zizmor` (`pnpm security`) le vérifient.

## Tâches

| Tâche | Quand | Ce qu'elle fait | En local |
|---|---|---|---|
| `check` | PR et `main` | Format, lint, typage, frontières, licences, sécurité, tests | `pnpm check` |
| `e2e` | PR et `main` | Pile de dev, contrôle, synchronisation CalDAV et CardDAV scriptée (`pnpm dav:sync`), worker (écrit le verdict de l'antivirus, que `antivirus.e2e.ts` attend ; journal `worker.log` joint au rapport en cas d'échec), navigateurs du morceau (`pnpm e2e:install`, `E2E_BROWSERS`), parcours Playwright sur la version construite | `pnpm dev:infra && pnpm dav:sync && pnpm dev:worker:up && pnpm e2e` |
| `images` | PR et `main` | Construction et contrôle des trois images | `pnpm images:build && pnpm images:check` |
| `restore` | PR et `main` | Répétition de restauration : stack rendue et déployée comme sur le serveur, 40 fichiers, message reçu par Traefik, pare-feu de sortie du mail (`sudo`), sauvegarde (`pg_dumpall` + restic), machine vierge, restauration par le vidage puis par les journaux, `verify-storage`, document écrit par le vrai Collabora et retrouvé avec ses versions, isolement de l'éditeur, procédure d'incident de l'éditeur, antivirus avec les signatures de test (verdicts conservés, EICAR refusé, rattrapage, `clamd` arrêté, effacement différé, isolement et pare-feu de `scan-out` avec `sudo`, rechargement raté), mémoire au repos dans le résumé (`docs/ops/restauration.md`) | `pnpm ops:rehearse` |
| `office` | PR et `main` | Hôte WOPI contre le validateur de Microsoft (compilé dans un conteneur, `docs/compat/office.md`), jeton absent des journaux de Collabora après un refus, contrôle de la pile de dev avec l'éditeur, puis parcours de l'éditeur dans l'interface (Chromium en entier ; l'essentiel sur Firefox, WebKit et téléphone) | `pnpm test:office`, puis `pnpm dev:infra && pnpm dev:office && pnpm dev:infra:check --office && pnpm e2e:office` |
| `publish` | `main` seulement | Poussée sur GHCR, SBOM, signature et attestation | voir plus bas |
| `mirror` | `main` seulement | Poussée de `main` et des étiquettes vers Codeberg | `bash tools/release/mirror.sh` |

Les tâches `check`, `e2e`, `images`, `restore` et `office` sont **requises** pour fusionner ; `mail` ne l'est pas (une PR qui touche au mail attend qu'elle soit verte avant fusion), mais `publish` attend `mail` et `office`.

`e2e`, `office` et `restore` sont découpées en morceaux qui tournent en même temps, chacun sur sa machine et avec sa pile : `e2e (chromium)`, `e2e (firefox)`, `e2e (webkit)`, `e2e (iphone)`, `e2e (phone-viewer)` ; `wopi`, `office (saves)`, `office (coverage)` ; `restore (backup)`, `restore (failures)`. Les tâches requises `e2e`, `office` et `restore` ne font que vérifier que tous leurs morceaux ont réussi (`tools/ci/all-passed.sh`). La répartition est dans `apps/web/e2e/parts.ts` ; un projet Playwright oublié fait échouer les tests. Rejouer un morceau : `E2E_PART=firefox pnpm e2e`, `NEWGATE_REHEARSAL_PART=failures pnpm ops:rehearse`. Quand un morceau dépasse nettement les autres, déplacer un projet.

## Sécurité du workflow

- **Déclencheurs** : `pull_request` et `push` sur `main`. `pull_request_target` et `workflow_run` sont interdits. Une PR venue d'un fork n'obtient ni secret, ni jeton en écriture, ni jeton OIDC.
- **Permissions** : aucune au niveau du workflow, `contents: read` par tâche. Seule `publish` a `packages: write` et `id-token: write`, et seulement sur un push vers `main`.
- **Actions** : épinglées par SHA de commit (commentaire `# vX.Y.Z`), mises à jour par Dependabot avec 7 jours de délai. Images de base épinglées par empreinte.
- **Expressions** : aucune expression `${{ }}` dans un `run:`. Les valeurs passent par `env:`.
- **Identifiants** : `persist-credentials: false` au checkout.
- **Cache** : `publish` n'utilise pas le cache pnpm partagé avec les PR.

## Réglages GitHub (une fois, par Francis)

1. Compte : 2FA active.
2. *Settings → Actions → General* :
   - *Workflow permissions* : **Read repository contents** ;
   - ne pas autoriser Actions à créer ou approuver des PR ;
   - exiger une approbation pour les workflows des contributeurs extérieurs.
3. *Settings → Environments* :
   - `release`, limité à la branche `main` ;
   - `mirror`, limité à `main`, avec le secret `CODEBERG_TOKEN` et la variable `CODEBERG_REPOSITORY`.
4. *Settings → Branches* : règle sur `main` :
   - PR obligatoire ;
   - tâches `check`, `e2e`, `images`, `restore` requises ;
   - pas de poussée forcée ni de suppression.
   - L'historique linéaire n'est pas exigé : les PR sont fusionnées sur GitHub avec un commit de fusion (« Create a merge commit »), comme les phases l'étaient en `--no-ff`.
5. *Packages* : après la première publication, passer les trois paquets `newgate-*` en **public** et les lier au dépôt.

Aucun autre secret n'est nécessaire : `GITHUB_TOKEN` suffit pour GHCR, et la signature n'utilise aucune clé.

## Miroir Codeberg

Codeberg déconseille les miroirs « pull » depuis d'autres forges. C'est donc GitHub qui pousse :

1. Créer le dépôt vide sur Codeberg.
2. Créer un jeton d'accès avec la portée `write:repository`, limité si possible à ce dépôt.
3. Le mettre dans le secret `CODEBERG_TOKEN` de l'environnement `mirror`, et `propriétaire/dépôt` dans la variable `CODEBERG_REPOSITORY`.

Sans jeton, la tâche réussit en indiquant que le miroir n'est pas configuré. Le jeton n'apparaît ni dans l'URL ni dans les arguments : il passe par la configuration git d'environnement.

## Images publiées

`ghcr.io/<propriétaire>/newgate-{core,worker,web}`, avec les étiquettes `sha-<commit>` et `main`. Pour déployer, désigner l'image par son empreinte (`@sha256:…`), affichée en fin de tâche `publish`.

Chaque image publiée a :

- une **signature** `cosign` sans clé : identité du workflow, certificat Fulcio, entrée dans le journal public Rekor ;
- un **SBOM CycloneDX** produit par `syft` et attaché comme attestation signée.

### Vérifier une image

```sh
IMAGE=ghcr.io/<propriétaire>/newgate-core@sha256:…
IDENTITY='^https://github.com/<propriétaire>/newgate/.github/workflows/ci.yml@refs/heads/main$'

cosign verify "$IMAGE" \
  --certificate-identity-regexp "$IDENTITY" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

cosign verify-attestation "$IMAGE" --type cyclonedx \
  --certificate-identity-regexp "$IDENTITY" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

### Essai local de la publication

Avec un registre local, sans signature (elle exige le jeton OIDC de GitHub) :

```sh
docker run -d --rm --name registry -p 127.0.0.1:5000:5000 registry:2
GITHUB_REPOSITORY=moi/newgate GITHUB_SHA=$(git rev-parse HEAD) \
  NEWGATE_RELEASE_REGISTRY=localhost:5000 NEWGATE_RELEASE_SKIP_SIGNING=1 pnpm images:publish
```

Le SBOM, produit dans un conteneur, ne joint pas `localhost:5000` sur le réseau par défaut. L'essai vérifie l'étiquetage et la poussée. La chaîne complète ne tourne que dans la CI.
