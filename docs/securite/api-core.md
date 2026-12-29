# Sécurité de l'API `core` et du worker

> Phase 0.4 (`packages/platform/src/http`, `apps/core`, `apps/worker`, `modules/identity/src/http`). Décisions D-30, D-35, D-36. Mise à jour : 2026-12-09 (appels de `core` vers Stalwart, phase 2.1) ; 2026-12-21 (aperçus du drive, rôle d'analyse et file des échecs du worker, prévus en 1.3 et 1.7 : `docs/securite/antivirus-visionneuse.md`).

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

## Appels de `core` vers Stalwart (module `mail`, D-60, D-61, D-69)

- `core` est le seul client JMAP de Stalwart, par l'adresse interne, avec un **jeton dérivé** qu'il signe : ES256, 60 s, `aud=newgate-stalwart`, `sub=<userId>@<domaine technique>`, une seule portée (les trois ensemble pour la seule création d'un mot de passe d'application, D-68).
- La clé privée est un secret persistant, lu dans `NEWGATE_STALWART_TOKEN_KEY_FILE` et jamais cité dans une erreur. La découverte et le JWKS sont des fichiers statiques servis à côté de Stalwart : `core` n'expose **aucune** route pour Stalwart (les routes `/internal/stalwart-oidc/*` prévues par D-61 ont été abandonnées, D-69). Pas d'exception à D-35.
- Le compte vient du contexte authentifié, jamais du client : `mail` pose l'`accountId` de chaque appel et refuse avant l'envoi une méthode, une capacité ou un compte hors de la portée (`guardCalls`, T17). Le partage (`shareWith`) est refusé et `sendSchedulingMessages` forcé à `false`.
- Réponses de Stalwart bornées à 5 Mio et 5 s par défaut ; une erreur de Stalwart ne remonte jamais son corps. Au plus 4 requêtes simultanées par compte (`maxConcurrentRequests`) et 16 appels par lot (`maxCallsInRequest`).

## Routes

- Toute route sous `/api/v1` exige un jeton. Une route publique doit le déclarer (`config.public`) : un oubli ferme la route au lieu de l'ouvrir. Trois routes de `core` sont publiques ici : `/api/v1/openapi.json`, `GET /api/v1/drive/downloads/{ticket}` et `GET /api/v1/drive/archives/{ticket}`.
- **Exception à D-35 : le téléchargement par ticket (D-46).**
  - Pourquoi : un téléchargement natif du navigateur (lien, `<a download>`) ne peut pas porter l'en-tête `Authorization`, et les jetons ne vivent qu'en mémoire (D-38).
  - Le droit vient du ticket : `POST /drive/nodes/{id}/download` (avec jeton) émet un ticket de 5 minutes, 256 bits aléatoires préfixés par le tenant, lié à l'utilisateur, au fichier et à son contenu. Seule son empreinte SHA-256 est stockée.
  - Au retrait : compte actif, fichier hors corbeille et droit de lecture revérifiés ; 32 requêtes au plus par ticket. Tout refus donne la même 404.
  - Réponse toujours inerte : `application/octet-stream`, pièce jointe, `nosniff`, `CSP: sandbox; default-src 'none'; frame-ancestors 'none'`, `CORP: same-origin`, `Referrer-Policy: no-referrer`, `private, no-store`, y compris sur 404 et 416.
  - Une archive ZIP (D-104) suit les mêmes règles, avec son propre ticket : 3 requêtes au plus, droit et statut d'analyse relus pour chaque fichier.
  - Modèle de menace complet : `docs/securite/drive.md`. Prévu en 1.3 : le retrait revérifie aussi le statut d'analyse du contenu du ticket (D-90).
- **Exception à D-35 : les octets d'aperçu (D-94).** `GET /d`, hors de `/api/v1`, servi seulement sur l'hôte de contenu (autre hôte : 404).
  - Pourquoi : la page de visionneuse vit sur l'origine de contenu et ne reçoit jamais le jeton Keycloak.
  - Le droit vient d'un ticket d'aperçu (10 min, 512 requêtes, lié à l'utilisateur, au fichier et au contenu, empreinte seule stockée, `purpose = 'preview'`), émis par `POST /api/v1/drive/nodes/{id}/preview` (avec jeton). Il voyage dans l'en-tête `Authorization: Ticket <ticket>`, jamais dans l'adresse ; un ticket dans le chemin, ou un ticket de téléchargement, donne 404.
  - Compte, droit, nœud vivant et statut `clean` revérifiés à chaque requête ; `Sec-Fetch-Dest` autre que `empty` refusé ; type reconnu par le worker, `nosniff`, `CSP: sandbox; default-src 'none'`, `CORP: same-origin`, `no-referrer`, `no-store`, plages comme D-46.
  - CORS pour la page en origine opaque : `Access-Control-Allow-Origin: *`, sans cookie ni `Allow-Credentials` ; `OPTIONS /d` répond sans ticket.
  - Bornes : 16 vérifications de ticket par adresse (429), 64 sur l'instance (503), 3 à la fois sur la base (pool de 5) ; puis 16 transferts d'aperçu par utilisateur (429), dans les 64 de l'instance (503). La limite par IP de D-51 s'applique aussi.
  - L'API n'annonce d'aperçu que si `NEWGATE_CONTENT_URL` est configurée ; les pages de visionneuse et le routage de la stack viennent avec les tâches 15 et 18.
  - Modèle de menace : `docs/securite/antivirus-visionneuse.md` (AV43 à AV70).
- **Mots de passe d'application (D-62, D-68)** : `GET`, `POST /app-passwords`, `DELETE /app-passwords/{id}`, `GET /app-passwords/dav-settings`.
  - Générés, vérifiés et révoqués par Stalwart ; NewGate n'en garde ni secret ni empreinte. Permissions `Replace` : DAV agenda et carnets seulement (pas de JMAP, testé).
  - Le secret n'est rendu qu'à la création (201, `no-store`), jamais par la liste.
  - Création : connexion de moins de 10 minutes (`auth_time`, absent = refusé), sinon 401 `reauthentication-required` (T11) ; 10 créations par heure et par utilisateur (429), 20 mots de passe par compte (409 `app-password-limit`) ; libellé de 1 à 64 caractères sans caractère de contrôle.
  - L'identifiant d'un autre compte donne 404, comme un identifiant inconnu. Révocation effective tout de suite côté DAV (testé).
- **Agenda (D-58, D-65)** : `GET`, `POST /calendar/calendars` et `PATCH /calendar/calendars/{id}` (nom et couleur ; 409 `duplicate-calendar`, 409 `too-many-calendars` au-delà de 50 ; D-103), `GET /calendar/occurrences` (62 jours au plus, 500 occurrences au plus avec `truncated`), `GET /calendar/events?query=` (recherche, 100 résultats au plus, 60 par minute et par personne ; D-133), `GET`, `PATCH`, `DELETE /calendar/events/{id}`, `POST /calendar/events`.
  - Le module `calendar` n'a ni table ni base : tout passe par `mail` (jeton `calendars`, compte de l'utilisateur). Un identifiant d'un autre compte donne 404, comme un identifiant inconnu (testé pour un autre tenant et pour le même tenant).
  - Écritures limitées à 300 par minute et par utilisateur. Une modification n'écrit que les propriétés changées (correctif JMAP) : `VALARM`, `X-*` et participants posés par un autre client sont gardés (testé par CalDAV). L'identifiant d'une occurrence ne change ou ne supprime que cette date ; sa répétition, ses rappels et sa forme sont ceux de la série (409 `read-only-recurrence`). Les dates d'une série ne changent que si NewGate sait récrire sa règle ; effacer des dates changées une à une demande `resetDates` (409 `changed-dates`, D-134).
  - Heure inexistante : 422 `nonexistent-local-time` ; fin avant le début : 422 `end-before-start` ; fuseau inconnu : 422 `invalid-time-zone`. Titre et lieu de 500 caractères au plus, description de 10 000, sans caractère de contrôle. Ni titre ni contenu d'événement dans les journaux (testé).
- **Import `.ics` (D-64)** : `POST /calendar/imports?calendarId=`, corps `text/calendar` seulement (415 sinon), 10 Mio au plus (413, aussi borné par Caddy) et 5 000 objets (413 `import-too-large`), 10 imports par heure et par utilisateur.
  - Blob JMAP, `CalendarEvent/parse`, puis `/set` par lots de 500 avec `sendSchedulingMessages:false` : aucune invitation, même pour `METHOD:REQUEST` (testé, journal de Stalwart). Au-delà de 20 participants, Stalwart refuse l'événement (`maxAttendees`).
  - Un UID déjà présent est ignoré, jamais écrasé ; un événement sans UID reçoit un UID stable tiré de son contenu : un second import ne crée rien. Un VTODO est ignoré.
  - Un fichier illisible ou un événement sans début : 422 `malformed-file`, rien n'est importé. Aucune URL du fichier n'est suivie (`ATTACH`, testé avec un serveur témoin).
- **Contacts (D-58)** : `GET /contacts/address-books`, `GET /contacts?query=&cursor=&limit=` (500 au plus par page, 5 000 contacts parcourus au plus), `GET`, `PATCH`, `DELETE /contacts/{id}`, `POST /contacts`.
  - **Photo (D-135)** : `GET`, `PUT`, `DELETE /contacts/{id}/photo`. `PUT` n'accepte que `image/jpeg` et `image/png` (415 sinon), 256 Kio au plus (413), contenu vérifié (422 `unreadable-photo`), et compte dans la limite d'écritures. `GET` rend du JSON, pas un fichier.
  - **Groupes (D-136)** : `GET`, `PATCH`, `DELETE /contact-groups`, `POST /contact-groups/members` (500 fiches au plus), `GET /contacts?group=`.
  - **Doublons (D-136)** : `GET /contact-duplicates` (100 séries au plus, calcul proportionnel au nombre de fiches : il bloquait `core` 90 s pour 5 000 collègues derrière un même numéro), `POST /contact-merges/preview` (n'écrit rien), `POST /contact-merges` (2 à 20 fiches, 1 000 lignes en tout, 413 au-delà). La fusion écrit la fiche gardée, puis supprime les autres, chaque fois seulement si le carnet n'a pas changé (409 sinon) : une coupure entre les deux laisse un doublon, jamais une perte. Les deux `POST` comptent dans la limite d'écritures.
  - **Anniversaires (D-136)** : `GET /contact-birthdays` rend le nom et la date, rien d'autre de la fiche. L'agenda du navigateur les réunit : les modules `calendar` et `contacts` ne se lisent pas l'un l'autre.
  - Le module `contacts` n'a ni table ni base : tout passe par `mail` (jeton `contacts`, compte de l'utilisateur). Un identifiant d'un autre compte donne 404, comme un identifiant inconnu (testé pour un autre tenant et pour le même tenant). Un groupe n'est pas un contact : 404.
  - Écritures limitées à 300 par minute et par utilisateur. Une modification n'écrit que les propriétés changées : photo, anniversaire et `X-*` posés par un autre client sont gardés (testé par CardDAV). Curseur opaque ; un curseur forgé donne 400 `invalid-cursor`. La langue du tri vient d'`Accept-Language`, filtrée par `Intl.Collator`.
  - Ni nom, ni adresse, ni téléphone dans les journaux (testé).
- **Import `.vcf` (D-64)** : `POST /contacts/imports?addressBookId=`, corps `text/vcard`, `text/x-vcard` ou `text/directory` (415 sinon), 10 Mio au plus (413, aussi borné par Caddy) et 5 000 fiches (413 `import-too-large`), 10 imports par heure et par utilisateur.
  - Blob JMAP, `ContactCard/parse`, puis `/set` par lots de 500. vCard 2.1 (QUOTED-PRINTABLE, UTF-8 ou Windows-1252), 3.0 et 4.0.
  - Un UID déjà présent est ignoré, jamais écrasé ; une fiche sans UID reçoit un UID stable tiré de son contenu : un second import ne crée rien. Une photo de plus de 1 Mio fait échouer sa fiche seule (`photoTooLarge`). Une photo donnée par URL n'est pas téléchargée.
  - Un fichier illisible : 422 `malformed-file`, rien n'est importé.
- Toutes les routes du drive résolvent le compte par `resolveAccount` (module `identity`) : un compte `disabled` reçoit 403 `account-disabled` partout, pas seulement sur `/me`.
- Corps de requête : JSON seulement, sauf `PUT /drive/uploads/{id}/content` (`application/octet-stream`, `Content-Length` exigé, sinon 411) ; un corps binaire ailleurs donne 415. `requestTimeout` est désactivé pour les longs téléversements : Caddy borne la taille des corps (1 Mio, ou la taille maximale de fichier sur la route de contenu).
- Le profil tiré du jeton est accepté tel que Keycloak l'accepte (adresses IDN ou avec `&`, `=`) ; le nom affiché est nettoyé et tronqué à 200 caractères. Un profil vraiment inutilisable (e-mail de plus de 320 caractères) donne 403 `invalid-profile`, jamais une 500.
- Entrées et sorties passent par des schémas Zod. La sortie ne contient que les champs du schéma : `GET /me` ne renvoie ni `keycloakSub` ni le nom d'offre (D-21).
- Erreurs au format RFC 9457 :
  - validation : chemin et code de chaque problème, jamais la valeur reçue ;
  - erreurs de protocole (JSON invalide, type de contenu, corps trop gros) : titre générique ;
  - erreur inattendue : 500 sans message ni pile ; le journal garde le nom de l'erreur et l'identifiant de requête.
- **Limitation de débit (D-51).**
  - Par adresse IP, sur toutes les requêtes sauf les sondes de santé : 1 200 requêtes par minute (`@fastify/rate-limit`, compteurs en mémoire, une seule instance de `core`). Le contrôle est un hook `onRequest` de la racine : il passe avant l'authentification, et compte aussi les 401 et les routes inconnues. Une IPv6 est regroupée par /64, une IPv4 écrite `::ffff:a.b.c.d` est ramenée à l'IPv4. 100 000 compteurs gardés, pour qu'une rotation d'adresses n'en évince pas. Au-delà : 429 `rate-limited` avec `Retry-After`, sans en-têtes `X-RateLimit-*`.
  - L'adresse vient de `X-Forwarded-For` seulement si la connexion arrive d'un proxy déclaré (`NEWGATE_TRUSTED_PROXIES`, plages privées en CIDR) ; sinon `trustProxy` reste désactivé et l'en-tête est ignoré.
  - Par utilisateur (tenant et sujet) sur les routes coûteuses du drive : voir `docs/securite/drive.md`.
  - Une réponse envoyée avant la fin du corps de la requête (refus 401, 404, 429, 503…) porte `connection: close` : Node ne lit pas le reste du corps.
  - L'interface réessaie un refus 429 ou 503 qui annonce `Retry-After` (5 nouveaux essais au plus), puis affiche un message traduit.
- L'identifiant de requête est généré par `core` (UUIDv7), jamais repris du client, et renvoyé dans `x-request-id`.
- `cache-control: no-store` sur toutes les réponses de `/api/v1`.

## Journaux

- Ni jeton, ni en-tête `Authorization` (pino les masque, et Fastify ne journalise pas les en-têtes) : testé (`never logs the token`). Le ticket d'aperçu passe par cet en-tête : même garantie, testée sur `GET /d` au niveau `trace`.
- Le journal des requêtes est écrit par `core` lui-même, l'URL passée par `redactDownloadTicket` : le ticket d'un téléchargement n'apparaît jamais, même en 404 ou 416 (testé dans `apps/core/test/drive.int.test.ts`). Caddy n'a pas de journal d'accès.
- Toute ligne de journal passe par `scrubSecrets` (`@newgate/platform`) : un secret de mot de passe d'application (`app_…`) ou un JWT y est masqué, quel que soit le champ (testé dans `logger.test.ts` et `apps/core/test/app-passwords.int.test.ts`).
- Une erreur de configuration liste les variables en cause, jamais leur valeur.
- Le worker ne journalise ni payload d'événement ni message d'erreur d'un gestionnaire : seulement le module, l'identifiant et le type de l'événement, le nombre de tentatives et le nom de l'erreur.

## Worker

- Connexion par module avec le rôle relais `ngr_<module>`, limité à la table `outbox` (D-31). Prévu en 1.3 (D-91) : le relais modifie aussi `available_at`, `failed_at` et `last_error` (reprise espacée, file des échecs), rien d'autre.
- Prévu en 1.3 (D-89) : pour l'analyse antivirus, le worker se connecte aussi au schéma `drive` avec le rôle `ngw_drive`, limité par colonnes à `drive.blobs` (lecture des colonnes d'analyse, écriture du verdict), sous RLS forcée, dans le tenant de l'événement ; jamais `ng_drive`.
- Un gestionnaire en échec laisse l'événement, qui revient après le bail ; les autres événements du lot sont acquittés. Une base de module inaccessible n'arrête pas les autres : délai de connexion de 5 s et délai de requête de 30 s sur chaque relais, testés avec un serveur qui accepte la connexion sans jamais répondre. Les pools des modules dans `core` ont le même délai de connexion (`/health/ready` répond 503 au lieu de rester bloqué).
- Livraison au moins une fois : un gestionnaire doit être idempotent.

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| A1 | ~~Pas de limitation de débit sur l'API (ni par IP ni par compte).~~ | Moyen | **Traité (phase 1.2, D-51)** : limite par IP dans `core`, limites par utilisateur sur le drive (voir « Routes »). Compteurs en mémoire : à partager (Valkey) le jour où `core` aura plusieurs instances. |
| A2 | Un gestionnaire en échec permanent est retenté sans fin (journal `error` après 10 tentatives) ; pas de file des événements en échec. | Faible | 1.3 (D-91) : reprise espacée de 1 à 60 min, file des échecs à la 10e tentative, `core admin events failed`, alerte par `admin health` et sonde « push ». |
| A3 | Un changement d'e-mail ou de nom dans Keycloak n'est pas répercuté dans `identity`. | Faible | Synchronisation (SCIM ou à la connexion) en phase 1. |
| A4 | Une panne de Keycloak (JWKS inaccessible) donne des 401 plutôt qu'un 503. | Faible | À distinguer quand l'observabilité arrive (après la phase 0). |
| A6 | Corps JSON envoyés très lentement : `requestTimeout` est désactivé pour les téléversements, un corps de 1 Mio peut tenir une connexion jusqu'au délai de Traefik. Pas de journal des refus 429 et 503. `NEWGATE_TRUSTED_PROXIES` vide derrière un proxy : tous les clients partagent la même IP. | Moyen | Avant l'ouverture publique : délai court sur les corps hors route de contenu, journal des refus (sans IP en clair), avertissement au démarrage. |
| A5 | `core` en dev écoute en HTTP sur `127.0.0.1:3000`, sans Caddy. | Faible (dev) | Routage `https://newgate.localhost/api/*` en 0.5. |
