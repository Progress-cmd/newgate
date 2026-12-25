# Couper un compte partout, et borner ce qu'une personne peut consommer

**Acceptée par Francis le 2026-12-25 (D-119).** Points A1 et A8 de [avant-ouverture.md](../securite/avant-ouverture.md), dans l'ordre de D-112. À faire avant de donner un compte à un proche.

## 1. Couper un compte (A1)

### Aujourd'hui

- Désactiver un compte dans Keycloak l'empêche de se connecter, mais ses téléphones gardent le mail, l'agenda et les contacts : ils utilisent des mots de passe d'application, que Keycloak ne connaît pas.
- `admin mail-suspend` coupe ces mots de passe, à la main, dans un autre conteneur. Il faut penser aux deux.
- NewGate sait refuser un compte marqué « désactivé » (`identity.users.status`), à chaque requête. Mais rien ne pose cette marque.

### Proposé

**Une commande**, `sudo ./account.sh disable <nom de connexion>`, et son inverse `enable`. Le script lance `admin account-disable` dans le conteneur d'administration, puis fait couper le mail par `core` :

1. compte désactivé dans Keycloak et sessions fermées ;
2. compte marqué « désactivé » dans NewGate : Fichiers, Mail, Agenda et Office refusent dès la requête suivante ;
3. mots de passe d'application détruits, redirections et réponse d'absence arrêtées, dans la foulée.

Rien n'est effacé : les messages continuent d'arriver, et les fichiers restent. Au retour, la personne recrée ses mots de passe d'application.

**Un rattrapage**, toutes les 15 minutes : un compte désactivé directement dans Keycloak est coupé partout. Une coupure ratée (Stalwart arrêté) est refaite jusqu'à réussir.

**Au changement de mot de passe** : la page « Synchronisation » dit que les appareils gardent leur accès, et propose « Tout révoquer ».

### Qui a le droit de quoi

`core` est la partie la plus exposée. Il ne doit donc pas pouvoir lire ni modifier les comptes de Keycloak.

| Étape | Qui | Droit nouveau |
|---|---|---|
| Désactiver dans Keycloak, poser la marque | Conteneur d'administration, qui a déjà l'accès à Keycloak | Écrire dans `identity` |
| Rattrapage | Le même, lancé par une minuterie du serveur, comme les sauvegardes | Aucun de plus |
| Couper le mail d'un compte marqué | `core`, seul à pouvoir signer pour Stalwart (D-69) | Aucun |

Écarté : `core` interroge Keycloak lui-même. Plus simple, sans minuterie, mais un `core` compromis lirait la liste des comptes.

### Ce que les essais prouveront

- Après la commande : API refusée, IMAP, SMTP et CalDAV refusés, éditeur Office fermé à l'enregistrement suivant, redirection arrêtée.
- Compte désactivé dans Keycloak seulement : coupé partout au passage suivant.
- Stalwart arrêté pendant la coupure : refaite à son retour.
- Un compte d'un autre client n'est jamais touché. Keycloak injoignable ou liste vide : rien n'est coupé ni rétabli.
- Le rattrapage ne rétablit jamais un compte : seule la commande le fait.

## 2. Borner ce qu'une personne consomme (A8)

Le quota de stockage se compte par organisation. Quatre voies y échappent.

| Voie | Risque | Borne proposée | Offres `free` / `pro` / `business` |
|---|---|---|---|
| Remplir, vider la corbeille, recommencer : le contenu effacé reste 48 h (D-92) | Disque plein | Volume envoyé par personne et par 24 h, extraction de ZIP et enregistrements Office compris | 10 / 200 / 500 Go |
| Dossiers et fichiers vides, sans poids | Base énorme, listes lentes | Nombre d'éléments par organisation, corbeille comprise | 20 000 / 500 000 / 5 000 000 |
| Mail, agenda et contacts : hors du quota | Disque plein | D'abord **mesurer** : compter la place de chaque boîte, l'afficher, alerter. Puis refuser à la limite | À fixer après la mesure |
| Requêtes d'agenda et de contacts en boucle depuis un appareil | Serveur ralenti | Limite par adresse sur Traefik, large (600 par minute) | La même |

- Les valeurs s'ajoutent aux droits d'usage du catalogue, comme `storageGb`. Francis est sur l'offre que son instance a choisie : ses usages normaux n'en approchent pas.
- **Mail** : essai fait (fait 60 de `docs/notes/stalwart-1.2.md`). La version libre de Stalwart mesure chaque boîte, agendas et contacts compris, et accepte une limite compte par compte. La personne voit sa place dans Mail ; `admin mail-space` liste les boîtes ; `newgate-mail-space.timer` alerte au-delà de `mail.spaceAlertGb` (20 Go par défaut).
- **Reste à décider** : la limite de chaque offre. Une boîte pleine refuse les rendez-vous et les imports, mais accepte encore le courrier, qui attend dans la file au lieu d'être livré.

## Découpage

| PR | Contenu |
|---|---|
| A (faite) | `account.sh`, `account-disable`, `account-enable`, coupure du mail par `core`, essais |
| B (faite) | Rattrapage et sa minuterie, « Tout révoquer » au changement de mot de passe |
| C (faite) | Volume par jour (`uploadGbPerDay`) et nombre d'éléments (`maxNodes`) |
| D (faite) | Place prise par le mail (mesure, affichage, alerte), limite sur `dav` |

## Questions posées (oui aux quatre)

1. D'accord pour la commande unique, avec le conteneur d'administration qui touche à Keycloak, et jamais `core` ?
2. Le mail continue d'**arriver** sur un compte coupé : d'accord ? (Autre choix : le refuser, et les expéditeurs reçoivent un avis.)
3. Rattrapage toutes les 15 minutes : d'accord ?
4. Les bornes du tableau : d'accord ?
