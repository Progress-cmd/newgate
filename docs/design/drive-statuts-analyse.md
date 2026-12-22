# Fichiers : statuts d'analyse (maquettes, tâche 10)

Statut : validée par le coordinateur avec les arbitrages du § 11 (tâche 10). Références : D-90 (règles d'accès), D-88 à D-96, `docs/plans/2026-12-21-phase-1.3-1.7-antivirus-visionneuse.md`. Aucune couleur ne porte seule une information : chaque état a une forme, un texte visible et un texte lu par les lecteurs d'écran.

## 0. Objectif utilisateur et parcours

Objectif : savoir à tout moment si un fichier peut être utilisé, pourquoi pas, et ce qu'il est possible de faire.

1. Je dépose un fichier : la ligne affiche « Analyse en cours » ; je peux continuer à travailler.
2. Le verdict arrive : la mention change, une annonce vocale prévient, les actions se mettent à jour sans que le focus bouge.
3. Sain : rien de plus à voir (pas de pastille, voir 1.1). Menace : la ligne l'indique, le fichier reste, je peux le supprimer. Non analysable : je comprends pourquoi et, si c'est permis, je le libère pour moi.

## 1. Composants

À créer :
- `StatusBadge` dans `packages/ui` (`tone: 'neutral' | 'warning' | 'danger'`, `icon`, children). Texte toujours visible, icône `aria-hidden`, bordure + fond `surface` (pas de fond plein), contraste texte 4,5:1, icône 3:1. Réutilisable par le mail et le partage.
- `ScanStatus` dans `apps/web/src/apps/drive/scan-status.tsx` : transforme `scan` en mention, icône, ton, actions autorisées (fonction pure `scanPresentation(scan, { isUploader })`, testée seule).
- `ReleaseDialog` (`release-dialog.tsx`) sur `Dialog` existant.
- Hook `useScanAnnouncements(nodes)` (compare les statuts entre deux relevés ; utilise `useAnnounce`).

Jeton à ajouter : `--ng-color-warning-text` (clair `#8a4b00`, sombre `#f5b361`), contraste ≥ 4,5:1 sur `bg` et `surface`, vérifié par `tokens.test.ts`. Le ton `danger` réutilise `--ng-color-danger-text`.

Existant réutilisé : `FileList`, `Menu*`, `Dialog`, `Button`, `Alert`, `Spinner`, `VisuallyHidden`, `useAnnounce`.

Formes (distinctes en monochrome) : analyse en cours = sablier/cercle partiel (rotation coupée si `prefers-reduced-motion`, forme statique) ; menace = triangle avec point d'exclamation ; non analysable = cercle barré d'un point d'interrogation ; trop volumineux = cercle avec trait horizontal (information, pas alerte) ; libéré = coche dans un cercle ouvert. SVG en ligne dans `icons.tsx`, trait 1,5 px, `currentColor`, aucune reprise d'icône de suite existante.

## 2. Mentions et actions par état

Légende des actions : Dl = Télécharger, Ed = Ouvrir dans l'éditeur (le nom est un lien), Ver = Versions, Ren = Renommer, Dép = Déplacer, Sup = Supprimer, Lib = Libérer pour moi. « Déposant » = la personne qui a déposé le contenu ; en 1.3, le propriétaire.

Règle commune : Ren, Dép, Sup et Ver restent toujours actives (D-90, plan). Une action indisponible reste visible, désactivée, avec sa raison en texte visible sous l'entrée (voir 2.9). Lib n'apparaît que pour un `unscannable` libérable non encore libéré ; elle est absente (pas désactivée) pour `infected`, pour ne jamais suggérer une issue.

### 2.1 Fichier sain (`clean`) ou dossier (`scan` nul)
Aucune mention, aucune pastille : la liste reste calme. Toutes les actions sont actives. Annonce seulement à la transition (voir 4).

### 2.2 `pending`
Ligne, desktop :
```
[doc] rapport.pdf  (sablier) Analyse en cours      4,2 Mo   21 déc. 09:12   [⋯]
```
320 px (la mention passe sous le nom, avant la date, sur sa propre ligne) :
```
[doc] rapport.pdf                [⋯]
      (sablier) Analyse en cours
      Modifié le 21 déc. 09:12 · 4,2 Mo
```
FR : « Analyse en cours » ; EN : « Scanning ». Texte lu : « , Analyse en cours » après le type (via `VisuallyHidden`, pas de `aria-live` sur chaque ligne).

| Action | Déposant | Non-déposant |
|---|---|---|
| Dl | active | désactivée : « Seule la personne qui a déposé ce fichier peut le télécharger avant la fin de l'analyse. » |
| Ed | le lien reste actif : l'éditeur attend le verdict (voir 6), sauf contenu écrit par l'éditeur ou modèle : ouverture directe | idem, ouverture seulement si contenu d'éditeur ; sinon attente puis refus clair |
| Ver, Ren, Dép, Sup | actives | actives (selon leurs droits habituels) |
| Lib | absente | absente |

### 2.3 `infected`
```
[doc] facture.docx  (triangle) Menace détectée : Win.Test.EICAR_HDB-1   12 Ko   ...  [⋯]
```
320 px : la mention occupe jusqu'à 2 lignes (`line-clamp-2`, `overflow-wrap:anywhere`), en `danger`, sous le nom.
FR : « Menace détectée : {signature} » ; EN : « Threat detected: {signature} ». Si la signature est absente : « Menace détectée ».
Le nom n'est plus un lien vers l'éditeur (texte simple).

| Action | État |
|---|---|
| Dl | désactivée : « Ce fichier contient une menace et ne peut pas être téléchargé. » |
| Ed | non disponible (nom en texte) ; l'entrée de menu « Ouvrir dans l'éditeur », si elle existe, est désactivée avec la même raison |
| Ver | active : chaque version a son propre statut (voir 5) |
| Ren, Dép, Sup | actives |
| Lib | absente |

Aucun texte du type « contactez l'administrateur pour le récupérer » : le seul geste proposé est de supprimer. Un `infected` libéré par l'administration (`released: true`) garde la mention de menace, plus « Téléchargement autorisé par l'administration » ; Dl est active pour le déposant seulement ; Ed et aperçu restent indisponibles. Pas d'autre incitation.

### 2.4 `unscannable`, raison `encrypted`
Mention : FR « Archive protégée par mot de passe » ; EN « Password-protected archive ». Icône : cercle barré d'un point d'interrogation, ton `warning`. Sous la mention, sur desktop, texte d'aide discret (pas sur 320 px, où il va dans l'aide de l'entrée Lib) : « Ce fichier n'a pas pu être analysé. » / « This file could not be scanned. »

### 2.5 `unscannable`, raison `bomb`
FR « Archive suspecte » ; EN « Suspicious archive ». Même icône, ton `warning`. (Pas de « danger » : le verdict n'est pas une détection.)

### 2.6 `unscannable`, raison `limits`
FR « Trop complexe à analyser » ; EN « Too complex to scan ». Même icône, ton `warning`.

Pour 2.4 à 2.6, non libéré :

| Action | Déposant | Non-déposant |
|---|---|---|
| Dl | désactivée : « Ce fichier n'a pas pu être analysé. Libérez-le d'abord pour pouvoir le télécharger. » | désactivée : « Ce fichier n'a pas pu être analysé et ne peut pas être téléchargé. » |
| Ed | indisponible (nom en texte), raison : « Un fichier non analysé ne s'ouvre pas dans l'éditeur. » | idem |
| Ver, Ren, Dép, Sup | actives | actives |
| Lib | active, ouvre le dialogue (3) | absente |

### 2.7 `unscannable` libéré (`released: true`)
Mention conservée avec ajout : « Archive protégée par mot de passe · Libéré pour vous » (EN « Released for you only »), icône coche, ton `neutral`. Dl active pour le déposant seulement ; Ed, aperçu, partage : indisponibles, raison : « Un fichier libéré ne s'affiche pas et ne se partage pas. » Lib disparaît. Pas d'action « annuler la libération » en 1.3 (à confirmer, voir arbitrages).

### 2.8 `unscannable`, raison `too_large`
FR « Trop volumineux pour l'analyse » ; EN « Too large to scan ». Icône cercle avec trait, ton `neutral` (information, pas alerte). Dl active pour le déposant sans libération, désactivée pour les autres (« Seule la personne qui a déposé ce fichier peut le télécharger. »). Lib absente. Ed, aperçu : indisponibles (« Ce fichier est trop volumineux pour être analysé : il ne s'ouvre pas dans l'éditeur. »).

### 2.9 Actions désactivées : mécanisme accessible
Une entrée Radix `disabled` n'est pas atteignable au clavier, donc sa raison serait invisible aux lecteurs d'écran. On utilise `aria-disabled="true"` avec `onSelect` qui ne fait rien (`event.preventDefault()`, le menu reste ouvert), l'entrée reste focalisable, et la raison est une seconde ligne visible (`text-sm text-muted`) liée par `aria-describedby`. À ajouter à `MenuItem` de `packages/ui` : prop `unavailableReason?: ReactNode` qui produit tout cela. Même principe que le bouton « Annuler » de `versions-dialog.tsx` (`aria-disabled`).

```
  Télécharger                (grisé, texte barré interdit)
  Ce fichier contient une menace et ne peut pas être téléchargé.
  Versions
  Renommer
```
Le grisé n'est qu'un renfort : l'icône de cadenas est non nécessaire, la raison en texte suffit.

## 3. Dialogue « Libérer pour moi »

`Dialog` existant, modal, titre « Libérer ce fichier pour vous ? » (EN « Release this file for you? »).

```
+--------------------------------------------+
| Libérer ce fichier pour vous ?             |
| rapport.zip                                |
| Ce fichier n'a pas pu être analysé. Vous   |
| seul pourrez le télécharger ; il ne sera   |
| ni affiché ni partageable.                 |
|                         [Annuler] [Libérer]|
+--------------------------------------------+
```
EN : « This file could not be scanned. Only you will be able to download it; it will not be previewed or shareable. »
- Boutons : « Annuler » (secondaire) et « Libérer pour moi » (primaire, pas danger : l'acte est réversible par suppression). Ordre identique aux autres dialogues du drive.
- Focus à l'ouverture : sur « Annuler » (action prudente, comme la confirmation de restauration). Piège de focus et retour du focus sur le déclencheur (ou, s'il disparaît, sur le nom de la ligne) gérés par `Dialog`. Échap = Annuler.
- Pendant l'envoi : « Libérer pour moi » en `aria-disabled` avec `Spinner`, Échap et Annuler inactifs tant que la requête est en vol.
- Succès : fermeture, mention de la ligne mise à jour, annonce « « {nom} » libéré pour vous. »
- Erreurs (`Alert` dans le dialogue, focus inchangé, `role="alert"`) : `not-releasable` « Ce fichier ne peut plus être libéré (son état a changé). Rechargez la liste. » ; hors ligne : bouton désactivé avec la raison habituelle de l'appli.
- Version précise : si ouvert depuis le panneau des versions, le titre ajoute la date de la version.

## 4. Annonces aux lecteurs d'écran

Région live partagée (`useAnnounce`, polie). Règles :
- Annonce **seulement à une transition** observée entre deux relevés du même `nodeId` (+ `versionId`) : `pending` vers autre chose. Le premier chargement, un rechargement de page et une interrogation sans changement n'annoncent rien. Mémoire des statuts vus dans un `useRef` (jamais dans l'état, pour ne pas re-rendre).
- Messages :
  - clean : « « {nom} » : analyse terminée, aucune menace. »
  - infected : « « {nom} » : menace détectée. Le fichier est bloqué. »
  - unscannable : « « {nom} » : analyse impossible, {mention en minuscules}. »
  - too_large : pas d'annonce supplémentaire au dépôt (la mention est donnée d'emblée).
  - libération : « « {nom} » libéré pour vous. »
- Regroupement : plusieurs transitions dans un même relevé donnent une seule annonce (« 3 fichiers analysés : 2 sans menace, 1 menace détectée »), pour ne pas saturer.
- L'interrogation (3 s, puis 30 s, arrêt à 10 min) ne déplace jamais le focus ni ne recrée les lignes (clés stables par `nodeId`). À l'arrêt après 10 min : pas d'annonce ; la mention « Analyse en cours » reste.
- Le menu ouvert pendant une transition garde son entrée focalisée ; le libellé et la raison se mettent à jour en place.
- Infected : annonce polie suffisante (le fichier est inactif, pas de perte immédiate) ; la mention visible reste en `danger`.

## 5. Panneau des versions

Chaque version affiche son statut avec la même `StatusBadge` sous sa date et son auteur ; la dernière version (courante) en tête. Les actions de la version sont dans son propre menu (« Actions pour la version du {date} »).

```
21 déc. 2026 à 09:12 · Alice · 4,2 Mo   (Version actuelle)
(sablier) Analyse en cours
                                  [Restaurer]  désactivée
```
- `Restaurer` exige l'usage `download` de la version (D-90, tâche 8) : désactivée avec raison pour `pending` d'un tiers (« Cette version est en cours d'analyse. »), `infected` (« Cette version contient une menace et ne peut pas être restaurée. », sans issue), `unscannable` non libéré (« Cette version n'a pas pu être analysée. Libérez-la d'abord. » avec bouton « Libérer pour moi », ouvrant le dialogue 3 avec la date). `too_large` : restaurable par le déposant.
- Télécharger une version : mêmes règles que 2.2 à 2.8.
- Une version `pending` reçoit les mêmes annonces (4), avec la date : « Version du 21 déc. : analyse terminée, aucune menace. »
- Le statut du fichier est celui de son contenu courant ; si une version plus ancienne est `infected` et que la courante est saine, la ligne du fichier reste sans pastille (la menace apparaît dans le panneau uniquement).
- La bannière `role="status"` existante (attente de restauration) est conservée telle quelle ; l'interrogation du panneau s'arrête à la fermeture.

## 6. Ouverture dans l'éditeur d'un `pending`

Quand l'API répond `scan-pending` ou que la ligne est `pending` sans origine éditeur :
1. `editor-page` affiche, à la place de l'éditeur, un bloc centré : `Spinner` + « Analyse du fichier en cours, l'ouverture suivra automatiquement. » (EN « Scanning the file, it will open automatically. »), dans une région `role="status"` (comme `waitingEditor` des versions). Le titre `h1` est le nom du fichier ; le focus va sur ce `h1` (`tabIndex=-1`).
2. Interrogation du verdict comme en 4. Clean : annonce « « {nom} » : analyse terminée, ouverture. » et ouverture, focus sur l'éditeur.
3. Après **60 s** : le message devient « L'analyse prend plus de temps que prévu. Vous pouvez attendre ou revenir à la liste. », avec deux boutons : « Revenir aux fichiers » et « Continuer à attendre » (qui relance 60 s). L'attente continue en arrière-plan ; un changement est annoncé dès qu'il survient. Une seule annonce pour ce message (elle remplace le texte de la région `status`).
4. Verdict autre que sain : bloc `Alert tone="error"` : infected « Ce fichier contient une menace et ne peut pas être ouvert. » ; unscannable « Ce fichier n'a pas pu être analysé et ne peut pas être ouvert. » (mention de la raison) ; bouton « Revenir aux fichiers ».
5. Hors ligne : « Reconnectez-vous pour continuer. » ; l'interrogation reprend au retour du réseau.

## 7. Nuances de sécurité (non négociables)

- Jamais de formulation « récupérer », « restaurer » ou « contourner » pour `infected`. Pas de Lib, pas de lien d'aide vers l'administration depuis la ligne.
- Signature : toujours un nœud texte React (jamais `dangerouslySetInnerHTML`, jamais interpolée dans une traduction avec balises : paramètre d'interpolation avec `escapeValue` actif). Entourée de `<bdi dir="ltr">`. Desktop : `max-w-[32ch]` avec ellipsis, texte complet conservé dans le DOM (lu en entier) ; 320 px : `line-clamp-2` + `overflow-wrap:anywhere`. Le panneau des versions affiche la signature complète, avec retour à la ligne.
- Un non-déposant voit toujours **pourquoi** Dl est indisponible (2.2, 2.6, 2.8) ; un message générique « Action non autorisée » est interdit.
- Une réponse 409 du serveur (état qui a changé entre l'affichage et le clic) est traduite via les problèmes RFC 9457 (`file-infected`, `file-unscannable` + `reason`, `scan-pending`, `not-releasable`) et la ligne est rafraîchie ; l'interface ne présume jamais un statut.
- Les chaînes de statut n'incluent ni le nom de fichier, ni le ticket dans les journaux du navigateur.
- Hors ligne : les statuts affichés sont ceux du dernier relevé, avec la bannière hors ligne de l'appli ; Lib désactivée.

## 8. États généraux

- Chargement de la liste : inchangé (squelette/`Spinner`). Erreur de liste : `Alert` existante. Vide : texte existant.
- Droits insuffisants : voir 2.x (raison dans l'entrée). Conflit de co-édition : non concerné ici (une libération ne modifie pas le contenu).
- Interrogation arrêtée (10 min) : mention conservée ; l'interface propose, via la ligne, la même mention, rien d'alarmant ; un rechargement relance.
- Longue liste : l'interrogation ne porte que sur les lignes visibles `pending` (une requête groupée, pas une par ligne).

## 9. Textes (clés i18n, `drive.scan.*`)

| Clé | FR | EN |
|---|---|---|
| `pending` | Analyse en cours | Scanning |
| `infected` | Menace détectée : {{signature}} | Threat detected: {{signature}} |
| `infectedNoSignature` | Menace détectée | Threat detected |
| `encrypted` | Archive protégée par mot de passe | Password-protected archive |
| `bomb` | Archive suspecte | Suspicious archive |
| `limits` | Trop complexe à analyser | Too complex to scan |
| `tooLarge` | Trop volumineux pour l'analyse | Too large to scan |
| `released` | Libéré pour vous | Released for you only |
| `release` | Libérer pour moi | Release for me |
| `reason.uploaderOnly` | Seule la personne qui a déposé ce fichier peut le télécharger avant la fin de l'analyse. | Only the person who uploaded this file can download it before the scan ends. |
| `reason.infected` | Ce fichier contient une menace et ne peut pas être téléchargé. | This file contains a threat and cannot be downloaded. |
| `reason.releaseFirst` | Ce fichier n'a pas pu être analysé. Libérez-le d'abord pour pouvoir le télécharger. | This file could not be scanned. Release it first to download it. |
| `reason.unscannable` | Ce fichier n'a pas pu être analysé et ne peut pas être téléchargé. | This file could not be scanned and cannot be downloaded. |
| `reason.noEditor` | Un fichier non analysé ne s'ouvre pas dans l'éditeur. | A file that was not scanned cannot be opened in the editor. |
| `reason.noPreview` | Un fichier libéré ne s'affiche pas et ne se partage pas. | A released file cannot be previewed or shared. |
| `reason.tooLarge` | Ce fichier est trop volumineux pour être analysé : il ne s'ouvre pas dans l'éditeur. | This file is too large to be scanned: it cannot be opened in the editor. |
| `release.title` | Libérer ce fichier pour vous ? | Release this file for you? |
| `release.body` | Ce fichier n'a pas pu être analysé. Vous seul pourrez le télécharger ; il ne sera ni affiché ni partageable. | This file could not be scanned. Only you will be able to download it; it will not be previewed or shareable. |
| `waitEditor` | Analyse du fichier en cours, l'ouverture suivra automatiquement. | Scanning the file, it will open automatically. |
| `waitLong` | L'analyse prend plus de temps que prévu. Vous pouvez attendre ou revenir à la liste. | The scan is taking longer than expected. You can wait or go back to the list. |

Textes allemands plus longs de 30 % : aucune largeur fixe en `px` ; `StatusBadge` autorise le retour à la ligne ; `ms-`/`me-` logiques (RTL), icône avant le texte dans l'ordre de lecture.

## 10. Critères d'accessibilité à vérifier en e2e (`antivirus.e2e.ts`)

1. axe-core sans violation sur : liste avec une ligne par état (pending, infected, chaque raison, libéré, too_large), menu ouvert avec entrées désactivées, dialogue de libération, panneau des versions, page d'attente de l'éditeur, en clair et en sombre.
2. 320 px (`reflow-320`) : aucun défilement horizontal (`scrollWidth <= clientWidth`) avec une signature de 80 caractères sans espace et un nom de 100 caractères ; la mention reste lisible sur 2 lignes.
3. Cibles tactiles : bouton `⋯`, entrées de menu, boutons du dialogue ≥ 24 × 24 px (visé 44 en mobile) ; espacement suffisant entre les entrées.
4. Contraste : mentions `warning` et `danger` ≥ 4,5:1 sur `bg` et `surface`, clair et sombre (`tokens.test.ts`) ; icônes ≥ 3:1 ; vérifier en mode contraste forcé (`forced-colors`) que icône et texte subsistent.
5. Information hors couleur : captures en niveaux de gris, chaque état identifiable par la forme et le texte ; test unitaire : chaque mention est du texte dans le DOM.
6. Clavier seul : ouvrir `⋯`, atteindre une entrée désactivée (focalisable), lire sa raison (`aria-describedby` résolu), Entrée sans effet ; ouvrir le dialogue Lib, focus sur Annuler, Tab piégé, Échap ferme et rend le focus au déclencheur.
7. Lecteur d'écran (testé via la région live partagée) : une transition = une annonce ; aucune annonce au premier chargement ni à une interrogation sans changement ; plusieurs transitions = une seule annonce regroupée ; le focus ne bouge pas pendant l'interrogation.
8. `prefers-reduced-motion` : l'icône d'analyse ne tourne pas ; aucun changement de couleur animé à la transition.
9. FR, EN et chaîne longue (allemand simulé : +40 %) sans coupure ni chevauchement ; `dir="rtl"` : icône, mention et menu retournés, signature en `ltr` isolée.
10. Éditeur `pending` : `h1` focalisé, région `status` annoncée une fois, message après 60 s (horloge simulée), ouverture automatique au verdict sain, `Alert` en cas de refus.
11. Sécurité : une signature contenant `<img src=x onerror=...>` s'affiche en texte brut ; aucun bouton de téléchargement actif pour `infected` ; un appel direct reçoit 409 (déjà couvert par le plan).

## 11. Arbitrages rendus (coordinateur, 2026-12-21)

1. **`scan.mine`** : l'API ajoute `mine: boolean` à `scan` (nœuds et versions), calculé côté serveur avec la règle du déposant de `scanAccess` (`blobs.created_by`, à défaut le propriétaire du fichier). L'interface n'en déduit rien d'autre.
2. **Entrées de menu indisponibles** : `aria-disabled` et raison visible, via la prop `unavailableReason` de `MenuItem` (`packages/ui`) ; Radix `disabled` les retirerait du parcours au clavier.
3. **`StatusBadge` et `--ng-color-warning-text`** vivent dans `packages/ui` (contraste vérifié par `tokens.test.ts`).
4. **« Libérer pour moi »** est absent pour un `infected` ; pas d'annulation de libération en 1.3 ; un `infected` libéré par l'administration demande une **confirmation d'avertissement** avant le téléchargement (`InfectedDownloadDialog`).
5. **Annonces polies** (région live partagée) pour toutes les transitions, `infected` compris, regroupées, jamais répétées à chaque interrogation ; l'annonce assertive est réservée à l'échec d'une action de l'utilisateur (`Alert`).

## 12. Écarts de réalisation (tâche 10)

- Pas d'entrée de menu « Ouvrir dans l'éditeur » : le nom reste un lien tant que l'éditeur est possible (`clean`, `pending`), et devient du texte sinon, avec la mention qui dit pourquoi. Les raisons `noEditor`, `noPreview` et `tooLarge` du tableau 9 ne servent donc pas encore (l'aperçu arrive avec la visionneuse, PR E).
- Pas de texte d'aide secondaire sous la mention d'un `unscannable` : la mention et la raison de l'entrée « Télécharger » disent déjà « non analysé » et « libérez-le d'abord ».
- Dans le panneau des versions, les actions indisponibles sont des boutons `aria-disabled` (comme « Annuler » pendant une restauration), leur raison est un texte visible relié par `aria-describedby` ; « Libérer pour moi » ouvre le même dialogue, dont le titre porte la date de la version.
- Annonce d'une version : « « version du {date} » : analyse terminée, aucune menace. » (même phrase que pour un fichier).
- La page d'attente de l'éditeur interroge `GET` du nœud (même cadence que la liste : 3 s, espacée jusqu'à 30 s, arrêt à 10 min) ; après 60 s elle propose « Revenir aux fichiers » et « Continuer à attendre ».
- Libération en vol : « Libérer » et « Annuler » sont `aria-disabled`, et Échap est annulé (prop `dismissible={false}` de `Dialog`, qui refuse l'événement `cancel` du `<dialog>`) tant que la requête n'est pas revenue : le dialogue reste ouvert, avec son focus, et affiche l'erreur si elle échoue (conforme au § 3). Seul `ReleaseDialog` garde une fermeture pendant un envoi ; les autres dialogues du drive laissent fermer.
- Un `infected` libéré par l'administration demande la confirmation d'avertissement sur tout chemin de téléchargement : menu de la liste et panneau des versions.
