# Compatibilité de l'agenda et des contacts (CalDAV, CardDAV)

Grille de la phase 2.1 (D-67). Les clients se connectent à l'hôte `dav.<domaine>` avec un **mot de passe d'application** créé dans la page « Synchronisation » (D-62). L'identifiant est technique (`<userId>@<domaine technique>`, E6).

## Client scripté (`pnpm dav:sync`, en CI)

`tools/compat/dav/sync.int.test.ts` : `tsdav` 2.5.2 contre la pile de dev, à chaque PR (tâche `e2e`). Si l'un de ces cas casse, la CI est rouge.

| Cas | Attendu |
|---|---|
| Découverte depuis l'hôte `dav` seul | `/.well-known/caldav` puis `/dav/cal` : principal (`/dav/pal/…`), maison de l'agenda et du carnet |
| Découverte depuis l'hôte de l'appli | `/.well-known/caldav` renvoyé (301) vers l'hôte `dav` |
| `sync-collection` | Jeton, puis l'événement créé par l'API apparaît, avec un nouveau jeton |
| Événement créé dans le web | Lu en CalDAV, fuseau compris (`DTSTART;TZID=Europe/Paris`) |
| Événement écrit en CalDAV | Visible dans le web à la bonne heure locale |
| Contact en vCard 3.0, puis en 4.0 (`TEL` en URI `tel:`) | Visible dans le web, modifié dans le web, relu en CardDAV |
| Contact créé dans le web | Lu en CardDAV |
| Charge au format DAVx⁵, modifiée dans le web | Rien de ce que l'interface ignore n'est perdu : `CLASS`, `STATUS`, `CATEGORIES`, `VALARM`, `NICKNAME`, `TITLE`, `BDAY`, `IMPP`, `URL`, `X-PHONETIC-FIRST-NAME`, adresse |
| Mot de passe de Bob sur les collections d'Alice | 403 ou 404 |
| Mot de passe révoqué | 401 immédiatement |

Les charges « DAVx⁵ » (`tools/compat/dav/davx5/`) sont écrites dans le format de DAVx⁵ 4.4 (ez-vcard, ical4android). Elles seront remplacées par une capture réelle lors de la recette sur le téléphone.

Points relevés par ce client :

- Stalwart renvoie `/.well-known/caldav` vers `/dav/cal`, **sans barre finale**. La liste blanche du proxy accepte donc aussi `/dav/cal`, `/dav/card` et `/dav/pal` exactement. Sinon, la découverte échoue (404) chez tout client qui suit la redirection.
- Ce qui est créé par l'API (JMAP) porte un nom de ressource sans extension (`…/default/sU8yi9N0Nv`). Les RFC 4791 et 6352 laissent ce nom libre, et DAVx⁵ comme Thunderbird ne regardent pas l'extension. En revanche, `tsdav` filtre par défaut sur `.ics` : le test lui passe un `urlFilter` neutre.

## Fiches de contact complètes (D-135)

| Cas | Attendu |
| --- | --- |
| Photo ajoutée dans le web | `PHOTO` dans la fiche, en vCard 4.0 comme en 3.0 ; l'ancienne ne reste pas |
| Photo venue d'un téléphone (JPEG, PNG, GIF, WebP) | Affichée. Un autre format (HEIC) est gardé, sans être affiché |
| Photo par adresse (`PHOTO;VALUE=uri`) | Jamais chargée ; la fiche le dit ; remplaçable |
| Anniversaire sans année | `BDAY:--0412` (4.0) ou `--04-12` (3.0). Une fiche d'iPhone garde `X-APPLE-OMIT-YEAR=1604` tant qu'aucune année n'est donnée |
| Plusieurs adresses, avec complément | Une `ADR` chacune. Une rue sur plusieurs lignes les garde. La boîte postale s'affiche si l'adresse en a une. `LABEL` et le point sur la carte partent quand l'adresse change |
| Fiche changée sur le téléphone pendant une modification dans le web | Rien n'est écrasé : `409 /problems/contact-changed` |
| Fiche de plus de 512 Kio, photo comprise | `413 /problems/contact-too-large`, avec un message clair |
| `ROLE`, étiquettes, services d'une organisation | Pas montrés, gardés |
| Export `.vcf` | Tous les champs affichés, sauf la photo |

Reste à vérifier sur un vrai téléphone, dans les deux sens : la photo, et l'anniversaire sans année. À essayer aussi : l'import d'un export `.vcf` avec un anniversaire sans année (`BDAY:--04-12`, hors norme 3.0) dans Google et Outlook.

## Groupes, doublons et anniversaires (D-136)

Tests : `modules/contacts/test/groups.int.test.ts` et `merge.int.test.ts`, `modules/contacts/src/domain/merge.test.ts`, `apps/web/src/apps/calendar/birthdays.test.ts`.

| Cas | Attendu |
| --- | --- |
| Contact mis dans un groupe | `CATEGORIES` dans sa fiche, relu en CardDAV ; l'inverse aussi |
| Groupe fait sur un iPhone (fiche `X-ADDRESSBOOKSERVER-KIND:group`) ou en vCard 4 (`KIND:group`) | Pas montré, gardé tel quel |
| Fusion de fiches | Une seule fiche reste, avec les e-mails, numéros, adresses, groupes, notes et lignes `X-…` des autres. Les autres disparaissent aussi des appareils |
| Lignes écartées par une fusion | `X-PHONETIC-*` (prononciation d'un nom qui n'est pas gardé) et `X-ABSHOWAS` (une personne deviendrait une société) |
| Numéros reconnus comme le même | `06 12…`, `+33 6 12…`, `+33 (0)6 12…`, `0033 6 12…`, `tel:+33612…`. Un numéro écrit en lettres (`1-800-FLOWERS`) ne se compare qu'à lui-même |
| Fiche changée sur le téléphone entre l'aperçu et la fusion | Rien n'est supprimé : `409 /problems/contact-changed` |
| Anniversaire d'un contact | Montré dans l'agenda du web seulement. Le téléphone affiche les siens à partir de ses contacts |

Reste à vérifier sur un vrai téléphone : un groupe créé dans le web, puis une fusion.

## Rappels et répétitions (D-133)

Tests : `modules/calendar/src/domain/recurrence.test.ts` et `alerts.test.ts` (formes), `modules/calendar/test/calendar.int.test.ts` (aller-retour par CalDAV).

| Cas | Ce que fait NewGate |
|---|---|
| `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY` par semaine | Lus et écrits |
| `BYMONTHDAY`, `BYMONTH` ou `BYDAY` qui redisent la date du début | Lus comme la répétition simple |
| `WKST` | Gardé pour une semaine sur deux ou plus, où il change les dates |
| `BYDAY=1TU` (« le premier mardi »), jour du début absent de la règle, `FREQ=YEARLY;BYMONTHDAY` sans `BYMONTH` (deux sens selon la norme), `BYSETPOS` | Série figée : titre, lieu, description et rappels seulement ; une date seule se change (D-134) |
| `TRIGGER` avant ou après le début, en minutes entières | Lu et écrit |
| `TRIGGER` à heure fixe, `RELATED=END`, `ACTION:EMAIL` | Annoncé, gardé tel quel |
| Marque d'Apple « pas de rappel d'office » (alerte de 1976) | Gardée, pas annoncée |

### Une seule date d'une série (D-134)

| Fait dans NewGate | Écrit en iCalendar |
| --- | --- |
| Date modifiée ou déplacée | `VEVENT` à part, avec `RECURRENCE-ID` ; `X-*` et alarmes gardés |
| Date supprimée | `EXDATE` |
| Heure de la série changée | `RECURRENCE-ID` et `EXDATE` décalés avec elle |

À essayer sur un vrai téléphone : une date déplacée puis une date supprimée dans NewGate s'y retrouvent ; une date supprimée sur le téléphone disparaît de NewGate ; après un changement d'heure de la série, elles restent comme elles étaient.

À essayer sur un vrai téléphone, pour les rappels et les répétitions : un rappel posé dans NewGate y sonne ; un rappel posé sur le téléphone se voit et se retire dans NewGate ; une série « toutes les 2 semaines, lundi et jeudi » tombe aux mêmes dates des deux côtés.

## Agenda téléchargé (D-117)

Un seul fichier par agenda, chaque fuseau décrit une fois. `modules/calendar/test/calendar.int.test.ts` réimporte dans un autre compte les agendas du corpus (Google, Outlook, Thunderbird, Apple) : chaque événement revient à l'identique. À essayer à la main : l'import du fichier dans Google Agenda, Outlook et Apple Calendrier.

## Invitations reçues par mail (D-110)

Corpus `tools/compat/invitations`, aux formats de Google Agenda, d'Outlook et d'Apple Calendrier, sans donnée personnelle. Tests : `modules/email/test/invitations.int.test.ts` (lecture et réponse), `modules/calendar/test/invitations.int.test.ts` (agenda), `mail.e2e.ts` (parcours entier, réponses reçues par l'organisateur).

| Cas | Ce que fait NewGate |
|---|---|
| Invitation simple, série, journée entière | Carte avec date dans le fuseau du lecteur, lieu, organisateur, répétition |
| Accepter, « Peut-être » | Événement ajouté, réponse `METHOD:REPLY` à l'organisateur, depuis l'adresse invitée |
| Refuser | Réponse envoyée ; l'événement quitte l'agenda s'il y était |
| Mise à jour, annulation | Proposée, appliquée sur un clic ; mes alertes et mon agenda sont gardés |
| Événement modifié depuis, ici ou ailleurs | Gardé tel quel ; répondre n'y change que la réponse |
| Fichier sans organisateur (billet, réservation) | Ajout possible ; une autre version n'est pas appliquée |
| Réponse d'un invité | Affichée, sans action |
| Une seule date d'une série | Affichée, sans action (D-103) |
| Plus de 20 participants | 20 sont gardés, dont l'organisateur et la personne : c'est la limite de Stalwart (fait 58) |
| Alertes posées par l'organisateur | Retirées |

À essayer par Francis après la mise en service :

| Essai | Google Agenda | Outlook |
|---|---|---|
| La carte s'affiche, à la bonne heure | | |
| Accepter : l'organisateur voit « accepté » dans son agenda | | |
| L'organisateur change l'heure : la mise à jour est proposée | | |
| L'organisateur annule : le retrait est proposé | | |

## Clients réels (recette manuelle)

À remplir à la main. Pour Thunderbird, on peut le faire en local contre la pile de dev, une fois sa CA importée (`infra/compose/.local/caddy-root.crt`). Pour DAVx⁵, la recette se fait sur le téléphone de Francis, après la mise en service de l'instance (tâche 14).

| Client | Version | Découverte | Agenda : lecture | Agenda : écriture | Contacts : lecture | Contacts : écriture | Révocation | Date | Remarques |
|---|---|---|---|---|---|---|---|---|---|
| DAVx⁵ (Android) | 4.5.22-ose | oui | oui | oui | oui | oui | oui | 2026-12-13 | Samsung SM-A356E/DS (version d'Android non relevée), Google Agenda. Heures exactes ; rappel et photo conservés après une modification dans le web ; suppressions propagées ; reprise avec un nouveau mot de passe. Google Agenda n'affiche les agendas DAVx⁵ qu'une fois ceux des comptes non Google cochés |
| Thunderbird (Linux) | 162.0 | oui | oui | oui | oui | oui | oui | 2026-12-13 | Sur une instance en service |
| iOS (Calendrier, Contacts) | | | | | | | | | Pas d'appareil disponible |

Pour chaque client :

1. Créer un mot de passe d'application nommé d'après le client.
2. Ajouter le compte avec l'adresse du serveur et l'identifiant affichés dans la page.
3. Créer un événement et un contact des deux côtés, puis les modifier et les supprimer.
4. Vérifier que les propriétés propres au client (rappels, catégories, photo) survivent à une modification dans le web.
5. Révoquer le mot de passe : la synchronisation suivante échoue.
