# Sécurité de l'interface web

> Phases 0.5 (`apps/web`, `packages/ui`, Caddy de dev) et 0.6 (image de production). Décisions D-37 à D-39, D-41. Mise à jour : 2026-12-07.

## Ce qu'on protège

- **Les jetons** : le jeton d'accès donne accès à l'API au nom de l'utilisateur, et le jeton de rafraîchissement permet d'en obtenir de nouveaux.
- **La session Keycloak** : un attaquant ne doit pas pouvoir connecter la victime à son propre compte, ni terminer la connexion à sa place.
- **L'intégrité de la page** : aucun script ni style autre que ceux de la version construite.

## Jetons et XSS

| Mesure | Contre quoi | Vérifié par |
|---|---|---|
| Jetons en mémoire (`InMemoryWebStorage`), jamais dans `localStorage`, `sessionStorage`, un cookie de l'interface ni l'URL | Vol de jeton par un script, persistance après fermeture, fuite par l'historique ou le `Referer` | `auth.test.ts` (`tokens are never written…`), E2E `tokens stay out of storage and URL` |
| `code` et `state` retirés de l'URL au retour, réussite ou échec | Code d'autorisation dans l'historique | `auth.test.ts`, E2E |
| PKCE `S256` exigé par Keycloak pour `newgate-web` | Interception du code d'autorisation | Realm (`pkce.code.challenge.method`) |
| Rotation des jetons de rafraîchissement (`revokeRefreshToken`, réutilisation 0) | Rejeu d'un jeton de rafraîchissement volé | Realm |
| Session longue seulement si la personne coche « Se souvenir de moi » : 14 jours sans activité, 30 jours au plus ; sinon 30 minutes et 10 heures (D-98) | Session laissée ouverte sur un appareil prêté | `realm.test.ts` ; essai sur un vrai Keycloak (cookie, jetons, `max_age=0`) |
| Pas de `dangerouslySetInnerHTML` ; React échappe tout texte ; i18next sans échappement propre (`escapeValue: false`) mais rendu par React | Injection HTML | Revue ; lint |
| Erreurs de l'API réduites au statut et au `type` (`/problems/<slug>` validé) ; message traduit, jamais le `detail` | Contenu contrôlé par le serveur affiché tel quel | `api.test.ts`, `shell.test.tsx` |

Limite assumée (D-38) : un script injecté pourrait toujours appeler l'API pendant que la page est ouverte, avec le jeton en mémoire. La CSP stricte est la première défense ; un BFF (cookie `HttpOnly`) est à réexaminer avant l'ouverture publique.

## CSP

Définie une seule fois dans `apps/web/csp.ts` :

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self';
connect-src 'self' <émetteur>; frame-src 'self' <émetteur>; frame-ancestors 'self';
base-uri 'none'; form-action 'self' <émetteur>; object-src 'none'
```

- Servie par `vite preview` (testé : `build.test.ts`) et par l'image `web` en production : `apps/web/emit-csp.ts` l'écrit à la construction dans le fichier d'environnement que lit Caddy (`pnpm images:check` compare l'en-tête servi à la politique de `csp.ts`, au caractère près).
- La version construite n'a ni script ni style en ligne, ni attribut `on…` (testé sur `index.html` et `silent-renew.html`).
- Chaque test E2E échoue sur une violation de CSP (console et événement `securitypolicyviolation`) ou une erreur JavaScript. Les mutations le confirment : un script en ligne ajouté à `index.html` fait échouer le parcours.
- Deux bibliothèques ont dû être adaptées : Zod tourne en mode `jitless` (sa sonde `new Function` déclenchait `script-src`), et le menu Radix est non modal (le mode modal injecte une balise `<style>`).
- Le serveur de dev (`pnpm dev:web`) ajoute `'unsafe-inline'` aux scripts et aux styles et `wss://newgate.localhost` à `connect-src`, pour le rechargement à chaud. Ce mode n'est jamais servi hors du poste de développement.
- `frame-ancestors 'self'` : l'interface ne peut être encadrée que par elle-même (iframe de restauration).

CodeMirror (éditeur de texte, D-129) écrit ses styles dans une feuille que la CSP refuse dans la page. Il vit dans un « shadow root », où il passe par `adoptedStyleSheets` : aucune exception. Tout parcours de `text.e2e.ts` échoue à la moindre violation. Le texte y est posé comme du texte, jamais comme du HTML, et les caractères invisibles ou qui changent le sens d'écriture sont montrés.

## Retour de connexion

- `/auth/callback` est traité une seule fois au démarrage (`session.start`), jamais par un effet React rejouable.
- Un retour avec `error=…`, un `state` inconnu ou rejoué, ou une erreur réseau : message traduit sur l'accueil, aucune nouvelle redirection (testé en unitaire et en E2E, `callback with error=access_denied shows an alert without loop`).
- `oidc-client-ts` vérifie `state`, `nonce` et le vérificateur PKCE, conservés dans `sessionStorage` sous le préfixe `newgate.oidc.` le temps de la redirection ; les états périmés sont purgés au démarrage (`clearStaleState`).

## Iframe de restauration et `postMessage`

- `/silent-renew.html` ne fait qu'appeler `signinSilentCallback()`, qui transmet l'URL de retour à la fenêtre parente **de même origine** ; `oidc-client-ts` vérifie l'origine du message reçu.
- Pas d'iframe `check_session` (`monitorSession: false`) : une seule iframe, celle de la restauration.
- Délai de 5 s : si Keycloak ne répond pas, l'accueil s'affiche.

## Session expirée ou refusée

- Un 401 de l'API déclenche **un** renouvellement et **une** nouvelle tentative. Si le jeton a déjà été renouvelé pendant la requête (autre appel, minuteur automatique), il est réessayé sans nouveau renouvellement.
- Le renouvellement est unique à un instant donné : les appels simultanés partagent le même (la rotation des jetons de rafraîchissement refuserait le second).
- Renouvellement impossible → « Votre session a expiré ». Jeton renouvelé mais encore refusé (par exemple un compte Keycloak sans tenant) → « Votre compte n'est pas autorisé… ».
- Dans les deux cas, état terminal : le cache des requêtes est vidé, les jetons et les minuteurs de renouvellement sont oubliés (`removeUser`), et un renouvellement tardif ne ramène pas le shell. Seule une nouvelle connexion le peut. Jamais de boucle de requêtes (testé : au plus deux requêtes, un renouvellement).
- Le stockage du navigateur bloqué (données de site refusées) ne bloque pas l'interface : repli en mémoire (`browserStorage`). La connexion échoue alors au retour (état perdu), avec un message, mais l'accueil et le lien « Code source » restent affichés.

## Image de production (D-41)

`infra/docker/web.Dockerfile`, `infra/docker/web-entrypoint.sh`, `infra/services/caddy/web.Caddyfile`. Caddy, utilisateur non-root, port 8080, derrière le proxy de bord qui porte le TLS (Traefik pour l'instance personnelle). Contrôlé par `pnpm images:check web` :

- **origine de contenu, messages et aperçus (D-77, D-94)** : `NEWGATE_CONTENT_ORIGIN`, facultative, n'est ajoutée qu'à `frame-src` ; sans elle, le modèle de CSP perd son jeton et aucune origine de contenu n'est admise ;
- **éditeur Office (D-85)** : `NEWGATE_OFFICE_ORIGIN`, `NEWGATE_OFFICE_UPSTREAM`, `NEWGATE_OFFICE_RELAY_UPSTREAM` (core, qui relaie la connexion de l'éditeur, D-128) et `NEWGATE_APP_ORIGIN`, les quatre ou aucune. Avec elles, un second site écoute sur le port 8081 et n'ouvre que la liste blanche de l'éditeur (`docs/securite/office.md`) ; sans elles, rien n'y écoute ;
- **configuration lue au démarrage (D-50)** : `NEWGATE_OIDC_ISSUER`, `NEWGATE_OIDC_ORIGIN`, `NEWGATE_OIDC_CLIENT_ID` (défaut `newgate-web`) et `NEWGATE_SOURCE_URL`. Le script de démarrage les valide par des motifs stricts (origine `https://hôte[:port]` égale à celle de l'émetteur ; ni `;`, ni `*`, ni espace, ni guillemet), écrit `/config.json` dans `/tmp/newgate` et complète le modèle de CSP. Une valeur absente ou invalide arrête le conteneur avant Caddy, avec un message qui nomme la variable. L'image ne contient aucune URL propre à une instance ; elle tourne en `--read-only` avec un `tmpfs` sur `/tmp` ;
- `/config.json` en `application/json` et `no-store` ; l'interface le lit avant tout rendu, et affiche un écran d'erreur traduit s'il manque ;

- en-têtes sur toutes les réponses : CSP stricte, `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (caméra, micro, géolocalisation, paiement, USB refusés), `Cross-Origin-Opener-Policy: same-origin`, sans en-tête `Server` ;
- `/assets/*` immuables (noms par empreinte) s'ils existent ; une ressource absente reste une 404, jamais `index.html` à la place d'un script ;
- réponses d'erreur (404, 405…) : mêmes en-têtes de sécurité, `Cache-Control: no-store`, pas d'en-tête `Server` (une 404 mise en cache un an bloquerait l'appli après un déploiement) ;
- les autres chemins renvoient `index.html` en `no-cache` (routes de la SPA) ;
- l'image ne contient que `dist/` : ni sources, ni `.env`, ni fichier de test.

## Pile de dev (D-39)

- Caddy en réseau hôte n'écoute que sur `127.0.0.1` (ports 443 et 2019 pour l'administration), sans port 80.
- Keycloak, Mailpit et SeaweedFS sont aussi joignables en HTTP sur `127.0.0.1:18080`, `:18025`, `:18333` : accessibles aux seuls programmes du poste.
- Vite n'accepte que l'hôte `newgate.localhost` (et les adresses locales) : refus d'un `Host` inconnu testé, contre le rebinding DNS.

## Points ouverts

| # | Point | Quand |
|---|---|---|
| W1 | BFF (session serveur, cookie `HttpOnly`, protection CSRF) à la place des jetons dans la page | Avant l'ouverture publique |
| W2 | ~~En-têtes de production posés par Caddy~~ : fait en phase 0.6 (image `web`). Derrière Traefik (1.2), le routeur `newgate-web` ne touche qu'à HSTS (middleware `newgate-web-hsts`, qui remplace la valeur de l'image par celle de `instance.yaml`) et ne retire aucun autre en-tête ; contrôle `curl -I` à la mise en service (tâche 9). | Déploiement |
| W3 | Rapports de violation CSP (`report-to`) collectés côté serveur | Avec l'observabilité |
| W4 | Plusieurs onglets : chacun a ses jetons ; une déconnexion ou une révocation n'est vue par un autre onglet qu'à sa prochaine requête refusée par l'API (aucun écouteur `accessTokenExpired` pour l'instant) | À traiter avec les notifications temps réel |
