# Propositions du 2026-12-25

**À valider par Francis.** Aucun code avant son accord. Une section par sujet : ce que ça donne, mon conseil, ce qu'il y a à dire. Le partage de fichiers a son propre document : [2026-12-25-partage-fichiers.md](../plans/2026-12-25-partage-fichiers.md).

| Sujet | Conseil | Quand |
|---|---|---|
| 1. Boîte `noreply@` | Effacer après 30 jours | Dès l'accord |
| 2. Inviter depuis l'Agenda, changer une date d'une série | Les deux, la date d'abord | Dès l'accord ; invitations après la migration du mail |
| 3. Notifications sur téléphone | Oui, par le web, sans texte du message | Après le VPS |
| 4. Relève de Gmail et d'Outlook | Attendre : les renvois suffisent | Si les renvois gênent |
| 5. Relais d'envoi | Attendre l'essai du VPS | Après l'essai |
| 6. Copie des sauvegardes hors du site | Déjà réglé par D-111 ; une seconde copie en option | Avec le VPS |

## 1. Boîte `noreply@`

Les codes de confirmation des redirections partent de `noreply@`. Cette boîte reçoit les avis de non-remise et les réponses envoyées par erreur. Personne ne la lit, et rien n'y est jamais effacé : elle garde donc des adresses et des textes sans raison.

- **Proposé** : effacement automatique de tout message de plus de 30 jours, brouillons et envois compris. 30 jours suffisent pour comprendre pourquoi un code n'est pas arrivé.
- Autres : 7 jours (moins de traces, mais un problème signalé tard ne s'explique plus) ; refuser tout courrier (un avis de non-remise serait alors perdu).
- Travail : une tâche par jour, avec un jeton du compte de service limité au mail de cette boîte (le compte, lui, peut modifier les adresses des autres : D-105). Les sauvegardes gardent les messages effacés jusqu'à leur propre expiration.

**À dire** : 30 jours, d'accord ?

## 2. Agenda : une seule date d'une série, puis inviter

### Changer ou supprimer une seule date (modifie D-103)

- À l'enregistrement et à la suppression, l'appli demande : **« Cette date »** ou **« Toute la série »**.
- « Cette date et les suivantes » n'est pas proposé au début : il faut couper la série en deux, et les autres applis le font chacune à leur façon.
- Le format standard le prévoit (`RECURRENCE-ID`, `EXDATE`), et NewGate affiche déjà ces exceptions quand elles viennent d'ailleurs. À prouver : une date changée ici s'affiche bien sur iPhone, Android et Thunderbird, et l'inverse.
- Suite : répondre à une invitation pour une seule date deviendrait possible (D-110 l'affiche sans action).

### Inviter des gens

- Champ « Invités » dans un événement. Rien ne part sans un clic sur **« Envoyer les invitations »**, qui nomme les destinataires, comme pour les réponses (D-110).
- Les réponses reçues par mail mettent à jour la liste des invités, seulement si l'expéditeur est bien l'invité.
- Un changement d'heure ou une annulation propose de prévenir les invités.
- 20 participants au plus, organisateur compris, limite déjà mesurée (fait 58). Le plafond d'envoi du mail s'applique.
- Pas de « voir les disponibilités » : il faudrait rouvrir la planification de Stalwart, coupée pour l'isolation (D-59).
- **À faire après la migration du mail** : une invitation qui tombe en indésirable est pire qu'un message perdu, car on croit la personne prévenue.

**À dire** : d'accord pour changer une seule date maintenant, et les invitations après la migration ?

## 3. Notifications sur téléphone

| Voie | Pour | Contre |
|---|---|---|
| **Le web** (Web Push) | Pas d'appli à publier ; marche sur Android et ordinateur, et sur iPhone depuis iOS 16.4 | Sur iPhone, il faut d'abord ajouter NewGate à l'écran d'accueil, puis accepter ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados)) |
| Applis natives | Plus fiables, widgets, partage depuis d'autres applis | Deux applis à écrire, publier et maintenir |
| Rien de neuf | L'appli Mail du téléphone reçoit déjà le courrier en IMAP, et son agenda rappelle les événements | Rien pour les fichiers partagés, ni pour qui n'utilise que NewGate |

**Proposé : le web.** NewGate deviendrait installable (icône, plein écran), utile même sans notification.

- **Ce qui sort de chez nous** : une notification passe par les serveurs d'Apple, de Google ou de Mozilla. Son contenu est chiffré, mais eux savent quand un appareil en reçoit une. Réglage proposé : « Nouveau message », sans expéditeur ni objet, sauf si la personne choisit d'en voir plus.
- **Réseau** : `core` devrait joindre ces serveurs, et eux seuls. C'est une nouvelle sortie, donc une exception à D-71, avec son modèle de menace.
- **VPN** : la notification arrive même hors du VPN, mais l'ouvrir demande d'y être connecté.

**À dire** : le web, et « Nouveau message » sans détail par défaut ?

## 4. Relève continue de Gmail et d'Outlook

Aujourd'hui, un renvoi automatique réglé chez Google et Microsoft apporte déjà les nouveaux messages. L'import `.mbox` apporte les anciens. La relève ajouterait : répondre avec l'ancienne adresse, voir ce qui est classé en indésirable là-bas, garder les deux côtés synchronisés.

| | Gmail | Outlook.com |
|---|---|---|
| Mot de passe simple | Non recommandé | Refusé depuis plusieurs années pour l'IMAP |
| Déclarer une appli | Oui. L'accès IMAP est classé « restreint » ([Google](https://support.google.com/cloud/answer/13464325)) | Oui |
| Pour Francis seul | Un projet en **mode personnel** limite l'accès au compte qui l'a créé, sans plafond d'utilisateurs ni expiration au bout de 7 jours ([Google](https://support.google.com/cloud/answer/15549945)) | Possible ; des retours d'utilisateurs décrivent des échecs selon les comptes, à essayer d'abord |
| Pour d'autres personnes | 100 au plus sans vérification. Au-delà, vérification, et évaluation de sécurité à refaire tous les 12 mois si les données passent par un serveur ([Google](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)) | À instruire |

- **Le risque** : NewGate garderait une clé qui ouvre toute l'ancienne boîte. Volée, elle donne aussi accès aux mots de passe oubliés d'autres sites. Il faudrait la chiffrer avec une clé hors de la base, et une sortie Internet pour un processus à part (contre D-71 aujourd'hui).
- **Conseil : ne pas le faire maintenant.** Beaucoup de risque pour un gain faible tant que le renvoi marche. À rouvrir si des messages manquent, ou s'il devient pénible de ne pas pouvoir répondre avec l'ancienne adresse.

**À dire** : d'accord pour attendre ?

## 5. Relais d'envoi

Un relais remet le courrier à notre place, avec sa propre réputation. Il **lit** tout ce qui part, et il faut le payer au-delà d'un petit volume.

- **Rien à choisir avant le jour 1 du VPS** : nouvelle adresse IP, et essais vers Gmail et Outlook. Si les messages arrivent, pas de relais.
- Le réglage existe déjà (`mail.outbound`, D-73) : passer au relais ne demande pas de code.
- Si l'envoi direct échoue :

| Candidat | Gratuit, d'après des comparateurs | À noter |
|---|---|---|
| OVH, avec le compte mail du domaine | Compris dans l'offre déjà payée, dans ses limites | Déjà en essai ; aucun tiers nouveau si le VPS y est aussi |
| Scaleway TEM (France) | 300 par mois, puis environ 0,25 € les 1 000 | Pensé pour des mails d'applications : vérifier que des mails personnels sont admis |
| Brevo (France) | 300 par jour | Même réserve |
| Mailjet (France, groupe Sinch) | 6 000 par mois, 200 par jour | Même réserve |

**Prix à confirmer** : je n'ai pas pu lire les pages officielles de Scaleway et de Brevo, et les comparateurs se contredisent. Pour les trois derniers, il faut aussi un contrat de sous-traitance (RGPD) avant d'y faire passer le courrier de quelqu'un d'autre.

- **Conseil** : l'envoi direct, sinon OVH. Seulement pour les destinataires qui refusent, si c'est possible (à vérifier dans Stalwart).

**À dire** : rien avant l'essai.

## 6. Copie des sauvegardes hors du site

D-111 le règle déjà : une fois NewGate sur le VPS, la copie part vers l'ordinateur du domicile, chiffrée et en ajout seulement. Un incendie d'un côté laisse l'autre.

**Ce qui reste fragile** : l'ordinateur du domicile est souvent éteint, et une seule copie peut s'abîmer sans qu'on le voie.

- **Proposé, sans achat** : une alerte si la dernière copie a plus de 3 jours, une vérification des données chaque mois, et une restauration complète essayée deux fois par an (`pnpm ops:rehearse` le fait déjà sur des données d'essai).
- **En option** : une seconde copie chez un autre hébergeur européen. Repère : une Storage Box de Hetzner coûte à partir de 3,20 € HT par mois ([Hetzner](https://www.hetzner.com/storage/storage-box/)) ; la taille exacte à ce prix est à confirmer, sans doute 1 To. Chiffrée avant l'envoi, donc illisible pour lui.
- **La clé de chiffrement** doit exister ailleurs que sur les deux machines : sur papier, ou dans le gestionnaire de mots de passe de Francis. Sans elle, aucune copie ne sert.

**À dire** : la seconde copie, oui ou non ? Et où est la clé aujourd'hui ?
