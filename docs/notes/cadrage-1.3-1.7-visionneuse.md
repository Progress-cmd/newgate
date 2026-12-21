# Cadrage : antivirus (1.3 réduite) puis visionneuse d'images et de PDF (1.7 réduite)

Rapport de l'agent `produit`, 2026-12-21. À relire par Francis, puis par `architecte` (comment), `securite` (modèle de menace dans `docs/securite/drive.md` avant le code), `designer` (écrans), `devops` (ClamAV dans la stack) et `juridique` (ClamAV, pdf.js éventuel).

## Recommandation

**Faire, dans cet ordre : 1.3 réduite, puis 1.7 réduite.** Ne pas raccourcir en prévisualisant sans antivirus.

- Le besoin est réel et quotidien : à la recette de la 2.3, Francis a demandé à voir images et PDF sans les télécharger. C'est le premier geste dans un gestionnaire de fichiers, et aujourd'hui chaque consultation laisse une copie sur l'appareil (téléphone compris).
- La visionneuse fait interpréter du contenu non fiable par le navigateur. Le critère de la 1.7 (« seuls les fichiers sains sont prévisualisés ») et la priorité sécurité (D-27) imposent l'antivirus d'abord. L'antivirus est de toute façon exigé avant le partage (1.8), les liens publics (1.9) et tout utilisateur tiers (`docs/securite/drive.md`, D7) : ce travail n'est pas perdu.
- Ce choix reste dans l'esprit de D-83 (approfondir les applis existantes) et ne rouvre aucune phase.

Deux corrections au cadrage proposé :
- Le « premier gestionnaire réel du worker » existe déjà (effacement S3, D-48). L'analyse sera le deuxième ; la **file des échecs** (D-36, D-48) reste bien à faire en 1.3, car une analyse qui échoue en boucle n'est pas sans danger comme l'est un effacement.
- D-52 promet à la 1.3 de **différer de 48 h l'effacement des contenus** (sinon un fichier effacé entre le vidage et la copie restic manque à la restauration). Ce n'est pas fait dans `drive`. Petit, et lié à « aucune donnée perdue » : je recommande de le garder (question 5).

Taille estimée : 1.3 réduite 8 à 11 jours, 1.7 réduite 5 à 7 jours.

## Règle commune : les statuts d'analyse

Chaque **contenu** (blob, donc chaque version) porte un statut ; le fichier affiche celui de sa version actuelle.

| Statut | Signification | Propriétaire : télécharger | Éditeur Office | Visionneuse | Partage, lien (plus tard) |
|---|---|---|---|---|---|
| `pending` | en attente ou en cours d'analyse | oui (comme aujourd'hui, il l'a déposé) | non, sauf contenu produit par l'éditeur ou par un modèle vierge (voir US-1.3.4) | non | non |
| `clean` | analysé sain | oui | oui | oui | oui |
| `infected` | signature reconnue | **non** | **non** | **non** | **non** |
| `unscannable` | archive chiffrée, bombe ZIP, limites dépassées, fichier illisible par ClamAV | selon la question 1 | non | non | non |
| `too_large` | au-delà de la taille analysée (selon la question 1, peut être fusionné avec `unscannable`) | selon la question 1 | non | non | non |

Le statut n'est écrit que par le gestionnaire d'analyse du worker, jamais par l'API ni par le client.

---

## 1.3 réduite : antivirus

### US-1.3.1 Chaque fichier déposé est analysé (2 à 3 jours)

En tant qu'utilisateur de « Fichiers », je veux que chaque fichier déposé soit analysé par un antivirus, afin de ne jamais rouvrir, afficher ou (plus tard) partager un fichier piégé.

Critères :
- Étant donné un téléversement terminé, quand la finalisation est validée, alors un événement par l'outbox déclenche l'analyse, et le fichier apparaît `pending`.
- Étant donné le fichier EICAR, quand l'analyse se termine, alors son statut est `infected` avec le nom de la signature, et `POST /drive/nodes/{id}/download` répond une erreur RFC 9457 explicite (pas un 404 : le propriétaire voit son fichier).
- Étant donné un fichier sain de 100 Mio, quand il est déposé sur l'instance, alors il passe `clean` en moins de 30 s (à mesurer sur l'instance ; seuil à ajuster une fois, puis tenu).
- Étant donné le même fichier rejoué deux fois par le worker (au moins une fois, D-36), alors le verdict est identique et rien n'est dupliqué.
- Étant donné `clamd` arrêté, quand un fichier est déposé, alors il reste `pending` (jamais `clean` par défaut), et repasse en analyse au retour de `clamd`.
- Compatibilité : aucun faux positif sur le corpus de `tools/compat` (DOCX, XLSX, PPTX avec et sans macros, ODF, PDF, PDF protégés par mot de passe, ZIP ordinaires, images) ; réglages en conséquence : alertes sur archives chiffrées, pas d'alerte sur macros OLE2 ni sur documents chiffrés (PDF ou Office protégés, très courants).
- Sécurité : `clamd` sur un réseau interne partagé avec le seul `worker`, sans Internet, non-root, système de fichiers en lecture seule (temporaires en tmpfs), mémoire plafonnée ; contenu envoyé en flux (`INSTREAM`) depuis S3, jamais écrit sur un disque partagé ; signatures montées en lecture seule. Bob (autre tenant) et Carol (même tenant) obtiennent 404 sur le statut d'un fichier d'Alice.

### US-1.3.2 Je vois où en est l'analyse (1 jour)

En tant qu'utilisateur, je veux voir si un fichier est en cours d'analyse, sain ou bloqué, afin de comprendre pourquoi une action est indisponible.

Critères :
- Étant donné un fichier `pending`, quand je regarde la liste, alors une mention « Analyse en cours » s'affiche, et la liste se met à jour seule à la fin (interrogation périodique bornée, pas de push).
- Étant donné un fichier `infected`, alors la ligne indique « Menace détectée » et le nom de la signature ; « Télécharger » et « Ouvrir dans l'éditeur » sont absents ou désactivés avec la raison lisible ; « Supprimer », « Renommer », « Déplacer » et « Versions » restent possibles.
- Étant donné un fichier `unscannable` ou `too_large`, alors la raison est dite en clair (« archive protégée par mot de passe », « trop volumineux pour l'analyse »).
- Compatibilité : lisible à 320 px sans défilement horizontal, état annoncé aux lecteurs d'écran (pas seulement une couleur), FR et EN.

### US-1.3.3 Mes fichiers déjà présents sont analysés après coup (1 à 2 jours)

En tant que propriétaire d'une instance déjà en service, je veux que les fichiers déposés avant l'antivirus soient analysés, afin que la règle s'applique à tout mon drive (D7).

Critères :
- Étant donné le déploiement de la 1.3, quand la migration passe, alors tous les contenus existants (versions comprises) sont `pending` et mis en file d'analyse, à débit borné (l'instance reste utilisable pendant le rattrapage).
- Étant donné un rattrapage interrompu (redémarrage), quand le worker repart, alors il reprend sans réanalyser ce qui a déjà un verdict.
- Étant donné la fin du rattrapage, alors `core admin drive scan-status` (nom indicatif) donne le nombre de contenus par statut, et la liste des `infected` et `unscannable` par identifiant, sans nom de fichier dans les journaux.
- Compatibilité : sur les vrais fichiers de Francis, zéro faux positif, ou chacun expliqué et réglé avant de clore.

### US-1.3.4 Les enregistrements de l'éditeur et les versions sont analysés (1 à 2 jours)

En tant qu'utilisateur de l'éditeur Office, je veux que chaque nouvelle version soit analysée sans que cela me bloque, afin de garder la sécurité sans gêner l'édition.

Critères :
- Étant donné un enregistrement de Collabora (`PutFile`), alors la nouvelle version est analysée comme un téléversement.
- Étant donné une version produite par l'éditeur ou un document vierge créé depuis un modèle du dépôt, quand elle est encore `pending`, alors le fichier se rouvre quand même dans l'éditeur (contenu écrit par notre moteur isolé à partir d'un contenu sain), mais n'est ni prévisualisé ni partagé avant le verdict.
- Étant donné un fichier téléversé encore `pending`, quand je clique « Ouvrir dans l'éditeur », alors l'appli attend le verdict (quelques secondes) et l'annonce, comme le fait déjà la restauration après l'éditeur.
- Étant donné une version actuelle `infected`, quand j'ouvre « Versions », alors je peux restaurer une version `clean` (c'est la sortie de quarantaine normale) ; restaurer une version `infected` est refusé.
- Sécurité : un contenu `infected` n'est jamais servi à Collabora (`GetFile` refusé), même avec un jeton d'édition encore valide.

### US-1.3.5 ClamAV dans la stack de l'instance (2 jours)

En tant qu'exploitant de mon instance, je veux que l'antivirus tourne seul, à jour, sans mettre la machine à genoux, afin de ne pas avoir à le surveiller.

Critères :
- Étant donné `deploy.sh`, quand la mémoire disponible ne permet pas `clamd` en plus de Collabora (seuil à fixer après mesure), alors le déploiement s'arrête avant de démarrer quoi que ce soit, avec un message clair.
- Étant donné le rechargement quotidien des signatures, alors la mémoire de `clamd` ne double pas (rechargement non concurrent : les analyses attendent quelques dizaines de secondes, accepté).
- Étant donné `freshclam`, alors c'est un conteneur séparé, le seul de la paire à sortir sur Internet (443 vers le miroir officiel uniquement), à une fréquence qui respecte les règles du miroir ; `deploy.sh` et la répétition passent de « ces sorties » à « ces sorties plus celle de `freshclam` ».
- Étant donné des signatures vieilles de plus de 3 jours, alors Francis reçoit une alerte (Uptime Kuma vers ntfy, D-55).
- Étant donné une restauration (`pnpm ops:rehearse`), alors les statuts sont restaurés à l'identique et la répétition dépose un EICAR qui finit `infected`.
- Images épinglées par empreinte et vérifiées comme les autres ; licence GPL-2.0 de ClamAV vérifiée par `juridique` (service séparé, non lié au code de NewGate).

### US-1.3.6 Les échecs du worker ne se perdent pas (1 à 2 jours)

En tant qu'exploitant, je veux qu'un événement qui échoue durablement soit mis de côté et signalé, afin de ne pas laisser un fichier `pending` pour toujours sans le savoir.

Critères :
- Étant donné un gestionnaire qui échoue au-delà de 10 tentatives (seuil de D-36), alors l'événement part dans la file des échecs de son module, avec la dernière erreur (sans contenu ni nom de fichier).
- Étant donné un événement en échec, quand Francis lance `core admin events failed list|retry|discard` (noms indicatifs), alors il est listé, rejoué ou abandonné, et l'action est journalisée.
- Étant donné au moins un événement en échec, alors Francis est alerté dans l'heure (mécanisme à choisir par `architecte` et `devops`).
- Le gestionnaire d'effacement S3 (D-48) passe par la même file.

### US-1.3.7 Effacement différé de 48 h (0,5 à 1 jour, selon la question 5)

En tant que propriétaire, je veux qu'un contenu effacé reste 48 h dans S3, afin qu'une restauration de la sauvegarde de la nuit ne perde aucun fichier (promesse de D-52).

Critères :
- Étant donné une corbeille vidée, quand `drive.blobs.discarded` est traité, alors l'objet S3 n'est effacé qu'au moins 48 h plus tard.
- Étant donné une restauration faite le lendemain du vidage, alors `admin verify-storage` ne signale aucun manque.
- Le quota est libéré immédiatement, comme aujourd'hui.

### Hors périmètre de la 1.3 réduite (à verser au backlog)

- Purge planifiée de la corbeille après N jours ; plafond de volume téléversé par jour (`uploadGbPerDay`, D-47) : avant tout utilisateur tiers.
- Réanalyse périodique des fichiers `clean` avec les nouvelles signatures.
- Bouton « Réanalyser » dans l'interface (la commande d'administration suffit).
- Antivirus du mail (pièces jointes entrantes) : reste au backlog du mail, même `clamd` réutilisable plus tard.
- Réconciliation des objets S3 orphelins (D1), purge et plafond d'émission des tickets (D2), plafond de nœuds (D5).
- Notification par courriel d'une menace (l'envoi du mail est en pause).
- Tableau de bord d'administration web.

---

## 1.7 réduite : visionneuse d'images et de PDF

Choix technique à faire par `architecte` et `securite`, contraint par les critères ci-dessous. À savoir avant de choisir : Chrome n'affiche pas un PDF dans une iframe `sandbox` ni sous `CSP: sandbox`, Chrome Android ne lit pas les PDF en ligne du tout, et Safari iOS n'affiche souvent que la première page dans une iframe. Les pistes : pdf.js servi par l'origine de contenu (jamais dans l'origine de l'appli : CVE-2024-4367), ou Collabora en lecture seule (déjà là, mais plus lourd et lié aux verrous).

### US-1.7.1 Voir une image sans la télécharger (1 à 2 jours)

En tant qu'utilisateur, je veux ouvrir une photo ou une capture d'écran d'un clic dans « Fichiers », afin de la regarder sans en laisser une copie sur mon appareil.

Critères :
- Étant donné un fichier `clean` JPEG, PNG, WebP, GIF ou AVIF, quand je clique dessus, alors il s'affiche dans une visionneuse plein écran, ajusté à la fenêtre, avec bascule en taille réelle.
- Étant donné une photo de téléphone avec orientation EXIF, alors elle s'affiche dans le bon sens ; un GIF animé s'anime.
- Étant donné le type, alors il est déterminé par le serveur d'après les premiers octets, pas d'après l'extension ; un fichier dont le contenu ne correspond pas à la liste n'est pas prévisualisé.
- Étant donné une image au-delà d'un plafond (proposé : 50 Mio ou 100 mégapixels), alors la visionneuse propose le téléchargement au lieu de l'afficher.
- Compatibilité : Firefox, Chrome, Safari (macOS, iOS), Chrome Android ; utilisable à 320 px ; pincer pour zoomer sur mobile.
- Sécurité : contenu servi par l'origine de contenu (D-77) avec un ticket court lié au fichier, à la version et à l'utilisateur (modèle de D-46), `nosniff`, type exact, `inline` seulement pour la liste fermée ; contenu `pending`, `infected`, `unscannable` jamais servi en ligne (test) ; Bob et Carol → 404 ; ticket absent des journaux.

### US-1.7.2 Lire un PDF sans le télécharger (2 à 3 jours)

En tant qu'utilisateur, je veux lire un PDF (facture, notice, contrat) dans « Fichiers », sur ordinateur comme sur téléphone, afin de le consulter sans le télécharger.

Critères :
- Étant donné un PDF `clean` de plusieurs pages, quand je l'ouvre, alors toutes les pages se lisent, avec défilement et zoom, sur les cinq navigateurs de la 1.2 (Chrome Android compris, selon la question 4).
- Étant donné un PDF de 50 Mio, alors la première page s'affiche sans attendre tout le fichier (requêtes par plage, déjà permises par D-46).
- Étant donné un PDF protégé par mot de passe, alors la visionneuse le demande, ou propose le téléchargement.
- Étant donné un PDF piégé du corpus (JavaScript, action `/Launch`, URI automatique, formulaire qui s'envoie, fichier incorporé), quand il est affiché, alors aucun script ne s'exécute, aucune requête réseau ne part hors de l'origine de contenu (vérifié par Playwright), aucun fichier incorporé ne s'ouvre.
- Étant donné un lien dans le PDF, alors il ne s'ouvre que sur clic, dans un nouvel onglet, sans `Referer`.
- Sécurité : moteur de rendu jamais exécuté dans l'origine de l'appli (jetons en mémoire, D-38) ; mêmes règles de ticket et de statut que US-1.7.1 ; CSP de l'appli élargie au strict minimum (origine de contenu en `frame-src` ou `img-src`), testée.

### US-1.7.3 Parcourir et sortir de la visionneuse (1 jour)

En tant qu'utilisateur, je veux passer d'un fichier au suivant et télécharger depuis la visionneuse, afin de feuilleter un dossier de photos ou de factures.

Critères :
- Étant donné un dossier avec plusieurs fichiers prévisualisables, alors « Précédent » et « Suivant » (et les flèches du clavier) passent de l'un à l'autre dans l'ordre de la liste, en sautant les autres fichiers.
- Étant donné la visionneuse ouverte, alors Échap ou « Fermer » la ferme et rend le focus à la ligne d'origine ; « Télécharger » reste disponible.
- Compatibilité : boîte de dialogue accessible (focus piégé, titre = nom du fichier, en `<bdi>`), FR et EN.

### US-1.7.4 Les fichiers qu'on ne prévisualise pas le disent (0,5 jour)

En tant qu'utilisateur, je veux comprendre pourquoi un fichier ne s'ouvre pas dans la visionneuse, afin de savoir quoi faire.

Critères :
- Étant donné un SVG, un HEIC, un fichier `pending`, `infected` ou trop gros, quand je l'ouvre, alors la visionneuse dit pourquoi (« aperçu non disponible pour ce format », « analyse en cours », « menace détectée ») et propose le téléchargement quand il est permis.
- Sécurité : un SVG piégé (script, `foreignObject`, image distante) n'est jamais rendu en ligne, y compris renommé en `.png` (test E2E, critère de la 1.7).

### Hors périmètre de la 1.7 réduite (backlog, déjà noté ou à verser)

- Miniatures dans la liste (et leur worker de conversion isolé).
- HEIC : seul Safari le lit nativement ; il faudrait une conversion isolée (même chantier que les miniatures). À rouvrir si les photos de Francis viennent d'un iPhone.
- Recherche par nom dans le drive.
- Texte, Markdown, audio, vidéo, Office et ODF en lecture seule.
- Recherche dans le texte d'un PDF, annotations, impression depuis la visionneuse, diaporama, rotation enregistrée, lien partageable vers un aperçu.
- Visionneuse des pièces jointes du mail (même brique réutilisable plus tard).

---

## Questions pour Francis (au plus 5)

1. **Fichiers non analysables** (archive 7z ou ZIP protégée par mot de passe, bombe ZIP, fichier au-delà de la taille analysée, par exemple une vidéo de plusieurs Gio). Le critère de la 1.3 dit : bloqués. *Recommandation* : deux cas. Archives chiffrées et bombes : bloquées, mais **le propriétaire peut les libérer** par une action explicite et confirmée (il les télécharge alors, jamais d'aperçu ni de partage) ; c'est le risque déjà accepté d'un fichier qui ne revient qu'à celui qui l'a déposé. Trop volumineux (au-delà de 1 Gio, à mesurer) : téléchargeable par le propriétaire, ni aperçu ni partage. Un faux positif `infected` ne se libère que par une commande d'administration journalisée.
2. **Mémoire** : ClamAV demande environ 1,2 à 1,5 Gio en permanence sur la machine de 8 Go, à côté de Collabora (1,5 Gio au plus). *Recommandation* : l'accepter, avec une mesure de la mémoire libre avant la PR de mise en service et un arrêt de `deploy.sh` si elle manque ; pendant le rechargement quotidien des signatures, les analyses attendent quelques dizaines de secondes plutôt que de doubler la mémoire.
3. **Fichiers déjà présents** : *recommandation* analyse automatique de tout le drive (versions comprises) au déploiement, en arrière-plan ; pendant le rattrapage, tu continues à télécharger tes fichiers ; un ancien fichier trouvé infecté devient bloqué du jour au lendemain, avec la raison affichée.
4. **PDF sur téléphone** : la lecture sur Chrome Android est-elle indispensable ? Elle écarte la solution la plus simple (visionneuse intégrée du navigateur) au profit de pdf.js sur l'origine de contenu ou de Collabora. *Recommandation* : oui, indispensable (tu as fait la recette de la 2.3 sur téléphone, et c'est là que télécharger un PDF gêne le plus).
5. **Effacement différé de 48 h** (promis à la 1.3 par D-52, pas encore fait) : *recommandation* le garder dans la 1.3 réduite (une demi-journée à un jour) : il protège la restauration, donc « aucune donnée perdue ».

## Indicateurs d'usage

Mesurés par requête sur l'instance (compteurs journaliers de `drive`, sans nom de fichier ni télémétrie tierce).

- **Principal (1.7)** : part des consultations d'images et de PDF faites dans la visionneuse plutôt que par téléchargement. Cible : au moins 80 % sur 4 semaines, et au moins une ouverture dans la visionneuse 3 jours sur 7.
- **Fiabilité (1.3)** : aucun contenu `pending` depuis plus de 10 minutes, file des échecs vide, signatures de moins de 3 jours, zéro faux positif sur tes fichiers. Un indicateur au rouge 2 semaines interrompt la suite (règle de D-56).

## Risques

- **Mémoire** de la machine de 8 Go (ClamAV, Collabora, Stalwart, Postgres, Keycloak) : arrêts du noyau pour manque de mémoire si la mesure est mal faite. Parade : mesure avant mise en service, plafonds par conteneur, contrôle dans `deploy.sh`.
- **Faux positifs** de ClamAV sur des documents à macros ou des PDF protégés : réglages explicites (pas d'alerte macros OLE2 ni documents chiffrés), corpus et vrais fichiers analysés avant de clore.
- **Rendu PDF selon les navigateurs** (sandbox de Chrome, Android, iOS) : le choix technique peut coûter plus que prévu ; c'est pourquoi la question 4 doit être tranchée avant le plan.
- **Moteur PDF exploitable** (pdf.js a déjà permis l'exécution de JavaScript) : rendu cantonné à l'origine de contenu, versions suivies par Dependabot, corpus piégé en E2E.
- **Nouvelle sortie Internet** (`freshclam`) sur une instance où tout est fermé (D-71, D-73) : réseau dédié, 443 vers le seul miroir, contrôlée par `deploy.sh` et la répétition.
- **Éparpillement** : miniatures, HEIC, vidéo et recherche sont la suite naturelle et tentante. Tout passe par le backlog ; la 1.7 réduite se clôt sur son indicateur, pas sur la liste complète de la 1.7.
- **Décisions à écrire** par `architecte` : statuts d'analyse et règle d'accès par statut, file des échecs (précise D-36), ClamAV dans la stack (amende D-71 et D-73 pour `freshclam`), choix du moteur PDF et usage de l'origine de contenu par `drive` (précise D-77).
