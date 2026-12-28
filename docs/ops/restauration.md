# Restauration d'une instance personnelle

> Phase 1.2 : instance NewGate déployée au modèle `/srv/stacks` (stack rendue par `pnpm ops:stack`, D-53). Décisions D-49 à D-55 (proposées) ; Stalwart depuis la phase 2.1 (D-66), mail et sauvegarde continue depuis la 2.2 (D-80, D-82), éditeur Office depuis la 2.3 (D-84 à D-87), antivirus depuis la 1.3 (D-88 à D-96). Procédure suivie pas à pas par la répétition `pnpm ops:rehearse` (`tools/ops/rehearse.ts`), qui fait foi en cas de doute. Mise à jour : 2026-12-22.

## Objet et limites

Remettre en service une instance à partir de la sauvegarde du serveur : sur le même serveur après une perte de données, sur une machine vierge, ou pour revenir en arrière après une mise à jour qui a appliqué une migration.

Notations (valeurs de `instance.yaml`) :

- `<stack>` : `/srv/stacks/newgate`, dossier de la stack (dans le dépôt git du serveur) ;
- `<data>` (`/srv/data/newgate`) : `postgres/`, `seaweedfs/` et, avec le mail, `wal/` (journaux archivés), propriétaire `<uid>:<gid>`, mode 700 ;
- `<secrets>` (`/srv/secrets`) : `newgate-*.env` et `newgate-seaweedfs-s3.json`, mode 600 ;
- `<app>` : hôte de l'interface ; `<tmp>` : dossier de travail de la restauration (voir plus bas) ;
- `<vidage>` : chemin de `newgate.sql` au moment de la sauvegarde.

Limites assumées (D-49, D-52) :

- **Sauvegardes sur le même site** que le serveur : un sinistre du lieu (incendie, vol) emporte les deux. Choix accepté pour une instance personnelle, à revoir avant toute donnée de tiers.
- **Perte possible (RPO)** : 24 h par la sauvegarde quotidienne. Avec le mail, une dizaine de minutes pour tout ce qui est dans Postgres (messages, agenda, contacts, comptes, arborescence des fichiers), par les journaux ; le **contenu** des fichiers téléversés reste à 24 h. **RTO** : moins de 3 minutes mesurées pour une petite instance dont la machine est intacte (exercices réels, en bas) ; non mesuré sur une machine à réinstaller.
- Le mot de passe du dépôt restic doit exister **hors du serveur** : sans lui, la sauvegarde est illisible.
- L'écart connu de D-52 est levé, sous réserve du délai : un contenu quitte S3 **48 h** après que la corbeille a été vidée, qu'une session de téléversement a expiré ou qu'une 31e version l'a chassé (D-92), alors que son quota est rendu tout de suite. La sauvegarde de la veille retrouve donc ses contenus ; `verify-storage` n'a plus d'écart de ce genre à signaler pour une sauvegarde de moins de 48 h. Une sauvegarde plus ancienne peut encore manquer de contenus déjà effacés.
- Les effacements dont le worker n'est pas venu à bout (S3 indisponible plus de 4 h) sont dans la file des échecs de l'outbox du module `drive` : `docker compose run --rm admin events failed list --module drive`, puis `retry <id…>` une fois S3 revenu. L’effacement est idempotent : un objet déjà absent compte comme effacé.
- Les contenus créés dans le même intervalle restent dans S3 sans ligne en base : inoffensifs, et `verify-storage` ne les voit pas.

## Ce que contient une sauvegarde

Routine du serveur (hors dépôt), en root, stack en marche :

```sh
docker exec newgate-postgres pg_dumpall --clean --if-exists -U postgres > <vidage>
tail -n 5 <vidage> | grep -q 'cluster dump complete'   # sinon, arrêter là
printf 'fs.meta.save -o /data/filer.meta /\nexit\n' | docker exec -i newgate-seaweedfs weed shell
restic backup --tag newgate --exclude <data>/postgres --exclude <data>/wal <data> <secrets> <dossier du vidage>
```

- **Le vidage** : toutes les bases (`newgate`, `keycloak`, `stalwart`) et les rôles, par la socket locale du conteneur (sans mot de passe). Le dossier brut `postgres/` n'est **pas** copié : une copie à chaud serait incohérente. **Non compressé** (D-80) : restic compresse lui-même, et ne recopie que les parties changées depuis la veille. Compressé, le vidage entier serait neuf chaque jour.
- **`<data>/seaweedfs`** : volumes et base du filer, plus `filer.meta`, export des métadonnées du filer. Il garde une copie cohérente même si la base du filer change pendant la copie de restic. **La ligne `fs.meta.save` est à ajouter à la routine**, avant restic.
- **Les secrets** : sans eux, le vidage ne sert à rien (mots de passe des rôles, clés S3, secret du compte de service Keycloak, clé de signature des jetons que `core` remet à Stalwart et sa clé publique `newgate-stalwart-jwks.json`, clé de preuve de l'éditeur `newgate-office-proof.pem`). La routine tourne en root : la clé de l'éditeur n'est lisible que par l'utilisateur 1001. Ils doivent venir du **même instantané** que le vidage.
- **Les journaux**, avec le mail (`wal-backup.sh` de la stack, dans le même dépôt) : instantanés `newgate-base` (copie complète, chaque jour) et `newgate-wal` (journaux depuis cette copie, toutes les 5 minutes). Chaque instantané de journaux nomme sa copie complète dans `BASE`.
- **Pas les signatures de l'antivirus** (D-88) : les volumes `newgate-clamav-db` (signatures de `clamd`) et `newgate-clamd-tmp` (ses temporaires) sont des volumes Docker nommés, hors de `<data>` : ni restic ni le vidage ne les prennent. Les signatures se retéléchargent : sur une machine neuve ou restaurée, le volume est absent ou vide, et `deploy.sh` lance un `freshclam` ponctuel (TCP 443 et DNS ouverts, `docs/ops/instance.md`, section 8) avant de démarrer `clamd`. Les **verdicts** d'analyse, eux, sont dans le vidage (`drive.blobs`) et reviennent avec lui : un contenu `infected` reste refusé, un `clean` reste servi, sans nouvelle analyse. Un contenu déposé depuis la sauvegarde n'a pas de ligne, donc rien à analyser.
- **Pas la stack** : `<stack>` se retrouve par le dépôt git du serveur, ou se refait avec `pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>`. Garder `instance.yaml` ailleurs si la routine ne couvre pas `/srv/stacks`.

Keycloak n'a rien à part : sa base est dans le même Postgres (base `keycloak`) et revient avec le vidage. Le realm n'est pas réimporté (`--import-realm` ignore un realm qui existe déjà). Utilisateurs, mots de passe et seconds facteurs sont ceux de la sauvegarde.

Stalwart non plus (D-66) : agenda, contacts et mots de passe d'application sont dans sa base `stalwart`, qui revient avec le vidage. Sa configuration vient de la stack (`stalwart-config.json`, `stalwart-plan.ndjson`), et `deploy.sh` réapplique le plan.

Le mail est dans la même base `stalwart` : messages, dossiers, drapeaux, clés DKIM et mots de passe d'application « Mail ». La file d'envoi aussi : un message en attente au moment de la sauvegarde repart après la restauration, et son destinataire peut donc le recevoir **deux fois** s'il était parti entre-temps.

## Choisir la méthode

| Cas | Méthode |
|---|---|
| Disque ou machine perdus, instance avec mail | **Journaux** (étape 4 bis) : l'état d'il y a quelques minutes |
| Instance sans mail, ou journaux inutilisables | **Vidage** (étape 4) |
| Revenir **avant** une erreur ou une mise à jour | **Vidage** pris avant elle : les journaux rejoueraient l'erreur |

## Restaurer

Prérequis :

- Docker et Compose ; restic et le mot de passe du dépôt ;
- le Traefik du serveur, avec le réseau et l'entrée nommés dans `instance.yaml` ;
- l'utilisateur `<uid>:<gid>` ;
- `<stack>` rendue pour le **commit déployé au moment de la sauvegarde**, ou un commit plus récent. Les migrations ne vont que vers l'avant : un commit plus ancien ne connaît pas le schéma du vidage.

Tout se fait dans un shell root (`sudo -i`), `umask 077`, depuis `<stack>`. `<tmp>` est un dossier neuf en 700, sur le même système de fichiers que `<data>` (`mv` y est un simple renommage) et **hors de `/srv/stacks`** : il va contenir des secrets et le vidage, et `git add -A` les publierait.

1. **Arrêter la stack.**

   ```sh
   systemctl stop newgate-account-sync.timer newgate-scan-shared.timer             # même serveur
   systemctl stop newgate-wal.timer newgate-base.timer   # instance avec mail, même serveur
   docker compose --profile admin down --remove-orphans
   ```

   Les minuteries d'abord arrêtées : sinon, dès que Postgres démarre sur une base vide ou à moitié rechargée, elles en copient l'état, qui devient la « dernière » copie. L'étape 5 les relance. Restaurer la base de Keycloak et celle de NewGate **ensemble** : devant un Keycloak plus ancien, le rattrapage des comptes couperait les personnes qu'il ne connaît pas encore.

2. **Extraire la sauvegarde à part.** `restic snapshots --tag newgate` pour choisir l'instantané (le dernier, ou celui d'avant une mise à jour). Toujours avec l'étiquette : sans elle, `latest` désigne une copie de journaux.

   ```sh
   restic restore <instantané> --target <tmp> \
     --include <data>/seaweedfs --include '<secrets>/newgate-*' --include <vidage>
   ```

   Restic recrée les chemins absolus sous `<tmp>` et, lancé en root, rend leurs propriétaires et leurs modes. Les `--include` évitent de toucher aux secrets des autres stacks : ne jamais restaurer directement vers `/`, qui remplacerait tout `<secrets>`. La répétition fait de même, avec les mêmes `--include`.

3. **Mettre les données et les secrets en place.** Sur le même serveur, écarter l'existant plutôt que l'effacer, jusqu'à la fin des contrôles.

   ```sh
   mv <data>/seaweedfs <data>/seaweedfs.avant-restauration   # s'il existe
   mv <data>/postgres <data>/postgres.avant-restauration     # s'il existe
   mv <tmp><data>/seaweedfs <data>/seaweedfs
   rm -r <tmp><secrets>/newgate-stalwart-tls                 # avec mail : deploy.sh le refait depuis Traefik
   mv <tmp><secrets>/newgate-* <secrets>/
   mv <data>/wal <data>/wal.avant-restauration               # s'il existe
   install -d -m 700 -o <uid> -g <gid> <data>/postgres <data>/wal
   stat -c '%a %u:%g %n' <data>/postgres <data>/seaweedfs <secrets>/newgate-*
   ```

   Attendu : `700 <uid>:<gid>` pour les dossiers de données, `600 0:0` pour les `.env`, `600 <uid>:<gid>` pour `newgate-seaweedfs-s3.json` et `newgate-stalwart-jwks.json` (SeaweedFS et l'émetteur de Stalwart les lisent sous l'utilisateur de la stack). Avec le mail, deux exceptions à laisser telles quelles, lues par Stalwart : `500 2000:2000` pour `newgate-stalwart-tls` s'il est là, `400 2000:2000` pour `newgate-mail-relay`. Avec l'éditeur, `400 1001:1001` pour `newgate-office-proof.pem`, lue par Collabora (`deploy.sh` refuse de démarrer sinon). Corriger sinon (`chown`, `chmod`) avant d'aller plus loin. Ne **jamais** lancer `secrets.sh` ici : de nouveaux secrets ne correspondraient plus au vidage. Seule exception, avec l'éditeur : si `deploy.sh` réclame `newgate-office-proof.pem` ou la ligne `NEWGATE_DATABASE_URL_DRIVE` de `newgate-admin.env` (sauvegarde d'avant l'éditeur), `secrets.sh` peut être relancé, car il n'ajoute que cette clé et cette ligne, recopiée de `newgate-core.env`.

4. **Recharger le vidage dans un Postgres neuf.** Postgres démarre seul, sur le dossier vide (cluster neuf), puis reçoit le vidage.

   ```sh
   docker compose up -d --wait postgres
   docker exec -i newgate-postgres psql -U postgres -d postgres -q < <tmp><vidage> 2> <tmp>/psql.err
   grep ERROR <tmp>/psql.err | grep -Ev 'role "postgres" already exists|current user cannot be dropped'
   ```

   Les deux erreurs filtrées sont attendues et sans conséquence : `--clean` tente de supprimer puis de recréer le rôle `postgres`, avec lequel on est connecté. **La dernière commande ne doit rien afficher.** Toute autre erreur arrête la procédure : lire `<tmp>/psql.err`, corriger, puis repartir de l'étape 3 (dossier `postgres/` vidé).

   `wal/` doit être vide : les anciens journaux sont ceux d'une autre base. Sinon `wal-backup.sh` le voit et refuse de continuer.

4 bis. **Ou rejouer les journaux** (instance avec mail), à la place de l'étape 4. `postgres/` et `wal/` sont vides, et `<secrets>/restic.env` est en place (à refaire avec le mot de passe du dépôt s'il est perdu).

   ```sh
   ./wal-backup.sh restore
   ```

   Le script affiche la date de la copie de journaux choisie, reprend la copie complète qu'elle nomme, fait rejouer les journaux par Postgres, puis affiche l'heure de la **dernière écriture rejouée**. La comparer à l'heure de la panne : un journal manquant arrête la relecture plus tôt, sans erreur. Si la dernière copie n'est pas la bonne (faite pendant une tentative de restauration, par exemple), vider `postgres/` et `wal/`, choisir dans `restic snapshots --tag newgate-wal`, puis `./wal-backup.sh restore <instantané>`.

   Un fichier téléversé depuis la dernière sauvegarde quotidienne est listé sans son contenu : `verify-storage` le signale.

5. **Déployer.** Avec le mail, remettre d'abord ce qui vit sur l'hôte : `deploy.sh` refuse de démarrer sans.

   ```sh
   ./mail-host.sh install    # avec mail
   ./wal-backup.sh install   # avec mail
   ./deploy.sh
   ```

   Comme pour une mise à jour (avec l'antivirus : pare-feu de `scan-out` à remettre d'abord, `./scan-host.sh install`, puis **téléchargement des signatures** après les migrations, qui échoue si TCP 443 ou le DNS de `freshclam` sont fermés, et, après le démarrage de toute la stack, rattrapage des contenus sans verdict) : contrôle des secrets (dossier hors de `/srv/stacks`, secret du client d'administration présent), `config -q`, images, démarrage de Postgres et SeaweedFS, puis `bootstrap`, `create-bucket` et `migrate`, et le plan Stalwart. Ces commandes sont idempotentes : `bootstrap` remet les mots de passe des rôles d'après les secrets (`stalwart` compris), `migrate` répond « à jour » si le vidage vient du même commit. Viennent ensuite le démarrage de toute la stack et le contrôle des ports. Le rappel `git commit` final est sans objet si `<stack>` n'a pas changé.

6. **Contrôler** (section suivante), puis effacer `<tmp>` (secrets et vidage en clair) et, quand tout est confirmé, les dossiers `*.avant-restauration`.

## Contrôler

```sh
docker compose run --rm -T admin verify-storage > /root/verify-storage.jsonl; echo "code $?"
```

`-T` sépare les deux sorties. `verify-storage` relit chaque contenu référencé en base (D-52) : présence dans S3, taille, SHA-256.

- **code 0** : tous les contenus sont intacts ; le résumé (`N contenu(s) vérifié(s), 0 écart(s)`) est sur stderr.
- **code 2** : écarts, un par ligne sur stdout, en JSON `{"tenantId":…,"blobId":…,"problem":…}`, avec `problem` à `missing` (objet absent), `size` (taille différente) ou `sha256` (même taille, contenu différent). Voir la section suivante.
- **code 1** : erreur (configuration, base, S3) ; le message ne donne qu'un type et un code, jamais de valeur.

Puis :

- `https://<app>/health/ready` répond `200` (base et stockage joignables) ;
- un utilisateur se connecte (mot de passe et second facteur de la sauvegarde), et la liste de ses fichiers est celle attendue ;
- ses messages sont là, dans leurs dossiers, et un client de messagerie se reconnecte avec son mot de passe d'application ; `dns-records.txt` n'a pas changé (mêmes clés DKIM) ;
- ses événements et ses contacts sont là, et un client synchronisé (DAVx⁵, Thunderbird, iOS) se reconnecte avec son mot de passe d'application ; ce qui a été créé après la sauvegarde manque, et le client le renvoie s'il le garde encore ;
- après une restauration par **vidage**, un mot de passe d'application révoqué depuis la sauvegarde rouvre : chaque utilisateur relit sa liste (page « Synchronisation ») et révoque ce qu'il ne reconnaît pas ; refaire `mail-suspend` pour un compte suspendu entre-temps. **Un compte coupé depuis la sauvegarde rouvre entièrement** (connexion, fichiers, mail) : refaire `sudo ./account.sh disable <nom>` pour chacun, avant de rendre l'instance (D-119) ;
- une redirection arrêtée depuis la sauvegarde reprend : chaque utilisateur relit ses adresses et arrête ce qu'il ne veut plus. À la première lecture, Stalwart est remis en accord avec la base, et une redirection que la base ne connaît pas est retirée ;
- `docker compose run --rm admin drive scan-status` : les nombres par statut sont ceux d'avant, aucun contenu ne reste `pending` au-delà de quelques minutes, et `clamd` est sain (`docker compose ps clamd`) ; un `infected` connu reste refusé (409 `file-infected`) ;
- les moniteurs de supervision (D-55) repassent au vert, dont la sonde « push » de l'antivirus (au plus 60 minutes) ;
- avec le mail, `./wal-backup.sh base` réussit : l'archivage continue sur la base restaurée ;
- avec l'éditeur, un document s'ouvre, et son contenu et ses versions sont ceux attendus (onglet Versions de Fichiers). Les jetons d'édition de la sauvegarde revivent (8 h au plus) : après une restauration à cause d'un incident, ou si la sauvegarde a moins de 8 h, `docker compose run --rm admin office revoke`. Un document ouvert au moment de la sauvegarde peut rester en lecture seule jusqu'à 30 minutes, la même commande le libère.

## Écarts

Un contenu `missing`, `size` ou `sha256` reste **listé** dans l'appli Fichiers, mais son téléchargement échoue. Il n'y a pas encore d'outil de réparation.

1. Retrouver le fichier concerné. Les écarts ne citent que des identifiants ; le nom s'obtient en base, sans le copier dans un ticket ou un journal :

   ```sh
   docker exec newgate-postgres psql -U postgres -d newgate -tAc \
     "select name from drive.nodes where tenant_id = '<tenantId>' and blob_id = '<blobId>'"
   ```

2. Prévenir l'utilisateur.
3. Si une sauvegarde plus ancienne contient ce contenu, le reprendre (non exercé, sans outil) : restaurer cet instantané à part, en tirer l'objet `t/<tenantId>/drive/<blobId>` du bucket `newgate`, le recopier sous la même clé, puis relancer `verify-storage`.

**Filer SeaweedFS illisible** (SeaweedFS ne devient pas sain, ou presque tout ressort en `missing` alors que les volumes sont là) : recharger l'export dans un filer vide.

```sh
printf 'fs.meta.load /data/filer.meta\nexit\n' | docker exec -i newgate-seaweedfs weed shell
```

Pour obtenir un filer vide, il faut d'abord écarter sa base, dans `<data>/seaweedfs` (`filerldb2/` par défaut, à vérifier sur place). **Ce chemin n'est pas exercé par la répétition** : il faut le valider au premier exercice réel, puis relancer `verify-storage`.

## Retour arrière d'une mise à jour

Voir le `README.md` de la stack (« Retour arrière ») : refaire le rendu du commit précédent, puis `./deploy.sh`. Les migrations ne reviennent jamais en arrière : si la mise à jour en a appliqué une, il faut **restaurer la sauvegarde prise juste avant la mise à jour**, avec la stack du commit précédent, en suivant ce document.

## Sécurité

- Les secrets restaurés restent en **600**, dans `<secrets>`, **hors de `/srv/stacks`** ; `deploy.sh` refuse de continuer sinon.
- Ne jamais lancer `docker compose config` sans `-q` : il affiche toutes les valeurs des `env_file`.
- `<tmp>` et `<tmp>/psql.err` restent en 700 et 600 (umask 077), puis sont effacés : le vidage contient toutes les données et les empreintes des mots de passe des rôles.
- Les données vives ne sont pas chiffrées sur disque ; seul le dépôt restic l'est (`docs/securite/instance.md`).

## Répétition en CI

`pnpm ops:rehearse` (tâche `restore` de la CI, sur chaque PR et sur `main`, `docs/dev/ci.md`) refait toute la procédure sur une machine vierge. Elle utilise un dossier temporaire au lieu de `/srv`, un registre local et un Traefik de répétition, sur deux réseaux comme celui du serveur (D-71) : `edge`, partagé, et `newgate-proxy`, interne, dédié à NewGate.

La CI la joue en deux morceaux simultanés, chacun sur sa machine (`NEWGATE_REHEARSAL_PART`, `tools/ops/rehearsal/parts.ts`) : `backup` (sauvegarde, restauration, puis visionneuse, isolements et pare-feu sur l'instance restaurée) et `failures` (pannes de l'antivirus, journaux, incident sur l'éditeur, sur une instance neuve). Sans la variable, tout s'enchaîne sur la même instance :

1. rendu et déploiement de la stack ;
2. deux organisations, deux tenants, 40 fichiers, 40 événements et 40 contacts créés par l'API, et un mot de passe d'application (connexion par navigateur avec enrôlement d'un TOTP, D-62) qui ouvre le DAV ;
3. `verify-storage` (tous les contenus de la base, 48 à ce stade), relevé de la mémoire au repos (Stalwart, `clamd` et `freshclam` compris, résumé de la CI : les deux derniers avec les signatures de test, donc des valeurs basses) et empreintes des listes de fichiers, de leurs statuts d'analyse, d'événements et de contacts de chaque utilisateur ;
4. un contenu **effacé exprès dans SeaweedFS avant la sauvegarde** ;
5. sauvegarde (vidage, `fs.meta.save`, restic), puis un événement créé **après** la sauvegarde, puis tout est effacé ;
6. restauration et `deploy.sh` (plan Stalwart compris) ;
7. contrôles : `verify-storage` rend le code 2 avec **ce seul** contenu en `missing`, `/health/ready` répond 200, fichiers, événements et contacts des deux utilisateurs ont les mêmes empreintes, l'événement d'après la sauvegarde est signalé manquant, et le mot de passe d'application ouvre encore le DAV (`PROPFIND` 207) ;
8. mail (D-82) : la boîte d'un utilisateur (message et pièce jointe reçus par Traefik, sous-dossier accentué, drapeaux) a les mêmes empreintes, son mot de passe « Mail » l'ouvre, et les clés DKIM sont les mêmes ;
9. isolement (D-71) : un conteneur posé sur le réseau partagé joint Traefik mais aucun service de NewGate (`web`, `core`, Keycloak, Stalwart), ni par nom ni par adresse, et `core`, `web` et Keycloak n'ont pas de sortie Internet ; en CI, le pare-feu limite celle de Stalwart ;
10. journaux (D-82) : copie complète, message reçu ensuite, copie des journaux, tout est effacé de nouveau, puis `wal-backup.sh restore` et `deploy.sh`. Le message est là, et l'archivage reprend ;
11. éditeur Office (D-84 à D-87) : avant la sauvegarde, un document créé par l'API, ouvert à travers Traefik et `web` par un client de la WebSocket de Collabora (sans navigateur), tapé et enregistré deux fois dans une session (une seule version, D-87), puis une fois dans une seconde ; mémoire de Collabora avec le document ouvert ; dans un autre document, `core` arrêté 40 secondes juste après la frappe : le texte est enregistré à son retour (D-128). Après chaque restauration : contenu courant et versions identiques (SHA-256, par l'API), et l'éditeur rouvre le document avec son texte. Collabora ne joint que `core` et `web` : Internet (adresse et nom), Traefik, Postgres, S3, Keycloak et Stalwart, par nom et par adresse, sont fermés. Contrôle positif de la sonde : `core` joint chaque service par son nom, et un conteneur du réseau partagé joint Internet et Traefik ; les adresses ne sont pas contrôlées une à une ;
12. procédure d'incident de l'éditeur, par les commandes du README de la stack, document ouvert : ensuite, l'ancien jeton (404) et l'ancienne clé (500) sont refusés, les autres secrets n'ont pas changé, et un nouveau document s'ouvre et s'enregistre ;
13. antivirus (D-88 à D-96), avec les **signatures de test** du dépôt écrites dans `clamav-db` (la CI ne télécharge jamais les officielles, D-96 ; `freshclam` démarre sur un miroir qui ne se résout pas, est contrôlé puis arrêté) :
    - un EICAR et des fichiers sains reçoivent leur verdict avant la sauvegarde ; après la restauration, les statuts sont identiques (empreinte), l'EICAR est toujours refusé (409 `file-infected`) et les fichiers sains se téléchargent à l'identique ;
    - des contenus « d'avant l'antivirus » (sans date de mise en file ni événement, `clamd` et worker arrêtés) sont rattrapés par `deploy.sh` : tous reçoivent un verdict ;
    - `clamd` arrêté pendant un dépôt : le contenu reste `pending`, la file des échecs reste vide, `admin health` répond 1 au-delà de 10 minutes (date de mise en file reculée à la main, pas d'horloge injectée) puis 0, et le contenu devient `clean` au retour de `clamd` ;
    - effacement différé (D-92) : une corbeille vidée **entre** le vidage de la base et la copie de S3, le worker passé, laisse l'objet dans S3 (événement d'effacement dans 48 h) : après la restauration, `verify-storage` ne signale que l'écart provoqué, et le fichier se télécharge ;
    - isolement : depuis le réseau de `clamd`, Internet, Postgres, S3, Keycloak, Stalwart et `core` sont injoignables ; `freshclam` n'est que sur `scan-out` et ne joint aucun service ; en CI, avec le pare-feu de l'hôte (`scan-host.sh install`, `sudo`), la table est chargée et `freshclam` ne sort plus par 80 ni 53, seulement par 443. Que le pare-feu refuse aussi l'hôte et les adresses privées n'est **pas** prouvé par la répétition (aucun témoin ouvert pour ces cibles) : c'est `tools/ops/stack/scan.test.ts` qui charge les vraies règles dans un espace réseau isolé, avec un témoin sans filtre ;
    - rechargement raté : un fichier de signatures coupé, `RELOAD` : `INSTREAM` répond `ERROR` et le canari échoue ; `scan-host.sh health` redémarre `clamd`, qui analyse de nouveau (sans cela, la tâche échoue).

La sauvegarde et la restauration se font en root dans un conteneur, comme sur le serveur. La restauration suit les étapes 2 et 3 : extraction des seuls fichiers de NewGate dans un dossier à part, puis les mêmes `mv` et `rm` par root, relevé `stat` comparé à ce que dit l'étape 3 (la clé de l'éditeur en `400 1001:1001`), et le dossier à part effacé à la fin (étape 6).

En local :

- `NEWGATE_REHEARSAL_SKIP_BUILD=1` réutilise les images `newgate-*:local` déjà construites ; `newgate-stalwart` n'est jamais reconstruite : l'image publiée et épinglée (`@newgate/testing`) est copiée dans le registre local (`docker buildx imagetools create`) ;
- `NEWGATE_REHEARSAL_KEEP=1` laisse tout en place à la fin, pour le diagnostic.

Ce que la répétition ne couvre pas :

- `fs.meta.load` ;
- les minuteries de `wal-backup.sh`, et un dépôt restic distant en ajout seulement ;
- les signatures officielles et leur téléchargement (`freshclam` ponctuel de `deploy.sh`, DNS de l'hôte), l'âge des signatures et la minuterie de santé de l'antivirus : sur un serveur seulement ;
- le pare-feu de `scan-out` hors de la CI (root requis : « non vérifié ici » dans le résumé), et, même en CI, le refus de l'hôte et des adresses privées (voir plus haut) ;
- la reprise d'un contenu depuis une sauvegarde plus ancienne ;
- les propriétaires root des secrets (tout y appartient à l'utilisateur du runner, sauf la clé de l'éditeur) ;
- l'écart de l'existant (`*.avant-restauration`, étape 3) : la répétition part d'une machine vierge ;
- une édition coupée par l'arrêt de Collabora (mesurée à part : le texte non enregistré est perdu, `docs/ops/instance.md`, section 7).

## Exercices réels

| Date | Cas | Résultat |
|---|---|---|
| 2026-12-12 | Première instance (D-81), même machine, données d'essai : sauvegarde relue depuis une autre machine, Postgres neuf, secrets et contenus restaurés | Réussi : même nombre de contenus, 0 écart, connexion et données retrouvées. Durée non relevée |
| 2026-12-13 | Même instance, avec mail, même machine : méthode **journaux** (copie complète et journaux relus depuis l'autre machine), Postgres neuf, secrets et contenus restaurés | Réussi : même nombre de lignes dans chaque table de `newgate` et `stalwart`, 3 contenus sur 3, 0 écart, mail, agenda et fichiers retrouvés. 143 s, de la lecture de la sauvegarde aux contrôles |

## Références

- Décisions D-49 (instance personnelle), D-52 (sauvegardes et restauration), D-53 (déploiement), D-55 (supervision) ; voir aussi D-50, D-51, D-54.
- `infra/stack/README.md.tmpl` (README de la stack), `infra/stack/deploy.sh`.
- `tools/ops/rehearse.ts`, `tools/ops/stack/render.ts`, `tools/ops/stack/secrets.ts`.
- `apps/core/src/admin/cli.ts` et `apps/core/src/admin/storage.ts` (`verify-storage`).
- `docs/securite/instance.md` (STRIDE de l'instance), `docs/plans/2026-12-08-phase-1.2-instance-personnelle.md` (tâches 7 et 9).
