# Compatibilité de l'éditeur Office (WOPI, Collabora)

Grille de la phase 2.3 (D-27, D-84 à D-87). Cette page couvre le protocole WOPI entre `core` et l'éditeur. Les essais d'ouverture et d'enregistrement de vrais fichiers sont dans `docs/notes/cadrage-2.3-office.md` ; la recette sur l'instance viendra avec la tâche 12.

## Validateur WOPI de Microsoft (`pnpm test:office`, en CI)

`microsoft/wopi-validator-core` au commit `b37a6c27af243be5e7c78a3bee3ee605fcc90cb6`, compilé dans un conteneur sans accès au réseau ; il ne joint que `core` de test. Ses demandes sont signées avec deux clés de test, publiées dans une découverte factice : la vérification des preuves reste active.

Catégories `WopiCore` et `OfficeOnline` : 130 cas, **45 passés, 85 ignorés, aucun échec**. Un cas est ignoré quand `CheckFileInfo` n'annonce pas la fonction qu'il essaie. Le test échoue si ce tableau ne correspond plus au résultat.

| Groupe | Passés | Ignorés | Raison |
|---|---|---|---|
| `CheckFileInfoSchema` | 3 | 0 | |
| `BaseWopiViewing` | 2 | 0 | |
| `Locks` | 13 | 0 | |
| `GetLock` | 3 | 0 | |
| `EditFlows` | 5 | 0 | |
| `FileVersion` | 6 | 0 | |
| `PutRelativeFileUnsupported` | 6 | 0 | |
| `ProofKeys` | 7 | 0 | |
| `ExtendedLockLength` | 0 | 1 | `SupportsExtendedLockLength` non annoncé, car hors de la liste retenue pour `CheckFileInfo`. `core` accepte pourtant 1 024 caractères |
| `PutUserInfo` | 0 | 1 | `SupportsUserInfo` non annoncé : NewGate ne garde pas de préférences pour l'éditeur |
| `PutRelativeFile` | 0 | 14 | `UserCanNotWriteRelative: true` : l'éditeur ne crée pas d'autre fichier (« Enregistrer sous ») |
| `RenameFileIfCreateChildFileIsNotSupported` | 0 | 6 | `SupportsDeleteFile` non annoncé : l'éditeur ne supprime ni ne renomme, cela se fait dans « Fichiers » |
| `RenameFileIfCreateChildFileIsSupported` | 0 | 6 | `SupportsContainers` non annoncé : l'éditeur ne voit pas les dossiers |
| `Ecosystem` | 0 | 4 | `SupportsContainers` non annoncé |
| `Container` | 0 | 6 | `SupportsContainers` non annoncé |
| `RenameContainer` | 0 | 2 | `SupportsContainers` non annoncé |
| `EnumerateAncestorsAndChildren` | 0 | 7 | `SupportsContainers` non annoncé |
| `CreateChildFileAndDeleteFile` | 0 | 13 | `SupportsContainers` non annoncé |
| `FileUrlUsage` | 0 | 1 | `FileUrl` absent : le contenu ne passe que par `core`, jamais par une adresse directe |
| `FileUrlViewOnly` | 0 | 1 | `FileUrl` absent |
| `GetSharingUrlForFileWithTypeReadOnly` | 0 | 1 | `SupportedShareUrlTypes` absent : pas de partage depuis l'éditeur |
| `GetSharingUrlForFileWithTypeReadWrite` | 0 | 1 | `SupportedShareUrlTypes` absent |
| `GetSharingUrlForFileWithUnknownType` | 0 | 1 | `SupportedShareUrlTypes` absent |
| `GetSharingUrlForContainerWithTypeReadOnly` | 0 | 1 | `SupportsContainers` non annoncé |
| `GetSharingUrlForContainerWithTypeReadWrite` | 0 | 1 | `SupportsContainers` non annoncé |
| `GetSharingUrlForContainerWithUnknownType` | 0 | 1 | `SupportsContainers` non annoncé |
| `AddActivities` | 0 | 17 | `SupportsAddActivities` non annoncé : pas de fil d'activité des documents |

Ne sont pas lancés : les 92 cas `WopiCoauth` (coédition propre à Microsoft 365) et les 2 cas `OfficeNativeClient` (Office de bureau).

Deux réglages propres au test :

- le fichier s'appelle `test.wopitest`, extension que le validateur exige. Elle est injectée dans `core` de test ; la liste des formats ouverts ne change pas.
- `PutUnlockedFile` enregistre d'abord un fichier de zéro octet. `core` ne l'admet que pour un format sans exigence ZIP, donc jamais pour les six formats ouverts (`docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`) : un enregistrement vide y est refusé (422), pour ne pas effacer un document.

## Éditeur dans le navigateur

Relevé avec Collabora CODE 26.04.6.2. Les essais sont dans `apps/web/e2e/office*.e2e.ts` (`pnpm e2e:office`). **À chaque changement d'image, tout ce tableau et les messages échangés avec l'appli sont à remesurer.**

| Fonction | Chromium | Firefox | WebKit (Safari) | Téléphone (Android, iPhone), 390 px |
|---|---|---|---|---|
| DOCX : créer, taper, enregistrer, relire | oui | oui | oui | oui (Android) |
| XLSX : texte, nombre, formule | oui | oui | oui | oui |
| PPTX : taper un titre | oui | oui | oui | oui (Android) |
| Copier et coller au clavier | oui | oui | oui | non essayé |
| Copier d'un document à un autre, mise en forme gardée | oui | non essayé | non essayé | non essayé |
| Insérer une image du poste | oui | oui | oui | non essayé |
| Exporter en PDF (Fichier > Télécharger sous) | oui | oui | oui | non essayé |
| Raccourcis clavier (menu Aide) | oui | oui | oui | sans objet |
| Thème sombre du système suivi | oui | non essayé | non essayé | non essayé |

« WebKit » est le moteur de Safari fourni par Playwright, pas Safari lui-même. Rien n'a été essayé sur un vrai appareil Apple.

### Ce qui surprend ou ne marche pas

- **Affichage compact** (D-99) : menus et une rangée d'icônes, volet « Propriétés » fermé, barre d'état dans le tableur seulement. Le ruban revient par Affichage > « Utiliser la vue en onglets », et le navigateur s'en souvient. L'éditeur double-encode l'adresse des images de bouton dans cet affichage : la nôtre est en base64.
- **Présentations, « Insérer une diapo » (« Nouveau » dans le ruban)** : depuis la diapositive de titre, la diapositive ajoutée affiche un titre et un texte à puces, mais le fichier la rattache à la disposition « Diapositive de titre ». Effet probable dans PowerPoint, non essayé : « Rétablir » la diapositive lui donne cette disposition. Contournement : « Changer la mise en page » dans la barre, ou « Mises en page » dans le volet, pour choisir une autre disposition (effet dans le fichier non vérifié).
- **Noms de fonctions** : ceux de la langue de l'interface, `=SOMME(…)` en français ; `=SUM(…)` y donne `#NOM ?`. Le fichier garde le nom international, qu'Excel traduit.
- **Tout début d'ouverture** : les touches tapées dans la première demi-seconde sont perdues, et la visite guidée peut prendre le clavier pendant une frappe. Cela se voit à l'écran ; l'appli pose la question si une cellule est restée ouverte.
- **Formule fausse** (`=1+*`) : l'éditeur ouvre une fenêtre de correction, sans le dire à l'appli. « Retour » pose alors la question. Fermer l'onglet avant d'y répondre peut perdre cette cellule.
- **Cellule en cours de saisie** : cliquer hors de l'éditeur la valide, comme le ferait Entrée. C'est donc le cas avec « Retour », même suivi de « Quitter sans enregistrer », ou en changeant d'application dans NewGate.
- **Fermer l'onglet juste après avoir tapé dans un tableur** : la question est posée, sauf si l'onglet se ferme moins de 250 ms après la dernière touche ; cette touche est alors perdue, sans question (mesuré, Chromium et Firefox). Un clic seul, ou un classeur auquel on n'a pas touché, se ferme sans question.
- **Firefox, retour du réseau après une coupure** : les touches tapées juste au retour peuvent s'insérer au mauvais endroit (« Avant. Rès.Pendant. Ap » au lieu de « Avant. Pendant. Après. », 4 essais sur 4). Rien n'est perdu ; Chromium n'est pas touché.
- **Cellule protégée, formule matricielle** : cliquer dessus puis aussitôt sur « Retour » peut poser une question inutile. L'appli rouvre la cellule pour chercher une formule fausse, et l'éditeur refuse de rouvrir une cellule protégée ou une partie de matrice (raisonné, non essayé). Parade : « Rester dans l'éditeur », sélectionner une cellule ordinaire, puis « Retour ».
- **Très grande sélection de cellules** : Ctrl+C juste après peut copier l'ancien contenu. L'éditeur n'en fournit pas la copie à temps, et ne le dit pas.
- **Très grande sélection de cellules, puis fermeture de l'onglet** : fermer l'onglet moins de 1,25 s après une action sur une telle sélection peut poser une question inutile. L'éditeur ne répond pas à la copie, et l'appli attend une seconde avant de conclure qu'aucune cellule n'est ouverte.
- **Commentaires** : « Retour » garde tout commentaire ouvert : neuf, réponse ou modification en DOCX et PPTX, neuf ou modification en XLSX (l'éditeur ne propose pas de répondre dans un tableur). Fermer l'onglet avec un commentaire neuf ouvert dans un texte ou une présentation pose la question ; pas avec une réponse, une modification, ni un commentaire de tableur.
- **Après un arrêt brutal de l'éditeur** : le fichier garde son dernier enregistrement, mais s'ouvre en lecture seule jusqu'à l'échéance du verrou, 30 minutes au plus. Collabora n'affiche pas son message dans ce cas (mesuré) et n'en prévient pas l'appli.
- **Téléphone et tablette** : l'éditeur ouvre toujours en lecture. L'appli dit de toucher le crayon.
- **Visite guidée** : proposée une fois par type de document et par navigateur. Aucun réglage du serveur ne l'enlève.
- **Aide** : « Forum », « Signaler un problème », « Dernières mises à jour », « Envoyer des commentaires » et « Audit du serveur » sont masqués. Ces entrées ouvrent un site extérieur ou une page que la liste blanche ferme. « Audit du serveur » revenait après coup environ une fois sur deux : `core` déclare donc aussi `IsAdminUser: false`.
- **Taille** : une image insérée ou un contenu collé ne dépasse pas 20 Mio.
- **Safari** : un lien de téléchargement refusé par `core` donne un petit fichier d'erreur au lieu d'un message. Le document ouvert n'est pas touché. Le lien est demandé juste avant : le cas est rare.

### Sortir de l'éditeur au clavier

Le texte garde toutes les touches, Tab comprise. Maj+F6 va à la barre d'outils (une fois dans un document, trois fois dans un tableur), Tab mène au bouton « Revenir à la barre NewGate », Entrée l'active. Avec le ruban, c'est Maj+Tab. Le focus va alors au bandeau s'il y en a un, sinon au lien « Retour ». Cette aide est lue par les lecteurs d'écran à l'entrée dans l'éditeur.

### Pannes

| Panne | Ce que voit la personne | Contenu |
|---|---|---|
| Espace plein | Message de l'éditeur et bandeau ; document en lecture seule ; « Télécharger ma copie » contient le texte | Dernier enregistrement intact |
| Éditeur arrêté | « Le serveur a été déconnecté. », question à la fermeture, puis bandeau en moins d'une minute | Dernier enregistrement intact |
| Enregistrement plus long que 10 s, « Retour » aussitôt | Question et bandeau ; l'enregistrement repart ensuite, parfois après une demi-minute | Rien de perdu si la personne reste |
| Réseau coupé plus de 3 s pendant la frappe, même dans un document déjà enregistré | Question à la fermeture et avec « Retour », pas de bandeau | Tout est enregistré au retour du réseau |

### Dans Microsoft Office

Essai de Francis du 2026-12-14 : les trois modèles vierges s'ouvrent dans Word, Excel en ligne et PowerPoint 16 sans réparation signalée. PowerPoint montre trois dispositions ; les lignes d'Excel font 15 points. Essai de Francis du 2026-12-16 : un DOCX, un XLSX et un PPTX **enregistrés par l'éditeur** (texte mis en forme, tableau, formules, image, deux diapositives) s'ouvrent dans Word, Excel et PowerPoint sans réparation, contenu intact.

### Recette sur l'instance personnelle

Recette de Francis du 2026-12-21, sur l'instance, par le réseau privé :
- **Ce qui a été essayé** : un document, un tableur et une présentation créés dans « Fichiers », modifiés, téléchargés, puis ouverts dans Word, Excel et PowerPoint en ligne. Le texte mis en forme, le tableau, les cellules et les deux diapositives sont intacts. La version précédente a été restaurée, et un essai a été fait depuis le téléphone avec Netbird. Tout fonctionne.
- **Restauration juste après la sortie de l'éditeur** : refusée pendant quelques secondes, le temps que Collabora enregistre une dernière fois puis rende le fichier. Depuis, le panneau des versions affiche « L'éditeur termine l'enregistrement… » et réessaie chaque seconde, pendant 15 s au plus. Il n'affiche « encore ouvert » qu'au-delà. Pendant cette attente, la règle de `core` reste la même : pas de restauration tant que le fichier est réservé.
- **Demandé à cette occasion** : ouvrir les images et les PDF sans les télécharger (backlog).

## Ce que montre Collabora quand `core` refuse un enregistrement

Relevé dans Chromium avec Collabora CODE 26.04.6.2, interface en français.

| Refus | Réponse | Ce que voit la personne |
|---|---|---|
| Fichier modifié par une autre session | 428 | Le message de NewGate, en français ou en anglais ; le document reste ouvert |
| Verrou d'un autre | 409 | « Le document n'a pas pu être enregistré, veuillez vérifier vos droits. » Si la date du fichier a changé, une fenêtre propose « Abandonner », qui efface le texte |
| Quota ou taille dépassés | 413 | « L'enregistrement a échoué car le document est trop lourd ou dépasse l'espace de stockage restant. » Le document passe en lecture seule et reste téléchargeable |
| Session expirée ou révoquée | 404 | Aucun message relevé ; l'éditeur envoie `App_TokenExpired` à l'appli, qui doit prévenir |
