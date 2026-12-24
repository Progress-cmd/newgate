# Plan : importer ses anciennes boîtes (Gmail, Outlook)

> **Pour les agents** : exécuter tâche par tâche avec `superpowers:executing-plans`. Les étapes se cochent (`- [ ]`).

**État** : plan et D-106 acceptés par Francis le 2026-12-24.

**Demande** (2026-12-23) : reprendre le mail de Gmail et d'Outlook. Il y en a beaucoup, et il est trié : le tri doit survivre.

**Objectif** : retrouver dans NewGate Mail tous ses anciens messages, avec leurs dossiers, leurs dates et leur état lu ou non lu, sans rien effacer dans les anciennes boîtes.

## Ce que permettent Gmail et Outlook

Vérifié le 2026-12-24 dans les pages d'aide de Google et de Microsoft.

| | Gmail | Outlook.com |
|---|---|---|
| Export en fichier | Google Takeout : `.mbox`, avec les libellés de chaque message dans l'en-tête `X-Gmail-Labels` | `.pst` seulement, avec Outlook pour ordinateur (Windows ou Mac) |
| IMAP | Oui ; un message à plusieurs libellés apparaît dans plusieurs dossiers, donc plusieurs fois | Oui, à activer ; connexion moderne (OAuth2) obligatoire, pas de simple mot de passe |
| Classement | Libellés : un message peut en avoir plusieurs | Dossiers : un message est dans un seul |

Constaté sur un vrai export (2026-12-24) : les libellés système suivent la langue du compte (« Messages archivés », « Ouvert », « Favoris ») ; la ligne `From ` porte la date de réception ; un message de la corbeille garde ses autres libellés. Reste à voir : la découpe des grosses archives.

## Approches comparées

| Approche | Pour | Contre |
|---|---|---|
| **1. Fichier `.mbox` lu par l'appli** (retenue pour Gmail) | Aucun accès à Gmail donné à NewGate ; un message à plusieurs libellés reste **un** message, dans plusieurs dossiers ; reprise possible | L'onglet reste ouvert pendant l'import |
| **2. Thunderbird, d'une boîte à l'autre** (retenue pour Outlook) | Aucun code ; Thunderbird sait se connecter à Outlook ; dossier pour dossier | Manuel ; pour Gmail, un doublon par libellé |
| **3. NewGate se connecte à Gmail et Outlook** | Le plus simple à l'usage ; prépare la relève continue | NewGate garde l'accès à d'autres boîtes ; application à déclarer chez Microsoft ; sortie Internet nouvelle pour `core` (contre D-71) ; modèle de menace entier. À reprendre avec la relève continue |

L'import d'un `.mbox` sert aussi aux boîtes exportées par Thunderbird et par beaucoup d'autres logiciels.

## Décision D-106 (complète D-64 et D-76)

1. **Le navigateur lit le fichier** et envoie les messages par petits lots. Le `.mbox` entier n'est jamais envoyé ni gardé sur le serveur, et `core` n'analyse pas ce format.
2. **Route d'import** dans le module `email` : un message brut, ses dossiers, sa date, son état. Elle n'envoie jamais rien vers l'extérieur et ne passe ni par les règles de redirection, ni par l'antispam.
3. **Reprise sans doublon** : une empreinte par message importé (`email.import_items`). Après une coupure, on rechoisit le même fichier et l'import continue.
4. **Libellés Gmail → dossiers.** Un message à plusieurs libellés est rangé dans plusieurs dossiers, sans être copié.
5. **Annulable** : « Annuler cet import » retire les messages qu'il a ajoutés et que l'on n'a pas déplacés depuis.

## Règles

- Avant de commencer, un écran montre les libellés trouvés, leur nombre de messages et le dossier d'arrivée de chacun, modifiable. Spam et corbeille sont décochés d'office.
- Reçus, envoyés, brouillons, corbeille et indésirables vont dans les dossiers de NewGate. Lu, non lu et suivi sont repris. Les catégories de Gmail (Promotions, Réseaux sociaux…) sont ignorées. Un message sans libellé va dans « Archives ».
- Un message trop gros ou illisible est passé, compté et nommé dans le bilan. L'import continue.
- Un message importé n'est jamais présenté comme vérifié : l'en-tête d'authentification écrit par Gmail est du texte dans un fichier, pas une preuve.
- Rien n'est effacé dans Gmail ni dans Outlook. NewGate le rappelle à la fin.
- Droit d'usage `mailImportMb` par personne, pour l'offre gratuite. Un import à la fois par utilisateur.
- Ni objet, ni adresse, ni nom de dossier dans les journaux ou l'outbox.

## Écran

```
Importer des messages                                    Étape 2 sur 3
------------------------------------------------------------------------
Tous les messages, y compris Spam.mbox · 18 240 messages

[x] Boîte de réception      2 310   →  Boîte de réception
[x] Envoyés                 4 120   →  Envoyés
[x] Travail/Factures          312   →  Travail/Factures  (à créer)
[ ] Spam                      540   →  Indésirables

                                        [ Annuler ]  [ Importer 17 700 ]
```

```
Import en cours · 6 200 sur 17 700            Gardez cet onglet ouvert.
[==========-------------------]               [ Mettre en pause ]
```

D-100 : ces croquis valent accord de principe. La PR de l'écran reste ouverte jusqu'au oui de Francis sur les captures.

## Prérequis, avant l'import réel

- **Taille des boîtes** : 2 Go au plus pour Gmail, 100 Mo pour Outlook (Francis, 2026-12-24). Au-delà d'un seuil à mesurer, les messages passent de Postgres au stockage S3 (D-80). Seuil fixé : 10 Gio de base `stalwart` (D-80), loin devant ces deux boîtes.
- **Sauvegarde** : un gros import passe en entier dans les journaux de Postgres sauvegardés toutes les 15 minutes. Mesurer le débit et la place sur l'autre machine.
- **Copie hors du domicile** : exigée par D-82 avant que cette boîte devienne la principale. L'import seul peut précéder ; la bascule, non.

## Recevoir aussi les nouveaux messages : renvoi automatique

Demande de Francis du 2026-12-24 : tout avoir au même endroit. L'import reprend l'ancien mail, une seule fois. Pour le nouveau, Gmail et Outlook.com savent renvoyer eux-mêmes ce qu'ils reçoivent vers une adresse NewGate. C'est un réglage chez eux : aucun code, aucun accès donné à NewGate.

- Gmail envoie un message de confirmation à l'adresse NewGate, puis renvoie tout sauf les indésirables. Outlook.com demande la validation en deux étapes du compte.
- **Garder une copie dans l'ancienne boîte**, au moins tant que la copie des sauvegardes hors du domicile n'existe pas (D-82).
- Une adresse NewGate par ancienne boîte montre d'où vient chaque message.
- Ne jamais rediriger cette adresse NewGate vers la boîte qui lui renvoie son mail : ce serait une boucle.
- Limites : les indésirables restent dans l'ancienne boîte ; lire ou effacer ici ne change rien là-bas ; répondre part de l'adresse NewGate, pas de l'adresse Gmail ou Outlook.
- Allumer le renvoi **avant** l'export : un message reçu entre les deux serait absent partout. Ceux reçus deux fois ont le même `Message-ID` : l'import doit les reconnaître (PR B).

La relève continue (NewGate va chercher le mail) lèverait une partie de ces limites. Elle garde sa propre décision à prendre.

## Hors périmètre

Fichiers `.pst`, connexion directe à Gmail ou Outlook, relève continue, bascule du domaine, contacts et agendas (déjà importables, D-64), filtres Gmail.

## Contraintes

- Aucune dépendance nouvelle. Messages d'essai fabriqués, en `.test` ; aucun vrai message dans le dépôt.
- Bob (autre tenant) et Carol (même tenant) : 404 sur l'import d'un autre.
- FR et EN, clavier, 320 px, WCAG 2.2 AA. Chaque PR attend aussi la tâche CI `mail`.

## PR A : plusieurs dossiers, faits et volume

Le webmail suppose aujourd'hui un seul dossier par message : il n'affiche que le premier, et un déplacement retire le message de **tous** ses dossiers. À corriger d'abord, sinon ranger un message importé déferait son tri.

- [x] Déplacer un message depuis un dossier ne change que ce dossier ; la corbeille prend le message en entier et l'annulation rend tous ses dossiers.
- [x] Le message affiche tous ses dossiers, s'il en a plusieurs ou s'il vient d'une recherche.
- [x] Vider la Corbeille ou les Indésirables ne détruit plus un message rangé aussi ailleurs.
- [x] Faits contre un vrai Stalwart (45 à 48) : `Email/import` dans plusieurs dossiers, avec date et état ; même résultat en IMAP ; quota et place prise ; aucune règle ni antispam ; débit par lots.
- [x] Mesure avec 50 000 messages fabriqués : taille en base, durée, sauvegarde (`docs/notes/stalwart-1.2.md`).
- [x] Seuil de D-80, accepté par Francis le 2026-12-24 : les messages restent dans Postgres tant que la base `stalwart` ne dépasse pas 10 Gio ; au-delà, S3. Ses deux boîtes y prendraient environ 2,5 Gio, et autour de 5 Gio de journaux avant compression, pour 30 000 messages.
- [x] Modèle de menace (`docs/securite/mail.md`, « Import d'anciennes boîtes ») : message hostile importé, saturation du disque, faux en-tête d'authentification.

## PR B : import côté serveur

Fichiers : `modules/email/src/{migrations/,domain/import.ts,application/imports.ts,http/routes.ts}`, `modules/tenancy` (droit d'usage).

- [x] Plan Stalwart : relever `Jmap.maxUploadCount` et `uploadQuota` (50 Mo par heure d'origine), avec des bornes équivalentes dans `core`.
- [x] Un message importé est marqué, et son expéditeur n'est jamais dit vérifié.
- [x] Corbeille importée : la purge des 30 jours compte depuis l'arrivée dans la corbeille, pas depuis la date du message (fait 49). Elle détruit aussi un message rangé en plus ailleurs : `core` refuse à l'import la Corbeille ou les Indésirables avec un autre dossier.
- [x] Tables `email.imports` et `email.import_items` (empreinte, identifiant du message), RLS forcée.
- [x] Créer un import, envoyer un lot, lire l'avancement, terminer, annuler. Un lot renvoyé deux fois ne crée aucun doublon, même après une panne entre Stalwart et la base.
- [x] Un message déjà arrivé par le renvoi automatique (même `Message-ID`) n'est pas créé une deuxième fois ; il est compté dans le bilan. Annuler l'import ne le retire pas.
- [x] Bornes : taille d'un message, d'un lot, nombre de dossiers et profondeur, débit ; isolation.

## PR C : lecture du fichier et écran

Fichiers : `apps/web/src/lib/mbox.ts`, `apps/web/src/apps/mail/import-page.tsx`, traductions, `apps/web/e2e/mail.e2e.ts`.

- [x] Lecture en flux d'un `.mbox` de plusieurs Gio sans remplir la mémoire ; lignes `>From `, fins de ligne, fichier coupé, en-tête `X-Gmail-Labels` encodé et replié.
- [x] Corbeille et Indésirables de Gmail : ces messages gardent leurs libellés dans l'export. Ne les ranger que dans la Corbeille ou les Indésirables, ou ne pas les importer (au choix de l'utilisateur) ; dire à l'écran qu'ils y seront effacés 30 jours après l'import.
- [x] Réessais : 503 (places prises, lot incertain), 429 et 408. Un lot refusé pour un dossier disparu se renvoie ailleurs.
- [x] Un même message dans deux fichiers (Thunderbird, un par dossier) : la deuxième copie est comptée « déjà là » et ne rejoint pas le deuxième dossier. Dit dans le bilan.
- [x] Les trois étapes, pause, reprise après fermeture de l'onglet, bilan, annulation. Relecture indépendante, puis captures pour Francis (accord attendu avant fusion, D-100).

## PR D : procédure Outlook et recette

- [x] `docs/ops/import-mail.md` : renvoi automatique depuis Gmail et Outlook.com ; Takeout pas à pas ; Outlook par Thunderbird, dossier par dossier, avec contrôle des comptes de messages.
- [ ] Avant l'import complet : place libre sur le serveur (environ 5 fois la taille de l'export, journaux compris), et sauvegarde récente.
- [x] Un message copié par Thunderbird en IMAP, sans passer par l'import, garde l'`Authentication-Results` de Gmail : ne croire que le nom de notre serveur, ou passer aussi par un `.mbox`. Choisi : le `.mbox`, par « Dossiers locaux » (guide, partie 3).
- [x] Essai réel avec un petit libellé de Gmail (135 messages, comptes exacts).
- [ ] Essai réel avec un petit dossier d'Outlook, puis import complet par Francis.

## Ce qu'il faut de Francis

1. Un petit export Takeout (un seul libellé sans rien de sensible), rangé dans `infra/compose/.local/recette/`, que Git ignore.

Sources : [renvoi de Gmail](https://support.google.com/mail/answer/10957), [renvoi d'Outlook.com](https://support.microsoft.com/en-us/outlook/turn-on-or-off-automatic-forwarding-in-outlook-com), [Takeout](https://support.google.com/accounts/answer/3024190), [libellés en IMAP](https://developers.google.com/workspace/gmail/imap/imap-extensions), [export d'Outlook.com](https://support.microsoft.com/en-US/Outlook/export-your-outlook-com-mailbox), [IMAP d'Outlook.com](https://support.microsoft.com/en-us/office/pop-imap-and-smtp-settings-for-outlook-com-d088b986-291d-42b8-9564-9c414e2aa040).
