# NewGate : mémoire projet

Suite collaborative open source, alternative à Microsoft 365 (mail, agenda, contacts, drive, documents, tableur, présentations ; chat et visio retirés de la feuille de route, D-83). **Version cloud (SaaS multi-tenant, freemium) d'abord**, auto-hébergement libre. Licence AGPL-3.0. Développeur unique (Francis), assisté d'agents IA. « NewGate » est un nom de code (D-25).

Stack : TypeScript 6.0 partout (Node ≥ 22.22, cible 24, pnpm, Turborepo, React+Vite, Fastify, Drizzle), PostgreSQL+RLS, Valkey, S3 (SeaweedFS), Keycloak ; puis Collabora (WOPI), Stalwart (JMAP).

## À lire en début de session
1. `docs/notes/journal.md` : où on en est, ce qui reste à faire.
2. `docs/decisions.md` : décisions prises ou en attente. **Ne pas aller contre une décision acceptée** ; proposer une nouvelle décision si nécessaire.
3. Selon la tâche : `docs/01-etude-technique.md` (pourquoi) et `docs/02-architecture.md` (comment c'est rangé).
4. **Avant d'attaquer une phase ou un gros chantier**, rappeler à Francis en quelques lignes ce qui va être fait (étapes, agents, ce qu'il aura à valider), puis attendre son feu vert.

## À faire en fin de session
- Ajouter une entrée en haut de `docs/notes/journal.md` (fait / appris / reste).
- Mettre à jour `docs/decisions.md` si une décision a été prise.
- Fin de PR : le projet est sur GitHub (D-40). Pousser la branche, ouvrir la pull request avec `gh` et activer la fusion automatique avec commit de fusion (`gh pr merge <n> --auto --merge`, D-97) ; GitHub fusionne quand la CI est verte (les cinq tâches requises : `check`, `e2e`, `images`, `restore`, `office`) ; pour une PR qui touche au mail, attendre aussi que `mail` soit verte avant de laisser fusionner (sinon retirer la fusion automatique, `gh pr merge <n> --disable-auto`). Si une tâche échoue, lire le journal (`gh run view --log-failed`), corriger, repousser. Prévenir Francis à chaque fusion. Jamais `--admin`, jamais de push direct sur `main` (protégée). Une PR qui change une décision acceptée est montrée à Francis avant fusion.

## Principes non négociables
- **Deux priorités qui priment sur le reste : compatibilité et sécurité** (D-27). Chaque fonctionnalité a des critères d'acceptation de compatibilité (formats Office/Google, clients Outlook/Thunderbird/mobiles) et de sécurité.
- **Modules distincts sur socle commun** (D-26) : un paquet, un schéma Postgres, un rôle `ng_<module>` et un pool par module ; API asynchrone à données sérialisables ; aucune transaction entre modules.
- Les fichiers Word/Excel/PowerPoint restent dans leur format, édités via WOPI ; BlockNote ne sert qu'aux « pages » (D-28).
- **Assembler, unifier, remplacer** : ne pas réécrire ce qui existe en mieux (SMTP/IMAP → Stalwart, rendu Office → Collabora via WOPI, IdP → Keycloak). La valeur de NewGate est l'expérience unifiée.
- **Standards ouverts** à chaque frontière (OIDC, SCIM, JMAP, IMAP/SMTP, CalDAV/CardDAV, WebDAV, WOPI, ODF/OOXML, WebRTC).
- Un module n'importe que l'`index.ts` d'un autre module ; jamais les tables d'un autre module.
- **Multi-tenant** : `tenant_id` partout, RLS PostgreSQL **forcée** (`NULLIF(current_setting('app.tenant_id', true), '')::uuid`), tests d'isolation sur chaque endpoint.
- **Un seul modèle de droits** (module `authz`) pour toutes les applis.
- **Modules en couches** (`modules/README.md`) : un module ne dépend que des couches inférieures.
- **Droits d'usage, pas noms d'offres** : `entitlements.x`, jamais `plan === 'free'`. L'anti-abus de l'offre gratuite fait partie de l'architecture.
- **AGPL §13** : l'interface web doit toujours afficher un lien vers le code source.
- **Pas de dépendance** sous SSPL, BSL/BUSL, Commons Clause ou « source available ». Pas de MinIO, utiliser Valkey (pas Redis), OpenTofu (pas Terraform), OpenBao (pas Vault).
- **TDD** : pas de code sans test ; CI verte obligatoire.
- Code et identifiants en anglais ; documentation, commits et échanges en français.

## Agents spécialisés (`.claude/agents/`)
`produit` (quoi/priorité) → `architecte` (comment) → implémentation + `qa` → revue `securite` (+ `designer` pour l'UI, `juridique` pour les dépendances, données personnelles et textes légaux, `protocoles` pour l'interopérabilité, `devops` pour l'infra).

## État actuel
**Phase 0 terminée** : 0.1 (socle), 0.2 (infra de dev), 0.3 (modules socle), 0.4 (`apps/core`, `apps/worker`), 0.5 (`apps/web`, `packages/ui`) et 0.6 (CI/CD). Dépôt public : https://github.com/Progress-cmd/newgate (miroir Codeberg prévu), CI GitHub Actions et images signées sur GHCR (`docs/dev/ci.md`). Acquis : `pnpm check`, `@newgate/platform` (Postgres cloisonné, bootstrap, SCRAM, contrôle des migrations, outbox par module, UUIDv7, `@newgate/platform/testing`, `@newgate/platform/http` : jetons, erreurs RFC 9457, authentification), `@newgate/testing`, modules `tenancy`, `identity` (avec `GET /api/v1/me`), `authz`, `apps/core` (API, OpenAPI, santé), `apps/worker` (outbox), `apps/web` (accueil, shell, connexion OIDC + PKCE avec jetons en mémoire, FR/EN, CSP stricte, page `/source`), `@newgate/ui` (jetons, composants Radix accessibles), pile Docker de dev avec Caddy en réseau hôte (`/api` → `core`, le reste → Vite) et tenant dans le jeton Keycloak (`docs/dev/environnement.md`). Créer un module ou exposer une route : `modules/README.md`. **Phase 1 en cours** (`docs/plans/phase-1.md`) : 1.1 (Fichiers) fusionnée (module `drive`, appli « Fichiers », D-42 à D-48). 1.2 (instance personnelle, D-49 à D-55) fusionnée : `core admin …`, limitation de débit, `pnpm ops:stack` (stack rendue au modèle `/srv/stacks`, vérifiée par `cosign`), `pnpm ops:rehearse` (répétition de restauration, tâche CI `restore`), interface mobile. **Phase 2 (tournée de bases, D-56)** : 2.1 (agenda et contacts, Stalwart, D-57 à D-71, `docs/plans/phase-2.md`) fusionnée, et première instance en service (D-81). 2.2 (mail, D-72 à D-80, `docs/plans/2026-12-10-phase-2.2-mail.md`) : PR A (décisions, image), PR B (serveur et clients) et PR C (webmail : module `email`, origine de contenu, appli « Mail ») fusionnées ; PR D (mise en service du mail à domicile, D-82) : réseau, certificat, pare-feu et sauvegarde continue (`mail-host.sh`, `wal-backup.sh`, tâches 15 et 16) écrits ; tâche 17 en cours : l'instance reçoit le mail d'Internet sur un sous-domaine d'essai ; l'envoi direct finit en indésirables chez Gmail et Microsoft et est **en pause à la demande de Francis** (relais à choisir), donc pas de migration. 2.3 (édition Office, D-84 à D-87, `docs/plans/2026-12-13-phase-2.3-office.md`) fusionnée et en service sur l'instance depuis le 2026-12-21 : Collabora via WOPI dans `drive`, versions des fichiers, recette de Francis réussie (`docs/compat/office.md`) ; son indicateur d'usage court. **Retour sur la phase 1, en cours** : antivirus (1.3 réduite) en service sur l'instance depuis le 2026-12-22, recette de Francis réussie ; visionneuse d'images et de PDF (1.7 réduite) en service depuis le 2026-12-23, recette de Francis réussie sur Firefox ; D-88 à D-96, `docs/plans/2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md`, modèle de menace `docs/securite/antivirus-visionneuse.md`. Relais d'envoi du mail par OVH en essai (chauffe du domaine).

## Commandes
- `pnpm check` : tout vérifier avant de commiter (Docker requis).
- Tests et commandes lourdes : toujours sous plafond de CPU et de RAM (90 % au plus). Les scripts `pnpm` le posent ; pour toute autre commande lourde, `pnpm exec tsx tools/limits/run.ts '<commande>'`.
- `pnpm dev:infra` (démarre la pile locale), `pnpm dev:infra:check`, `pnpm dev:infra:down`, `pnpm db:bootstrap`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev:realm:reset`.
- `pnpm dev:core` (API sur `127.0.0.1:3000`), `pnpm dev:worker`, `pnpm dev:web` (interface sur `https://newgate.localhost`).
- `pnpm e2e` : parcours Playwright de l'interface (pile de dev requise) ; `pnpm dav:sync` : synchronisation CalDAV et CardDAV scriptée.
- `pnpm images:build`, `pnpm images:check` : images Docker `core`, `worker`, `web` et leurs contrôles ; `pnpm images:publish` ne tourne que dans la CI (`docs/dev/ci.md`).
- `pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>` : rendu vérifié de la stack d'une instance (`docs/ops/instance.md`) ; `pnpm ops:rehearse` : répétition de restauration (`docs/ops/restauration.md`).
- `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm boundaries`, `pnpm licenses:check`, `pnpm security`.
