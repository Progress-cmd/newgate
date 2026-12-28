# Sécurité du mail (Stalwart, webmail)

> Phase 2.2 (`modules/mail`, nouveau `modules/email`, image `newgate-stalwart`, hôte `content`, ports 25, 465, 587, 993). Décisions D-22, D-27, D-46, D-59 à D-82. Faits de Stalwart : `docs/notes/stalwart-1.2.md` (faits 15 à 38). Modèle STRIDE rédigé avant le code à partir du cadrage de l'agent `securite` (2026-12-10, `docs/notes/cadrage-2.2-mail.md`). Mise à jour : 2026-12-12 (serveur, clients et webmail, tâches 5 à 14 ; revue `securite` du webmail ; réseau et certificat, tâche 15).

## Verdict sur le plan

**OK avec réserves.** Les trois points bloquants du cadrage sont tranchés : exposition et sorties (D-72, D-73), isolation du rendu HTML par une origine dédiée (D-77), façade REST plutôt qu'un passe-plat JMAP (D-76). Réserves :

- **Plafonds d'envoi** : appliqués par compte dans Stalwart (faits 21 et 30), mais posés au déploiement : un changement d'offre n'agit qu'au suivant. Un compte non déclaré a les plafonds les plus bas. Acceptable pour l'instance personnelle, bloquant pour le SaaS (M1).
- **Domaine récent** : DMARC est publié en `p=none` au départ. Tant qu'il n'est pas durci, un serveur externe peut prétendre écrire depuis notre domaine, y compris à nos propres utilisateurs (M6).
- **Cycle de vie** : `account.sh disable` coupe IMAP et SMTP (D-119) ; la désactivation dans Keycloak seul est rattrapée toutes les 15 minutes. Préalable à tout utilisateur tiers (déjà noté pour le DAV).

## Ce qu'on protège

- **Le contenu des boîtes** : messages, pièces jointes, dossiers, drapeaux, adresses de correspondants. Données personnelles au sens du RGPD, souvent sensibles.
- **L'identité d'envoi** : les domaines de l'instance et leurs clés DKIM. Un message signé par notre DKIM engage le domaine ; une usurpation détruit la réputation de l'IP et du domaine.
- **L'origine de l'appli** : aucun contenu de message ne doit s'y exécuter, ni y lire les jetons (en mémoire, D-38).
- **L'adresse IP et la vie privée du lecteur** : pas de requête vers l'expéditeur à la lecture (images, CSS, préchargements) sans son accord.
- **Les secrets** : clés DKIM, mots de passe d'application « mail », clé ES256 de l'émetteur (inchangée), administrateur éphémère.
- **La disponibilité et la réputation** : pas de relais ouvert, pas d'envoi massif, pas de rebonds vers des tiers.

## Acteurs

- **Francis**, utilisateur légitime : navigateur, Gmail pour Android, Outlook mobile, Thunderbird.
- **Bob** (autre tenant) et **Carol** (même tenant) : authentifiés, curieux ou malveillants.
- **Expéditeur externe malveillant** : HTML piégé, pièces jointes dangereuses, usurpation de notre domaine, spam.
- **Voleur d'un mot de passe d'application** : appareil perdu, client compromis.
- **Internet** (après D-72) : balayage des ports, force brute sur IMAP et SMTP, en-têtes PROXY forgés.
- **Domaine piège** : MX vers une adresse interne (SSRF).

```
 Navigateur (SPA)          Gmail, Outlook, Thunderbird        Internet (MTA)
    | HTTPS app/api            | 993, 465, 587                    | 25
    |  + iframe content        |                                  |
 ===|======== Traefik : HTTP (app, content) ; TCP + PROXY v2 (mail) ======
    v                          v                                  v
  core ── groupware (JMAP, jeton dérivé `mail`) ──> Stalwart ── mail-out ──> Unbound, MTA distants
  (email : façade, assainissement,                    (IMAP, SMTP, DKIM, antispam)
   tickets de l'origine de contenu)
```

## F1 : webmail → `core`

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Appel avec le jeton d'un autre tenant, ou identifiant d'un autre compte | `ctx` vient du jeton ; `accountId` posé par `mail` ; Bob et Carol → 404 au même corps qu'un identifiant inexistant | `isolation.int.test.ts` du module `email` |
| S | Envoi « en tant que » une autre adresse | `From` construit par `core` depuis une identité du compte (alias compris) ; enveloppe contrôlée par Stalwart (fait 18) | `email.int.test.ts` : identité étrangère → `/problems/forbidden-sender` |
| T | Dossier supprimé avec ses messages, ou dossier standard renommé | `onDestroyRemoveEmails: false` : Stalwart refuse un dossier non vide ; un message rangé là pendant la suppression est remis dans la boîte de réception ; dossiers standards protégés par la façade | `email.int.test.ts` : 409 `mailbox-not-empty`, `mailbox-protected` |
| I | Texte cherché, personne cherchée ou nom de dossier dans les journaux ou l'historique du navigateur | Requête journalisée sans sa partie `?…` ; dans la page, texte et filtres restent dans l'état de l'historique, jamais dans l'adresse ; la recherche se fait dans le seul compte de l'utilisateur | `email.int.test.ts` de `core` ; recherche de Bob vide dans `isolation.int.test.ts` |
| T | Réponse ou transfert qui injecte du HTML cité dans l'origine de l'appli | Rédaction en texte brut en 2.2 ; plus tard, HTML régénéré depuis le modèle de l'éditeur, jamais collé (D-76) | `mail.test.tsx` : message cité affiché comme texte |
| S | Un expéditeur (ou un utilisateur, par IMAP `APPEND`) écrit lui-même un en-tête `Authentication-Results` favorable | Seul le premier en-tête est lu ; il n'est de Stalwart que pour un message entré par le port 25. Valeurs entre guillemets et en-têtes de plus de 8 Kio jamais crus ; sans politique DMARC, un sous-domaine ne répond pas de son domaine parent. Un utilisateur ne peut se tromper ainsi que lui-même | `sender-check.test.ts`, `content.int.test.ts` |
| D | Un message piégé arrête ou gèle `core`, donc tous les tenants (mémoire du worker, expression rationnelle, images lourdes) | Worker isolé dont aucune erreur n'atteint `core` ; en-têtes lus en temps linéaire et bornés ; messages ouverts à tour de rôle, un par utilisateur et 4 en tout, 8 demandes au plus par utilisateur, 429 au-delà | `sanitize.test.ts`, `gate.test.ts`, `content.int.test.ts` |
| D | Message aux en-têtes ou aux parties démesurés qui rend un dossier illisible, ou qu'on ne peut plus supprimer | Liste relue par petits groupes, aperçu seul au-delà des bornes, suppression sans lire le corps | `content.int.test.ts` |
| I | Objet, adresse ou corps dans les journaux | Redaction dans `core` ; outbox sans contenu (D-31) | Tâche 10 : marqueurs absents des journaux |
| D | Recherches en rafale, chacune sur toute la boîte | 120 par minute et par utilisateur, 200 caractères ; de même pour une personne cherchée, et pour des filtres sans dossier ; aucun comptage du total, la lecture s'arrête à la page demandée | `email.int.test.ts` de `core` : 429 |
| T | Message présent dans deux dossiers (copie IMAP) détruit depuis la Corbeille | Il n'est retiré que de la Corbeille | `email.int.test.ts` |
| D | Envois en rafale par le webmail | Limitation par utilisateur (D-51 ; 300 par minute, pour les écritures seulement) et plafonds de D-78 | `limits.int.test.ts` |

### Import d'anciennes boîtes (D-106)

Le fichier vient de l'utilisateur, mais ses messages viennent de n'importe qui.

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Un message importé porte un en-tête `Authentication-Results` (celui de Gmail, ou un faux) que NewGate prendrait pour le sien : usurpation présentée comme vérifiée, ou fausse alerte | Un message importé est marqué comme tel, et son expéditeur n'est jamais dit vérifié : en-têtes de NewGate posés au-dessus des siens, seul le premier compte | `imports.int.test.ts` : « marks the sender as not verified » |
| E | Script, pistage ou pièce piégée dans un message importé | Même chemin d'affichage que tout message (F5) : aucun dossier n'est de confiance | Tests de F5 |
| T | Un import qui redirige, répond ou envoie | `Email/import` ne passe ni par les règles, ni par l'envoi | Fait 46 |
| T | Un message rangé dans plusieurs dossiers détruit en vidant la Corbeille, ou sorti de tous ses dossiers par un déplacement | Il ne quitte que le dossier regardé ; vider ne détruit que ce qui n'est nulle part ailleurs | `email.int.test.ts` : « un message dans plusieurs dossiers » |
| D | Disque rempli : la base, et plus encore ses journaux, copiés toutes les 5 minutes | Droit d'usage `mailImportMb`, un import et un lot à la fois par personne, 5 Gio par heure, 3 lots à la fois dans `core` et un débit minimal ; chaque message compte au moins 4 Kio, même celui qui n'est pas créé ; place libre à vérifier avant un gros import (PR D) | `imports.int.test.ts` : « stops at the volume allowed », « too much in an hour » ; mesures dans `docs/notes/stalwart-1.2.md` |
| D | Un message importé puis perdu : purge de la Corbeille qui détruit aussi la copie rangée ailleurs, copie comptée « déjà là » alors qu'elle va être purgée, annulation qui détruit un message déplacé, ou panne au milieu d'un lot | Corbeille et Indésirables refusés avec un autre dossier, et ignorés parmi les messages déjà là ; destruction seulement si rien n'a changé depuis la lecture (`ifInState`) ; chaque message est noté avant d'être demandé à Stalwart, puis recherché après une panne | Fait 49 ; `imports.int.test.ts` |
| D | Fichier fabriqué pour bloquer le navigateur (ligne sans fin, millions de libellés) | Lecture en flux, bornes par message (49 Mo), par en-tête (256 Kio) et par nombre de libellés (250) | `mbox.test.ts` ; `import-plan.test.ts` : « endless labels » |
| I | Objets, adresses ou libellés dans les journaux ou l'outbox | Compteurs et identifiants seulement ; en base, une empreinte et des identifiants | `apps/core/test/email.int.test.ts` ; `imports.int.test.ts` : « keeps no subject » |
| E | Import, bilan ou annulation d'un autre compte | RLS forcée ; Bob et Carol → 404, avec le corps d'un import inconnu | `apps/core/test/email.int.test.ts` ; `imports.int.test.ts` |

## F2 : `core` → Stalwart (JMAP Mail)

| | Menace | Parade | Preuve |
|---|---|---|---|
| E | Appel JMAP qui atteint un autre compte par une référence (`#accountId`, `#fromAccountId`, `#toAccountId`) ou un `blobId` étranger | Garde `mail` en liste fermée de méthodes et d'arguments ; références refusées ; blobs du seul compte | Tâche 7 : appels refusés avant l'envoi |
| E | Partage d'une boîte (`Mailbox/set shareWith`, `SETACL`) | Permissions ACL retirées du rôle `user` ; garde | Tâche 7 : `SETACL` → `NO` ; `shareWith` refusé |
| I | Téléchargement d'une pièce d'un autre compte | `downloadBlob` sur le compte du jeton seulement | `isolation.int.test.ts` |

### Adresses et redirections (D-105)

Adresses et redirections sont en place côté serveur, fermées tant que `mail.openTo` est vide. Un bandeau signale toute redirection active à chaque ouverture de Mail.

| | Menace | Parade | Preuve |
|---|---|---|---|
| E | Compte de service des adresses détourné : lire le mail d'autrui, créer un compte ou un domaine, poser un mot de passe | Refusé par Stalwart : le compte n'a que le rôle `user`, plus lire et modifier un compte | Fait 41 |
| D, E | Le même compte bloque quelqu'un en changeant son rôle, ou lui donne ses propres droits | Stalwart le permet : `core` n'envoie que des alias ; jeton `full` de 60 s signé pour ce seul compte | `address-directory.test.ts` : seul `aliases` est envoyé ; `token-issuer.test.ts` : aucun jeton ordinaire pour ce compte |
| E | Un utilisateur se donne l'adresse d'un autre | Un compte ordinaire ne modifie aucun compte, même avec la portée `full` ; un alias pris est refusé | Faits 40 et 41 |
| E | Voir ou retirer l'adresse d'un autre, du même tenant ou non | RLS et utilisateur du jeton : 404, comme pour un identifiant inexistant | `app-passwords.int.test.ts` de `core` |
| S | Prendre `postmaster`, `admin`… et obtenir un certificat du domaine | Noms réservés, seulement par `instance.yaml` | `address.test.ts` |
| S | Reprendre l'adresse retirée d'un autre et recevoir ses réinitialisations de mot de passe | Elle reste réservée à son ancien titulaire ; de même pour une adresse sortie d'`instance.yaml`, notée à chaque déploiement | `addresses.int.test.ts` |
| I | Deviner les adresses existantes en essayant d'en créer | Même réponse qu'elle soit prise, réservée ou gérée par le serveur ; 20 essais par heure | `app-passwords.int.test.ts` de `core` |
| D | Un déploiement efface les adresses créées, ou en donne une à quelqu'un d'autre | `deploy.sh` réunit `instance.yaml` et la base ; un conflit l'arrête avant de toucher au mail | `mail-addresses.int.test.ts` ; `addresses.int.test.ts` de `tools/compat/mail` ; répétition de restauration |
| I | Redirection cachée, posée avec un appareil volé | Impossible avec un mot de passe d'application ; dans l'appli, connexion récente, code envoyé à la destination par le compte de service (la personne ne le voit donc jamais dans ses envois), avis posé dans la boîte sans passer par l'envoi, repris s'il a manqué ; bandeau dans Mail tant qu'elle est active | Fait 42 ; `redirects.int.test.ts`, `addresses-page.test.tsx` |
| S | Message qui usurpe notre domaine, « blanchi » par la redirection : il repartirait de notre serveur | Condition `dmarc=fail` dans chaque règle : il reste ici | Fait 43 ; `exchange.int.test.ts`, avec la règle même du module |
| D | Redirection en boucle, ou envoi massif par redirection | Stalwart arrête les boucles ; le plafond d'envoi ne compte pas les redirections, un débit de 100 par heure et par compte les retient sans les perdre | Fait 44 |
| D | Destination qui refuse : message perdu sans avis | Copie gardée d'office ; sinon le message va à la corbeille. Un refus tardif revient à l'adresse technique, jamais redirigée | Fait 43 ; `redirects.int.test.ts`, `exchange.int.test.ts` |
| S | Code deviné, rejoué, ou envoyé en masse à un inconnu | 8 chiffres, 30 minutes, 5 essais, empreinte liée à la redirection ; 10 demandes par heure et par personne, 5 codes par heure, par destination et par tenant (compté seulement quand un code part) ; compte de service plafonné à 500 envois par jour, et un refus de Stalwart se dit | `app-passwords.int.test.ts` |
| E | Règle qui survit à une suspension, un retrait ou une restauration : redirection invisible | Chaque lecture des adresses remet Stalwart en accord avec la base ; l'état du compte est relu après chaque écriture de règle, et tout est retiré s'il est suspendu | `redirects.int.test.ts` |
| I | Adresse, destination ou code dans les journaux | Dans le corps des requêtes, jamais dans le chemin | `app-passwords.int.test.ts` |

### Suite de Mail (D-107 à D-110)

Écrit avant le code. La colonne « Preuve » est l'essai à écrire dans chaque PR.

| | Menace | Parade | Preuve |
|---|---|---|---|
| T, E | HTML piégé collé dans l'éditeur ou envoyé droit à l'API : script dans la page de l'expéditeur, ou message piégé signé par notre domaine | Le schéma de l'éditeur ne garde que ce qu'il connaît ; `core` refait le tri dans le fil isolé (liste blanche, seul attribut `href`) ; l'affichage reste sur l'origine de contenu (D-77) | `compose-html.test.ts` : corpus hostile de D-77 rejoué sur la rédaction |
| T | Brouillon ou signature relus dans l'éditeur, donc dans l'origine de l'appli : le seul endroit où un HTML de message y entre | Même tri à la relecture ; l'éditeur construit le contenu par son schéma, jamais par `innerHTML` ; CSP inchangée | `mail.e2e.ts` : brouillons hostiles déposés en IMAP, puis ouverts : ni script, ni balise inconnue, ni requête vers l'extérieur |
| S | Texte simple et texte mis en forme différents, pour tromper un filtre ou un lecteur | Texte simple tiré du HTML par `core`, jamais reçu | `compose-html.test.ts` |
| S | Lien dont le texte montre une autre adresse | L'expéditeur est l'utilisateur ; l'éditeur montre la vraie adresse du lien avant l'envoi | `rich-text.test.tsx` |
| I | Signature d'une autre personne lue ou changée | RLS et utilisateur du jeton : 404 | `isolation.int.test.ts`, `signatures.int.test.ts` |
| D | Conversation géante, ou fabriquée par `References` pour glisser un message dans un échange | 100 messages au plus, contenu chargé au dépliage ; chaque message garde son expéditeur et son avertissement d'authentification | `conversations.int.test.ts` : échange de 500 messages, faux message dans un échange ; `conversations.test.tsx` : inconnu nommé « moi » |
| T | Action sur une conversation qui emporte un message jamais vu | L'action porte la liste des messages affichés | `conversations.int.test.ts`, `conversations.test.tsx` |
| I | La réponse d'absence dit à un inconnu que l'adresse existe et que la personne est partie | Choix de la personne, dit à l'écran ; jamais aux indésirables ; objet obligatoire, donc jamais celui du message reçu. La réponse reprend seulement le nom, l'adresse et les identifiants que l'expéditeur a lui-même donnés | Fait 52 ; `absence.test.tsx` |
| D | Expéditeur usurpé : la réponse part chez une victime ; ou réponses en boucle | Une réponse par personne et par 30 jours, enveloppe vide, `Auto-Submitted` ; 100 réponses par heure et par domaine destinataire, pour tout le serveur : Stalwart ne permet pas de débit par compte (fait 56) ; la mémoire s'efface quand l'absence ou une redirection change, d'où 20 enregistrements par heure, en plus des limites des redirections. Aucun plafond pour l'ensemble des domaines (backlog) | Faits 52, 56 et 57 : `tools/compat/mail/absence.int.test.ts` |
| E | Absence qui survit à une suspension, hors du plafond d'envoi | `mail-suspend` l'arrête, après les redirections et même si elles échouent ; l'état du compte est relu après chaque écriture, réussie ou non | `modules/mail/test/absence.int.test.ts` |
| E | Mot de passe d'application volé qui active une absence ou un script | Aucun droit JMAP ni Sieve pour ces mots de passe (D-75) | `tools/compat/mail/absence.int.test.ts` |
| S | Invitation d'un faux organisateur : l'expéditeur du message n'est pas l'organisateur | Les deux sont affichés s'ils diffèrent ; l'avertissement d'authentification reste visible ; la réponse montre son destinataire avant l'envoi, et ce destinataire vient du message gardé, jamais de l'appel ; un fichier à deux organisateurs est refusé ; si le mail et l'agenda lisent deux organisateurs différents, aucune action n'est proposée ; un fichier qui peut se lire de deux façons (retour chariot isolé, nom de ligne mal écrit, composants mal refermés) n'a pas de carte | `modules/email/test/invitations.int.test.ts`, `invitation-card.test.tsx`, `mail.e2e.ts` |
| T | Invitation qui reprend l'identifiant d'un événement existant pour le modifier ou l'effacer | Seul un événement venu d'une invitation du même organisateur peut changer, avec un clic et une version plus récente. Limite : un événement retiré ne laisse pas de trace, donc une ancienne invitation peut être acceptée de nouveau, par un clic | `modules/calendar/test/invitations.int.test.ts` |
| I | Réponse envoyée sans le vouloir, qui confirme l'adresse à un spammeur | Rien sans clic ; aucune carte dans les indésirables ; la même réponse ne part pas deux fois de suite | `modules/email/test/invitations.int.test.ts`, `invitation-card.test.tsx` |
| T, D | Fichier d'invitation piégé (texte, liens, répétition sans fin, taille) | Lu comme un import (D-64) : bornes, texte seulement, aucune adresse appelée ; un seul événement par invitation ; 1 Mio au plus ; alertes de l'organisateur retirées ; 120 appels par minute ; la réponse est écrite à neuf, chaque valeur reprise a une forme et une longueur fixées | `modules/calendar/test/invitations.int.test.ts`, `apps/core/test/calendar.int.test.ts` (taille, débit), `modules/email/src/domain/invitation.test.ts` (fuseau piégé), corpus `tools/compat/invitations` |

## F3 : clients IMAP et SMTP → Stalwart

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Mot de passe Keycloak ou jeton Keycloak (`OAUTHBEARER`) sur IMAP ou SMTP | Seuls les mots de passe d'application ouvrent IMAP et SMTP | Tâche 7 |
| S | Mot de passe DAV de la 2.1 qui ouvre le mail | Profils séparés (D-75) | Tâche 7 : IMAP `NO`, SMTP AUTH refusé |
| S | Force brute | Bannissement par IP réelle (PROXY v2, confiance limitée à Traefik en /32) ; mots de passe longs tirés par Stalwart | `rehearsal/mail.ts` : adresse réelle dans `Received`, en-tête PROXY forgé jamais cru, depuis le réseau partagé comme depuis celui de Traefik |
| S | Usurpation de l'expéditeur en SMTP authentifié | `must-match-sender` ou équivalent (fait 19) | Tâche 9 : `MAIL FROM` ou `From` de Bob → refusé, file vide |
| E | Mot de passe volé utilisé pour JMAP, Sieve (redirection cachée) ou POP3 | Ni JMAP, ni Sieve, ni POP3 pour un mot de passe d'application (D-75) | Tâche 7 |
| R | Révocation sans effet sur une session ouverte | Révocation qui ferme les sessions `IDLE` (fait 20) | Tâche 7 |
| I | Authentification en clair | 465 et 993 en TLS implicite ; 587 exige STARTTLS avant AUTH ; ni 110, ni 143 | Tâche 9 : AUTH sans TLS → refusé |
| D | Envoi massif avec un mot de passe volé | Plafonds par compte en destinataires et par message, appliqués dans Stalwart (D-78, faits 21 et 30), communs à toutes les adresses du compte ; `admin mail-suspend` détruit les mots de passe d'application tout de suite | `tools/compat/mail/limits.int.test.ts` ; `modules/mail/test/clients.int.test.ts` (suspension) |

## F4 : SMTP entre serveurs

| | Menace | Parade | Preuve |
|---|---|---|---|
| S | Relais ouvert | Aucun `allowRelaying` ; la confiance PROXY n'est pas une confiance de relais | Tâche 9 : port 25 sans AUTH, `RCPT` externe → `550` |
| S | Message externe qui prétend venir de notre domaine | SPF, DKIM, DMARC vérifiés, rejet pendant la session | Tâche 9 → `5xx` |
| I | Rebonds vers des adresses usurpées (backscatter) | Destinataire inconnu rejeté au `RCPT` ; aucun rebond après acceptation pour un refus de contenu | Tâche 9 : aucun rebond |
| T | Rétrogradation TLS en sortie | MTA-STS et DANE appliqués quand le destinataire les publie ; résolveur validant DNSSEC (Unbound) | `resolver.int.test.ts` ; résidu ci-dessous après un redémarrage de l'hôte |
| E | SSRF : MX vers `127.0.0.1`, un réseau privé ou `groupware` | Stalwart ne refuse pas lui-même une adresse privée (fait 22). Deux barrières : Unbound retire les adresses privées des réponses publiques ; le pare-feu de l'hôte les refuse, adresse écrite en clair comprise | `resolver.int.test.ts` : rien livré, aucune connexion vue par le témoin ; `mail-firewall.test.ts` : règles essayées dans un réseau isolé |
| D | Messages énormes ou imbriqués | Taille plafonnée (50 Mio) ; nombre de parties et profondeur MIME non réglables dans Stalwart 1.2.4 | Plan (taille) ; résidu accepté ci-dessous |
| I | Code téléchargé à l'exécution (règles antispam, ASN) | Règles épinglées dans l'image ; ASN désactivé ; sortie limitée (D-73) | Tâches 2 (fait 24) et 3 |

Entrée : TLS opportuniste (un MX public ne peut pas l'exiger, RFC 3207). Pièces jointes dangereuses : extensions refusées ; pas d'antivirus en 2.2.

### Sauvegarde du mail

| | Menace | Parade | Preuve |
|---|---|---|---|
| D | Messages acceptés puis perdus avec le disque | Journaux de Postgres copiés toutes les 5 minutes vers une autre machine (D-82) ; `deploy.sh` refuse de démarrer sans la minuterie ; une copie en échec fait échouer l'unité, et la sonde se tait | `wal.test.ts` ; répétition : message arrivé après la copie complète, retrouvé |
| T | Un intrus sur le serveur efface aussi les sauvegardes | Dépôt en ajout seulement, ménage depuis la machine qui reçoit | Réglage de l'hôte, hors de la répétition |
| I | Les journaux contiennent messages, clés DKIM privées et vérificateurs de mots de passe | Dépôt restic chiffré ; `wal/` en 700, au propriétaire de la base, comme `postgres/` | `deploy.test.ts` (mode) |

## F5 : affichage des messages

| | Menace | Parade | Preuve |
|---|---|---|---|
| E | Script dans un message (XSS, mXSS) qui atteint l'appli | Origine de contenu distincte ; iframe `sandbox` sans `allow-scripts` ni `allow-same-origin` ; CSP `sandbox` et `default-src 'none'` sur l'origine de contenu ; assainissement serveur par DOMPurify sur jsdom | `sanitize.test.ts` : corpus de vecteurs ; `mail.e2e.ts` : aucun script exécuté |
| I | Pistage à la lecture (`<img>`, `background:url`, `@import`, `dns-prefetch`, `meta refresh`, `ping`) | Images distantes bloquées (`img-src data:`) ; CSS analysé sans `url()` ni `@import` ; balises et attributs interdits | `mail.e2e.ts` : zéro requête hors de l'instance |
| I | Opt-in des images qui fuit cookies ou `Referer` | Chargement direct sur l'origine de contenu, `Referrer-Policy: no-referrer`, aucun cookie sur cette origine | `email.int.test.ts` de `core` |
| S | Hameçonnage par nom affiché ou domaine international trompeur | Adresse réelle affichée à côté du nom, et dans la liste quand le nom imite une adresse ; domaine hors alphabet latin montré en punycode ; caractères invisibles ou inversant la lecture remplacés ; bandeau si l'authentification a échoué, ou si le domaine ne publie aucun contrôle | `content.int.test.ts`, `mail.test.tsx` |
| T | `cid:` qui désigne la partie d'un autre message | Réécriture vers une partie du même message, ticket lié à la partie | `sanitize.test.ts` |
| E | Pièce jointe HTML ou SVG ouverte dans une origine sensible | Servie par l'origine de contenu, `attachment`, `application/octet-stream`, `nosniff`, `CSP: sandbox` ; images raster seules en ligne | `content.int.test.ts` |
| D | Assainissement qui bloque `core` (message énorme, imbrication) | `worker_thread` borné (2 s, 192 Mio) ; texte seul au-delà de 2 Mio ; un message refusé n'est pas rejoué pendant 5 min. Sous charge, l'attente s'ajoute (voir F1) | `sanitize.test.ts` |
| S | Ticket volé | Droit au porteur (D-46) : 5 min, limité à un message et à une partie du compte qui l'a reçu, compte revérifié à l'ouverture, jamais journalisé ; clé propre au processus (une seule instance de `core`, D-51) | `tickets.test.ts`, `content.int.test.ts` |

Tous les dossiers sont non fiables, Brouillons et Envoyés compris : un `APPEND` IMAP y dépose n'importe quoi.

## Isolation multi-tenant : synthèse

Stalwart n'a pas de tenants : domaines, alias et ACL sont globaux. L'isolation repose sur :
1. des adresses uniques sur l'instance, posées par le plan (mode récupération, D-74) ou, pour les tenants de `mail.openTo`, par le compte de service des adresses (D-105) ; unicité tenue par la base et par Stalwart ;
2. `Identity` limitée aux adresses du compte, `From` imposé par `core`, enveloppe contrôlée par Stalwart ;
3. ni ACL IMAP, ni `shareWith`, ni espace partagé ;
4. la garde JMAP de `mail` (liste fermée, références refusées) ;
5. une suite d'isolation rejouée à chaque montée de version de Stalwart (D-79).

## Risques résiduels acceptés

| Risque | Justification | Jusqu'à quand |
|---|---|---|
| TLS opportuniste en entrée sur le port 25 | Imposé par l'interopérabilité (RFC 3207) | Permanent |
| Pas d'antivirus | ClamAV coûte environ 1,2 Gio et une sortie réseau de plus ; extensions dangereuses refusées | Avant tout utilisateur tiers |
| Opt-in des images : l'expéditeur voit l'IP du lecteur | Choix explicite par message, sans cookie ni `Referer` ; proxy d'images au backlog | Proxy d'images |
| Qui détient l'URL d'un contenu le lit pendant 5 minutes | Le navigateur n'envoie ni cookie ni jeton à l'origine de contenu ; l'URL ne sort pas de la page (`no-referrer`) | Permanent |
| Origine de contenu sous le même domaine enregistrable que l'appli | Suffit avec la CSP `sandbox` et sans cookie | Ouverture du SaaS : domaine distinct (D-77) |
| Un lien de message ouvre un onglet normal (`allow-popups-to-escape-sandbox`) | Sans cela, les sites ouverts ne marchent pas ; `noopener noreferrer` posé sur chaque lien | Permanent |
| Pièces envoyées et jamais rattachées à un brouillon | Bornées par la taille du message, la limite de débit et 500 Mio par heure et par personne dans `core` ; Stalwart les efface au bout d'une heure | Avant l'ouverture du SaaS |
| Mémoire du fil d'assainissement | Bornée à 192 Mio, mais la borne de Node n'est pas étanche : une allocation très rapide peut arrêter tout le processus. 20 formes de messages hostiles essayées sous Node 24, 120 essais : `core` survit toujours | Processus séparé à étudier avant l'ouverture du SaaS |
| Profondeur MIME et nombre de parties non plafonnés par Stalwart | Aucun réglage en 1.2.4 ; bornés par la taille du message et les limites internes de son analyseur | Montée de version de Stalwart |
| DANE inactif si Stalwart démarre avant Unbound (redémarrage de l'hôte) | Stalwart ne juge DNSSEC qu'à son démarrage (fait 38) ; le TLS opportuniste et MTA-STS restent | Montée de version de Stalwart |
| Stalwart compromis joint l'hôte par ses réseaux internes (base, Traefik) | Notre pare-feu ne filtre que sa sortie Internet ; l'hôte doit refuser les connexions entrantes par défaut, prérequis de `docs/ops/instance.md` | `gateway_mode_ipv4=isolated` (Docker 28) à étudier |
| Adresse publique du domicile visible dans le DNS et les en-têtes | Conséquence de l'hébergement à domicile (D-82) ; seul le port 25 y répond | Permanent |
| Un message en file au moment de la sauvegarde peut partir deux fois après une restauration | Mieux qu'un message perdu | Permanent |
| Enveloppes gardées dans les journaux de Stalwart | Nécessaires au diagnostic ; durée courte à fixer avec `juridique` | Revue `juridique` de la PR D |
| Redirections retardées par un tiers | Plus de 100 messages non indésirables par heure vers une adresse redirigée retiennent toutes celles du compte ; au bout du délai de la file, un message retenu n'est pas redirigé, mais la copie ou la corbeille le garde | Ouverture du SaaS |
| Plafond du compte de service épuisé par quelques personnes d'un tenant ouvert | Les demandes suivantes sont refusées, sans effet sur les avis ni sur les redirections en place | Ouverture du SaaS |
| Un ancien message est compté « déjà là » si un message de même `Message-ID` est dans la boîte | Qui connaît cet identifiant peut envoyer un faux avant l'import. Le bilan compte ces messages ; rien n'est effacé et le fichier d'origine reste | Permanent |
| Un message copié en IMAP par un autre logiciel garde l'`Authentication-Results` de son ancien serveur | L'import, lui, pose sa marque ; à traiter avant de conseiller une copie par IMAP | PR D de l'import |
| Trois envois au débit minimal (512 kbit/s) occupent toutes les places de lecture | Les autres reçoivent un 503 et réessaient ; terminer ou annuler ne demande pas de place | Ouverture du SaaS : une borne par tenant |
| Une réponse d'absence peut partir vers une adresse usurpée (D-109) | Pas une par message reçu, et sans citation ; Stalwart ne permet pas d'écarter `dmarc=fail` pour cette réponse | Montée de version de Stalwart |
| Boîte remplie de l'extérieur (D-120) : quelques dizaines de gros messages suffisent en offre `free`. La personne ne peut plus écrire, et son courrier attend, puis est abandonné après 3 jours | Jauge et bandeau dès 90 % ; supprimer et vider la Corbeille suffit ; aucun débit d'entrée par boîte dans le plan | Ouverture du SaaS |
| Courrier en attente d'une boîte pleine gardé dans la file de Stalwart, hors de la limite | 3 jours au plus ; pas de borne de file dans le plan : à étudier (borne de file, ou refus dès la réception) | Avant tout tiers |
| La boîte de `noreply@` reçoit du courrier que personne ne lit | Une boîte par instance, sans lecteur ; purge à prévoir | Ouverture du SaaS |

## Points ouverts

| # | Point | Gravité | Traitement prévu |
|---|---|---|---|
| M1 | Plafonds d'envoi posés au déploiement seulement : un changement d'offre attend le suivant (`mail-suspend`, lui, agit tout de suite) | Élevé (SaaS), faible (instance) | Avant l'ouverture du SaaS : application en continu |
| M6 | DMARC `p=none` au départ : un message externe au nom de notre domaine est accepté | Moyen | Durcir quand les rapports sont propres (tâche 17) |
| M3 | Désactivation dans Keycloak sans effet sur IMAP et SMTP | Élevé (tiers) | Préalable à tout utilisateur tiers |
| M4 | Rotation des clés DKIM : procédure seulement (pas de gestion DNS automatique) | Moyen | Runbook de la PR D |
| M5 | Date de dernière utilisation des mots de passe d'application (D-62), absente du code | Moyen | Selon ce que Stalwart expose (tâche 7) |
