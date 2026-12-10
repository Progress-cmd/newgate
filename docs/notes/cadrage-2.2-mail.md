# Cadrage de la 2.2 : mail de base

> 2026-12-10. Synthèse des rapports des agents `produit`, `protocoles`, `devops` et `securite`, avant les décisions et le plan. Faits de Stalwart vérifiés par `protocoles` dans les sources de `v1.2.4` (`efe45e2`) ; à figer par des tests de contrat comme les faits de `docs/notes/stalwart-1.2.md`. Rien ici n'est décidé : les décisions proposées attendent Francis.

## Contexte

- Pas encore de serveur. Cible probable : un VPS (IP publique, port 25), pris après avoir tout testé (Francis, 2026-12-10). En attendant, la 2.2 se construit et se prouve en dev et en CI, sans Internet.
- La 2.1 n'est pas close au sens de D-56 (pas d'instance, indicateur non mesuré). Écart accepté par Francis.
- Stalwart 1.2.4 couvre la base : JMAP Mail complet, IMAP, SMTP, DKIM, enregistrements DNS, autoconfig et autodiscover.

## User stories (agent `produit`)

| US | Contenu | Coupable si ça déborde |
|---|---|---|
| 2.2.1 | Adresse et domaine dans `instance.yaml` ; `core admin mail-dns` affiche MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT, PTR attendu | non |
| 2.2.2 | Six dossiers standards (SPECIAL-USE), liste paginée, non-lus, lu/non lu | réduite à la Réception |
| 2.2.3 | Lecture sans danger : HTML assaini et isolé, images distantes bloquées (affichage par message) | non |
| 2.2.4 | Rédiger en texte brut, brouillon, copie dans Envoyés ; `From` imposé au compte | non |
| 2.2.5 | Répondre, répondre à tous, transférer ; `In-Reply-To` et `References` | « répondre » seul |
| 2.2.6 | Pièces jointes : même SHA-256, taille plafonnée par droit d'usage, téléchargement sûr | non |
| 2.2.7 | Déplacer, supprimer, corbeille, indésirable | oui |
| 2.2.8 | Thunderbird et téléphone : mots de passe d'application « mail », IMAP 993, soumission 465, autoconfig | jamais |
| 2.2.9 | Échanger avec l'extérieur : MX, relais sortant optionnel, DKIM/SPF/DMARC, pas de relais ouvert, plafonds, antispam | jamais |
| 2.2.10 | Sauvegarde et restauration : messages, dossiers, drapeaux, clé DKIM | jamais |
| 2.2.11 | Migration : procédure Thunderbird, bascule du MX | non |

Hors périmètre (backlog) : Sieve et règles, répondeur, éditeur riche, signatures, alias multiples, domaines par tenant, recherche avancée, proxy d'images, import intégré, `.mobileconfig`, EWS/ActiveSync, invitations iTIP, push, BIMI/ARC.

Indicateur proposé : jours par semaine avec au moins un message envoyé depuis l'adresse NewGate (cible 5 sur 7 pendant 4 semaines), 100 % de l'entrant par le MX de NewGate après la bascule.

## Points structurants

### Exposition et sorties (amende D-49 et D-71)
- Entrée : Traefik en TCP vers des écoutes dédiées de Stalwart, avec PROXY v2 (IP réelle), confiance limitée par écoute à l'adresse /32 de Traefik (`overrideProxyTrustedNetworks`, jamais la liste globale qui exempte des bannissements). 465 et 993 en `passthrough` TLS ; 25 et 587 en clair, STARTTLS par Stalwart. Aucun port publié par NewGate : D-71 et le contrôle de `deploy.sh` tiennent.
- Certificat de Stalwart : ACME HTTP-01 par un routeur Traefik, ou certificat monté (export du générique) rechargé par minuterie ; sonde d'expiration sur 465 et 993.
- Sortie : réseau `mail-out` réservé à Stalwart et à un Unbound récursif (listes noires, DNSSEC), filtré sur l'hôte (25, 53 vers Unbound, 443 pour MTA-STS et ACME). Relais (smarthost) optionnel dans `instance.yaml`. Keycloak envoie par la soumission interne de Stalwart.
- Garder `profile: traefik` et ajouter une section `mail`. Question ouverte : sur le VPS, web, auth et dav restent-ils derrière Netbird ?

### Adresses
- Le compte reste `<uuid>@<domaine technique>` (le `sub`, chemins DAV). L'adresse lisible est un **alias**, déclaré dans `instance.yaml` et appliqué par le plan (administrateur éphémère) : créer domaines et alias demande des permissions de superutilisateur, interdites à `core` (D-61). Le domaine technique reçoit un MX nul (RFC 7505) et n'envoie pas.
- Connexion IMAP/SMTP avec l'adresse lisible : possible (résolution par alias).
- `Identity/get` crée une identité pour l'adresse technique : à masquer ou supprimer.
- SaaS (domaine vérifié par tenant) : décision à part, plus tard.

### Mots de passe d'application (amende D-62 et D-68)
- Profils séparés « DAV » et « Mail (IMAP et SMTP) » ; les mots de passe DAV existants ne gagnent rien. Ni JMAP, ni POP3, ni Sieve (une règle de redirection survivrait à la prise du compte), ni ACL IMAP.
- Jeton de création à quatre portées (`security`, `calendars`, `contacts`, `mail`).
- Rôle `user` : ajouter `emailReceive` (sans lui, aucune livraison) et les permissions IMAP utiles, sans `imapAcl*`.
- À établir : la révocation ferme les sessions IMAP ouvertes (`IDLE`) ; date de dernière utilisation (prévue par D-62, absente du code).

### Webmail
- Façade REST dans `core`, pas de passe-plat JMAP. `core` construit le `From` depuis l'identité (Stalwart ne contrôle que l'enveloppe et `Identity/set`). Garde `calls.ts` : liste fermée de méthodes, refus des références `#accountId`, `#fromAccountId`, `#toAccountId`, blobs du seul compte.
- Envoi : `Email/set` puis `EmailSubmission/set` avec `onSuccessUpdateEmail`. Un `Email` est immuable : modifier un brouillon = créer puis détruire.
- Pièces jointes : `/jmap/upload` et `/jmap/download` relayés en flux (nouveau chemin du client JMAP, qui ne parse que du JSON).

### Rendu HTML (sécurité, bloquant)
- Une iframe `srcdoc` hérite de la CSP de l'appli (`style-src 'self'` casse les mails, l'affaiblir exposerait l'appli). Proposition : **origine de contenu dédiée** (`mailcontent.<domaine>`, domaine enregistrable distinct en SaaS), servie par `core` avec un ticket court lié au message et à l'utilisateur (modèle de D-46), CSP `sandbox` stricte, `style-src 'unsafe-inline'`, `img-src data:`.
- Assainissement côté serveur : DOMPurify sur jsdom, dans un `worker_thread` borné ; liste d'interdits (svg, math, form, iframe, `on*`, `srcset`, `ping`…) ; CSS analysé par un vrai parseur ; `cid:` réécrit vers une partie du même message ; repli en texte au-delà de 2 Mio.
- Iframe `sandbox="allow-popups allow-popups-to-escape-sandbox"`, sans scripts ni `allow-same-origin`, hauteur fixe.
- Images distantes bloquées ; opt-in par message, chargées directement par le navigateur (proxy d'images reporté : il donnerait une sortie réseau à `core`).
- Pièces jointes servies par l'origine de contenu, en `attachment`, `nosniff`, `CSP: sandbox` ; images raster seules en ligne.
- Tous les dossiers sont non fiables (un `APPEND` IMAP dépose n'importe quoi dans Brouillons).

### Anti-abus et entrant
- Pas de relais ouvert ; usurpation refusée en JMAP et en SMTP (`must-match-sender` à établir comme fait) ; SSRF par MX (adresses privées et réservées refusées).
- Plafonds d'envoi (D-22) dans Stalwart, seul point commun à SMTP et JMAP, en **destinataires** ; plafond de destinataires par message ; interrupteur « suspendre l'envoi ». Mécanisme hors Enterprise à établir.
- Entrant : SPF, DKIM, DMARC avec rejet pendant la session (pas de backscatter) ; antispam communautaire avec règles épinglées dans l'image ; ClamAV (~1,2 Gio) écarté au profit du refus des extensions dangereuses ; tailles et profondeur MIME plafonnées.
- Critère D-27 « aucune transmission sans TLS » à reformuler : TLS imposé aux clients (465, 587, 993) ; entre serveurs, opportuniste en entrée, MTA-STS et DANE en sortie quand le destinataire les publie.

### Tests sans Internet
- `startMailWorld()` dans `@newgate/testing` : réseau bridge à adresses fixes, CoreDNS (zones `.test` générées depuis `dnsZoneFile`), le Stalwart de NewGate, un second Stalwart « externe », Mailpit (puits). Stalwart refuse un MX en boucle locale : d'où le réseau bridge.
- Second vérificateur DKIM/SPF/DMARC indépendant (`mailauth` en Node, licence à faire valider par `juridique`).
- IMAP scripté (`imapflow`), comme `tsdav` pour le DAV.
- Tâche CI `mail` séparée : `check` est déjà saturé.
- Pile de dev : relais explicite vers Mailpit.

### Sauvegarde
- Messages dans la base `stalwart` de Postgres (`BlobStore` par défaut) : un seul vidage reste cohérent. Seuil à mesurer (export de la boîte actuelle) avant de passer à S3 ou au système de fichiers, à décider avant le premier import réel.
- Vidage non compressé vers `restic --stdin` (déduplication). RPO de 24 h trop long pour un MX : archivage des WAL hors site (au plus 15 min) sur le VPS.
- Répétition : SHA-256 des pièces jointes en IMAP, clé DKIM identique, file d'attente documentée.

### Délivrabilité (au moment du VPS)
- Port 25 sortant et PTR chez l'hébergeur, listes noires, SNDS, Postmaster Tools ; SPF `-all`, DKIM RSA-2048 + Ed25519, DMARC `p=none` puis `quarantine`, MTA-STS `testing` puis `enforce` ; montée en charge progressive ; TTL du MX à 300 s avant bascule, ancien fournisseur en relève.

## Découpage proposé

- **PR A, « le courrier circule en dev »** : décisions, modèle STRIDE `docs/securite/mail.md`, faits de Stalwart, monde de test, adresses, mots de passe « mail », IMAP/SMTP, échanges avec l'extérieur simulé (US 2.2.1, 2.2.8, 2.2.9). Thunderbird utilisable en dev à la fin.
- **PR B, webmail** : façade, origine de contenu, assainissement, applis (US 2.2.2 à 2.2.7).
- **PR C, prêt pour le VPS** : stack (entrées TCP, `mail-out`, Unbound, certificats), sauvegarde, migration (US 2.2.10 et 2.2.11). Peut attendre le choix du VPS.

Recommandation `produit` : ne pas lancer la 2.3 avant que 2.1 et 2.2 tournent sur le VPS.
