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
