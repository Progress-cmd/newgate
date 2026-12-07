# Sécurité de l'API `core` et du worker

> Phase 0.4 (`packages/platform/src/http`, `apps/core`, `apps/worker`, `modules/identity/src/http`). Décisions D-30, D-35, D-36. Mise à jour : 2026-12-07.

## Ce qu'on protège

- **L'isolation entre tenants** : un utilisateur ne doit jamais lire ni écrire les données d'un autre tenant.
- **Les comptes** : un compte ne doit pas pouvoir être rattaché à un autre tenant que le sien.
- **Les informations internes** : SQL, messages d'erreur, jetons, raisons de refus ne doivent fuiter ni dans les réponses ni dans les journaux.

## Jetons

`createTokenVerifier` (`@newgate/platform/http`) n'accepte un jeton que s'il remplit toutes ces conditions :

| Contrôle | Contre quoi |
|---|---|
| Signature RS256, PS256 ou ES256, avec une clé du JWKS de l'émetteur | Jeton forgé ; `alg: none` ; HMAC signé avec la clé publique comme secret |
| JWKS obtenu par découverte OIDC : `issuer` identique à la configuration, `jwks_uri` en `https:` | Clés servies par un tiers |
| `iss` exact | Jeton d'un autre realm ou d'un autre fournisseur |
| `aud` contient `newgate-api` (mapper Keycloak) | Jeton émis pour un autre service |
| `typ = Bearer` | Jeton d'identité ou de rafraîchissement présenté comme jeton d'accès |
| `exp`, `iat`, `nbf`, tolérance de 30 s | Jeton expiré ou pas encore valide |
| `sub`, `email` et `tenant_id` (UUID non nul) présents | Jeton incomplet |

Le refus est toujours la même réponse : 401, `WWW-Authenticate: Bearer realm="newgate"` (plus `error="invalid_token"` si un jeton était présent). La raison n'est journalisée qu'au niveau `debug`.

## Tenant

- Il vient **uniquement** du claim `tenant_id` d'un jeton vérifié. Aucun en-tête, paramètre ni corps ne peut le désigner : testé (`tenant comes from the token only`).
- Le claim est copié de l'attribut Keycloak `newgate_tenant_id`. Le profil utilisateur du realm le réserve aux administrateurs : l'utilisateur ne peut ni le voir ni le modifier depuis son espace compte. Vérifié sur la pile de dev (`keycloak: alice cannot change her tenant`), et la vérification échoue bien quand l'attribut est rendu modifiable.
- Si l'attribut était malgré tout modifié vers un autre tenant, `identity` refuserait : le `sub` est déjà rattaché au tenant d'origine, et `GET /me` répond 409 sans dire lequel. Seul un compte jamais connecté pourrait entrer dans un autre tenant : d'où l'importance de la permission ci-dessus.

## Routes

- Toute route sous `/api/v1` exige un jeton. Une route publique doit le déclarer (`config.public`) : un oubli ferme la route au lieu de l'ouvrir. Aujourd'hui, seule `/api/v1/openapi.json` est publique.
- Le profil tiré du jeton est accepté tel que Keycloak l'accepte (adresses IDN ou avec `&`, `=`) ; le nom affiché est nettoyé et tronqué à 200 caractères. Un profil vraiment inutilisable (e-mail de plus de 320 caractères) donne 403 `invalid-profile`, jamais une 500.
- Entrées et sorties passent par des schémas Zod. La sortie ne contient que les champs du schéma : `GET /me` ne renvoie ni `keycloakSub` ni le nom d'offre (D-21).
- Erreurs au format RFC 9457 :
  - validation : chemin et code de chaque problème, jamais la valeur reçue ;
  - erreurs de protocole (JSON invalide, type de contenu, corps trop gros) : titre générique ;
  - erreur inattendue : 500 sans message ni pile ; le journal garde le nom de l'erreur et l'identifiant de requête.
- L'identifiant de requête est généré par `core` (UUIDv7), jamais repris du client, et renvoyé dans `x-request-id`.
- `cache-control: no-store` sur toutes les réponses de `/api/v1`.

## Journaux

- Ni jeton, ni en-tête `Authorization` (pino les masque, et Fastify ne journalise pas les en-têtes) : testé (`never logs the token`).
- Une erreur de configuration liste les variables en cause, jamais leur valeur.
- Le worker ne journalise ni payload d'événement ni message d'erreur d'un gestionnaire : seulement le module, l'identifiant et le type de l'événement, le nombre de tentatives et le nom de l'erreur.

## Worker

- Connexion par module avec le rôle relais `ngr_<module>`, limité à la table `outbox` (D-31).
- Un gestionnaire en échec laisse l'événement, qui revient après le bail ; les autres événements du lot sont acquittés. Une base de module inaccessible n'arrête pas les autres : délai de connexion de 5 s et délai de requête de 30 s sur chaque relais, testés avec un serveur qui accepte la connexion sans jamais répondre. Les pools des modules dans `core` ont le même délai de connexion (`/health/ready` répond 503 au lieu de rester bloqué).
- Livraison au moins une fois : un gestionnaire doit être idempotent.

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| A1 | Pas de limitation de débit sur l'API (ni par IP ni par compte). | Moyen | Avant toute exposition publique : phase de déploiement (la 0.6 n'expose aucun service, D-41), au niveau du Caddy de bord ou de `core`. |
| A2 | Un gestionnaire en échec permanent est retenté sans fin (journal `error` après 10 tentatives) ; pas de file des événements en échec. | Faible | Avec le premier gestionnaire réel (D-36). |
| A3 | Un changement d'e-mail ou de nom dans Keycloak n'est pas répercuté dans `identity`. | Faible | Synchronisation (SCIM ou à la connexion) en phase 1. |
| A4 | Une panne de Keycloak (JWKS inaccessible) donne des 401 plutôt qu'un 503. | Faible | À distinguer quand l'observabilité arrive (après la phase 0). |
| A5 | `core` en dev écoute en HTTP sur `127.0.0.1:3000`, sans Caddy. | Faible (dev) | Routage `https://newgate.localhost/api/*` en 0.5. |
