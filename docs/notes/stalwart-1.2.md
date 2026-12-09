# Stalwart 1.2.4 : faits établis (tâche 3 du plan 2.1)

Version épinglée : Stalwart `v1.2.4` (`efe45e2`), CLI `v2.0.1` (`d499065`), image `newgate-stalwart` compilée sans `enterprise` (D-59). Établis le 2026-12-08 contre l'image locale.

Ces faits sont des **tests de contrat** : `packages/testing/src/stalwart.int.test.ts` (faits 1 à 8) et `stalwart-keys.int.test.ts` (faits 9 à 11, ajoutés en tâche 4), lancés par `pnpm test:stalwart` et par le workflow `stalwart.yml` après chaque construction de l'image. À une montée de version, un test qui casse rouvre la décision liée.

Le serveur de test (`startStalwartTestServer`) reproduit la production :
- base `stalwart` sur Postgres, avec un rôle `stalwart` ;
- plan `infra/stalwart/plan.ndjson.tmpl` appliqué par `stalwart-cli apply` en mode récupération ;
- redémarrage en mode normal.

Les conteneurs partagent le réseau de l'hôte, pour joindre l'émetteur de test sur `127.0.0.1`.

## Faits

| # | Hypothèse du plan | Observé | Conséquence |
|---|---|---|---|
| 1 | Un jeton ES256 d'un émetteur en `http://` est accepté, et le compte est créé au premier appel | Vrai, aussi pour un émetteur sur `127.0.0.1` (annuaire possédé par le serveur). Les cas suivants sont refusés (401) : jeton sans portée, autre audience, jeton expiré. Un jeton `calendars` ne voit pas le compte `contacts` | D-61 tient, sans repli |
| 2 | Agenda et carnet par défaut | Créés au premier accès : `Agenda` et `Contacts` (noms fixés par le plan), `isDefault: true` | `ensureAccount` n'a rien à créer |
| 3 | `Principal/query` refusé ; rien de Bob pour Alice | `Principal/query` refusé. `PROPFIND` d'Alice sur `/dav/cal/` et `/dav/card/` de Bob : 403 ou 404. Les racines DAV ne listent pas Bob. `Principal/getAvailability` ne renvoie aucune période. **Écart** : `PROPFIND` sur `/dav/pal/<Bob>/` répond 207 avec un statut 403 et aucune propriété si le compte existe, 404 sinon | Oracle d'existence accepté (D-68) : le nom de compte contient un UUID qu'on ne peut pas deviner |
| 4 | Mot de passe d'application `Replace` limité au DAV | Vrai : le DAV de son compte accepte le secret ; JMAP et `/dav/file/` le refusent ; 401 dès la révocation ; les collections de Bob sont refusées. **Écart** : un jeton de portée `security` seule ne peut pas accorder de permission DAV (« not authorized to grant permissions »). Il faut les portées `security`, `calendars` et `contacts` ensemble | D-68 : jeton à trois portées pour cette seule opération |
| 5 | `CalendarEvent/parse` puis `/set` sont fidèles | Vrai sur le corpus `tools/compat/calendar/` (Google, Outlook, Thunderbird) : `RRULE`, `EXDATE`, `RECURRENCE-ID`, `VALARM`, `ATTENDEE`, `ORGANIZER` et les `X-*` des événements reviennent par CalDAV. Les exceptions deviennent des `recurrenceOverrides`, et les propriétés inconnues sont gardées dans `iCalendar.properties`. **Écarts** : `parse` renvoie `method` (de `METHOD:PUBLISH`), que `/set` refuse comme immuable ; les `VTIMEZONE` sont régénérés (`X-LIC-LOCATION` perdu) ; une `EXDATE` en UTC est réécrite à l'heure locale équivalente ; les `X-WR-*` du calendrier ne sont pas importés | D-64 tient, sans repli. L'import retire `method` |
| 6 | UID déjà présent | `CalendarEvent/set` refuse la création (`notCreated`) | L'import compte l'événement comme `skipped`, sans écraser l'existant |
| 7 | Le jeton Keycloak porte `auth_time` | Vrai pour le jeton d'accès et l'ID token obtenus par le flux code + PKCE du realm de dev (connexion en deux étapes à cause des organisations). Absent en « password grant » (client `newgate-devtools`), qui ne sert qu'aux outils | L'authentification récente de D-62 s'appuie sur `auth_time` ; les tests de la tâche 6 le vérifient côté `core` |
| 8 | Mémoire au repos | 43 Mio au démarrage, 74 Mio avec 20 comptes après 20 s de repos (`docker stats`) | La limite de 384 Mio de D-66 laisse une large marge ; la répétition (tâche 13) la mesure à nouveau |
| 9 | L'émetteur peut changer de clé à chaud | **Faux** : un jeton signé par une nouvelle clé (nouveau `kid`, même URL) est refusé (401), encore 2 minutes après. Stalwart garde le JWKS lu au démarrage et ne le relit pas pour un `kid` inconnu. Il l'accepte après un redémarrage | D-69 : clé persistante à `kid` stable ; la rotation est une procédure (nouveau fichier, puis redémarrage de Stalwart) |
| 10 | Stalwart tolère un émetteur absent à son démarrage | **Faux** : démarré alors que l'émetteur ne répond pas, l'annuaire reste cassé (session JMAP en 500) même quand l'émetteur revient (vu à +10, +30 et +60 s). Un redémarrage répare | D-69 : découverte et JWKS sont des fichiers statiques servis par un composant sans dépendance, jamais par `core` ; une sonde vérifie qu'un jeton dérivé est accepté |
| 11 | L'IP cliente vient de `X-Forwarded-For` | Vrai avec `clientIpSource: xForwardedFor` et `forwardedHops: 1` : la dernière adresse de l'en-tête est retenue ; sans en-tête, c'est l'adresse du pair (`core` en direct reste en `127.0.0.1`, jamais banni). **Écart** : une adresse de boucle locale venue de l'en-tête est refusée (400) | En dev, Caddy pose `X-Forwarded-For: 192.0.2.10` (RFC 5737) pour les clients DAV, tous en `127.0.0.1` |
| 12 | Les premières requêtes d'un compte neuf peuvent arriver ensemble | **Faux** : cinq sessions JMAP simultanées d'un compte jamais vu donnent des 500 pour une partie d'entre elles (création du compte en concurrence) ; les requêtes suivantes réussissent. Constaté en tâche 5, sans test de contrat (comportement de course, non déterministe) | `mail` approvisionne un compte une seule fois à la fois par processus, avec trois essais (`createPerAccount`, testé par `mail.int.test.ts`) |

## Autres constats

- **Téléchargement depuis GitHub** : au premier démarrage, Stalwart télécharge son interface web (`webui.zip`). Il le fait même en mode récupération, avant que le plan s'applique. Deux parades :
  - le plan désactive l'application `Stalwart Web Interface` ;
  - en production, le conteneur n'a pas de sortie vers Internet (réseaux internes, tâche 13).
- **Données ASN et géolocalisation** (constat de la tâche 4) : après le démarrage, Stalwart télécharge aussi des fichiers CSV depuis GitHub (`sapics/ip-location-db`). Le plan coupe ce téléchargement (`Asn` de type `Disabled`), mais le **premier** démarrage normal d'une base neuve télécharge quand même une fois : la tâche est programmée à l'initialisation de la base, en mode récupération, avant que le plan s'applique. Les démarrages suivants ne téléchargent plus rien. En production, ce premier téléchargement échoue faute de sortie vers Internet (G1).
- **Journaux** : en mode normal, Stalwart n'écrit rien sans traceur. Le plan déclare un traceur `Stdout` non bufferisé, niveau `info`, qui n'émet ni contenu d'agenda ni contenu de contact. Les journaux portent toutefois les noms de compte et les IP.
- **Quotas** : il n'y a pas de quota disque par défaut hors tenants, une fonction Enterprise. Le plan fixe des quotas d'objets : 50 agendas, 100 000 événements, 20 carnets, 50 000 contacts, 20 mots de passe d'application (voir D-68).
- **Session JMAP anonyme** : `/jmap/session` sans authentification répond 200, avec les capacités seulement et aucun compte.
- **Limites JMAP** : `maxObjectsInSet = 500` (taille des lots de l'import), `maxSizeRequest = 10 Mo`, `maxSizeUpload = 50 Mo`, `maxCallsInRequest = 16`, `maxConcurrentRequests = 4` par compte (respectés par `mail`).
- **JSCalendar** (constat de la tâche 7) : Stalwart parle JSCalendar 2.0 (`recurrenceRule` au singulier, `recurrenceOverrides`, `locations`, `showWithoutTime`). `CalendarEvent/query` avec `expandRecurrences: true` rend des identifiants d'occurrence (`h17mhuaaaaae`), lisibles par `CalendarEvent/get`, avec `baseEventId` et `recurrenceId` ; `utcStart` et `utcEnd` sont calculés sur demande (une journée entière y est lue en UTC). Une heure locale inexistante (02:30 le 28 mars à Paris) est **acceptée** : c'est `core` qui la refuse (D-65). Le filtre `uid` de `CalendarEvent/query` fonctionne.
- **Correctif JMAP sur un événement écrit en CalDAV** (tâche 7) : après `CalendarEvent/set` (titre seul), le `GET` CalDAV rend les mêmes propriétés de VEVENT, `VALARM`, `CATEGORIES` et `X-*` compris. Différences : `VTIMEZONE` régénéré, `TRIGGER;VALUE=DURATION:` écrit `TRIGGER:` (même sens, RFC 5545), et une ligne `JSID:kN` ajoutée dans chaque `VALARM` (clé de l'alerte en JSCalendar).
- **Ressources CalDAV** : leurs noms n'ont pas d'extension `.ics`. L'agenda par défaut est à `/dav/cal/<compte>/default/`.
- **Format du secret** : `app_` suivi de 36 caractères alphanumériques, motif à masquer dans les journaux (D-62).
- **Portées OAuth** : leurs noms complets sont `urn:ietf:params:oauth:scope:calendars`, `urn:ietf:params:oauth:scope:contacts` et `urn:stalwart:oauth:scope:security`.
- **Mode récupération** : le message « open for troubleshooting » précède l'ouverture de l'écoute. Il faut attendre que `/healthz/live` réponde avant d'appliquer le plan.
- **Plan idempotent** : une seconde application met à jour les mêmes objets sans rien créer.
- **CLI** : `stalwart-cli` met en cache le schéma de l'API ; l'image fixe `XDG_CACHE_HOME=/tmp/stalwart-cli-cache`.
- **Tâches planifiées** : Stalwart programme d'office des tâches dont `backup` et `trainSpamClassifier`. À examiner en tâche 13 : la sauvegarde reste celle de `pg_dumpall` (D-52).
