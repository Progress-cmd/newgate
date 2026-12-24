# Plan : finir Mail (mise en forme, conversations, absence, invitations)

> **Pour les agents** : exécuter tâche par tâche avec `superpowers:executing-plans`. Les étapes se cochent (`- [ ]`).

**État** : plan et décisions D-107 à D-110 acceptés par Francis le 2026-12-24.

**Objectif** : écrire et suivre son courrier dans NewGate sans regretter Gmail ou Outlook.

Une PR par étape, dans cet ordre. Pour chacune : tests d'abord, captures montrées à Francis avant fusion (D-100), relecture indépendante à la fin.

| PR | Ce qui change pour l'utilisateur | Décision |
|---|---|---|
| A | Gras, italique, listes, liens, citations ; une signature par adresse | D-107 |
| B | Un échange tient sur une ligne et s'ouvre en entier ; un réglage garde la liste actuelle | D-108 |
| C | Réponse automatique d'absence, avec dates | D-109 |
| D | Accepter ou refuser une invitation depuis le message ; elle entre dans l'agenda | D-110 |

## Ce que fait notre Stalwart

Essayé le 2026-12-24 sur la version épinglée (faits 52 à 55, `docs/notes/stalwart-1.2.md`).

- **Absence** : il répond de l'adresse à qui l'on a écrit, une fois par personne (au bout de combien de temps il recommence reste à mesurer). Il ne répond ni aux listes, ni aux robots, ni aux indésirables, ni à une copie cachée, ni hors des dates.
- **Conversations** : il sait ne rendre qu'un message par échange, avec le bon total. Le contenu d'un échange comprend aussi la corbeille : à nous de l'écarter.
- **Mise en forme** : il écrit le texte simple et le texte mis en forme côte à côte dans le message.
- **Invitations** : il garde la marque « ceci est une réponse », dont Google Agenda et Outlook ont besoin.

## Choix de l'éditeur

| | Licence | Pour | Contre |
|---|---|---|---|
| **Tiptap 3** (retenu) | MIT | Fondé sur ProseMirror, comme BlockNote, déjà choisi pour les pages (D-28) ; schéma strict : ce qu'on colle est réduit à ce que l'on permet ; pas de style injecté (`injectCSS: false`), donc CSP inchangée | Plusieurs paquets à suivre (ProseMirror compris), tous MIT |
| Lexical | MIT | Bonne accessibilité | Encore en 0.x ; une deuxième famille d'éditeur à suivre à côté de BlockNote |
| ProseMirror seul | MIT | Le moins de dépendances | Tout l'habillage à écrire nous-mêmes |

Extensions prises une à une, versions figées. Aucune extension payante de Tiptap. L'éditeur ne se charge qu'à l'ouverture de la rédaction.

## PR A : mise en forme et signatures

Fichiers : `modules/email/src/{domain/compose.ts,domain/signature.ts,infra/sanitize-worker.ts,application/email.ts,http/routes.ts,migrations/0002_signatures.sql}`, `packages/ui/src/rich-text.tsx`, `apps/web/src/apps/mail/{composer.tsx,signature-dialog.tsx}`.

- [x] Assainissement propre à la rédaction : `p`, `br`, `strong`, `em`, `u`, `s`, `a`, `ul`, `ol`, `li`, `blockquote`. Un seul attribut, `href` (`http`, `https`, `mailto`). Ni style, ni classe, ni image. Le même filtre sert à l'enregistrement et à la relecture d'un brouillon.
- [x] Texte simple tiré du texte mis en forme par `core`, jamais reçu à part : les deux versions disent la même chose.
- [x] Un message sans mise en forme part en texte simple, comme aujourd'hui.
- [x] Brouillon : enregistrement, reprise, conflit, comme aujourd'hui. Un brouillon écrit ailleurs avec une mise en forme plus riche prévient avant de la simplifier.
- [x] Réponse et transfert : le message d'origine est cité en texte, dans une citation.
- [x] Éditeur : barre d'outils au clavier (`role="toolbar"`), raccourcis usuels, bouton « Retirer la mise en forme », téléphone à 320 px. Collage depuis Word et Google Docs.
- [x] Table `email.signatures` (tenant, utilisateur, adresse), RLS forcée et tests d'isolation. 10 lignes et 5 000 caractères au plus.
- [x] Signature : visible et modifiable dans le message, au-dessus de la citation, précédée de `-- `. Changer d'adresse change la signature si elle n'a pas été retouchée.
- [x] La corbeille et les Indésirables disent que leurs messages sont supprimés après 30 jours (tâche 1.6).
- [x] Parcours : écrire en gras avec une liste, envoyer, relire dans les deux boîtes ; brouillon hostile déposé en IMAP, puis ouvert. Relecture faite, captures envoyées à Francis. La forme `multipart/alternative` est tenue par l'essai de contrat du fait 55 : `mailauth` et `nodemailer` n'auraient relu que leur propre message.

**Laissé de côté** : images dans le texte et logo de signature, couleurs, polices, tableaux, transfert avec la mise en forme d'origine. La signature n'est pas ajoutée aux messages écrits dans Thunderbird ou Gmail.

## PR B : conversations

Fichiers : `modules/email/src/{domain/views.ts,application/email.ts,http/routes.ts}`, `apps/web/src/apps/mail/{mail-page.tsx,message-rows.tsx,conversation-pane.tsx,use-mail-actions.ts,queries.ts}`.

```
 ●  Paul, moi, Léa (4)      Projet de terrasse      📎   14:02
    La mairie                Votre demande n° 12          hier
```

- [x] Liste : une ligne par échange du dossier, avec les personnes, le nombre de messages, la date du dernier. Non lue si un message l'est.
- [x] Ouverture : messages du plus ancien au plus récent, envois compris, sans la corbeille ni les indésirables. Le dernier et les non lus sont dépliés, les autres tiennent sur une ligne. 100 messages au plus, avec un lien vers les plus anciens.
- [x] Un message replié ne charge ni son contenu, ni son cadre isolé.
- [x] Archiver, déplacer, supprimer, marquer : sur les messages de l'échange **présents dans le dossier affiché**. Les envois ne bougent pas. Annulation comprise.
- [x] Un échange a changé entre l'affichage et l'action : seuls les messages montrés sont touchés, un message arrivé entre-temps reste.
- [x] La recherche et les filtres rendent des messages, pas des échanges.
- [x] Réglage « Regrouper les conversations », activé d'office, mémorisé dans le navigateur (D-101). Désactivé : liste d'aujourd'hui, à l'identique.
- [x] Mesure sur 20 000 messages avant fusion. Relecture, captures.

Précisions prises en écrivant :

- « Non lu » et « suivre » ne touchent que le dernier message de l'échange dans le dossier : le rouvrir ne redéplie pas tout, et le filtre « Suivis » rend une seule ligne. « Lu » et « ne plus suivre » les touchent tous.
- Corbeille, Indésirables et Brouillons restent message par message : on y agit sur chacun, et un échange les écarte.
- Cinq messages non lus dépliés d'office au plus, en plus du dernier ; les autres restent repliés et non lus.
- Un message arrivé pendant la lecture s'ajoute replié.
- Au-delà de 100 messages, la ligne ne connaît que les 100 derniers : une action laisse les plus anciens, qui reviennent en ligne.
- « moi » se décide au dossier Envoyés, jamais au nom d'expéditeur, qui se falsifie ; un inconnu qui se nomme « moi » montre son adresse.
- Un brouillon rangé dans le dossier regardé se voit dans l'échange, puisqu'une action le prendrait ; il se reprend sur sa ligne.
- Mesure sur 20 000 messages (5 000 échanges, poste de développement) : page de 50 lignes en 16 ms groupée contre 4 ms par message ; 42ᵉ page en 13 ms ; lecture d'un échange en 9 ms. Pire cas, 50 échanges de 100 messages sur une page : 88 ms.

## PR C : réponse automatique d'absence

Fichiers : `infra/stalwart/plan.ndjson.tmpl`, `packages/testing/src/stalwart-mail.ts`, `modules/mail/src/{domain/absence.ts,infra/absence.ts,http/routes.ts}`, `apps/web/src/apps/mail/{absence.tsx,mail-folders.tsx}`.

- [x] Deux droits de plus dans le rôle `user` : lire et modifier la réponse d'absence. Ni création, ni suppression, ni script Sieve. Un mot de passe d'application ne peut toujours rien y faire : essai de contrat.
- [x] Une méthode dédiée du module `mail` ; la liste fermée des appels JMAP de `email` ne change pas.
- [x] Premier jour et dernier jour **compris**, dans le fuseau de la personne, changement d'heure testé. Dernier jour facultatif, conseillé à l'écran.
- [x] Objet et texte simple, 2 000 octets au plus (Stalwart refuse à partir de 2 048). Aperçu avant d'activer.
- [x] Bandeau dans Mail tant qu'elle est active, avec « Arrêter ».
- [x] Un compte suspendu ne répond plus. Établi (fait 56) : la réponse ne compte pas dans le plafond d'envoi, et seul un débit par domaine destinataire est possible. Une même personne reçoit une nouvelle réponse après 30 jours.
- [x] Avec une redirection active : les deux fonctionnent ensemble, testé.
- [x] Relecture, captures. Mise en service : le plan de Stalwart change, donc un déploiement avec `deploy.sh`.

## PR D : invitations reçues

Fichiers : `modules/email/src/{domain/invitation.ts,application/invitations.ts,http/routes.ts}`, `modules/calendar/src/{domain/invitation.ts,application/invitations.ts,http/routes.ts}`, `apps/web/src/apps/mail/invitation-card.tsx`.

`email` et `calendar` sont dans la même couche et ne se parlent pas. `calendar` lit l'invitation et tient l'agenda ; `email` écrit et envoie la réponse ; l'appli enchaîne les deux et sait reprendre si la seconde échoue.

```
 📅 Réunion de chantier                      Déjà pris : « Dentiste », 14:30
    mardi 12 janvier, 14:00 à 15:00 · Mairie, salle 2
    Organisé par Paul Martin <paul@example.org>
    [ Accepter ]  [ Peut-être ]  [ Refuser ]   Une réponse partira à Paul Martin.
```

- [x] Carte lue dans la partie `text/calendar` : titre, dates dans le fuseau du lecteur, lieu, organisateur, répétition, autre événement au même moment. Du texte seulement.
- [x] Rien ne part et rien n'entre dans l'agenda sans un clic.
- [x] Accepter ou « Peut-être » : événement ajouté à l'agenda choisi, réponse envoyée à l'organisateur depuis l'adresse invitée. Refuser : réponse seule, et retrait de l'événement s'il était dans l'agenda. Changer d'avis est possible.
- [x] Mise à jour et annulation : proposées, jamais appliquées seules. Elles ne touchent qu'un événement venu d'une invitation du même organisateur, et jamais avec une version plus ancienne.
- [x] Réponse d'un invité à un événement créé ailleurs : affichée, sans action.
- [x] Une seule date d'une série (`RECURRENCE-ID`) : affichée, avec l'explication ; ni ajout ni réponse (D-103).
- [x] Aucune de mes adresses n'est invitée (message transféré) : ajout possible, sans réponse.
- [x] Corpus : invitations Google Agenda, Outlook, Apple, sans donnée personnelle.
- [ ] Essai réel de Francis avec Google Agenda et Outlook (`docs/compat/agenda-contacts.md`).
- [x] Relecture, captures (accord de Francis le 2026-12-24).

**Laissé de côté** : inviter des gens depuis l'Agenda. Cela demande sa propre décision, car modifier un événement enverrait alors du courrier.

## Ce qu'il faut de Francis

1. ~~Son accord sur D-107 à D-110~~ (donné le 2026-12-24).
2. Un regard sur les captures de chaque PR.
3. Une invitation envoyée depuis Google Agenda et une depuis Outlook, pour la recette de la PR D.
4. Lancer les mises en service (la PR C change le plan de Stalwart).
