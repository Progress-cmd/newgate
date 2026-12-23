# Phase 2 : tournée de bases (vue d'ensemble)

Décision D-56 (2026-12-08) : poser d'abord **la base de chaque appli**, puis revenir les améliorer. Les sous-phases 1.3 à 1.11 sont reportées à ce retour (`docs/plans/phase-1.md`).

**Objectif de sortie** : mes usages de base passent par NewGate au quotidien. Cela couvre :
- les fichiers ;
- l'agenda et les contacts sur mon téléphone ;
- le mail principal ;
- l'édition de mes documents Office.

**Règles de la tournée**
- Une sous-phase est close quand elle tourne sur l'instance personnelle (D-49) et que son indicateur d'usage est mesuré.
- Un indicateur au rouge pendant 2 semaines interrompt la tournée, le temps de corriger la base concernée.
- Tout ajout qui dépasse la base va au backlog (`docs/produit/backlog.md`). L'agenda en particulier est un puits sans fond : glisser-déposer, invitations, rappels…

**Écart assumé** : le critère de sortie de la phase 1 (« je co-édite », étude §9) n'est pas atteint avant de commencer la phase 2.

| # | Sous-plan | Livrable testable | Plan |
|---|---|---|---|
| 2.1 | **Agenda et contacts de base**. Stalwart compilé par NewGate (sans Enterprise) dans la pile de dev, la stack d'instance et la sauvegarde. Agenda et carnet par défaut. Appli « Agenda » : vues mois, semaine et jour ; événements simples ; fuseaux et heure d'été ; récurrences créées ailleurs, en lecture seule. Appli « Contacts » : liste, recherche, fiche, édition. Imports `.ics` et `.vcf`. Mots de passe d'application. Découverte `.well-known` pour DAVx⁵, iOS et Thunderbird | E2E Playwright (agenda, contacts, imports, mots de passe d'application ; Bob → 404). `pnpm dav:sync` : client DAV indépendant en CI. `ops:rehearse` restaure agendas et carnets à l'identique. Le téléphone de Francis synchronise | [2026-12-08-phase-2.1-agenda-contacts.md](2026-12-08-phase-2.1-agenda-contacts.md) |
| 2.2 | **Mail de base**. Boîtes et domaine personnel dans `mail` (SPF, DKIM, DMARC, MTA-STS). Webmail JMAP : lire, rédiger, répondre, transférer, pièces jointes, dossiers standards. IMAP et SMTP pour Thunderbird et le téléphone, avec les mots de passe d'application de la 2.1. Chemin entrant et relais sortant compatibles avec D-49 | E2E : Alice écrit à Bob (autre tenant) et à une boîte externe, Bob répond, la pièce jointe a le même SHA-256. Thunderbird voit les mêmes messages en IMAP. DKIM, SPF et DMARC sont valides à la réception | [2026-12-10-phase-2.2-mail.md](2026-12-10-phase-2.2-mail.md) |
| 2.3 | **Édition Office de base** (conception : [cadrage-2.3-office.md](../notes/cadrage-2.3-office.md)). Moteur par défaut de D-08 (Collabora, sans le banc 1.4). Hôte WOPI dans `drive` (`CheckFileInfo`, `GetFile`, `PutFile`, verrous, clés de preuve). Création d'un document vierge. Version précédente conservée à chaque enregistrement (noyau de la 1.5). Reprend la 1.6, sans co-édition | E2E : Alice crée un DOCX, le modifie, l'enregistre, le retélécharge et restaure la version précédente. Même parcours en XLSX et PPTX. Validateur WOPI officiel vert | [plan](2026-12-13-phase-2.3-office.md) |

## Critères de compatibilité et de sécurité (D-27)

| # | Compatibilité | Sécurité |
|---|---|---|
| 2.1 | DAVx⁵, iOS et Thunderbird découvrent et synchronisent sans saisir de chemin. Propriétés inconnues conservées après une modification dans le web. Fuseaux IANA et Windows, heure d'été et journées entières justes partout. Imports Google, Outlook, Apple et Thunderbird (`.ics`), Android, Google et iCloud (`.vcf` 2.1, 3.0 et 4.0) | Isolation : autre tenant et autre membre → 404 dans l'API, 403 ou 404 en DAV. Mots de passe d'application révocables immédiatement et limités au DAV. Administration de Stalwart non exposée. Aucun envoi iTIP. Contenus affichés comme du texte, aucune URL récupérée. Imports plafonnés. Aucune donnée personnelle dans les journaux |
| 2.2 | Gmail pour Android, Outlook mobile et Thunderbird en IMAP/SMTP (D-79 ; iOS Mail au retour). Messages lisibles par Outlook et Gmail, fils conservés. Pièces jointes intactes (même SHA-256) | SPF, DKIM, DMARC. HTML des messages assaini et isolé sur une origine dédiée (D-77), images distantes bloquées par défaut. Plafonds d'envoi par droit d'usage (D-22, D-78), y compris en SMTP. TLS imposé aux clients ; entre serveurs, opportuniste en entrée, MTA-STS et DANE en sortie quand le destinataire les publie (D-78) |
| 2.3 | Fichier enregistré dans son format d'origine (D-28) et rouvert sans perte dans Microsoft Office (vérification manuelle avant le banc 1.4). Validateur WOPI vert | Jeton WOPI court, lié au fichier, à l'utilisateur et au droit. Clés de preuve vérifiées. Le moteur n'accède ni à S3 ni à Postgres. CSP de l'iframe testée en E2E. Version précédente toujours restaurable |

## Risques de la tournée

- **2.2, exposition** : une boîte mail principale exige un SMTP entrant joignable depuis Internet (port 25), ce que D-49 excluait. Tranché par D-72 et D-73 (VPS public, sortie réservée à Stalwart) ; la 2.2 se construit en dev en attendant la PR D. D-82 remplace le VPS par l'instance à domicile, port 25 seul ouvert.
- **Bases** : la 2.1 et la réception du mail (2.2) tournent sur la première instance (D-81, D-82). L’envoi est en pause à la demande de Francis : la 2.3 est lancée sans l’attendre. Les indicateurs d’usage restent à mesurer.
- **2.2, invitations** : la planification CalDAV (RFC 6638) est coupée en 2.1. Elle ne sera rallumée qu'avec un cadrage iTIP, pour qu'aucune invitation ne parte par surprise.
- **2.3** : en service sur l'instance depuis le 2026-12-21, recette de Francis réussie (`docs/compat/office.md`) ; reste à mesurer l'indicateur d'usage. Sans le banc 1.4, D-08 est confirmée par un essai réduit (D-84), et la licence de Collabora CODE n'est pas instruite pour le SaaS (acceptable pour l'instance personnelle).
- **Netbird sur le téléphone** : la synchronisation ne marche que VPN actif. La batterie et la synchronisation en arrière-plan sont à observer dès la recette de la 2.1.

## User stories de la sous-phase 2.1

Arbitrages de Francis : E1 à E9 du plan. Recette sur Android (DAVx⁵, Netbird permanent) et Thunderbird ; agenda à importer depuis Google, contacts depuis le téléphone.

**Jalons**, du plus court chemin vers l'usage au plus complet :
- **A, « mon téléphone synchronise »** : US 1, 10, 11, 12, puis 6.
- **B, « l'agenda web »** : US 2 à 5.
- **C, « les contacts web »** : US 7 à 9.

Si la sous-phase déborde, on coupe d'abord C, puisque le téléphone gère déjà les contacts. On ne coupe jamais US 10 à 12.

**US-2.1.1 Un agenda et un carnet prêts dès la première connexion** (1 à 2 jours)
- Un agenda et un carnet par défaut existent à la première ouverture, à mon nom et dans ma langue.
- Deux premières ouvertures simultanées n'en créent qu'un de chaque.
- L'agenda par défaut est vu comme tel par DAVx⁵ et Thunderbird.
- Bob (autre tenant) et Carol (même tenant, aucun partage) reçoivent 404 dans l'API, et 403 ou 404 en DAV.

**US-2.1.2 Voir mon agenda en vues mois, semaine et jour** (2 à 3 jours)
- Tous mes agendas sont affichés, chacun avec sa couleur.
- Navigation au clavier seul : précédent, suivant, aujourd'hui.
- En français, la semaine commence le lundi et les heures sont sur 24 h. Les formats suivent la langue (`Intl`).
- À 320 px : aucun défilement horizontal, vue jour par défaut.
- Retour sur l'onglet : la vue se rafraîchit.
- Un événement sans `DTEND` a la bonne durée. Un événement sur plusieurs jours couvre chaque jour. Les listes de rappels (VTODO) ne cassent rien.
- Titre, lieu et description sont affichés comme du texte, sans ressource distante. axe sans violation.

**US-2.1.3 Créer, modifier et supprimer un événement** (2 à 3 jours)
- Création, modification et suppression depuis le web, visibles sur le téléphone à la synchronisation suivante.
- Une fin avant le début est refusée, avec un message traduit.
- Une série récurrente est en lecture seule dans le web, avec un message qui renvoie au téléphone (changé ensuite : D-103).
- Une modification dans le web garde les propriétés posées par les autres clients (`VALARM`, `ATTENDEE`, `X-*`, `CATEGORIES`, `URL`) : seules les propriétés modifiées sont écrites (D-58). Une journée entière est écrite en `VALUE=DATE`.
- Aucun envoi d'invitation. Taille plafonnée. Rien dans les journaux. Limitation par utilisateur.

**US-2.1.4 Fuseaux horaires et heure d'été justes** (1 à 2 jours)
- 10 h–11 h à Paris le 28 mars 2027 : affiché 10 h–11 h partout.
- 9 h à New York le 16 mars 2027 : affiché 14 h à Paris.
- Journée entière du 15 janvier 2027 : toujours le 15 janvier à Los Angeles et à Auckland.
- Enregistrement avec le `TZID` IANA. Les noms de fuseaux Windows d'Outlook sont reconnus à l'import.
- Un fuseau inconnu n'empêche pas l'affichage du reste de l'agenda.

**US-2.1.5 Voir les événements récurrents créés ailleurs** (1 à 2 jours)
- `EXDATE` respectées ; une occurrence déplacée (`RECURRENCE-ID`) apparaît au nouvel horaire.
- `BYDAY=2TU`, anniversaires annuels et séries sans fin s'affichent jusqu'en 2030.
- Une série à 10 h à Paris reste à 10 h après le passage à l'heure d'été.
- Expansion bornée : une `RRULE` pathologique ne bloque ni le navigateur ni le serveur.

**US-2.1.6 Importer un fichier `.ics`** (2 jours)
- Bilan après l'import : importés, déjà présents, refusés (avec la raison).
- Un second import ne crée aucun doublon (même `UID` : « déjà présent », rien d'écrasé).
- Le corpus importe sans perte : journées entières, séries, exceptions et fuseaux identiques à la source. Les événements importés apparaissent sur le téléphone.
- Taille et nombre plafonnés. Un fichier malformé est refusé sans import partiel. Aucune invitation envoyée. Aucune URL du fichier récupérée par le serveur. Les ZIP sont refusés : il faut décompresser l'export Google.

**US-2.1.7 Lister, rechercher et consulter mes contacts** (2 jours)
- 2 000 contacts s'affichent en moins de 2 s, triés selon la langue.
- « helene » et « dur » trouvent « Hélène Durand ».
- Fiche : liens `mailto:` et `tel:`.
- Les vCard 3.0 et 4.0 du corpus s'affichent. Les groupes ne sont pas listés comme contacts.
- Champs affichés comme du texte, `PHOTO` par URL jamais chargée, rien dans les journaux. Bob reçoit 404. axe sans violation, 320 px.

**US-2.1.8 Créer, modifier et supprimer un contact** (2 jours)
- Création, modification et suppression, synchronisées sur le téléphone avec les mêmes types d'e-mails et de téléphones.
- Le numéro est conservé tel quel.
- `N` **et** `FN` écrits. Photo, anniversaire et `X-*` conservés après une modification dans le web. Adresse structurée.
- Taille plafonnée, rien dans les journaux, limitation par utilisateur.

**US-2.1.9 Importer un fichier vCard** (1 jour)
- Bilan comme pour `.ics`. Aucun doublon au second import, y compris pour les contacts sans `UID` (comparaison du contenu).
- vCard 2.1 (Android, Outlook : `QUOTED-PRINTABLE`, `CHARSET`), 3.0 et 4.0 importées, accents conservés. Les contacts apparaissent sur le téléphone.
- Taille, nombre et taille des photos plafonnés. Un fichier malformé est refusé sans import partiel. Aucune URL récupérée.

**US-2.1.10 Gérer mes mots de passe d'application** (2 à 3 jours)
- Page « Synchronisation » : création d'un mot de passe nommé, affiché **une seule fois** avec un bouton de copie.
- Liste avec la date de création et la date de dernière utilisation.
- Une révocation fait refuser la requête suivante (401).
- Le secret se saisit à la main sur un téléphone.
- Généré par Stalwart et jamais stocké par NewGate. Jamais journalisé. Limité au DAV en 2.1. 20 au plus par utilisateur.
- La création exige une authentification de moins de 10 minutes. Le mot de passe principal n'ouvre jamais le DAV. Le mot de passe de Bob n'ouvre rien chez Alice.

**US-2.1.11 Connecter mon téléphone et Thunderbird** (2 jours)
- DAVx⁵ et Thunderbird découvrent l'agenda et le carnet à partir de l'adresse seule (`/.well-known`, RFC 6764).
- La page « Synchronisation » donne l'adresse du serveur, l'identifiant et des instructions traduites.
- Un événement ou un contact créé sur le téléphone apparaît dans le web.
- Synchronisation incrémentale (`sync-collection`).
- La grille de compatibilité est consignée (`docs/compat/agenda-contacts.md`).
- HTTPS seulement (TLS 1.3). Seuls les chemins DAV et `.well-known` sont exposés. Pas de CORS.

**US-2.1.12 Agenda et contacts sauvegardés et restaurés** (2 à 3 jours)
- Stalwart figure dans la stack rendue, durci comme les autres services.
- `ops:rehearse` restaure les mêmes agendas et carnets, et un mot de passe d'application qui fonctionne encore.
- Après une restauration, le téléphone reprend la synchronisation sans être reconfiguré et sans doublon.
- Secrets hors Git, en `600`. La tâche CI `restore` couvre Stalwart. Le modèle de menace `docs/securite/agenda-contacts.md` est écrit avant le code.

## Indicateurs d'usage de la 2.1

Mesurés par requête sur l'instance, sans télémétrie tierce.
- **Principal** : nombre de jours par semaine où au moins un événement ou un contact est créé ou modifié dans NewGate, quel que soit le client. Cible : au moins 3 jours sur 7, pendant 4 semaines.
- **Fiabilité** : date de dernière utilisation du mot de passe d'application du téléphone. Cible : moins de 24 h, chaque jour.
- **Bascule** : plus aucun événement créé dans Google Agenda après la date de bascule.
- **Migration** : 100 % des éléments importés, ou refus expliqués dans le bilan.

## User stories de la sous-phase 2.2

Rapport de l'agent `produit` (2026-12-10), détaillé dans `docs/notes/cadrage-2.2-mail.md` ; « Bob → 404 » : Bob (autre tenant) et Carol (même tenant) reçoivent 404.

- **US-2.2.1 Mon adresse et mon domaine** : domaine et alias dans `instance.yaml`, changement de domaine possible ; `core admin mail-dns` donne les enregistrements à publier ; clé DKIM hors Git.
- **US-2.2.2 Dossiers et liste** : six dossiers standards reconnus par les clients ; liste paginée, non-lus, lu/non lu. Bob → 404.
- **US-2.2.3 Lire sans danger** : HTML assaini et isolé, images distantes bloquées (affichage par message), adresse réelle de l'expéditeur visible.
- **US-2.2.4 Rédiger et envoyer** : texte brut, brouillon, copie dans Envoyés ; `From` imposé au compte (alias compris), en web comme en SMTP.
- **US-2.2.5 Répondre, répondre à tous, transférer** : fils conservés chez Gmail et Outlook ; transfert avec pièces jointes.
- **US-2.2.6 Pièces jointes** : même SHA-256 ; taille plafonnée par droit d'usage ; téléchargement sûr.
- **US-2.2.7 Déplacer, supprimer, indésirable**.
- **US-2.2.8 Thunderbird et téléphone** : mots de passe d'application « mail » révocables ; IMAP 993, soumission 465 ; autoconfiguration ; connexion avec l'adresse lisible.
- **US-2.2.9 Échanger avec l'extérieur** : MX, relais optionnel, DKIM/SPF/DMARC alignés, pas de relais ouvert, plafonds, antispam.
- **US-2.2.10 Sauvegarde et restauration** : messages, dossiers, drapeaux et clé DKIM restaurés à l'identique.
- **US-2.2.11 Migration** : procédure Thunderbird depuis Gmail et Outlook, bascule du MX.

## Indicateurs d'usage de la 2.2

- **Principal** : jours par semaine avec au moins un message envoyé depuis une adresse NewGate, quel que soit le client. Cible : au moins 5 sur 7, pendant 4 semaines.
- **Bascule** : 100 % du courrier entrant arrive par le MX de NewGate ; plus aucun envoi depuis les anciennes boîtes après la date de bascule.
- **Fiabilité** : aucun message en file depuis plus d'1 h ; DMARC `pass` dans les rapports de Google et de Microsoft.

## Indicateurs d'usage de la 2.3

Proposés à la mise en service (2026-12-21), à confirmer par Francis. Mesurés par requête sur l'instance (versions de `drive`), sans télémétrie tierce.
- **Principal** : jours par semaine avec au moins un document Office enregistré par l'éditeur de NewGate. Cible : au moins 2 sur 7, pendant 4 semaines.
- **Bascule** : les documents modifiés pendant ces 4 semaines le sont dans NewGate, pas dans Microsoft 365 ou Google.
- **Fiabilité** : aucun enregistrement perdu ni fichier resté réservé au-delà de 30 minutes ; l'éditeur ne redémarre pas.
