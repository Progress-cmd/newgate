# Fichiers : visionneuse d'images et de PDF (maquettes, tâches 15 et 16)

Statut : conception à suivre pour les tâches 15 et 16 de `docs/plans/2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md`. Références : D-90, D-94, D-95, `docs/design/drive-statuts-analyse.md`. Les points qui posent problème sont au § 11 ; rien d'autre n'est laissé au choix.

« L'appli » désigne la fenêtre React de Fichiers (tâche 16) ; « la page » désigne le document de l'iframe servi sous `/v/` (tâche 15).

## 0. Objectif et parcours

Objectif : consulter une image ou un PDF sans le télécharger, passer au suivant, revenir où l'on était.

1. Je clique sur le nom d'un fichier : la fenêtre plein écran s'ouvre, puis le contenu s'affiche.
2. Je lis, j'agrandis, je passe au précédent ou au suivant.
3. Si l'aperçu est impossible, la fenêtre dit pourquoi ; « Télécharger » est actif quand c'est permis.
4. Je ferme : le focus revient à la ligne d'où je suis parti.

Hors périmètre : miniatures, diaporama, recherche dans le PDF, impression, annotations, aperçu d'une ancienne version ou d'un élément de la corbeille, adresse partageable.

## 1. Répartition des commandes

Une commande vit à un seul endroit.

| Commande | Appli (en-tête) | Page (iframe) |
|---|---|---|
| Nom, position dans le dossier | oui | non (la page ignore le nom) |
| Précédent, Suivant, Fermer | boutons | touches seulement (`prev`, `next`, `close`), aucun bouton |
| Télécharger | oui | non |
| Zoom, taille réelle ou ajustée | non | oui |
| Page courante sur total | non | oui (PDF) |
| Mot de passe | non | oui |
| Chargement | jusqu'au premier `load` de l'iframe | ensuite |
| Refus, panne, hors ligne, ticket expiré | oui | non (sauf mot de passe) |

## 2. Fenêtre de l'appli

### 2.1 Ordinateur (640 px et plus)

```
+------------------------------------------------------------------------------+
| facture-mars.pdf  3 sur 12     [< Précédent] [Suivant >] [Télécharger] [Fermer]|
+------------------------------------------------------------------------------+
| (iframe : toute la place restante)                                           |
+------------------------------------------------------------------------------+
```

### 2.2 Sous 640 px, dont 320 px

```
+------------------------------+
| rapport-annuel-des-comptes-  |
| consolidés-2026-version-d…   |
| 3 sur 12                     |
| [<] [>]            [⤓]  [✕]  |
+------------------------------+
|           iframe             |
+------------------------------+
```

- L'ordre du DOM est le même à toutes les largeurs : titre, position, Précédent, Suivant, Télécharger, Fermer, bandeau éventuel, corps. Aucun `order` CSS.
- Sous 640 px, les quatre boutons montrent leur icône seule ; leur libellé reste dans le DOM (`VisuallyHidden`). Cibles de 44 × 44 px.
- Icônes à ajouter dans `icons.tsx` : chevron gauche, chevron droit, flèche vers un trait (télécharger), croix. SVG en ligne, trait 1,5 px, `currentColor`, `aria-hidden`. Les chevrons se retournent en RTL (`rtl:-scale-x-100`).
- Fenêtre : `100vw` × `100dvh`, sans bordure ni rayon, fond `bg`, marges `env(safe-area-inset-*)`. L'en-tête a une bordure basse `border`. L'iframe prend `flex-1 min-h-0 w-full border-0`.
- À partir de 640 px, la position est à côté du nom. Le titre garde au moins 14 rem : quand la place manque, les commandes passent à la ligne.
- Texte agrandi sur un écran étroit : les commandes passent à la ligne (`flex-wrap`), aucune ne sort de l'écran.
- Le corps garde au moins 12 rem (l'iframe comprend la barre de la page du PDF) ; sur un écran plus bas, c'est la fenêtre qui défile.

### 2.3 Nom et position

- Titre : `<h2 tabIndex={-1} data-autofocus>` contenant `<bdi>{name}</bdi>`, `line-clamp-2`, `[overflow-wrap:anywhere]`, attribut `title={name}`. Le texte entier reste dans le DOM.
- Position : rang parmi les fichiers **prévisualisables** des lignes chargées, « 3 sur 12 » ; « 3 sur 12 ou plus » tant que `hasNextPage`. Masquée quand le fichier affiché n'est pas prévisualisable.
- Sur le dernier prévisualisable chargé avec `hasNextPage`, « Suivant » reste actif : il charge les pages suivantes (`fetchNextPage`) jusqu'à trouver un fichier ou arriver au bout.

### 2.4 Composants

- `Dialog` (`packages/ui`) : ajouter `variant?: 'modal' | 'fullscreen'` (défaut `modal`), `actions?: ReactNode` (rendu après le titre, dans le même en-tête), `subtitle?: ReactNode` (sous le titre) ; `title` passe à `ReactNode`. En `fullscreen`, le titre porte `data-autofocus` et `tabIndex={-1}`. Les classes du mode modal ne sont pas appliquées en plein écran (`cx` ne résout pas les conflits). Le `flex` va sur le conteneur intérieur, jamais sur `<dialog>`, sinon un dialogue fermé reste visible.
- `Button` : ajouter `aria-disabled:cursor-not-allowed aria-disabled:opacity-60` à `buttonClasses`. Un bouton indisponible est `aria-disabled`, jamais `disabled` : il reste focalisable et son clic ne fait rien.
- Réutilisés : `Spinner`, `Alert`, `VisuallyHidden`, `ScanMention`, `scanPresentation`, `InfectedDownloadDialog`, `startDownload`.
- Aucun jeton à ajouter côté appli.

## 3. États de la fenêtre

Un seul corps à la fois sous l'en-tête. Les panneaux sont centrés, `max-w-[32rem]`, avec `p-4`.

| État | Déclencheur | Corps | En-tête |
|---|---|---|---|
| Préparation | ouverture, changement de fichier | `Spinner` « Ouverture de l'aperçu… » (`POST …/preview`) | tout actif |
| Chargement de la page | iframe créée | la même `Spinner`, superposée à l'iframe, retirée au premier `load` | tout actif |
| Affiché | `ready` | iframe seule | tout actif |
| Mot de passe | `error: password` | iframe seule (la page demande) | tout actif |
| Lent | ni `ready` ni `password` 20 s après la création de l'iframe | iframe conservée, bandeau `Alert tone="info"` avec « Réessayer » ; retiré au premier message | tout actif |
| Échec avant l'affichage | `error: load`, sans `ready` | iframe retirée, `Alert tone="error"` + « Réessayer » | tout actif |
| Ticket expiré avant l'affichage | `error: expired`, sans `ready` | un nouveau ticket et une iframe neuve, sans message ; la seconde fois pour ce fichier, panneau « L'aperçu a expiré » + « Réessayer » | tout actif |
| Lecture en échec après l'affichage | `error: load` ou `expired` après `ready` | iframe conservée, bandeau `info` « Une partie du fichier peut manquer. » + « Réessayer », annoncé une fois ; sur `expired`, la liste est relue | tout actif |
| Refus | voir 3.1 | panneau, pas d'iframe | selon 3.1 |
| Disparu | `POST` répond 404 | panneau « introuvable » ; la liste est relue | Télécharger indisponible |
| Autre erreur d'API | 429, 503, réseau | `Alert` avec `problemMessage(t, error)` + « Réessayer » ; aucune relance automatique ajoutée | tout actif |
| Hors ligne, rien d'affiché | `!online` | « Vous êtes hors ligne » ; ouverture automatique au retour du réseau. Refus déjà connu : son panneau reste, avec « Vous êtes hors ligne. » | Précédent, Suivant, Télécharger indisponibles, reliés à ce texte par `aria-describedby` |
| Hors ligne, contenu affiché | `!online` | iframe conservée, bandeau `info` ; `error: load` est alors ignoré ; au retour du réseau, le bandeau dit « Une partie du fichier peut manquer. » et propose « Réessayer » si un tel message a été reçu | idem |

- **Un aperçu déjà affiché n'est jamais retiré par un échec de lecture** (coupure, ticket expiré, page qui ne se rend pas). Seul `ready` vaut affichage, pas `password`. Une menace détectée, un droit retiré ou un fichier supprimé, constatés par l'appli, gardent leur effet (refus, panneau « introuvable » au « Réessayer »).
- Le compteur « une fois » du ticket expiré repart à zéro quand on change de fichier, pas sur `ready`.
- « Réessayer » demande toujours un nouveau ticket et crée une iframe neuve. Un PDF s'y rouvre à la page lue : la page annonce chaque changement (message `page`, champ `page` entier), l'appli l'ajoute à l'adresse suivante (`&page=7`). Oublié dès qu'on change de fichier, ou si l'aperçu échoue avant de s'afficher : la page demandée est peut-être en cause.
- Une réponse de `POST …/preview` arrivée après un changement de fichier ou une fermeture est ignorée.
- Deuxième `load` de la même iframe : la fenêtre se ferme, le focus revient à la ligne, annonce `drive.viewer.closedNavigation`.
- Vide : sans objet (la fenêtre s'ouvre toujours sur un fichier). Conflit de co-édition : sans objet, le ticket désigne un contenu figé.

### 3.1 Raisons d'indisponibilité

Le statut d'analyse (`node.scan`) passe d'abord. Pour un fichier sain (ou `scan` nul) avec `preview: null`, l'appli appelle quand même `POST …/preview` et affiche la raison (`reason`) du 422 : elle ne devine jamais la taille ni les pixels. Cela demande d'ajouter `reason?: string` à `ApiError`.

| Cas | Titre du panneau | Texte | Télécharger |
|---|---|---|---|
| `format` | Aperçu non disponible pour ce format | Téléchargez le fichier pour l'ouvrir sur votre appareil. | actif |
| `too-large` | Trop volumineux pour l'aperçu | Images : 50 Mo et 100 mégapixels au plus. PDF : 200 Mo au plus. | actif |
| `disabled` (422, aperçus désactivés dans l'instance) | Aperçu indisponible | L'aperçu n'est pas activé. | actif |
| `pending` | Analyse en cours | L'aperçu s'affichera quand l'analyse sera terminée. | déposant : actif ; autre : `uploaderOnly` |
| `infected` | Menace détectée | la signature seule (`ScanMention signatureOnly`, avec la mention de libération s'il y en a une) | `infected` ; libéré par l'administration et déposant : actif avec `InfectedDownloadDialog` |
| `unscannable`, non libéré | Aperçu non disponible | `ScanMention` | `releaseFirst` ou `unscannable` |
| `unscannable`, libéré | Aperçu non disponible | Un fichier libéré ne s'affiche pas et ne se partage pas. | déposant : actif |
| `too_large` (analyse) | Aperçu non disponible | `ScanMention` | déposant : actif ; autre : `uploaderOnlyAlways` |

- Titre du panneau : `<h3>`. Les raisons de « Télécharger » indisponible sont les textes `drive.scan.reason.*`, affichés dans le panneau et reliés au bouton par `aria-describedby`. L'état du bouton vient de `scanPresentation(scan).download`.
- Refus `scan-pending` du serveur alors que la liste relue dit le fichier sain : le panneau propose « Réessayer ».
- « Libérer pour moi » n'est pas proposé dans la visionneuse : il reste dans le menu de la ligne.
- Fichier `pending` ouvert : l'interrogation existante de la liste continue. Quand le verdict est sain, le corps passe à l'aperçu sans déplacer le focus et annonce `drive.viewer.scanDone`.

### 3.2 Premier et dernier fichier

« Précédent » sur le premier (« Suivant » sur le dernier sans page suivante) est `aria-disabled`, décrit par la position (`aria-describedby`). L'activer, au bouton ou à la flèche, annonce « Premier fichier » ou « Dernier fichier ». Un seul prévisualisable : les deux sont indisponibles. Pas de boucle.

### 3.3 Télécharger et liste qui change

- Télécharger : `issueDriveDownload` puis `startDownload`, la fenêtre reste ouverte, le focus reste sur le bouton. Pendant la demande : `aria-disabled`. Un échec s'affiche en `Alert` **dans** la fenêtre (celle de la page est inerte derrière un dialogue modal). La demande en cours et son échec appartiennent à leur fichier : ils ne suivent pas au suivant.
- « Précédent » pendant que « Suivant » lit les pages suivantes abandonne cette recherche.
- Si le fichier affiché quitte la liste (retiré ailleurs), il reste affiché ; Précédent et Suivant repartent de son dernier rang connu.

## 4. Page de l'iframe

### 4.1 Langue, thème, origine de l'appli

- Langue : l'appli ajoute `&lang=fr` ou `&lang=en` à l'adresse reçue (`…#t=<ticket>&lang=fr`). Ce n'est pas un message. `ticket.ts` n'accepte que ces deux valeurs (défaut : `navigator.languages`, puis `en`) et les lit avant de vider le fragment ; `&page=` n'accepte qu'un entier de 1 à 6 chiffres, ramené au nombre de pages du document. La page pose `<html lang>` et `dir`, et un `<title>` « Aperçu d'image » ou « Aperçu PDF ».
- Thème : `prefers-color-scheme` seul, comme l'appli.
- Origine de l'appli pour `postMessage` : `<meta name="newgate-app-origin" content="__NEWGATE_APP_ORIGIN__">`, remplacée au démarrage de l'image comme le jeton de la CSP.
- Aucun code ni jeton partagé : `viewer.css`, fichier externe (la CSP interdit le style en ligne), recopie les valeurs ci-dessous sous les mêmes noms. Un test compare ces valeurs à `packages/ui/src/tokens.css` (lecture du fichier, sans import dans la page).

| Variable | Clair | Sombre | Usage |
|---|---|---|---|
| `--ng-color-bg` | `#ffffff` | `#14161a` | barre d'outils |
| `--ng-color-surface` | `#f4f5f7` | `#1e2127` | fond autour du contenu |
| `--ng-color-text` | `#1a1d23` | `#eceef2` | texte |
| `--ng-color-text-muted` | `#545a65` | `#a8aeb9` | « sur 12 », pourcentage |
| `--ng-color-border` | `#c4c9d1` | `#3d424c` | séparateurs seulement |
| `--ng-color-accent` | `#1f5fbf` | `#7fb0ff` | bouton principal, bouton enfoncé |
| `--ng-color-accent-text` | `#ffffff` | `#0d1220` | texte sur accent |
| `--ng-color-focus` | `#1f5fbf` | `#7fb0ff` | focus |
| `--ng-color-danger-text` | `#b42318` | `#ff8a80` | erreurs |
| `--v-color-control` (propre à la page) | `#6b7280` | `#8b93a1` | bordure des champs et boutons |

Autres valeurs : police `system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Liberation Sans', sans-serif` ; texte `1rem`, secondaire `0.875rem` ; espacements `0.25rem`, `0.5rem`, `1rem` ; rayons `0.25rem`, `0.5rem` ; focus `outline: 3px solid; outline-offset: 2px` (décalage `-3px` sur la zone de défilement, pour qu'il ne soit pas coupé) ; `color-scheme: light dark`. Les pages d'un PDF restent blanches en thème sombre (aucune inversion). Sous `prefers-reduced-motion`, aucune animation ni défilement doux.

### 4.2 Mise en page

PDF :
```
+--------------------------------------------------------------+
| [−] 100 % [+]  [Taille réelle]           Page [ 3 ] sur 12   |  groupe « Affichage »
+--------------------------------------------------------------+
|                     zone de défilement (tabindex=0)          |
+--------------------------------------------------------------+
```
Image, sans barre :
```
+--------------------------------------------------------------+
|                     zone de défilement (tabindex=0)          |
|                                            [Taille réelle]   |  bouton posé, si l'image dépasse
+--------------------------------------------------------------+
```

- PDF seulement : barre en haut, dans un `<div role="group" aria-label="Affichage">` : chaque commande est atteinte par Tab (pas de rôle `toolbar`, qui imposerait les flèches). Elle passe à la ligne (`flex-wrap`), jamais de défilement horizontal de la barre. Boutons de 44 × 44 px sous 640 px, 32 × 32 au-dessus.
- Zone de défilement : `position: absolute` sous la barre, `overflow: auto`, `tabindex="0"`, `role="region"`, `aria-label` « Contenu du document » ou « Image ». Quand la fenêtre de l'iframe reçoit le focus et que `document.activeElement` est `body`, la page focalise cette zone : flèches, Page suivante et Espace défilent aussitôt.
- « Taille réelle » : bouton à libellé fixe avec `aria-pressed`. Relâché = ajusté (image : contenue dans la zone, jamais agrandie ; PDF : `currentScaleValue = 'auto'`). Enfoncé = 100 %.
- Image : pas de barre. « Taille réelle » est un bouton posé dans le coin bas de fin (à 1 rem des bords), fond opaque et double liseré (`bg` puis `--v-color-control`), lisible sur n'importe quelle image. Il n'est montré que si l'image dépasse la zone, ou tant que la taille réelle est active ; recalculé au redimensionnement. Quand il est montré, la zone garde 4,75 rem sous l'image : la fin de l'image se lit au-dessus du bouton. S'il disparaît avec le focus, le focus revient à la zone.
- Image : pas de boutons de zoom ; le zoom du navigateur et le pincement suffisent. Centrage par `margin: auto` dans un conteneur flex, pour que le bord gauche reste atteignable en taille réelle. `alt` : « Aperçu de l'image » (la page ne connaît pas le nom).
- PDF : « − » et « + » (noms « Réduire », « Agrandir »), pas de ×1,25, bornes 25 % à 400 %, `aria-disabled` à la borne. Le pourcentage est localisé (`Intl.NumberFormat`, style `percent`) ; il est annoncé après « − » ou « + » (boutons ou touches), jamais au redimensionnement.
- Page courante : champ `inputmode="numeric"` de `4ch` au moins, nom accessible « Page », suivi de « sur 12 », relié par `aria-describedby`. Entrée applique, valeur bornée à 1..total ; une saisie invalide ou la perte du focus sans Entrée remet la page courante. Il suit le défilement sans annonce.
- Couche de texte et structure du PDF activées (sélection, copie, lecteurs d'écran). Les couches de texte de pdf.js sont sorties de l'ordre de tabulation (`tabindex="-1"`) : sans nom, la zone de défilement suffit au clavier. Pas de `PDFHistory` : aucune entrée d'historique dans l'iframe.
- **Pas de `<form>`** : la directive `sandbox` n'accorde pas `allow-forms`, l'envoi serait bloqué avant l'événement `submit`. Champs validés par `keydown` Entrée, boutons en `type="button"`.

### 4.3 États de la page

| État | Affichage | Message |
|---|---|---|
| Chargement | indicateur centré, `role="status"`, « Chargement… » (PDF : pourcentage visible, non annoncé) | aucun |
| Affiché | région `status` masquée : « Image affichée » ou « PDF affiché, 12 pages » | `ready` |
| Mot de passe | panneau centré (ci-dessous) | `error: password`, une fois |
| 404 sur `/d` | rien | `error: expired` |
| Autre échec (statut HTTP, réseau, fichier abîmé, décodage, mémoire), ticket mal formé | « Impossible d'afficher ce fichier. » | `error: load` |
| Image d'un PDF non affichée : plus de 40 Mpx (AV87), flux illisible ou abîmé | avis posé en bas de la zone, avec « Masquer » ; il se ferme et rend le focus à la zone | annoncé une fois par document (dans « PDF affiché… » s'il est déjà connu) |
| Hors d'un cadre | « Cette page s'ouvre seulement depuis Fichiers. », aucune demande | aucun |

`error: password` signifie « j'attends le mot de passe » : l'appli **ne retire pas** l'iframe.

```
Ce PDF est protégé par un mot de passe
Mot de passe  [••••••••        ] [Afficher le document]
(!) Mot de passe incorrect.
```

- Champ `type="password"`, `autocomplete="off"`, label visible. La page le focalise à son apparition si elle a le focus, sinon dès qu'elle le reçoit.
- Faux mot de passe : message `role="alert"`, `aria-invalid="true"`, relié par `aria-describedby`, texte sélectionné, focus dans le champ. Pas de limite d'essais. Le mot de passe n'est ni conservé ni transmis.
- Juste : le panneau disparaît, focus sur la zone de défilement, puis `ready`.
- Sans mot de passe, « Télécharger » et « Fermer » de l'en-tête restent disponibles.

## 5. Clavier, focus, annonces, tactile

### 5.1 Focus

- À l'ouverture : sur le titre. Le lecteur d'écran dit le nom de la fenêtre. L'appli **ne donne jamais le focus à l'iframe à l'ouverture**, ni sur `ready` : Échap et les flèches fonctionnent même si la page ne répond pas. On entre dans l'iframe par Tab ou au clic.
- Ordre de tabulation : titre (au départ seulement), Précédent, Suivant, Télécharger, Fermer, bandeau, puis iframe (PDF : barre d'affichage, zone de défilement, liens ; image : zone de défilement, « Taille réelle » s'il est montré). Maj+Tab ressort de l'iframe vers l'en-tête.
- Changement par un bouton ou une flèche de l'appli : le focus reste où il est.
- Changement demandé par la page (`prev`, `next`) alors que l'iframe avait le focus : focus sur le titre pendant le chargement ; au `ready` ou `password` de la nouvelle iframe, `iframe.focus()` si le focus est toujours sur le titre. On peut ainsi feuilleter sans quitter la page.
- `password` à la première ouverture : `iframe.focus()` si le focus est toujours sur le titre.
- Retrait de l'iframe alors qu'elle avait le focus (échec, refus) : focus sur le titre.
- Fermeture (bouton, Échap, `close`, navigation de la page) : le focus revient à la **ligne d'origine**, sur ce qui a ouvert la fenêtre (le nom, ou le bouton `⋯` si ouverte par le menu). Ligne disparue : titre du dossier.

### 5.2 Touches

| Touche | Appli (focus dans l'en-tête ou un panneau) | Page (focus dans l'iframe) |
|---|---|---|
| Échap | ferme (`cancel` natif du `<dialog>`) | champ Page modifié ou mot de passe saisi : efface ; sinon `close` |
| Flèche gauche, droite | précédent, suivant | `prev`, `next`, **seulement si** les quatre conditions ci-dessous sont réunies |
| Haut, bas, Page préc./suiv., Origine, Fin, Espace | natif | défilement natif |
| `+`, `-`, `0` | rien | zoom (PDF), seulement quand la zone de défilement a le focus |

Conditions des flèches dans la page : aucune touche de modification (Alt+flèche reste au navigateur) ; `event.repeat` faux ; focus ni dans un champ ni sur un bouton de la barre ; aucun défilement horizontal possible (`scrollWidth <= clientWidth + 1`). Un PDF ou une image agrandis défilent et ne changent **jamais** de fichier, même au bord. L'appli ignore aussi `repeat` et les modificateurs. En `dir="rtl"`, gauche et droite s'inversent.

La page envoie `prev` et `next` sans savoir s'il existe un voisin ; l'appli applique 3.2.

### 5.3 Annonces

Le dialogue modal rend inerte la région live de l'appli : la visionneuse a **sa propre** région `aria-live="polite" aria-atomic="true"`, montée vide dans le dialogue.

| Moment | Annonce de l'appli |
|---|---|
| Changement de fichier | « {nom}, 4 sur 12 » |
| Butée | « Premier fichier » ou « Dernier fichier » |
| Refus après changement de fichier | titre du panneau, ajouté au nom |
| Panne, lenteur, hors ligne | par le texte du bandeau ou du panneau, copié dans la région ; bandeau et panneau n'ont alors pas de rôle `alert` ni `status`, pour une seule annonce |
| Verdict sain pendant l'ouverture | `scanDone` |

« Affiché » est annoncé par la page seule. À l'ouverture, rien de plus que le nom du dialogue et, le cas échéant, le refus. Ticket renouvelé : silence. Les erreurs sont en `Alert` mais ne prennent pas le focus. Seul l'échec d'un téléchargement, qui n'est pas copié dans la région, garde le rôle `alert`.

### 5.4 Tactile

Aucun geste ajouté : ni balayage pour changer de fichier, ni glisser pour fermer, ni double toucher. Le défilement et le pincement restent ceux du navigateur (`touch-action: auto`, jamais `user-scalable=no`). On change de fichier avec les boutons. Sur Android, le geste Retour ferme le dialogue là où le navigateur le traite comme Échap ; aucune entrée d'historique n'est ajoutée.

## 6. Liste des fichiers

Quand `previewEnabled` est faux : rien ne change, aucune visionneuse.

Quand il est vrai, pour un fichier, la première règle qui s'applique :

| Fichier | Clic sur le nom | Menu `⋯` |
|---|---|---|
| Office modifiable et `scanned.editor` | éditeur (lien, inchangé) | inchangé |
| `preview` non nul | ouvre la visionneuse | « Aperçu » en première entrée |
| Tout autre fichier (format, taille, `pending`, menace, non analysable) | ouvre la visionneuse sur la raison | inchangé |

- Le nom ouvrant la visionneuse est un `<button type="button" aria-haspopup="dialog">` avec l'apparence des noms liés (`text-accent`, souligné au survol, `text-start`), `data-preview-for={nodeId}`, hauteur d'au moins 24 px. La mention « , Fichier » masquée reste.
- Menu : après le choix d'« Aperçu », le focus est rendu à `actionsButton(nodeId)` à la fermeture de la visionneuse.
- Dossiers : inchangés. Corbeille et versions : aucun aperçu.
- `previewable.ts`, fonctions pures : `previewableRows(rows)`, `neighbourOf(rows, nodeId, lastIndex, direction)`, `positionOf(rows, nodeId)`, `refusalOf(scan, apiReason)`.

## 7. Textes

### 7.1 Appli (`apps/web/src/locales`, sous `drive.viewer`)

| Clé | FR | EN |
|---|---|---|
| `open` | Aperçu | Preview |
| `previous` | Précédent | Previous |
| `next` | Suivant | Next |
| `close` | Fermer | Close |
| `position` | {{index}} sur {{total}} | {{index}} of {{total}} |
| `positionMore` | {{index}} sur {{total}} ou plus | {{index}} of {{total}} or more |
| `opening` | Ouverture de l'aperçu… | Opening preview… |
| `first` | Premier fichier | First file |
| `last` | Dernier fichier | Last file |
| `shown` | {{name}}, {{position}} | {{name}}, {{position}} |
| `slow` | L'aperçu met du temps à répondre. Vous pouvez attendre, réessayer ou télécharger le fichier. | The preview is slow to respond. You can wait, try again or download the file. |
| `failed` | Impossible d'afficher ce fichier. | This file cannot be displayed. |
| `expired` | L'aperçu a expiré. | The preview has expired. |
| `retry` | Réessayer | Try again |
| `offline` | Vous êtes hors ligne. L'aperçu s'ouvrira au retour de la connexion. | You are offline. The preview will open when the connection is back. |
| `offlineKnown` | Vous êtes hors ligne. | You are offline. |
| `partial` | Une partie du fichier peut manquer. | Part of the file may be missing. |
| `offlineShown` | Vous êtes hors ligne : une partie du fichier peut manquer. | You are offline: part of the file may be missing. |
| `gone` | Ce fichier n'existe plus ou vous n'y avez plus accès. | This file no longer exists or you no longer have access to it. |
| `closedNavigation` | L'aperçu a été fermé, car la page tentait d'en ouvrir une autre. | The preview was closed because the page tried to open another one. |
| `scanDone` | Analyse terminée, aucune menace. | Scan complete, no threat found. |
| `refusal.formatTitle` | Aperçu non disponible pour ce format | No preview for this format |
| `refusal.formatText` | Téléchargez le fichier pour l'ouvrir sur votre appareil. | Download the file to open it on your device. |
| `refusal.tooLargeTitle` | Trop volumineux pour l'aperçu | Too large to preview |
| `refusal.tooLargeText` | Images : {{image}} et {{pixels}} mégapixels au plus. PDF : {{pdf}} au plus. | Images: up to {{image}} and {{pixels}} megapixels. PDF: up to {{pdf}}. |
| `refusal.unavailableTitle` | Aperçu non disponible | Preview unavailable |
| `refusal.disabledText` | L'aperçu n'est pas activé. | Preview is not turned on. |
| `refusal.pendingTitle` | Analyse en cours | Scanning |
| `refusal.pendingText` | L'aperçu s'affichera quand l'analyse sera terminée. | The preview will appear once the scan is complete. |
| `refusal.infectedTitle` | Menace détectée | Threat detected |
| `refusal.releasedText` | Un fichier libéré ne s'affiche pas et ne se partage pas. | A released file cannot be previewed or shared. |

« Télécharger » réutilise `drive.download`. Les tailles passent par `formatBytes`. Le titre de l'iframe est le nom du fichier, sans clé. Ajouter aussi `problems.preview-unavailable` : « L'aperçu n'est pas disponible pour ce fichier. » / « No preview is available for this file. »

### 7.2 Page (`apps/web/viewer/src/texts.ts`, dictionnaire propre)

| Clé | FR | EN |
|---|---|---|
| `titleImage` / `titlePdf` | Aperçu d'image / Aperçu PDF | Image preview / PDF preview |
| `controls` | Affichage | View |
| `regionImage` / `regionPdf` | Image / Contenu du document | Image / Document content |
| `alt` | Aperçu de l'image | Image preview |
| `zoomOut` / `zoomIn` | Réduire / Agrandir | Zoom out / Zoom in |
| `actualSize` | Taille réelle | Actual size |
| `page` / `ofPages` | Page / sur {n} | Page / of {n} |
| `loading` | Chargement… | Loading… |
| `imageShown` | Image affichée | Image displayed |
| `pdfShownOne` / `pdfShownMany` | PDF affiché, 1 page / PDF affiché, {n} pages | PDF displayed, 1 page / PDF displayed, {n} pages |
| `passwordTitle` | Ce PDF est protégé par un mot de passe | This PDF is password protected |
| `password` | Mot de passe | Password |
| `unlock` | Afficher le document | Show document |
| `wrongPassword` | Mot de passe incorrect. | Incorrect password. |
| `failed` | Impossible d'afficher ce fichier. | This file cannot be displayed. |
| `imageRemoved` | Une image n'est pas affichée. Téléchargez le fichier pour la voir. | An image is not shown. Download the file to see it. |
| `hide` | Masquer | Hide |
| `outsideFrame` | Cette page s'ouvre seulement depuis Fichiers. | This page only opens from Files. |

Aucune largeur fixe sur un libellé ; propriétés logiques (`ms-`, `me-`, `inset-inline-start`).

## 8. Points vérifiables (RGAA 4.1, WCAG 2.2 AA)

### 8.1 Contrastes calculés (formule WCAG, sur `bg` puis `surface`)

| Couple | Clair | Sombre | Seuil |
|---|---|---|---|
| `text` | 16,88 / 15,48 | 15,59 / 13,88 | 4,5 |
| `text-muted` | 6,94 / 6,36 | 8,12 / 7,23 | 4,5 |
| `accent` (noms, focus) | 6,09 / 5,58 | 8,24 / 7,34 | 4,5 et 3 |
| `accent-text` sur `accent` | 6,09 | 8,50 | 4,5 |
| `danger-text` | 6,57 / 6,03 | 7,93 / 7,07 | 4,5 |
| `warning-text` | 6,80 / 6,24 | 9,92 / 8,83 | 4,5 |
| `--v-color-control` (bordures de la page) | 4,83 / 4,43 | 5,85 / 5,21 | 3 |
| `border` (séparateurs décoratifs) | 1,66 / 1,53 | 1,80 / 1,60 | aucun : ne jamais borner un champ avec |

### 8.2 Contrôles

1. axe-core sans violation : fenêtre affichée, chaque refus, chaque panne, page image, page PDF, mot de passe avec erreur ; clair et sombre.
2. Dialogue nommé par le nom du fichier ; iframe avec `title` ; `<html lang>` dans la page ; chaque bouton a un nom, icône seule comprise.
3. Clavier seul : ouvrir, parcourir, entrer dans l'iframe, zoomer, aller à la page 12, en ressortir par Maj+Tab, fermer ; focus toujours visible, jamais sur `body`.
4. Échap ferme depuis l'en-tête et depuis la page ; le focus revient au déclencheur d'origine après plusieurs « Suivant ».
5. Flèches : aucun changement de fichier dans un champ, avec un modificateur, en répétition ou quand le contenu défile horizontalement.
6. Boutons indisponibles focalisables, raison ou position reliée par `aria-describedby`, sans effet au clic.
7. Annonces dans la région **intérieure** au dialogue : une par changement, aucune au renouvellement de ticket.
8. 320 × 640 px et zoom 400 % : en-tête et barre sans défilement horizontal, nom de 100 caractères sans espace ; seul le contenu agrandi défile dans les deux sens (exception du 1.4.10). 320 × 256 px : le contenu garde au moins 80 px de haut et toutes les commandes restent atteignables.
9. Cibles d'au moins 24 px, 44 px sous 640 px. Pincement non bloqué.
10. `prefers-reduced-motion` : aucune rotation ni défilement animé. `forced-colors` : icônes, bordures, focus et état enfoncé (`aria-pressed`) restent visibles.
11. Espacement de texte forcé (1.4.12) et texte à 200 % sans perte dans l'en-tête, les panneaux et la barre.
12. FR, EN, chaîne allongée de 40 %, `dir="rtl"` (chevrons et flèches inversés, nom isolé par `<bdi>`).

## 9. Tests à ajouter à ceux de la tâche 16

Refus lu dans `reason` ; pas de `disabled` sur les boutons ; annonces dans le dialogue ; focus rendu à l'iframe après `next` venu de la page, jamais à l'ouverture ; `error: password` conserve l'iframe ; `lang` ajouté au fragment ; « Suivant » charge la page suivante ; réponse tardive ignorée. Tâche 15 : Entrée valide le mot de passe sans `<form>` ; conditions des flèches ; valeurs de `viewer.css` égales aux jetons.

## 10. Ajouts au design system

`Dialog` : `variant`, `actions`, `subtitle`, `title: ReactNode`. `Alert` : `live={false}`. `buttonClasses` : style `aria-disabled`. Icônes dans `apps/web/src/apps/drive/icons.tsx`. Aucun nouveau jeton (`--v-color-control` reste dans la page). L'avis « Une image n'est pas affichée » est propre à la page : surimpression bornée par `--v-color-control`, jamais un bandeau permanent.

## 11. Problèmes signalés (le plan n'est pas modifié)

1. **Ticket expiré au cours d'une longue lecture** : ce qui est affiché reste, sous le bandeau ; « Réessayer » crée une iframe neuve, qui revient à la page 1, au zoom par défaut, et redemande le mot de passe. Aucun message de l'appli vers la page ne permet de restituer la position (D-94) ; le retour à la page courante est au backlog. Le chargement en arrière-plan de pdf.js rend le cas rare, sauf après une coupure : le reste n'est alors plus demandé qu'à la lecture.
2. **Images sans alternative textuelle** : NewGate n'a pas de description des images déposées. `alt` générique ; un utilisateur aveugle n'obtient que le nom. De même, un PDF scanné ou non balisé reste illisible au lecteur d'écran. À déclarer comme limite (RGAA, critères 1.1 et 13.3), « Télécharger » ne la levant pas.
3. **« Boutons » de la page (tâche 15)** : le texte cite des boutons qui envoient `prev`, `next`, `close`. Ici la page n'en a pas, pour éviter le doublon avec l'en-tête ; elle n'envoie ces messages qu'au clavier. À confirmer en revue.
4. **`&lang=` dans le fragment** : ajout à l'interface des tâches 15 et 16, sans lequel la page ignorerait la langue choisie dans l'appli.
5. **Pincement dans l'iframe** : le navigateur agrandit toute la fenêtre, en-tête compris, et le rendu du PDF peut être flou jusqu'à l'usage de « + ». Accepté ; à contrôler sur Android et iOS (tâche 20).
6. **Page morte avec le focus** : si le script de la page s'arrête alors que l'iframe a le focus, Échap est sans effet ; Maj+Tab puis Échap, ou « Fermer », restent possibles (pas de piège clavier).
