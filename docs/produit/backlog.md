# Backlog

Idées hors de la phase en cours. On ne les traite pas tant que la phase en cours n'est pas terminée (voir l'agent `produit`).

| Idée | Phase visée | Notes |
|---|---|---|
| Serveur MCP NewGate (assistants externes agissant sur mail, agenda, docs) | 4 | |
| Tableur natif (Univer ou IronCalc) | 5 | En attendant : Collabora via WOPI |
| Présentations natives | 5 | En attendant : Collabora via WOPI |
| Client de synchronisation de fichiers pour ordinateur | 4+ | WebDAV d'abord |
| Export `.ics` et `.vcf` (réversibilité de l'agenda et des contacts) | retour de la tournée, prioritaire | Hors périmètre de la 2.1 |
| Invitations iTIP/iMIP, partage d'agendas, création de récurrences et gestion des agendas dans le web | retour de la tournée | Planification CalDAV coupée en 2.1 |
| Outlook (EWS, ActiveSync, MAPI, désormais dans Stalwart communautaire) | retour de la tournée | À instruire avec l'agent `protocoles` |
| Profil iOS `.mobileconfig`, abonnement `webcal`, import CSV, glisser-déposer, tâches (VTODO), rafraîchissement par JMAP push | après la tournée | |
| Corbeille d'agenda et de contacts | à cadrer | La restauration de Stalwart est Enterprise |
| Suspension du compte Stalwart quand l'utilisateur est désactivé dans Keycloak | avant tout utilisateur tiers | Modèle de menace de l'agenda et des contacts |
| Mineurs de la revue finale de la 2.1 : 409 `app-password-limit` à traduire ; `mailto:` encodés (T20) ; refus de validation JMAP en 422 plutôt qu'en 503 ; contacts au-delà de 5 000 signalés ; `davProbes` rejouées contre le Traefik de la répétition (T8) ; mot de passe d'administration du plan hors de `ps` ; empreinte Stalwart comparée à `STALWART_PIN.digest` ; quota de 1 Gio retiré du texte de D-66 | 2.1, avant la mise en service si possible | Registre de la branche |
| Sorties Internet des services exposés (D-71 les coupe toutes) : relais ou réseau de sortie dédié pour le mail de Stalwart (SMTP, DNS, MTA-STS, listes noires), courriels de Keycloak, export OpenTelemetry par un réseau interne vers le collecteur | 2.2 (mail), à décider | Revue devops de D-71 |
| Réseau réservé à Traefik et Stalwart, pour que `web`, `core` et Keycloak ne joignent plus toute la surface de Stalwart depuis `newgate-proxy` | si un conteneur de NewGate devient moins sûr | Revue sécurité de D-71 (risque accepté) |
| Mail, au-delà de la base (2.2) : éditeur riche et pages HTML, signatures, Sieve et règles, répondeur, recherche avancée, conversations groupées, libellés, proxy d'images, import IMAP intégré, PST et mbox, `.mobileconfig`, autodiscover Outlook, EWS et ActiveSync, push, BIMI, ARC, ClamAV, analyse des rapports DMARC | retour de la tournée | Plan de la 2.2, hors périmètre ; éditeur riche demandé par Francis |
| Domaines par tenant vérifiés et approvisionnement privilégié des alias (SaaS) | avant l'ouverture du SaaS | D-74 |
| Visionneuse dans « Fichiers » : images et PDF ouverts sans téléchargement (PDF par Collabora en lecture, ou visionneuse du navigateur sur l'origine de contenu isolée) | retour de la tournée | Demandé par Francis à la recette de la 2.3 ; choix à faire avec `architecte` et `securite` |
| Visionneuse : après « Réessayer » (coupure, ticket expiré), revenir à la page courante au lieu de la page 1 | relecture finale de la visionneuse | La page devrait annoncer sa position à l'appli (message nouveau, D-94) |
| Mineurs de la 2.3, appli : bandeau du verrou serré à 320 px ; `lockedUntil` mal formé ignoré sans le signaler ; phrase masquée après « Réessayer » ; « Versions » grisé sans explication ; titre sur deux lignes ; un seul menu « Nouveau » avec « Dossier » ; message de Collabora figé dans la langue d'ouverture ; noms des dispositions PPTX en français pour tous ; boîte « Partir ? » pas toujours rafraîchie (délai d'1 s de `watch()`) ; fausse question 1 à 1,25 s après une action sur une très grande sélection de tableur ; touches mal placées dans Firefox au retour du réseau (écrit dans `docs/compat/office.md`) | retour de la tournée | Registre de la 2.3, revues finales |
| Mineurs de la 2.3, serveur : découverte de Collabora en échec → ouverture en 500 pendant 60 s ; places de transfert partagées entre l'API et `PutFile` (429 au-delà de 8 envois) ; liste des formats et `MAX_EDITABLE_BYTES` dupliqués entre `web` et `drive` ; `freeSession` crée un jeton par essai ; contrôle des droits restaurés sans l'exception `newgate-mail-relay` (2000:2000) | retour de la tournée | Registre de la 2.3, revues finales |
| Mineurs de la 2.3, tests et documentation : test « rendu inchangé » qui compare des mots ; `verify-storage` avec un bucket absent ; E2E « cellule ouverte, coupure, retour du réseau, fermeture » ; tests de `drive` (fichier d'avant la migration, vidage après restauration, concurrence) ; phrase de `docs/securite` sur la validité des tickets ; `Notice` à déplacer dans `@newgate/ui` ; commentaires périmés (`onBeforeUnload`, ligne `expectStored` morte dans `saveNow`) | retour de la tournée | Registre de la 2.3, revues finales |
