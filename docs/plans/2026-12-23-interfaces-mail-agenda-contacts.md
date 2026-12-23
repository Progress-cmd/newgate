# Plan : Mail, Agenda et Contacts complets

> **Pour les agents** : exécuter tâche par tâche avec `superpowers:executing-plans`. Les étapes se cochent (`- [ ]`).

**Objectif** : donner à Mail, Agenda et Contacts le niveau de Fichiers : tout ce qu'on fait chaque jour tient dans l'appli, à la souris, au clavier et au doigt.

**Architecture** : les trois applis gardent le cadre commun (D-101). Stalwart reste la seule source de vérité (D-58, D-76) : aucune table nouvelle. Les morceaux de Fichiers qui servent ailleurs (sélection, lot d'actions, message d'annulation) montent dans `apps/web/src/lib` et `apps/web/src/shell`.

**Conception** : l'aspect reprend celui de Fichiers. D-100 demande une maquette validée pour chaque appli ; Francis ayant demandé le 2026-12-23 d'avancer sans lui, l'écran réel sert de maquette : **une PR d'interface reste ouverte, sans fusion automatique, tant qu'il n'a pas vu les captures et dit oui**. La façade (PR E), sans effet visible, suit la règle ordinaire (D-97).

## Contraintes

- Aucune dépendance nouvelle, aucune décision acceptée modifiée.
- Actions groupées : appels par élément, 4 à la fois, bilan des échecs et annulation (D-102).
- Texte cherché : jamais dans l'URL de la page, ni dans `localStorage`, ni dans les journaux.
- Ce qui vient d'un message, d'une fiche ou d'un événement est affiché comme du texte.
- WCAG 2.2 AA ; 320 px de large ; clair et sombre ; français et anglais.
- Isolation : chaque route nouvelle est essayée avec le compte d'un autre tenant (404).

## PR E : façade du mail

### Tâche 1 : Façade

Fichiers : `modules/email/src/{application/email.ts,domain/views.ts,domain/errors.ts,http/routes.ts}`, `modules/email/test`.

- `GET /email/messages` : `mailbox` devient facultatif quand `q` est donné ; `q` (200 caractères au plus) cherche dans l'expéditeur, les destinataires, l'objet et le texte ; `filter=unread|flagged|attachment`. Une recherche sans dossier ignore la Corbeille et les Indésirables.
- Résumé et message : `flagged`, `answered`. `PATCH` accepte `flagged`.
- `POST /email/mailboxes {name}`, `PATCH /email/mailboxes/:id {name}`, `DELETE /email/mailboxes/:id` : dossiers de l'utilisateur seulement. Un dossier standard → 409 `mailbox-protected` ; un nom déjà pris → 409 `mailbox-name-taken` ; un dossier qui contient des messages ou des dossiers → 409 `mailbox-not-empty` : on ne détruit jamais un message en supprimant un dossier.
- Une réponse acceptée pose `$answered` sur le message d'origine ; un échec de ce marquage ne fait pas échouer l'envoi.

- [ ] Tests d'intégration sur un vrai Stalwart, puis isolation, puis code. PR E ; attendre aussi la tâche CI `mail`.

## PR F : interface du mail

### Tâche 2 : Lecture en volets

- Dès 1024 px : liste à gauche, message à droite ; en dessous, un écran à la fois. L'adresse de la page reste `/mail/:dossier/:message`.
- Liste : pastille aux initiales, expéditeur, objet, extrait, date, étoile, trombone ; non lus en gras.
- Barre : recherche, filtres (Tous, Non lus, Suivis, Avec pièce jointe).
- [x] Tests : ouvrir un message garde la liste, sa position et sa sélection ; « Précédent » ferme le message ; recherche ancienne ignorée.

### Tâche 3 : Agir

- Sélection (case, `Maj`, `Ctrl`, `Ctrl+A`), actions groupées : archiver, supprimer, déplacer, lu ou non lu, suivre, indésirable. Annulation 10 s ou `Ctrl+Z`, sauf suppression définitive.
- Après une action sur le message ouvert, le suivant s'ouvre.
- Raccourcis d'une touche, coupés par la même préférence que `/` : `j` `k` message suivant et précédent, `e` archiver, `r` répondre, `a` répondre à tous, `f` transférer, `s` suivre, `u` non lu, `c` nouveau message.
- Dossiers : créer, renommer, supprimer ; glisser des messages sur un dossier.
- [x] Tests d'interface, puis parcours complet.

### Tâche 4 : Rédiger

- Destinataires proposés depuis Contacts (nom ou adresse, sans accents), en liste au clavier (`combobox`).
- [ ] Tests ; relecture indépendante ; captures à Francis, PR F ; attendre aussi la tâche CI `mail`.

## PR G : Agenda

- Barre latérale : petit mois, liste des agendas à afficher ou masquer, création, couleur et nom.
- Créer en cliquant ou en tirant sur un créneau ; déplacer et étirer à la souris, avec annulation ; le formulaire reste l'équivalent au clavier.
- Vue « Liste » des événements à venir ; heure actuelle tracée dans les vues semaine et jour.
- Répétition : tous les jours, toutes les semaines, tous les mois, tous les ans, avec une fin ; modifier ou supprimer toute la série. Une seule occurrence : après, avec sa propre décision.
- [ ] Tests (changement d'heure, journée entière, série), parcours, relecture, PR G.

## PR H : Contacts

- Deux volets : liste par lettre à gauche, fiche à droite ; pastilles aux initiales ; carnets dans la barre latérale.
- Fiche : copier une adresse, écrire (ouvre le Mail de NewGate quand il est actif), appeler ; suppression annulable tant que le message est affiché : la suppression n'est envoyée qu'à la fin du délai ou en quittant la page.
- Sélection et actions groupées : supprimer, exporter en `.vcf`.
- Doublons : à la création, prévenir si une adresse existe déjà.
- [ ] Tests, parcours, relecture, PR H.

## Laissé à une décision de Francis

1. Rédaction en texte enrichi : demande un éditeur, donc une dépendance.
2. Conversations regroupées : change ce qu'une ligne de la liste représente.
3. Signature et réponse automatique d'absence.
4. Invitations à un événement par mail.
