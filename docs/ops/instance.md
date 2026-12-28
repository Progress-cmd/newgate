# Mise en service d'une instance personnelle

> Phase 1.2 (D-49 à D-55). Instance derrière un Traefik existant (profil `traefik`), au modèle `/srv/stacks`. Phase 2.1 : Stalwart (agenda, contacts, CalDAV et CardDAV, D-63, D-66). Les valeurs propres au serveur (domaine, adresses, chemins) ne vont **jamais** dans le dépôt : elles sont dans `instance.yaml`, gardé hors du dépôt public. Phase 2.2 : mail à domicile (D-82). Phase 2.3 : éditeur Office (D-84 à D-87, section 7). Retour sur la phase 1 : antivirus (D-88 à D-96, section 8) et visionneuse d'images et de PDF (D-94, D-95, section 10). Mise à jour : 2026-12-23.

Notations : `<domaine>` (domaine personnel), `<app>` = `newgate.<domaine>`, `<auth>` = `newgate-auth.<domaine>`, `<dav>` = `newgate-dav.<domaine>`, `<commit>` (commit de `main` dont les images sont publiées), `<secrets>` (dossier des secrets, `paths.secretsDir` de `instance.yaml`, par exemple `/srv/secrets`).

## 1. Préparer le serveur

Pas encore de serveur : `docs/ops/choisir-vps.md` donne les critères d'un VPS.

1. **Hôte.** `free -h` : il faut la mémoire au repos de la stack (environ 1,35 Go dont 40 à 70 Mio pour Stalwart, mesurée par la répétition en CI, résumé de la tâche `restore`) plus 800 Mo de marge. Avec l'antivirus (section 8), ajouter la mémoire de `clamd` (plafond de 1 536 Mio, 941 Mio mesurés au repos avec les vraies signatures) : `deploy.sh` refuse de démarrer sous ce plafond plus 512 Mio disponibles. Un Pi 5 de 4 Go ne suffit pas avec le reste du serveur. Hôte arm64 : faire d'abord les images multi-architecture (D-54).
2. **Traefik** (stack `traefik` du serveur), puis commit dans `/srv/stacks` :
   - version 3.3 ou plus récente (`docker exec traefik traefik version`) : le routeur de l'API coupe son journal d'accès par `observability.accessLogs`, parce que l'URL d'un téléchargement porte un ticket (D-46), et ce réglage par routeur date de la 3.3.0 (la répétition utilise la 3.8.1) ;
   - entrée `private` : `transport.respondingTimeouts.readTimeout` à `0` ou à plusieurs heures (les gros envois sont limités par `core`, pas par Traefik, D-51) ;
   - option TLS `tls13` dans la configuration de fichiers : `minVersion: VersionTLS13` ; elle est désignée `tls13@file` dans `instance.yaml` ;
   - réseau dédié à NewGate (D-71), **interne**, créé une fois : `sudo docker network create --internal --subnet 10.213.78.0/24 --ip-range 10.213.78.128/25 newgate-proxy` (sous-réseau libre sur le serveur, `ip -4 route`). Il ne relie que Traefik et les services exposés de NewGate (`web`, `core`, Keycloak, Stalwart) : les autres stacks restent sur le réseau partagé du serveur (ex. `edge`) et ne joignent NewGate qu'en passant par Traefik. Interne, il ne donne aucune sortie Internet aux services de NewGate (Traefik garde la sienne par son autre réseau ; avec Docker 28 ou plus, `gw_priority: 1` sur ce réseau-là la rend explicite). `--ip-range` réserve la moitié basse aux adresses fixes : un service de NewGate démarré avant Traefik (redémarrage de l'hôte) ne prend jamais son adresse ;
   - dans la stack Traefik : déclarer `newgate-proxy` en réseau externe (`networks: newgate-proxy: {external: true}`) et y attacher Traefik avec une **adresse fixe** hors de `--ip-range` (`ipv4_address: 10.213.78.2`), en plus de ses réseaux actuels, sans changer `providers.docker.network` : les routeurs de NewGate désignent leur réseau par `traefik.docker.network`. Cette adresse en `/32` est `trustedProxies` dans `instance.yaml` (seule forme acceptée) : `web`, voisin sur ce réseau, n'est pas cru quand il pose `X-Forwarded-For` ;
   - ordre : créer le réseau, recréer Traefik (courte coupure des autres stacks), commit de `/srv/stacks`, puis `deploy.sh`. Jamais de `docker network connect` à la main : non versionné, perdu à la recréation, et refusé par `deploy.sh`, qui arrête la stack si un conteneur d'une autre stack est sur le réseau, si l'adresse de Traefik manque ou si un service de NewGate la porte ;
   - l'hôte et les conteneurs en réseau hôte (agent Netbird) joignent encore les services par leur adresse sur `newgate-proxy` sans passer par Traefik : c'est root, accepté.
3. **DNS privé** : CNAME `newgate`, `newgate-auth` et `newgate-dav` vers le nom Netbird du serveur, couverts par le certificat générique du domaine. Avec `hosts.content` dans `instance.yaml` (exigé avec le mail, D-77 ; nécessaire aux aperçus, D-94), ajouter de même `newgate-content` : le nom doit être dans le DNS privé **et** couvert par le certificat de Traefik.

### Avec le mail (D-82)

À faire en plus, dans cet ordre. Rien n'est visible d'Internet avant la dernière étape, la redirection du port 25.

1. **Prérequis de la connexion** : adresse IPv4 entière et fixe, port 25 ouvert en sortie, nom inverse (PTR) réglable. Essai de la sortie, depuis le serveur : `nc -zvw 5 gmail-smtp-in.l.google.com 25`.
2. **Hôte** : paquet `nftables`, et pare-feu qui refuse les connexions entrantes par défaut (`ufw status verbose` : `deny (incoming)`), SSH permis depuis le réseau privé.
3. **Traefik** : quatre entrées TCP, nommées comme `traefik.mailEntrypoints` dans `instance.yaml`.

   ```yaml
   # configuration statique
   entryPoints:
     private:
       asDefault: true # et toute autre entrée web utilisée sans être nommée
     smtp: { address: ':25' }
     submissions: { address: ':465' }
     submission: { address: ':587' }
     imaps: { address: ':993' }
   ```

   ```yaml
   # compose.yaml de Traefik
   ports:
     - '0.0.0.0:25:25' # IPv4 seulement ; atteint par la redirection de la box
     - '<adresse Netbird du serveur>:465:465'
     - '<adresse Netbird du serveur>:587:587'
     - '<adresse Netbird du serveur>:993:993'
   ```

   - `asDefault` compte : sans lui, un routeur HTTP d'une autre stack qui ne nomme pas son entrée s'attache à **toutes**, y compris au port 25 ouvert sur Internet.
   - L'adresse Netbird peut manquer quand Docker démarre (agent en conteneur, VPN lent), et Traefik ne démarre alors pas. Parade : `net.ipv4.ip_nonlocal_bind = 1` dans `/etc/sysctl.d/`, qui permet d'écouter sur une adresse pas encore là. Essayer un redémarrage de l'hôte avant d'ouvrir le 25.
   - Garder ces numéros **dans le conteneur** aussi. Traefik transmet le port de son entrée à Stalwart (PROXY v2) : avec `:8025` publié en 25, Stalwart exige une identification et refuse tout le courrier entrant (`503 5.5.1 You must authenticate first`).
   - `deploy.sh` arrête la stack si 465, 587 ou 993 écoutent sur toutes les adresses de l'hôte.
4. **`instance.yaml`** : `hosts.mail`, `hosts.content`, `traefik.acmeFile`, section `mail`, et `mailOutSubnet` s'il chevauche un réseau du serveur. Le certificat de Traefik doit couvrir `hosts.mail` et `hosts.dav` (générique du domaine), et `autoconfig.<domaine de mail>` pour que Thunderbird trouve ses réglages seul. Le générique ne couvre qu'un niveau : pour un domaine de mail qui est lui-même un sous-domaine, ajouter le nom au certificat **avant** de publier le DNS.
5. Après la copie de la stack et avant `deploy.sh` : `sudo ./mail-host.sh install` (pare-feu et minuterie), puis `sudo ./wal-backup.sh install` (sauvegarde continue, vers le dépôt restic d'une autre machine). README de la stack, section Mail. `deploy.sh` refuse de démarrer sans les deux.
6. `sudo ./deploy.sh`, deux fois au premier déploiement : le second donne les clés DKIM dans `dns-records.txt`.
7. **Contrôles avant d'ouvrir** :
   - `sudo docker exec newgate-stalwart curl -s -m 5 http://1.1.1.1/` échoue ;
   - `openssl s_client -connect <dav>:993 -verify_return_error </dev/null` aboutit par Netbird, et échoue depuis le réseau local ;
   - `nc <adresse locale du serveur> 25` annonce `hosts.mail`, puis, dans la même session : `EHLO test.example.org`, `MAIL FROM:<>` et `RCPT TO:<une de tes adresses>` répondent 250 ; `RCPT TO:<inconnu@example.com>` répond 550 (pas de relais ouvert). La bannière seule ne prouve rien. Finir par `QUIT`, sans `DATA` : rien n'est envoyé.
8. **DNS** : publier `dns-records.txt`, avec l'enregistrement A de `hosts.mail` vers l'adresse publique. Pas d'AAAA. Si `hosts.dav` est un CNAME, le remplacer par un enregistrement A : un CNAME interdit le MX et le TXT du même nom. Puis le nom inverse, chez le fournisseur d'accès, une fois l'enregistrement A visible.
9. **Sauvegarde** : `sudo ./wal-backup.sh base` réussit, et `restic snapshots --tag newgate-wal` montre une copie de moins de 10 minutes.
10. **Box** : rediriger le port 25 TCP, et lui seul, vers le serveur. Depuis l'extérieur (téléphone hors Wi-Fi et hors Netbird), 25 répond, 443, 465, 587 et 993 ne répondent pas.

## 2. Configurer et rendre la stack (sur le poste de développement)

1. Copier `infra/instance.example/instance.yaml` **hors du dépôt**, puis l'adapter : hôtes (dont `dav`), réseau et entrée Traefik, `tlsOptions`, `groupwareSubnet` s'il chevauche un réseau du serveur (`ip -4 route`), chemins (`/srv/data/newgate`, `/srv/secrets`), `uid`/`gid` propriétaires des données, propriétaire des images (`images.owner`), lien du code source.
2. `pnpm ops:stack <commit> --instance <instance.yaml> --out <dossier>` : vérifie les quatre images (`core`, `worker`, `web` au commit demandé ; `newgate-stalwart` au commit épinglé dans `@newgate/testing`, signée par `stalwart.yml`) (empreintes, `cosign verify` et `verify-attestation` liés au commit), puis écrit la stack. Rien n'est écrit si une vérification échoue.
3. Copier `<dossier>` vers `/srv/stacks/newgate` sur le serveur.

## 3. Installer (sur le serveur, depuis `/srv/stacks/newgate`)

Suivre le README de la stack, étapes 1 à 3 :

```sh
sudo install -d -m 700 -o <uid> -g <gid> /srv/data/newgate/postgres /srv/data/newgate/seaweedfs
sudo ./secrets.sh    # une seule fois ; n'affiche rien, n'écrase rien
sudo ./deploy.sh
```

Attendu :

- `deploy.sh` finit par « déployé : commit … » : bases, bootstrap (bases `keycloak` et `stalwart`), bucket, migrations, plan Stalwart, tous les services `healthy`, Stalwart qui accepte un jeton dérivé de `core` (`admin check-stalwart`), aucune nouvelle adresse en écoute (`ss -tln`) et aucun port publié ;
- `openssl s_client -connect <app>:443 -tls1_2` est refusé, `-tls1_3` accepté ;
- `curl -sI https://<app>/` montre la CSP et `strict-transport-security` ;
- `curl -s -o /dev/null -w '%{http_code}' https://<app>/health/ready` répond `200` ;
- hors Netbird (`curl --resolve <app>:443:<IP publique>` puis `<IP du réseau local>`) : aucune réponse de NewGate ;
- `https://<auth>/admin/` et `https://<auth>/realms/master/` : 404 (seul le realm `newgate` est routé) ;
- `curl -s -o /dev/null -w '%{http_code}' https://<dav>/dav/cal` répond `401`, `https://<dav>/healthz/live` et `https://<dav>/jmap` répondent `404` (seuls les chemins DAV sont routés, D-70) ;
- `curl -sI https://<app>/.well-known/caldav` redirige (`301`) vers `https://<dav>/.well-known/caldav` ;
- depuis un conteneur du réseau partagé, rien de NewGate ne répond (D-71) : `sudo docker run --rm --network edge curlimages/curl -s -m 3 http://newgate-stalwart:8080/healthz/live` échoue, de même pour `newgate-core:3000`, `newgate-keycloak:8080` et `newgate-web:8080`, et par leur adresse sur `newgate-proxy` (`docker network inspect newgate-proxy`) ;
- `sudo docker exec newgate-stalwart curl -s -m 5 http://1.1.1.1/` échoue (aucune sortie Internet sans mail ; avec le mail, seulement les ports de la livraison).

`core` lit la découverte OIDC par le réseau interne (`http://newgate-keycloak:8080`) et joint Stalwart par le réseau interne `groupware` (JMAP, jetons dérivés signés par `core`, publiés par `newgate-stalwart-issuer`) : aucun alias réseau n'est nécessaire dans la stack `traefik`. Les services se joignent par leur `container_name` (`newgate-…`), unique sur l'hôte : sur un réseau commun (`newgate-proxy`, que Traefik partage), un voisin nommé `keycloak` ou `postgres` répondrait au nom court.

Puis commit de la stack : `git -C /srv/stacks add -A && git -C /srv/stacks commit -m 'newgate : <commit>'`.

**Une adresse refusée par le mail ou l'agenda** (`403`, ou connexion fermée tout de suite) : trop d'échecs l'ont fait bannir. Le journal le dit : `sudo docker logs newgate-stalwart 2>&1 | grep -E 'security\.'`. Corriger ou supprimer le compte sur l'appareil fautif, puis attendre : une heure pour des mots de passe faux, un jour pour le reste (D-118). Un bannissement posé avant D-118 n'a pas de fin : le lever demande le mode récupération de Stalwart.

## 4. Intégrer au serveur

1. **Sauvegarde** : ajouter à la routine, dans cet ordre (README de la stack, section Données) :
   - `docker exec newgate-postgres pg_dumpall --clean --if-exists -U postgres`, non compressé (D-80) ;
   - `printf 'fs.meta.save -o /data/filer.meta /\nexit\n' | docker exec -i newgate-seaweedfs weed shell` ;
   - restic : `/srv/data/newgate` **sans** `/srv/data/newgate/postgres` ni `/srv/data/newgate/wal`, avec `--tag newgate`, `/srv/secrets/newgate-*` et le vidage.

   Agenda et contacts sont dans la base `stalwart` du même Postgres : le vidage les couvre.

   `sudo tester-dumps` doit voir et recharger la base de NewGate.

2. **Supervision** (D-55) : moniteurs Uptime Kuma, alertes ntfy, sur `https://<app>/health/ready`, `https://<app>/`, `https://<auth>/realms/newgate/.well-known/openid-configuration` et `https://<dav>/dav/cal` (code 401 attendu). Essai : `docker compose stop core` → notification, puis `docker compose start core`.
3. Garder `instance.yaml` et le dépôt `/srv/stacks` hors du serveur aussi : sans eux, refaire la stack après la perte du serveur demande de tout réécrire.

## 5. Créer le compte et le tenant

1. README de la stack, étape 4 : organisation et compte, depuis un conteneur ponctuel de l'image Keycloak, avec un compte d'administration temporaire supprimé à la fin. Le compte change son mot de passe et configure son second facteur (OTP) à la première connexion.
2. `sudo docker compose run --rm admin create-tenant --org <alias> --name "<nom>" --plan business`.
3. Connexion par Netbird depuis Firefox, Chrome et Safari (macOS, iOS) et Chrome Android ; téléverser un dossier, le retélécharger ; créer un évènement et un contact, puis un mot de passe d'application (Agenda → Synchronisation) et synchroniser un téléphone (DAVx⁵ ou iOS, `docs/compat/agenda-contacts.md`) : **début du J1**.

## 6. Premier exercice de restauration réel

Le lendemain, à partir de la sauvegarde du serveur, sur une autre machine : suivre `docs/ops/restauration.md`, puis `admin verify-storage` → code 0 et liste des fichiers identique. Consigner le résultat (date, durée, écarts) dans `docs/ops/restauration.md`, et ajouter l'exercice à la routine mensuelle du serveur.

## 7. Éditeur Office (D-84 à D-87)

Word, Excel et PowerPoint s'ouvrent dans NewGate avec Collabora (`newgate-collabora`). Facultatif : sans `hosts.office`, la stack ne change pas. Notation : `<office>` = `newgate-office.<domaine>`.

Le navigateur n'atteint Collabora qu'à travers `web` (Traefik → `web:8081` → Collabora), qui n'ouvre que la page de l'éditeur, ses fichiers, la connexion au document et `/health`. Collabora n'est que sur le réseau interne `office`, avec `core` et `web`.

### Prérequis

- **Processeur** : au moins 2 cœurs (`cpus: 2` ; Docker refuse de créer le conteneur sur un hôte qui en a moins).
- **Mémoire** : 1 536 Mio de plus au plus pour Collabora (plafond, tmpfs compris). Mesuré par la répétition (résumé de la tâche `restore`) : 380 à 475 Mio au repos, environ 465 Mio avec un document ouvert ; l'essai comparatif de la phase 2.3 est monté à 1 005 Mio. Stack entière au repos avec l'éditeur : 1,8 à 1,95 Go, à la place des 1,35 Go de la section 1 (marge de 800 Mo en plus, et de quoi monter Collabora à son plafond).
- **Noyau** : `cat /sys/kernel/security/lsm` contient `landlock`. Sans lui, Collabora n'isole plus les documents entre eux, et `deploy.sh` refuse de démarrer quoi que ce soit (Ubuntu 24.04 l'a par défaut ; sinon, paramètre `lsm=` du noyau).
- **Hôte vu de l'éditeur** : Collabora voit l'hôte par la passerelle de son réseau, même interne. `ufw` n'y suffit pas : les ports publiés par Docker passent avant lui (DNAT). Ce qui compte est vérifié par la sonde de l'étape 6 ci-dessous.
- **Traefik** : ne pas mettre `http.encodedCharacters.allowEncodedSlash` à `false` sur l'entrée de l'instance. Insérer une image et « Télécharger ma copie » passent par des adresses qui contiennent `%2F` : Traefik les refuserait (400), alors que Traefik le conseille dans son journal. Son journal reste au niveau `INFO` ou au-dessus (`log.level`) : en `DEBUG`, il écrit les adresses demandées, jeton d'édition compris. Les routeurs de l'éditeur, de l'API, du contenu et de l'autoconfiguration n'ont ni journal d'accès ni trace (`observability.tracing=false`).

### Mettre l'éditeur en service

Sur une instance nouvelle, ces étapes se font avec le premier déploiement (sections 1 à 3) ; sur une instance en service, dans cet ordre :

1. **Certificat** : le générique du domaine couvre `<office>` ; sinon, l'ajouter au certificat de Traefik.
2. **`instance.yaml`** : `hosts.office: newgate-office.<domaine>`, distinct des autres hôtes ; `memory.collabora` si 1536m ne convient pas.
3. Rendu (`pnpm ops:stack`, section 2), copie vers `/srv/stacks/newgate`.
4. `sudo ./secrets.sh` : sur une instance en service, il ajoute la clé de preuve `newgate-office-proof.pem` (utilisateur 1001, mode 400) et une ligne à `newgate-admin.env`, sans changer le reste ; relancé, il ne change rien.
5. Sauvegarde du serveur, puis `sudo ./deploy.sh`. Il contrôle Landlock et la clé (propriétaire, mode) avant de toucher à quoi que ce soit, puis recrée `core` et `web` (nouvelles variables) et démarre Collabora. **Fermer les documents avant** (ci-dessous).
6. **Sonde de l'hôte, avant le DNS** : depuis l'espace réseau de Collabora, l'hôte ne doit répondre sur aucun de ses services : SSH (22), les ports publiés de Traefik (443, et 465, 587, 993 si le mail est servi). La passerelle du réseau de Collabora ne suffit pas : sonder aussi chaque adresse où Traefik publie ses ports (réseau privé, réseau local). Ces adresses, propres au serveur, se mettent dans `HOSTS` :

   ```sh
   NET=$(sudo docker inspect newgate-collabora --format '{{.HostConfig.NetworkMode}}')
   GW=$(sudo docker network inspect "$NET" --format '{{(index .IPAM.Config 0).Gateway}}')
   [ -n "$GW" ] || { echo "pas de passerelle : sonde impossible, ne pas publier le nom"; exit 1; }
   HOSTS="$GW <adresse réseau privé> <adresse réseau local>"
   IMAGE=$(sudo docker inspect newgate-core --format '{{.Config.Image}}')
   for host in $HOSTS; do for port in 22 443 465 587 993; do
     sudo docker run --rm --network container:newgate-collabora --entrypoint node "$IMAGE" -e '
   const [host, port] = process.argv.slice(1);
   const s = require("node:net").connect({ host, port: Number(port), timeout: 5000 });
   s.once("connect", () => { console.log(`${host}:${port} OUVERT`); process.exit(1); });
   for (const e of ["timeout", "error"]) s.once(e, () => { console.log(`${host}:${port} fermé`); process.exit(0); });' "$host" "$port"
   done; done
   ```

   Attendu : uniquement des lignes `fermé`. Une passerelle vide arrête tout : la sonde ne prouverait rien. Une ligne `OUVERT` : un document piégé atteindrait ce service. Ne pas enregistrer le DNS ; refuser ce port depuis les réseaux de Docker (chaîne `DOCKER-USER` pour un port publié, `ufw` pour SSH), puis relancer la sonde. Le port 25, s'il est déjà ouvert à Internet pour le mail, n'apporte rien de plus à l'éditeur qu'à n'importe qui.
7. **DNS privé** : CNAME `newgate-office` vers le nom Netbird du serveur, comme les autres. Jamais d'enregistrement public : l'éditeur n'est joignable que par le réseau privé (risques O5 et O7 de `docs/securite/office.md`). Seulement une fois la sonde passée.
8. Contrôles :
   - `curl -s -o /dev/null -w '%{http_code}' https://<office>/health` répond `200`, et `https://<office>/hosting/discovery` répond `404` (liste blanche) ;
   - créer un document dans Fichiers, l'ouvrir, taper, revenir : le contenu courant a changé et l'ancien est dans les versions ;
   - `sudo docker inspect --format '{{.RestartCount}} {{.State.OOMKilled}}' newgate-collabora` : `0 false` ;
   - la clé appartient à l'uid 1001 de l'hôte, qui est souvent un deuxième compte humain : `getent passwd 1001` dit lequel, et `sudo stat -c %a <secrets>` doit répondre `700` (ou `750` si ce compte n'est pas dans le groupe du dossier, `id -nG <compte>`). Ainsi seul Docker, qui monte le fichier dans Collabora, l'atteint.
9. **Supervision** : moniteur Uptime Kuma sur `https://<office>/health` ; redémarrages et manques de mémoire dans Docker et le journal du noyau (README de la stack, section Éditeur Office).
10. Commit de `/srv/stacks`.

**Retour arrière** : retirer `hosts.office` d'`instance.yaml`, refaire le rendu, `sudo ./deploy.sh` (`--remove-orphans` retire Collabora). Les documents restent dans Fichiers, téléchargeables, avec leurs versions ; la clé et la ligne de `newgate-admin.env` restent inutilisées. Aucune migration n'est à défaire : les tables de l'édition existent même sans éditeur.

### Mise à jour et arrêt de l'éditeur

`docker compose stop collabora`, et `deploy.sh` quand il recrée Collabora, coupent l'éditeur **sans enregistrer** ce qui a été tapé depuis le dernier enregistrement (mesuré, avec 10, 40 et 60 secondes de délai d'arrêt, `SIGTERM` comme `SIGINT` : rien n'est envoyé à `core`). Un délai plus long ne sauve rien ; il n'est donc pas allongé. Ce qui est perdu : au plus les 30 dernières secondes de frappe environ, car l'éditeur enregistre seul après 30 secondes sans frappe, et l'appli le lui demande quand le texte est modifié depuis 30 secondes. Le verrou du fichier, lui, reste jusqu'à 30 minutes : à la réouverture, le document est en lecture seule et l'appli dit jusqu'à quelle heure.

Avant `deploy.sh` ou un arrêt prévu, demander de **fermer les documents** (« Retour » dans l'éditeur), puis attendre une minute. `deploy.sh` recrée aussi `core` quand son image change, ce qui ferme les documents ouverts (D-128). Collabora garde alors leur texte et l'enregistre au retour de `core`, s'il revient en moins de 2 min 30 ; l'éditeur se reconnecte au premier clic. Au-delà, ce qui a été tapé depuis le dernier enregistrement est perdu.

### Incident sur l’éditeur

Collabora analyse des fichiers non fiables : au moindre doute (document piégé, comportement anormal, image vulnérable annoncée), on le suppose compromis. Depuis `/srv/stacks/newgate`, en un seul bloc qui s'arrête à la première commande en échec (le `README.md` de la stack donne le même, avec le vrai dossier des secrets) :

```sh
sudo docker compose stop collabora &&
  sudo docker compose run --rm admin office revoke &&
  sudo rm -f <secrets>/newgate-office-proof.pem &&
  sudo ./secrets.sh &&
  sudo docker compose up -d --force-recreate --wait core &&
  sudo docker compose up -d --force-recreate --wait collabora
```

1. L'éditeur s'arrête : plus aucun document ne s'ouvre ni ne s'enregistre. Ce qui a été tapé depuis le dernier enregistrement est perdu (section précédente) : c'est le prix de l'arrêt immédiat.
2. Tous les jetons et verrous d'édition sont supprimés : un jeton volé ne vaut plus rien, et aucun fichier ne reste réservé. En cas d'échec, la commande nomme les tenants qui restent.
3. et 4. La clé de preuve est remplacée ; `secrets.sh` ne recrée que ce qui manque, les autres secrets sont inchangés (vérifié par la répétition).
5. `core` est recréé : il oubliait sinon l'ancienne clé au bout d'une heure seulement, et l'acceptait d'ici là.
6. L'éditeur repart, neuf (racine en lecture seule, tmpfs vides), avec la nouvelle clé.

Si une commande échoue, le bloc s'arrête là : corriger la cause, puis relancer **tout** le bloc. Chaque commande peut être rejouée sans dommage (`rm -f`, `secrets.sh` ne recrée que ce qui manque).

Après : l'ancien jeton est refusé (404), une demande signée avec l'ancienne clé aussi (500), et un document s'ouvre de nouveau ; c'est ce que la répétition vérifie, en jouant ces commandes telles qu'elles sont écrites dans le README de la stack. Les personnes rouvrent leurs documents ; ce qui a été enregistré avant reste dans les versions. Ensuite : trouver le document en cause, mettre l'image à jour si un correctif existe, et consigner l'incident.

## 8. Antivirus (D-88 à D-96)

Chaque contenu du drive est analysé par ClamAV avant d'être servi ; obligatoire sur toute instance, sans réglage à part (le `worker` refuse de démarrer sans `clamd`). Deux services : `clamd` (réseau `scan`, interne : le `worker` seul le joint) et `freshclam` (réseau `scan-out`, seul à sortir, TCP 443). Un contenu est `pending` jusqu'à son verdict (`clean`, `infected`, `unscannable`) ; seul le propriétaire télécharge un `pending`, plus personne un `infected` (409 `file-infected`) sans libération explicite. Le détail de la stack (volumes, pare-feu, minuterie) est dans le `README.md` de la stack, section Antivirus.

### Mémoire

| Mesure | `clamd` | Origine |
|---|---|---|
| Au repos, vraies signatures | 941 Mio (anonymes) | `docs/notes/clamav-pdfjs-1.3.md`, F2 : poste de développement, signatures officielles |
| Pire cas mesuré (archive de 946 Mo) | 1 119 Mio | idem |
| Pendant un rechargement des signatures | 941 Mio, retombe à 3 Mio puis remonte (environ 28 s, analyses en attente) | idem |
| `freshclam`, au repos | environ 10 Mio (pic de mise à jour 120 Mio avec `TestDatabases no`) | idem |
| **Sur l'instance, rattrapage en cours, Collabora démarré** | 951 Mio (`freshclam` 3 Mio, Collabora 787 Mio ; 3,6 Gio disponibles sur 6,9 pour la machine) | mise en service du 2026-12-22, 9 contenus à analyser, signatures officielles |
| **Sur l'instance, au repos** | 944 Mio (`freshclam` 2 Mio, Collabora 787 Mio) | idem, quelques minutes plus tard |
| **Sur l'instance, pendant un rechargement des signatures** | non mesuré | à relever après une mise à jour par `freshclam` |

La répétition de la CI (résumé de la tâche `restore`) liste aussi `clamd` et `freshclam`, mais avec les **signatures de test** (quelques lignes) : sa valeur est basse et ne dit rien de la mémoire de l'instance. À la mise en service, relever `docker stats --no-stream newgate-clamd newgate-freshclam newgate-collabora` au repos, puis pendant le rattrapage (`drive scan-status` qui décroît) et pendant un rechargement des signatures, Collabora ouvert, et consigner les nombres ici. Aucun arrêt par manque de mémoire (`dmesg | grep -i 'out of memory'`, `docker inspect -f '{{.State.OOMKilled}}' newgate-clamd`) ne doit avoir lieu.

### Mise en service

1. `instance.yaml` : `memory.clamd`, `memory.freshclam`, `scanOutSubnet` (sous-réseau libre, `ip -4 route`) et `scanResolver`, **facultatif**. Si l'hôte résout par un résolveur local en bouclage (`127.0.0.53` de systemd-resolved, `127.0.0.1`), il n'y a rien à nommer et rien à ouvrir : la résolution de `freshclam` part de l'hôte, hors des règles du pont. Sinon, nommer le résolveur amont : c'est la seule adresse où `scan-out` laisse passer le DNS (UDP et TCP 53). `/etc/resolv.conf` ne le donne pas quand il pointe sur `127.0.0.53` (refusé par le schéma) : lire les serveurs amont avec `resolvectl status` (ou `/run/systemd/resolve/resolv.conf`). `scanResolver` ne doit **pas** être une adresse de l'hôte lui-même (son trafic tombe sur la chaîne `input`, fermée à `scan-out`) : le schéma refuse celles de `scanOutSubnet` (dont la passerelle), pas l'adresse LAN de l'hôte, que seul l'administrateur connaît. Le chemin DNS de l'hôte n'est pas établi à l'avance : à vérifier à ce moment.
2. `sudo ./scan-host.sh install` (pare-feu de `scan-out` chargé avant Docker, minuterie de santé toutes les 15 minutes), puis `sudo ./secrets.sh` (ajoute le rôle d'analyse et les accès de `admin` au drive, sans rien changer d'autre) et `sudo ./deploy.sh`.
3. Au premier `deploy.sh` : téléchargement des signatures par un `freshclam` ponctuel (volume vide), démarrage de `clamd`, puis de toute la stack, et **ensuite** rattrapage des contenus existants (`admin drive scan-backfill`) : il vient après le démarrage parce que l'ancien worker, tant qu'il tourne, acquitterait sans les traiter les événements d'analyse (les contenus resteraient `pending` pour toujours). Il est repris tel quel par un nouveau `deploy.sh` s'il échoue. Les signatures ne sont jamais sauvegardées : `deploy.sh` les retélécharge sur une machine restaurée (`docs/ops/restauration.md`).
   La même commande fait relire, une seule fois, les contenus déclarés sains avant la seconde lecture (D-122). Ils restent utilisables en attendant ; ceux que l'antivirus n'avait pas lus en entier deviennent « non analysables ». Si la file dépasse 10 minutes, `admin health` le signale le temps qu'elle se vide. Un contenu dont la relecture a échoué (stockage en panne) finit dans la file des échecs et garde son ancien verdict : `admin events failed retry` la reprend ; à défaut, `admin drive rescan --status clean` relit tout. Elle relit aussi une fois ceux qu'une version d'avant D-126 avait refusés comme trop complexes : les anciens documents Office sains redeviennent utilisables et partageables. De même, une fois, les contenus sains de 2 Mio au plus dont le format n'était pas reconnu, pour que l'aperçu des textes apparaisse (D-127). Après un retour temporaire à une version d'avant D-127, les textes déposés pendant ce temps restent sans aperçu : `admin drive rescan --status clean` le leur donne.
   De même pour les contenus sains dont on ne sait pas encore s'ils portent des macros (D-125) : au premier déploiement de cette version, tout est donc relu.

**`NEWGATE_SCAN_TEST_SIGNATURES=1` désactive les contrôles de noms et d'âge des signatures** : `scan-host.sh` la lit (`deploy.sh` l'appelle et la lui transmet). Réservée à la répétition de restauration : ne jamais la poser sur une instance (ni dans l'environnement du service, ni dans un `.env`).

**Changement d'un fichier de configuration** (`clamd.conf`, `canary.sh`, `freshclam.conf`, la configuration de Stalwart, et avec le mail `unbound.conf` et `wal-archive.sh`) : `deploy.sh` recrée le service qui le monte, grâce à l'étiquette `newgate.config-sha256` du rendu. Le royaume Keycloak fait exception : il n'est lu qu'à sa première importation.

### Sonde « push » à créer dans Uptime Kuma

Sans elle, rien ne prévient d'une panne de l'antivirus (le journal de la minuterie le dit, personne ne le lit).

1. Uptime Kuma : nouvelle sonde de type **Push**, nom « NewGate : antivirus », **intervalle 3600 secondes** (Uptime Kuma propose 60 par défaut, ce qui alerterait entre deux passages de la minuterie, toutes les 15 minutes ; avec 3600, quatre appels manqués d'affilée font tomber la sonde), **nouvelles tentatives 0**, notification ntfy.
2. Écrire son adresse (le jeton est dedans : un secret) dans `<secrets>/newgate-scan-push.url`, mode 600, propriétaire root : `sudo sh -c 'umask 077; cat > <secrets>/newgate-scan-push.url'`, coller l'adresse, Ctrl-D. Jamais dans Git, jamais dans un journal ; le fichier est lu par `scan-host.sh`, qui ne l'affiche pas. Sans ce fichier, `scan-host.sh health` ne le dit que dans son journal. Coller l'adresse de la sonde (`…/api/push/<jeton>`), pas celle d'une page d'Uptime Kuma ni celle d'une autre sonde : les deux répondent 200, et `scan-host.sh` ne voit pas la différence. Toujours vérifier que **cette** sonde passe au vert (point 3).

3. Essai : `sudo systemctl start newgate-scan-health.service`, puis `journalctl -u newgate-scan-health -n 30` (la sonde repasse au vert) ; `docker compose stop clamd`, attendre que la santé redémarre ou signale (`systemctl --failed`), puis constater l'alerte dans l'heure et `docker compose start clamd`.

La sonde n'est appelée que si **tous** les contrôles passent : événements en échec, contenu en attente depuis plus de 10 min, signatures de plus de 3 jours, canari EICAR, noms des fichiers du volume des signatures, pare-feu de `scan-out`. Un appel manqué n'est donc pas forcément une panne de la minuterie : lire `journalctl -u newgate-scan-health`.

### Commandes (depuis `/srv/stacks/newgate`)

| Commande | Rôle |
|---|---|
| `docker compose run --rm admin drive scan-status` | nombres par statut, identifiants (jamais de nom) des `infected` et `unscannable` ; `--check` : code 1 si une analyse attend plus de 10 min |
| `docker compose run --rm admin drive usage` | aperçus et téléchargements par jour sur 28 jours (`--days <n>`), et part des consultations faites dans la visionneuse |
| `docker compose run --rm admin drive rescan --tenant <uuid> (--blob <uuid> \| --status <statut>)` | nouvelle analyse, sans changer le statut avant le nouveau verdict (faux positif corrigé par de nouvelles signatures) ; tout nouveau verdict efface une libération : à refaire |
| `docker compose run --rm admin drive rescan-shared` | analyse de nouveau ce qui est partagé et n'a pas été vu depuis 7 jours (D-125) ; lancée chaque nuit par `newgate-scan-shared.timer` |
| `docker compose run --rm admin drive release --tenant <uuid> --blob <uuid> --reason <false-positive\|owner-request\|test> --confirm` | libère un `infected` ou un `unscannable` (sauf `too_large`) : seul chemin pour un `infected` |
| `docker compose run --rm admin events failed list [--module drive]` | file des échecs de l'outbox : un événement y entre à la 10e tentative, soit environ 4 h après le premier échec (reprise espacée : 1, 2, 4… 60 min) |
| `docker compose run --rm admin events failed retry <id…>` ou `--all --module <m>` | remet en circulation (après avoir réparé la cause) ; `discard <id…> --confirm` supprime pour de bon |
| `docker compose run --rm admin health` | une ligne par problème, code 1 s'il y en a (file des échecs, contenu en attente depuis plus de 10 min) |

Un contenu `infected` ne se libère qu'après avoir vérifié la signature (`drive scan-status` donne le tenant et le contenu, la base la signature : `select scan_signature from drive.blobs where blob_id = '<uuid>'` en superutilisateur) : un faux positif connu se libère avec `--reason false-positive`, jamais en série.

### Quand l'alerte sonne

- **Un contenu attend plus de 10 min** (`admin health`, `drive scan-status --check`) : `clamd` est-il sain (`docker compose ps clamd`, `docker compose exec clamd sh /usr/local/bin/canary.sh; echo $?`) ? Un rechargement des signatures retient les analyses une trentaine de secondes ; au-delà, la santé de l'hôte redémarre `clamd` seule. `docker compose logs --tail 50 clamd worker`.
- **Rattrapage long** : `admin health` répond 1 dès qu'**un** contenu attend plus de 10 min, y compris pendant un rattrapage normal, où les contenus sont analysés un à un (de l'ordre de 5 à 17 Mio/s par cœur, `docs/notes/clamav-pdfjs-1.3.md`, F6). Un rattrapage de plusieurs gigaoctets déclenche donc l'alerte (au bout d'une heure de silence de la sonde) sans qu'il y ait panne : vérifier que le nombre de `pending` de `drive scan-status` diminue, puis laisser finir. Ne pas désactiver la sonde.
- **`newgate-scan-shared` en échec** : la nouvelle analyse de nuit (D-125) n'a pas eu tous ses verdicts à temps (9 minutes par lot). Un contenu illisible n'arrête pas les autres : il est dans la file des échecs. Deux lots de suite sans aucun verdict l'arrêtent : même cause qu'un contenu qui attend. Elle reprend seule la nuit suivante, les plus anciens d'abord. Son journal dit aussi combien de contenus ne sont plus sains ; `drive scan-status` donne lesquels.
- **File des échecs non vide** : `events failed list --module drive` ; la colonne `lastError` donne le nom de l'erreur (jamais son message). Réparer la cause (`clamd` arrêté trop longtemps, S3 indisponible), puis `retry`.
- **Signatures périmées** (plus de 3 jours) : `freshclam` ne met plus à jour. `docker compose logs --tail 50 freshclam` : DNS (`scanResolver` faux, résolveur amont changé), TCP 443 refusé par le pare-feu (`sudo ./scan-host.sh check`, `sudo nft list table inet newgate_scan`), miroir limité. Mise à jour ponctuelle pour vérifier : `docker compose stop freshclam && docker compose run --rm --no-deps freshclam --foreground --stdout --config-file=/etc/clamav/freshclam.conf`, puis `docker compose up -d freshclam`. Un `clamd` sans moteur après un fichier tronqué est redémarré par la santé (`docker compose restart clamd`).
- **Fichier inattendu dans le volume des signatures** : `deploy.sh` et la santé refusent tout nom hors `main`, `daily`, `bytecode` (`.cvd` ou `.cld`), `freshclam.dat` et `tmp.*`. Ne jamais y déposer de signatures locales : `docker run --rm -v newgate-clamav-db:/v alpine ls -A /v` pour le voir, puis comprendre d'où il vient avant de l'effacer.

Retour arrière (détail dans le `README.md` de la stack) :

- **Repli à chaud** : `sudo systemctl stop newgate-scan-health.timer newgate-scan-shared.timer` (sinon la santé redémarre `clamd`), puis `sudo docker compose stop clamd freshclam`. Le worker continue, effacements compris ; les contenus restent `pending` (jamais marqués sains) ; les événements d'analyse retombent dans la file des échecs vers 4 h. Au retour : `docker compose up -d --wait clamd freshclam`, relancer les deux minuteries, puis `docker compose run --rm admin events failed retry --all --module drive`.
- **Repli complet** : arrêter d'abord `sudo systemctl stop newgate-scan-health.timer` (le rendu précédent n'a pas de `clamd` : la santé le ferait redémarrer ou échouer sans fin), puis redéployer le rendu précédent depuis l'historique git de `/srv/stacks` ; les migrations ne font qu'ajouter. Si l'antivirus est retiré durablement : `sudo systemctl disable --now newgate-scan-health.timer newgate-scan-firewall.service newgate-scan-shared.timer`, puis `sudo nft delete table inet newgate_scan` ; `sudo ./scan-host.sh install` les rétablit au retour. Le worker d'avant l'antivirus acquitte les événements d'analyse sans les traiter : au retour, `drive rescan --tenant <uuid> --status pending` pour chaque tenant. Un rendu d'avant la migration `0013` ne tient pas le compte des éléments (D-119) : au retour, `sudo docker exec newgate-postgres psql -U postgres -d newgate -c 'update drive.usage set node_count = null'` le fait refaire.

## 9. Sessions (D-98)

« Se souvenir de moi » garde la session 14 jours sans activité et 30 jours au plus ; sans la case, 30 minutes et 10 heures.

**Instance créée avant D-98** : Keycloak n'importe le realm qu'à la création, `deploy.sh` ne change donc rien. Depuis un conteneur ponctuel et un compte d'administration temporaire (README de la stack, étape 4), une seule fois :

```sh
$KC update realms/newgate -s rememberMe=true \
  -s ssoSessionIdleTimeout=1800 -s ssoSessionMaxLifespan=36000 \
  -s ssoSessionIdleTimeoutRememberMe=1209600 -s ssoSessionMaxLifespanRememberMe=2592000
```

Sans redémarrage. Les sessions ouvertes gardent leurs anciennes durées : se reconnecter en cochant la case.

**Appareil perdu ou volé** : la personne ferme ses sessions depuis `https://<auth>/realms/newgate/account/` (activité des appareils) et change son mot de passe. À défaut, dans le même conteneur ponctuel, `$KC create "users/<id Keycloak>/logout" -r newgate` ferme toutes ses sessions. L'accès cesse en 5 minutes au plus (durée du jeton d'accès). Les mots de passe d'application (mail, agenda) sont à part : les révoquer dans NewGate, page Synchronisation.

## 10. Visionneuse d'images et de PDF (D-94, D-95)

Les images et les PDF sains se consultent dans Fichiers sans être téléchargés. Facultatif : elle existe dès que `instance.yaml` a `hosts.content` (avec le mail, il y est déjà). Notation : `<content>` = `newgate-content.<domaine>`, distinct des autres hôtes.

Deux routes sur cet hôte : `/v/` → `web`, port 8082 (page et pdf.js) ; `/d` → `core` (les octets, sur présentation d'un ticket de 10 minutes dans l'en-tête `Authorization`, jamais dans l'adresse). Ni journal d'accès ni trace ; limites par adresse dans le `README.md` de la stack, section Aperçus. La répétition de restauration joue tout cela à travers un vrai Traefik : octets, refus, routes, en-têtes, débit, journaux.

### Mettre en service

1. **DNS privé et certificat** : `<content>` comme les autres noms (section 1). Jamais d'enregistrement public.
2. **Traefik** : 3.3 ou plus récent (section 1).
3. `instance.yaml` : `hosts.content`, s'il n'y est pas. Rendu (section 2), copie vers `/srv/stacks/newgate`, sauvegarde du serveur, `sudo ./deploy.sh`. Avec l’éditeur Office, avant ce `deploy.sh` : faire fermer les documents et attendre une minute (section 7), sinon un enregistrement en cours échoue et le fichier peut rester en lecture seule jusqu’à 30 minutes.
4. **Vérifier `clamd`** : la version qui apporte la visionneuse ajoute `ScanImageFuzzyHash no` à `clamd.conf` (un PNG géant de quelques dizaines de Kio faisait sinon tuer `clamd` faute de mémoire, donc l'antivirus de tous). `deploy.sh` le recrée ; les analyses attendent une trentaine de secondes.

   ```sh
   sudo docker compose exec clamd grep ScanImageFuzzyHash /etc/clamav/clamd.conf   # « ScanImageFuzzyHash no »
   ```
5. Contrôles, depuis le réseau privé :
   - `curl -s -o /dev/null -w '%{http_code}' -X OPTIONS https://<content>/d` répond `204` : la route atteint `core` (un `GET` sans ticket répond 404, comme une adresse sans route, et ne prouve rien) ;
   - `curl -sI https://<content>/v/pdf.html | grep -i '^content-security-policy:' | grep -o 'sandbox allow-scripts[^;]*'` affiche la directive `sandbox` (sans elle, rien ne s'affiche) ;
   - `curl -s -o /dev/null -w '%{http_code}'` sur `https://<content>/` et sur `https://<app>/v/pdf.html` répond `404` ;
   - dans Fichiers, ouvrir un PDF et une photo, sur ordinateur et sur téléphone (`docs/compat/visionneuse.md`).
6. Commit de `/srv/stacks`.

### Retour arrière des aperçus

Reprendre par git, dans `/srv/stacks/newgate`, les fichiers du rendu précédent (chaque rendu déployé doit y avoir été commité). Avec l’éditeur Office, faire d’abord fermer les documents et attendre une minute (section 7) : sinon un enregistrement en cours échoue et le fichier peut rester en lecture seule jusqu’à 30 minutes. `deploy.sh` ne demande ce commit qu'après un succès : après un déploiement raté, le rendu en place n'est pas commité, et la première ligne du journal git est déjà le précédent. Regarder d'abord :

```sh
git status --short -- .
```

S'il affiche des changements, commiter ce rendu raté, et lui seul (les autres stacks du dépôt n'y entrent pas) :

```sh
git add -A -- . && git commit -m "newgate : rendu raté" -- .
```

Puis, dans les deux cas, prendre la ligne la plus récente dont le commit NewGate diffère de celui qu’on quitte, jamais une ligne « rendu raté » (pour annuler un simple réglage, même commit NewGate : la dernière ligne d’avant ce réglage) :

```sh
sudo systemctl disable --now newgate-account-sync.timer   # un vieux rendu ne la connaît pas ; deploy.sh la repose
sudo systemctl disable --now newgate-scan-shared.timer   # de même ; « does not exist » est sans gravité
head -1 compose.yaml   # le commit NewGate qu'on quitte
git log --oneline -- .
git show <commit>:./compose.yaml | head -1   # le commit NewGate de ce rendu : bien celui qu'on veut ?
git restore --source=<commit> --staged --worktree -- .
git commit -m "newgate : retour au rendu précédent" -- .
sudo ./deploy.sh
```

Ne pas refaire le rendu avec un outil plus récent : `pnpm ops:stack` prend les images du commit demandé, mais les modèles et les étiquettes de la copie de travail, et l'ancienne image `web` peut alors refuser de démarrer, interface comprise. `instance.yaml`, s'il est dans ce dossier, revient à sa version d'alors.

Les fichiers et leurs statuts restent intacts. La migration des aperçus (`0008_previews.sql`) ne fait qu'ajouter et l'ancienne version l'ignore : aucune sauvegarde à restaurer pour elle. Cette exception vaut pour elle seule ; si la mise à jour a appliqué d'autres migrations, la section Mise à jour et retour arrière s'applique.

Revenir avant la visionneuse retire aussi `ScanImageFuzzyHash no` de `clamd.conf` : une grande image peut de nouveau arrêter l’antivirus. Revenir vite à une version corrigée.

Sans mail, on peut aussi couper les seuls aperçus sans changer de version : retirer `hosts.content` d'`instance.yaml`, refaire le rendu depuis une copie de travail placée sur le commit déployé, puis `sudo ./deploy.sh`.

## Adresses créées dans l'appli (D-105)

- Fermé par défaut. Pour l'ouvrir aux membres d'un tenant, ajouter son identifiant à `mail.openTo` d'`instance.yaml`, refaire le rendu, puis `sudo ./deploy.sh`. `admin create-tenant`, relancé avec les mêmes options, affiche cet identifiant. N'ouvrir qu'à des personnes de confiance : elles choisissent librement un nom sur le domaine, hors noms réservés (`postmaster`, `abuse`, `admin`…).
- 10 adresses par personne (`mailMaxAddresses`). Elles valent tout de suite, sans déploiement ; `deploy.sh` les garde, avec celles d'`instance.yaml`.
- Celles d'`instance.yaml` ne se retirent pas dans l'appli.
- Si `instance.yaml` donne à quelqu'un une adresse déjà créée par une autre personne, `deploy.sh` s'arrête avant de toucher au mail et nomme l'adresse. La retirer d'`instance.yaml`, ou demander à la personne de la retirer dans l'appli. Si c'est sa seule adresse, lui en donner d'abord une autre ; si son compte est suspendu, le rétablir d'abord.
- Refermer (`openTo` vide) empêche d'en créer ; les adresses existantes restent. Il en va de même des redirections : aucune nouvelle, celles en place continuent et peuvent être arrêtées.
- **Redirections** : même ouverture. Avant d'ouvrir, publier dans le DNS le MX du domaine technique que donne `dns-records.txt` (il remplace le MX nul) : sans lui, un avis de non-remise d'un message redirigé ne revient pas. Les codes de confirmation partent de `noreply@<premier domaine>`, posée par `deploy.sh`. `admin mail-suspend` arrête aussi les redirections du compte, la reprise les remet. Au-delà de 100 messages redirigés par heure et par compte, les suivants attendent dans la file de Stalwart.
- Une adresse retirée ne reçoit plus, mais reste réservée à son ancien propriétaire. L'attribuer à quelqu'un d'autre passe par `instance.yaml`. Il en va de même d'une adresse enlevée d'`instance.yaml` : elle reste à son dernier titulaire.
- Un téléphone ou un logiciel de mail réglé avec une adresse comme identifiant cesse de se connecter quand elle est retirée : y mettre une autre adresse.
- `deploy.sh` arrête `core` le temps de lire les adresses et d'appliquer le plan : l'appli est coupée quelques instants.

## Couper ou rétablir un compte (D-119)

Depuis `/srv/stacks/newgate`, avec le nom de connexion de la personne :

```sh
sudo ./account.sh disable <nom>
sudo ./account.sh enable <nom>
```

- **Couper** : connexion refusée et sessions fermées ; Fichiers, Mail, Agenda et Contacts refusés tout de suite, même avec un onglet ouvert ; l'éditeur Office ne peut plus enregistrer. Les mots de passe d'application sont détruits, les redirections et la réponse d'absence arrêtées.
- Un logiciel de mail déjà connecté est refusé à sa commande suivante, ou au prochain message reçu ; une connexion qui attend sans rien recevoir se ferme en 30 minutes au plus (fait 20). Le cas d'un envoi SMTP déjà ouvert n'est pas mesuré.
- Rien n'est effacé, et le mail continue d'arriver. Un message déjà en file part.
- **Une erreur** : le message dit ce qui reste ouvert ; relancer la même commande, sans danger.
- **Keycloak en panne** : la commande ne peut pas reconnaître la personne et ne coupe rien. Couper au moins ses appareils avec `mail-suspend` (section suivante), puis relancer quand Keycloak répond.
- **Rétablir** : la personne recrée ses mots de passe d'application et réactive sa réponse d'absence ; ses redirections reviennent. Si un déploiement a eu lieu pendant la coupure, relancer `sudo ./deploy.sh`, sinon l'envoi reste refusé. Une suspension posée par `mail-suspend` est levée aussi.
- Un compte coupé ne compte plus parmi les membres : si l'organisation s'est remplie entre-temps, il reste coupé et la commande le dit.
- **Désactivé ou supprimé seulement dans Keycloak** : le rattrapage (`newgate-account-sync.timer`, posé par `deploy.sh`) le coupe partout en 15 minutes au plus. L'inverse n'est pas vrai : réactivé dans Keycloak, il reste coupé dans NewGate jusqu'à `account.sh enable`.
- **Désactiver plutôt que supprimer** : un compte supprimé de Keycloak ne se rétablit plus par `enable`, et la même personne recréée avec la même adresse est refusée par NewGate.
- Le rattrapage finit aussi une coupure restée en route (Stalwart arrêté). S'il échoue, `systemctl --failed` le montre et `journalctl -u newgate-account-sync` dit pourquoi ; il recommence au passage suivant. Il ne coupe personne quand Keycloak ne répond pas ou ne connaît aucun des comptes. Un compte qu'il n'arrive pas à comparer est nommé, et les autres sont traités.
- `account.sh` attend la fin d'un déploiement, 5 minutes au plus ; `deploy.sh` attend de même la fin d'une coupure.

## Envoi de mail : plafonds et suspension (D-78)

- Plafonds par utilisateur, tirés des droits d'usage du tenant : `mailSendPerDay` (destinataires par jour) et `mailMaxMessageMb`. `deploy.sh` les pose avec les adresses. Un changement d'offre ou de dérogation vaut donc **au déploiement suivant** ; d'ici là, un compte ouvert depuis le dernier déploiement a les plafonds les plus bas.
- Couper le mail seul, en laissant Fichiers ouvert (envoi abusif, mot de passe d'application volé), depuis `/srv/stacks/newgate` : `sudo docker compose exec core node apps/core/src/main.ts admin mail-suspend --tenant <uuid> --user <uuid>`. Les journaux de Stalwart nomment le compte `<uuid de l'utilisateur>@<domaine technique>` ; `admin create-tenant`, relancé avec les mêmes options, affiche l'identifiant du tenant.
- L'utilisateur perd mail, agenda et contacts (web et clients), et tous ses mots de passe d'application ; il reçoit toujours. Les messages déjà en file partent.
- La réponse d'absence du compte s'arrête aussi. `mail-resume` ne la remet pas, contrairement aux redirections : la personne la réactive, son texte est gardé.
- Les réponses d'absence ne comptent pas dans `mailSendPerDay`. Au-delà de 100 par heure vers un même domaine, pour tout le serveur, les suivantes attendent dans la file de Stalwart. Cette limite vaut aussi pour les avis de non-remise redirigés.
- Rétablir : même commande avec `mail-resume`. Si un déploiement a eu lieu pendant la suspension, relancer `sudo ./deploy.sh`, sinon l'envoi reste refusé. L'utilisateur recrée ses mots de passe d'application.

## Place des boîtes (D-119, D-120)

- Qui prend combien (messages, agendas et contacts), depuis `/srv/stacks/newgate` : `sudo docker compose exec core node apps/core/src/main.ts admin mail-space`. La limite de chacun est à côté.
- Limite par personne (D-120) : droit d'usage `mailboxGb`, 2 / 25 / 50 Go selon l'offre. Un changement d'offre ou de dérogation vaut à la prochaine ouverture de Mail par la personne, et pour tous au déploiement suivant. Baisser une limite n'efface rien : la boîte est pleine jusqu'à ce qu'on y fasse de la place.
- Boîte pleine : le courrier reçu attend dans la file de Stalwart, 3 jours au plus, puis il est abandonné ; l'expéditeur devrait en être averti (durée lue dans le journal de Stalwart, pas attendue dans un essai). Relever la limite ou faire de la place suffit, il arrive au prochain essai.
- Avant la première mise à jour avec ces limites, regarder `admin mail-space` : une boîte déjà au-dessus de sa limite devient pleine aussitôt. `deploy.sh` en donne le nombre.
- Avec le mail, chaque matin, `newgate-mail-space` échoue si une boîte dépasse `mail.spaceAlertGb` d'`instance.yaml` (20 Go par défaut) : `systemctl --failed` le montre, et le journal ne nomme personne. Ce seuil n'est qu'une alerte, il ne refuse rien. Faire de la place, ou relever le seuil et déployer. Sans section `mail`, pas d'alerte : lancer la commande de temps en temps.
- Agenda et contacts depuis un appareil : 10 requêtes par seconde en continu, 600 d'avance, 32 à la fois, par adresse (une famille derrière la même box les partage). Au-delà, 429. Un premier envoi de plusieurs milliers de fiches peut donc s'arrêter en route ; la reprise par DAVx⁵, Thunderbird et iOS n'est pas encore essayée.

## Mise à jour et retour arrière

README de la stack : nouveau rendu pour le nouveau commit, sauvegarde juste avant, `sudo ./deploy.sh`. Les migrations ne reviennent pas en arrière : après une migration, le retour arrière passe par la restauration.

**Première mise à jour avec l'import d'anciennes boîtes** (D-106) : le module `email` reçoit ses premières tables, donc ses mots de passe de base. Lancer `sudo ./secrets.sh` avant `sudo ./deploy.sh` : il ajoute ce qui manque sans changer le reste. Sans lui, `deploy.sh` s'arrête avant de toucher à quoi que ce soit et nomme les clés absentes.

**Première mise à jour avec les étiquettes `newgate.config-sha256`** (arrivées avec la visionneuse) : `deploy.sh` recrée une fois `clamd`, `freshclam` et Stalwart, et avec le mail `unbound` et **Postgres** (coupure de quelques dizaines de secondes de toute l'application).

**Première mise à jour après la phase 2.3** : les journaux Docker de chaque service sont désormais bornés (`json-file`, 3 fichiers de 10 Mo). Ce changement touche tous les services : le premier `deploy.sh` après cette version **recrée tous les conteneurs**, Postgres, Keycloak et Stalwart compris, et non les seuls dont l'image change. Coupure de quelques minutes à prévoir, documents fermés avant (section 7) ; les anciens journaux des conteneurs disparaissent avec eux.
