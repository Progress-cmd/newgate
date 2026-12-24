# Reprendre ses anciennes boîtes (Gmail, Outlook.com)

Ce guide fait passer tout l'ancien courrier dans NewGate Mail, avec ses dossiers, ses dates et son état lu ou non lu. **Rien n'est effacé ni modifié dans l'ancienne boîte.** Décision D-106.

Ordre conseillé :

1. faire suivre le nouveau courrier (partie 1), pour ne rien manquer pendant l'import ;
2. essayer avec un petit libellé ou un petit dossier ;
3. vérifier le serveur (partie 4), puis importer le reste.

Un message arrivé par le renvoi puis retrouvé dans l'export est compté « déjà là » : il n'est pas doublé.

## 1. Faire suivre le nouveau courrier

**Gmail**, sur ordinateur : Paramètres → « Voir tous les paramètres » → « Transfert et POP/IMAP » → « Ajouter une adresse de transfert ». Gmail envoie un code à l'adresse NewGate : regarder aussi dans « Indésirables ». Revenir dans la même page, choisir « Transférer une copie des messages reçus » et garder la copie dans Gmail.

**Outlook.com** : Paramètres → Courrier → « Transfert et IMAP » → activer le transfert, saisir l'adresse NewGate et cocher « Conserver une copie des messages transférés ». Microsoft peut ne demander aucune confirmation.

Contrôle : s'écrire depuis une troisième adresse, et vérifier que le message arrive dans NewGate.

## 2. Gmail

1. Ouvrir [Google Takeout](https://takeout.google.com). « Tout désélectionner », puis cocher **Gmail** seulement.
2. « Toutes les données Gmail incluses » : pour un essai, garder un seul libellé. Pour l'import complet, tout laisser.
3. Choisir une archive `.zip` et la plus grande taille proposée, pour éviter une archive en plusieurs morceaux. Google prévient par mail quand elle est prête, parfois le lendemain.
4. Décompresser l'archive. Le fichier utile finit par `.mbox`.
5. Dans NewGate : Mail → « Importer des messages » → choisir ce fichier. S'il y en a plusieurs, les importer l'un après l'autre.
6. Vérifier la liste des libellés et leur dossier d'arrivée, puis « Importer ». Garder l'onglet ouvert et l'ordinateur éveillé. Après une coupure, choisir le même fichier pour continuer.

À savoir :

- **Un message supprimé garde ses libellés dans l'export.** Un libellé peut donc y compter bien plus de messages que dans Gmail. NewGate ne range ces messages que dans la Corbeille, décochée d'avance. Importés dans la Corbeille ou les Indésirables, ils y seront effacés 30 jours après.
- « Ouvert », « Important », « Messages archivés » et les catégories de Gmail ne deviennent pas des dossiers. « Favoris » devient l'étoile de suivi.
- Un message à plusieurs libellés est rangé dans plusieurs dossiers, sans être copié.

## 3. Outlook.com

Outlook.com ne sait pas exporter en `.mbox`. Thunderbird sert de passage : il copie un dossier sur l'ordinateur, et ce dossier est un fichier que NewGate sait lire.

Ne pas glisser les messages directement de la boîte Outlook à la boîte NewGate dans Thunderbird : ils garderaient l'en-tête de contrôle de l'ancien serveur, et NewGate pourrait présenter à tort un expéditeur comme vérifié.

1. Outlook.com : Paramètres → Courrier → « Transfert et IMAP » → autoriser les appareils et applications à utiliser IMAP.
2. Thunderbird : ajouter le compte Outlook. La connexion se fait dans une fenêtre de Microsoft.
3. Clic droit sur un dossier → « Copier vers » → « Dossiers locaux ». Attendre la fin, puis comparer le nombre de messages (clic droit → Propriétés) entre le dossier d'origine et la copie.
4. Trouver le fichier : menu ☰ → Aide → « Informations de dépannage » → « Ouvrir le dossier » du profil, puis `Mail/Local Folders`. Prendre le fichier **sans extension** qui porte le nom du dossier, pas celui en `.msf`. Les sous-dossiers sont dans `<nom>.sbd`.
5. Fermer Thunderbird, pour que le fichier ne change pas pendant la lecture.
6. NewGate : « Importer des messages » → choisir ce fichier, puis son dossier d'arrivée. Le nombre annoncé doit être celui de l'étape 3.
7. Recommencer pour chaque dossier.

Si le même message est dans deux dossiers, la deuxième copie est comptée « déjà là » et ne rejoint pas le deuxième dossier.

## 4. Sur le serveur, avant l'import complet

1. **Place libre** : environ cinq fois la taille de l'export. La base et ses journaux grossissent pendant l'import. `df -h`, sur le disque des données et sur celui des sauvegardes.
2. **Sauvegarde récente**, terminée sans erreur (`docs/ops/restauration.md`).
3. **Débit** : 5 Gio par heure et par personne au plus. Au-delà, l'écran attend et reprend seul.
4. Après l'import : place restante, et sauvegarde suivante réussie.

## 5. Contrôler, puis revenir en arrière si besoin

- Le bilan donne les messages importés, déjà là, refusés et laissés de côté, avec leur objet.
- Comparer quelques dossiers avec l'ancienne boîte : nombre de messages, plus ancien, plus récent.
- « Annuler cet import » retire les messages ajoutés, sauf ceux déplacés depuis. Les dossiers créés restent.
- Garder l'ancienne boîte et le fichier plusieurs semaines. Le fichier contient tout le courrier en clair : le ranger dans un endroit sûr, puis le supprimer.

## Essais

| Date | Source | Résultat |
|---|---|---|
| 2026-12-24 | Google Takeout en français, un libellé, 12 Mo, pile de dev | 135 messages sur 135 en 2,4 s ; rejoué : 135 « déjà là » ; annulé : tout retiré. Deux libellés d'état ajoutés : « Messages archivés » et « Favoris » |
| | Outlook.com par Thunderbird | À faire : nom des fichiers, état lu, nombre de messages |
| | Import complet | À faire |
