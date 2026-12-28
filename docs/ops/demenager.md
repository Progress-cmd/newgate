# Déménager une instance vers une autre machine

> Écrite le 2026-12-24 pour passer d'une machine à domicile (D-81, D-82) à un VPS choisi avec [choisir-vps.md](choisir-vps.md). **Jamais exercée** : la répétition de l'étape 3 est là pour la corriger avant la vraie bascule. Notations de [restauration.md](restauration.md). « Ancienne » : la machine qui sert aujourd'hui. « Nouvelle » : celle qui la remplace.

## Principe

Les noms ne changent pas (`<app>`, `<auth>`, `<dav>`, `hosts.mail`) : ni les comptes, ni les mots de passe d'application, ni les réglages des téléphones, ni les clés DKIM. Seule l'adresse derrière ces noms change.

Trois règles :

1. **Une seule machine vivante à la fois.** Deux copies en marche enverraient deux fois les messages en file, les redirections et les réponses d'absence, et recevraient chacune une partie du courrier.
2. **Rien n'est effacé sur l'ancienne** avant quelques semaines.
3. **Le retour arrière est simple jusqu'au premier message reçu** sur la nouvelle (étape 5). Après, revenir demande de restaurer dans l'autre sens.

Le courrier envoyé pendant la coupure n'est pas perdu : les serveurs qui ne joignent pas `hosts.mail` réessaient, en général pendant plusieurs jours.

## 1. Avant de commencer

- [ ] Les essais du premier jour de `choisir-vps.md` (section 4) sont passés, sauf l'envoi réel.
- [ ] La décision sur ce qui est ouvert à Internet est prise (D-111).
- [ ] Le dépôt restic de la **nouvelle** machine est prêt, hors du VPS et de son hébergeur, en ajout seulement. Ce n'est pas le même que celui de l'ancienne : `wal-backup.sh restore` prend la dernière copie, quelle que soit la machine qui l'a faite.
- [ ] Le mot de passe de chaque dépôt restic existe hors des deux machines.
- [ ] Une sauvegarde de l'ancienne a moins de 24 h, et `admin verify-storage` y rend 0.
- [ ] Le même commit est en service sur l'ancienne et rendu pour la nouvelle. Pas de mise à jour pendant un déménagement.

## 2. Préparer la nouvelle machine

L'ancienne continue de servir. Rien n'est visible d'Internet.

1. Système à jour, SSH par clé seulement, pare-feu qui refuse l'entrant par défaut. Sur un VPS, chaque port ouvert l'est pour tout Internet : il n'y a plus de box devant. Docker publie ses ports **sans passer par `ufw`** : l'adresse écrite devant chaque port de Traefik compte (`instance.md`, « Avec le mail », point 3).
2. Docker, `nftables`, `restic`, l'utilisateur `<uid>:<gid>`, le VPN.
3. Traefik et le réseau `newgate-proxy`, comme dans `instance.md`, section 1. Traefik demande son propre certificat, par le défi DNS. Sans publier le port 25 pour l'instant.
4. Copie d'`instance.yaml` adaptée si besoin : sous-réseaux déjà pris (`ip -4 route`), adresse fixe de Traefik, chemins. **Aucun nom d'hôte ne change.** Rendu par `pnpm ops:stack`, copie dans `<stack>`.
5. Nom inverse (PTR) de la nouvelle adresse, réglé vers `hosts.mail`. Certains hébergeurs exigent que ce nom pointe déjà vers l'adresse : dans ce cas, le faire à l'étape 5.

## 3. Répéter

Une restauration complète, avec de vraies données, pendant que l'ancienne sert. Le danger est l'**envoi** : la copie contient la file d'attente du mail.

1. **Fermer la sortie du mail d'abord**, avant toute restauration, et d'une façon qui survit à un redémarrage :

   ```sh
   cat > /etc/newgate-essai.nft <<'NFT'
   table inet newgate_essai
   delete table inet newgate_essai
   table inet newgate_essai {
     chain forward {
       type filter hook forward priority filter - 20; policy accept;
       oifname "<interface publique>" tcp dport { 25, 465, 587 } drop
     }
   }
   NFT
   cat > /etc/systemd/system/newgate-essai.service <<'UNIT'
   [Unit]
   Description=Répétition du déménagement : aucun mail ne sort
   Before=docker.service
   [Service]
   Type=oneshot
   RemainAfterExit=yes
   ExecStart=/usr/sbin/nft -f /etc/newgate-essai.nft
   [Install]
   WantedBy=multi-user.target
   UNIT
   systemctl enable --now newgate-essai.service
   ```

   Vérifier, depuis un conteneur : `docker run --rm alpine nc -zvw 5 gmail-smtp-in.l.google.com 25` doit **échouer**.

2. Restaurer la dernière sauvegarde de l'ancienne par la méthode **vidage** de `restauration.md`. Seule la lecture se fait dans le dépôt de l'ancienne : `<secrets>/restic.env` désigne le dépôt de la **nouvelle** avant `./wal-backup.sh install`.
3. Contrôler (`restauration.md`, « Contrôler »), dont `verify-storage` à 0. Pour joindre la nouvelle sans toucher au DNS : une ligne par nom dans le fichier `hosts` d'un seul poste.
4. **Noter la durée** de l'arrêt au dernier contrôle : c'est la coupure à annoncer.
5. `free -h` et `docker stats --no-stream`, éditeur ouvert et antivirus en marche.
6. Redémarrer la machine : tout doit revenir seul.
7. Arrêter : `systemctl disable --now newgate-wal.timer newgate-base.timer newgate-account-sync.timer newgate-scan-shared.timer`, puis `docker compose --profile admin down`. Les données de la répétition seront écartées à l'étape 4. **Garder `newgate-essai.service`.**

Corriger ce document avec ce qui a manqué. Recommencer si une étape a demandé d'improviser.

## 4. Basculer

La veille : durée de vie (TTL) des enregistrements de tous les noms à 300 secondes ; prévenir les utilisateurs ; documents fermés dans l'éditeur.

1. **Ancienne** : ne garder que la base et les fichiers, pour une copie sans écriture en cours.

   ```sh
   systemctl stop newgate-wal.timer newgate-base.timer newgate-account-sync.timer newgate-scan-shared.timer
   docker compose stop $(docker compose ps --services | grep -vE '^(postgres|seaweedfs)$')
   ```

2. **Ancienne** : la sauvegarde de `restauration.md` (vidage, `fs.meta.save`, restic). Noter l'identifiant de l'instantané. Puis tout arrêter, et empêcher le retour au redémarrage :

   ```sh
   docker compose --profile admin down
   systemctl disable newgate-wal.timer newgate-base.timer newgate-account-sync.timer newgate-scan-shared.timer
   ```

   `down` supprime les conteneurs : Docker n'a plus rien à relancer. Les données restent dans `<data>`.

3. **Box** : retirer la redirection du port 25 vers l'ancienne.
4. **Nouvelle** : écarter les données de la répétition (`mv`, comme à l'étape 3 de `restauration.md`), puis restaurer **cet instantané**, par la méthode vidage.
5. **Nouvelle** : `./deploy.sh`, la sortie du mail toujours fermée. Contrôler : `verify-storage` à 0, connexion, nombre de messages et de fichiers, un document ouvert.

**Point de décision.** Si un contrôle échoue et ne se corrige pas vite, revenir : sur l'ancienne, `systemctl enable --now newgate-wal.timer newgate-base.timer`, `./deploy.sh` (il repose les autres), puis la redirection de la box. Rien n'est perdu, le courrier en attente chez les expéditeurs arrive ensuite.

## 5. Ouvrir

1. **DNS** : `hosts.mail` (A) vers la nouvelle adresse publique, et les autres noms vers l'adresse de la nouvelle selon D-111. Le MX, DKIM et DMARC ne changent pas. SPF non plus, s'il désigne le serveur par son nom (`a:` ou `mx`) : le comparer à `dns-records.txt`. Pas d'AAAA pour `hosts.mail`.
2. Nom inverse, s'il restait à faire. `dig +short -x <adresse>` rend `hosts.mail`, et `dig +short A <hosts.mail>` rend l'adresse.
3. **Ouvrir la sortie du mail** : `systemctl disable --now newgate-essai.service`, puis `nft delete table inet newgate_essai`. La file d'attente part à ce moment.
4. **Ouvrir le port 25 en entrée** (Traefik, pare-feu de la machine, celui de l'hébergeur). Dès le premier message reçu, le retour arrière simple n'est plus possible.
5. Contrôles :
   - depuis l'extérieur, le port 25 annonce `hosts.mail`, et refuse un destinataire inconnu (`instance.md`, « Avec le mail », point 7) ;
   - depuis l'extérieur et hors VPN, aucun port ne répond en dehors de ceux que D-111 ouvre (`nmap -Pn <adresse>`) ;
   - un message arrive depuis Gmail et un depuis Outlook ; une réponse repart vers chacun. Regarder le dossier d'arrivée : l'adresse est neuve, sa réputation aussi ;
   - un téléphone synchronise sans avoir été réglé de nouveau.

## 6. Après

- [ ] `systemctl enable --now newgate-wal.timer newgate-base.timer`, puis `./wal-backup.sh base` ; `restic snapshots` montre les deux sortes de copies dans le **nouveau** dépôt.
- [ ] Sauvegarde quotidienne de la nouvelle en place, puis un exercice de restauration réel sous une semaine.
- [ ] Moniteurs de supervision au vert, sondes « push » comprises.
- [ ] Montée en charge de l'envoi : quelques messages par jour vers des personnes qui répondent.
- [ ] Au bout de quelques semaines : TTL remontés, données de l'ancienne effacées (messages et secrets en clair), redirections de box retirées, ancien dépôt restic gardé le temps voulu puis supprimé.
- [ ] D-81 et D-82 marquées remplacées, `instance.md` relu pour les passages qui supposent une box.
