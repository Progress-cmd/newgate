# Sécurité du socle : accès à la base de données

> Couche 0 (`packages/platform/src/db`). Mise à jour : 2026-12-07, phase 0.2 (rôles de la base, SCRAM, contrôle des migrations).

## Couches de défense

Une requête métier doit franchir, dans l'ordre :

1. **JWT validé** par `core` → `tenant_id` tiré du jeton, jamais du client (D-30, D-35 ; voir `api-core.md`).
2. **`authz`** : le cas d'usage vérifie le droit sur la ressource (phase 0.3).
3. **`withTenant`** : seule porte d'accès aux données d'un module.
   - `SET LOCAL app.tenant_id = '<uuid validé>'` : local à la transaction, instruction non injectable dans une requête.
   - Protocole étendu **imposé** sur toutes les requêtes : une requête multiple est refusée, même sans paramètre.
   - La référence `tx` devient inutilisable dès la fin de la transaction (`TransactionClosedError`).
   - Connexion détruite (et non rendue au pool) si le rollback échoue.
   - Vraie transaction drizzle : un `tx.transaction()` imbriqué devient un point de sauvegarde.
   - Erreurs de base **assainies** (`DatabaseQueryError` : code SQLSTATE, table, contrainte ; ni valeurs liées, ni texte SQL, ni cause) pour qu'aucun secret n'atteigne les logs.
   - Une connexion inactive coupée (redémarrage de Postgres) est journalisée, sans faire planter le processus.
4. **RLS forcée** sur toute table portant `tenant_id` : `tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid` en lecture et en écriture. Contrôle automatique : `assertRlsCoverage` (`@newgate/testing`).
5. **Rôle Postgres par module** (`ng_<module>`) : DML sur son seul schéma ; ni DDL, ni `BYPASSRLS`, ni tables temporaires, ni `set_config`, ni accès aux schémas des autres modules ou à l'historique des migrations (`newgate_admin`).

## Rôles de la base

| Rôle | Attributs | Usage |
|---|---|---|
| superutilisateur (`postgres`) | tous | **Uniquement** `bootstrapDatabase` (une fois par base, idempotent). Jamais utilisé par l'application. |
| `newgate_owner` | `LOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE NOCREATEDB NOINHERIT` | Propriétaire de la base et de `newgate_admin`. Exécute `provisionModule` et `migrateModule`. Soumis à la RLS forcée comme les modules. |
| `newgate_backup` | `LOGIN BYPASSRLS`, membre de `pg_read_all_data`, droit sur `set_config` | Sauvegardes (`pg_dump`). Lecture seule de toutes les données, tous tenants confondus. |
| `ng_<module>` | `LOGIN NOINHERIT`, ni `SUPERUSER`, ni `BYPASSRLS`, ni `CREATEROLE`, ni `CREATEDB` | Connexion d'un module : DML sur son seul schéma ; sur `outbox`, `insert` seulement. `provisionModule` vérifie ces attributs et refuse un rôle existant qui en aurait d'autres (`UnsafeModuleRoleError`). |
| `ngr_<module>` | `LOGIN NOINHERIT`, mêmes attributs interdits que `ng_<module>` | Relais de l'outbox (worker) : lit, réserve et acquitte `<schéma>.outbox` pour tous les tenants, grâce à la politique `outbox_relay` qui ne vaut que pour lui. Aucun autre droit (D-31). |

Mots de passe des rôles : au moins 16 caractères ASCII imprimables, envoyés au serveur **uniquement** sous forme de vérificateur SCRAM-SHA-256 calculé côté client (4096 itérations). Le mot de passe en clair n'apparaît dans aucune instruction SQL, donc dans aucun journal Postgres ni dans `pg_stat_activity`.

## Contrôle des migrations

`migrateModule` analyse **tous** les fichiers avant d'en appliquer un seul (`lintMigration`, `MigrationLintError`). Sont refusés :

- le contrôle de transaction (`begin`, `commit`, `rollback`, `savepoint`, `end`…) ;
- les changements de `search_path` (`set search_path`, `set_config('search_path', …)`) ;
- `security definer` ;
- les vues sans `security_invoker = true` ;
- les changements de droits ou de propriétaire (`grant`, `revoke`, `alter default privileges`, rôles, `owner to`, `set role`, `alter database`) ;
- l'affaiblissement de la RLS (`disable` ou `no force row level security`, `drop policy`, `alter policy`).

Les commentaires, les chaînes et les corps de fonctions sont ignorés. Ce contrôle statique est un **garde-fou contre les erreurs** : il ne voit pas le SQL dynamique (`EXECUTE` dans un bloc `DO`).

C'est pourquoi `migrateModule` vérifie aussi, **après chaque fichier et dans sa transaction**, l'état réel de la base (`databaseInvariantViolations`, `MigrationInvariantError`). Si une règle est enfreinte, la migration est annulée :

- toute table portant `tenant_id` a la RLS activée **et** forcée ;
- aucune politique permissive autre que `tenant_isolation`, et `tenant_isolation` garde exactement le prédicat canonique, pour toutes les commandes et tous les rôles ;
- aucune fonction `SECURITY DEFINER`, aucune vue sans `security_invoker`, aucune règle de réécriture (`create rule`) ;
- aucun rôle `ng_<module>` ou `ngr_<module>` n'est membre d'un autre rôle ni attribué à un autre rôle que `newgate_owner` ;
- les rôles `ng_<module>` et `ngr_<module>` n'ont que les privilèges donnés par `provisionModule`, dans leur propre schéma : `USAGE` sur le schéma ; pour `ng_`, `SELECT/INSERT/UPDATE/DELETE` sur ses tables, `USAGE/SELECT` sur ses séquences, `EXECUTE` sur ses routines, et seulement `INSERT` sur son outbox ; pour `ngr_`, seulement `SELECT`, `DELETE` et `UPDATE (claimed_until, attempts)` sur l'outbox. Aucun privilège sur un autre schéma ni sur la base elle-même. Un `GRANT` passé en SQL dynamique ne peut donc pas ouvrir les données d'un module à un autre.

Pourquoi ce second contrôle : `newgate_owner` n'est ni `SUPERUSER` ni `BYPASSRLS`, mais il **possède** toutes les tables des modules et administre leurs rôles. Il pourrait donc retirer la RLS forcée, mêler les rôles des modules ou donner à un module des droits sur les tables d'un autre. Le rôle seul ne suffit pas comme frontière, c'est le contrôle d'état qui la tient.

### Migrations de données

`newgate_owner` est soumis à la RLS forcée et `app.tenant_id` n'est pas défini pendant une migration. Sur une table de tenant, un `update` ou un `delete` ne touche donc **aucune ligne, sans erreur**, et un `insert` est refusé. Les migrations SQL servent au schéma, pas aux données. Les migrations de données (remplissage, transformation) passeront par une étape TypeScript qui itère sur les tenants avec `withTenant`. Décision D-34 : fonctions TypeScript exécutées tenant par tenant, mises en œuvre au premier besoin.

## Outbox (D-31)

- Une table `<schéma>.outbox` par module, créée par `provisionModule` (pas par une migration), RLS forcée.
- Le `tenant_id` d'un événement prend la valeur de la session (`app.tenant_id`) : un module ne peut pas écrire d'événement pour un autre tenant (politique `with check`).
- `publishEvent` écrit dans la transaction de l'appelant : pas d'événement sans les données, ni l'inverse.
- Le rôle relais voit tous les tenants de cette seule table : les événements ne contiennent **que des identifiants**, jamais d'e-mail, de nom ou de contenu.
- Le contrôle d'état n'admet la politique `outbox_relay` que sur `<schéma>.outbox` et pour le seul rôle `ngr_<schéma>`.

## Règles pour le code des modules

- Requêtes **paramétrées uniquement** (gabarit `sql` de drizzle avec `${valeur}`). `sql.raw` est interdit sur toute donnée externe.
- Chaque migration qui crée une table à `tenant_id` y ajoute `tenantIsolationSql('<schéma>.<table>')`, et le test de migration du module appelle `assertRlsCoverage`.
- Ne jamais conserver ni partager la référence `tx` hors du callback de `withTenant`.

## Points ouverts (revue du 2026-12-07)

| # | Sujet | Gravité | Traitement prévu |
|---|---|---|---|
| M2 | ~~Le rôle de migration est superutilisateur.~~ | Moyen | **Traité (phase 0.2)** : `newgate_owner` sans `SUPERUSER` ni `BYPASSRLS` exécute provisioning et migrations ; contrôle des migrations (`security definer`, vues sans `security_invoker`). |
| M4 | ~~Mot de passe d'un rôle de module en clair dans `ALTER ROLE … PASSWORD`.~~ | Moyen | **Traité (phase 0.2)** : vérificateur SCRAM-SHA-256 calculé côté client, longueur minimale de 16 caractères. |
| F1 | ~~Une migration contenant `COMMIT` ou `SET search_path` casserait l'atomicité.~~ | Faible | **Traité (phase 0.2)** : refusé par `lintMigration` avant toute exécution. |
| R1 | Masquage des logs limité aux noms de clés exacts sur un niveau : `config.db.password`, `accessToken`, `apiKey`, `set-cookie` ou une URL avec identifiants passeraient en clair. | Moyen | Phase 0.4 (premier vrai usage des logs) : chemins plus profonds et sérialiseur qui masque les URL avec identifiants. |
| R2 | Le proxy de `withTenant` laisse passer `release` et `connection` du client sous-jacent (`$client`) : du code de module pourrait contourner les gardes. | Faible | Interdire ces propriétés dans le proxy. |
| R3 | Une migration déjà appliquée puis supprimée du dossier n'est pas détectée. | Faible | Avertissement au lancement des migrations. |
| R4 | ~~Le rôle de sauvegarde n'a pas `set_config`.~~ | Info | **Traité (phase 0.2)** : `newgate_backup` reçoit `set_config` et `pg_read_all_data`. |
| F3 | Le catalogue (`pg_class`, `pg_policy`…) reste lisible : un module voit la **structure** des autres, pas leurs données. | Faible | Accepté, documenté. |
| L1 | Le contrôle statique des migrations n'analyse pas le SQL dynamique (`EXECUTE` dans un bloc `DO` ou une fonction). | Moyen | **Traité (phase 0.2)** : contrôle de l'état réel de la base après chaque migration (`databaseInvariantViolations`). Relecture humaine des migrations maintenue. |
| L2 | ~~Une politique RLS permissive supplémentaire annulerait `tenant_isolation`.~~ | Moyen | **Traité (phase 0.2)** : refusée par le contrôle d'état après migration. |
| D1 | Pile de dev : le client Keycloak `newgate-devtools` (connexion par mot de passe direct, secret connu) n'existe que dans `infra/services/keycloak/realm-newgate.json`. | Info | Ne **jamais** le reprendre dans un realm de recette ou de production (phase 0.6 : contrôle automatique des realms déployés). |
| D2 | Pile de dev : le rôle `keycloak` est créé par `10-keycloak-db.sh` avec un mot de passe en clair dans le SQL (journalisation coupée pour la transaction) et peut se connecter à la base `newgate` (droit `CONNECT` de PUBLIC, sans accès aux schémas). | Info | Dev uniquement. En production : base Keycloak séparée, `revoke connect … from public` et `grant connect` explicite aux rôles de modules. |
| M5 | ~~Une migration SQL de données sur une table de tenant ne fait rien, sans erreur.~~ | Moyen | **Décidé (D-34)** : migrations SQL réservées au schéma ; migrations de données en TypeScript, tenant par tenant, au premier besoin. |
