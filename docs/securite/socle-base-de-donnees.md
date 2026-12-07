# Sécurité du socle : accès à la base de données

> Couche 0 (`packages/platform/src/db`). Mise à jour : 2026-12-07, après la revue de l'agent `securite`.

## Couches de défense

Une requête métier doit franchir, dans l'ordre :

1. **JWT validé** par `core` → `tenant_id` tiré du jeton, jamais du client (phase 0.4).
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

## Règles pour le code des modules

- Requêtes **paramétrées uniquement** (gabarit `sql` de drizzle avec `${valeur}`). `sql.raw` est interdit sur toute donnée externe.
- Chaque migration qui crée une table à `tenant_id` y ajoute `tenantIsolationSql('<schéma>.<table>')`, et le test de migration du module appelle `assertRlsCoverage`.
- Ne jamais conserver ni partager la référence `tx` hors du callback de `withTenant`.

## Points ouverts (revue du 2026-12-07)

| # | Sujet | Gravité | Traitement prévu |
|---|---|---|---|
| M2 | Le rôle de migration est superutilisateur dans les tests. Une fonction `SECURITY DEFINER` ou une vue sans `security_invoker` créée par une migration s'exécuterait avec ses droits, donc hors RLS. | Moyen | Phase 0.2 : rôle d'administration non superutilisateur, sans `BYPASSRLS`. Contrôle automatique des migrations : vues en `security_invoker = true`, fonctions `DEFINER` interdites sauf exception revue. |
| M4 | Le mot de passe d'un rôle de module transite en clair dans `ALTER ROLE … PASSWORD` : risque de journaux Postgres et de `pg_stat_activity`. | Moyen | Phase 0.2 : calcul côté client d'un vérificateur SCRAM-SHA-256, longueur minimale. |
| F1 | Une migration contenant `COMMIT` ou `SET search_path` casserait l'atomicité et polluerait la connexion d'administration. | Faible | Contrôle automatique des fichiers de migration (phase 0.3). |
| R1 | Masquage des logs limité aux noms de clés exacts sur un niveau : `config.db.password`, `accessToken`, `apiKey`, `set-cookie` ou une URL avec identifiants passeraient en clair. | Moyen | Phase 0.4 (premier vrai usage des logs) : chemins plus profonds et sérialiseur qui masque les URL avec identifiants. |
| R2 | Le proxy de `withTenant` laisse passer `release` et `connection` du client sous-jacent (`$client`) : du code de module pourrait contourner les gardes. | Faible | Interdire ces propriétés dans le proxy. |
| R3 | Une migration déjà appliquée puis supprimée du dossier n'est pas détectée. | Faible | Avertissement au lancement des migrations. |
| R4 | `set_config` retiré à PUBLIC : un rôle de sauvegarde non superutilisateur (pg_dump, restauration) devra recevoir ce droit explicitement. | Info | À traiter avec l'infra de la phase 0.2. |
| F3 | Le catalogue (`pg_class`, `pg_policy`…) reste lisible : un module voit la **structure** des autres, pas leurs données. | Faible | Accepté, documenté. |
