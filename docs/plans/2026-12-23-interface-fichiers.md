# Plan : cadre commun et appli Fichiers complète

> **Pour les agents** : exécuter tâche par tâche avec `superpowers:executing-plans` ou `superpowers:subagent-driven-development`. Les étapes se cochent (`- [ ]`).

**Objectif** : donner aux quatre applis un cadre commun, et faire de Fichiers une appli complète : recherche, tri, filtres, sélection multiple, glisser-déposer, grille, favoris, récents, détails, annulation.

**Architecture** : un `AppFrame` dans `apps/web/src/shell` (barre du haut, applis, barre latérale, contenu, panneau) remplace la colonne centrée. Le module `drive` gagne le tri, la recherche par nom, les récents et les favoris ; les actions groupées réutilisent les routes par élément.

**Stack** : l'existante. Aucune dépendance nouvelle dans les PR A à C.

**Conception** : maquette validée par Francis le 2026-12-23, [fichiers.html](../design/maquettes/fichiers.html) (à ouvrir dans un navigateur), et D-100 à D-102. La maquette fait foi pour l'aspect, les décisions pour le comportement.

## Approches comparées

| Sujet | Retenu | Écarté |
|---|---|---|
| Ordre | Cadre d'abord, puis une appli à la fois, chacune mise en service | Les quatre à la fois : rien à utiliser avant la fin |
| Recherche | Clé sans accents calculée par Postgres (colonne générée), filtrée dans l'arbre de l'utilisateur | Module `search` ou index plein texte : inutile pour des noms, prévu pour le contenu |
| Actions groupées | Appels par élément depuis l'appli, 4 à la fois, bilan des échecs | Route par lot : tout ou rien à définir, un second chemin de droits à prouver |
| Favoris | Table par utilisateur | Colonne sur le fichier : fausse dès le partage |
| Clic droit | `Menu` existant, ancré au pointeur | Dépendance Radix de plus |

## Écarts avec la maquette

1. **Miniatures** absentes de ce plan : la grille montre l'icône du type. Elles demandent un traitement isolé et un modèle de menace (étape suivante).
2. **Télécharger un dossier ou plusieurs fichiers** demande une archive ZIP : PR D. Avant elle, l'action n'est proposée que pour un fichier seul.
3. **`/` se désactive** dans le menu du compte (WCAG 2.1.4 : un raccourci d'une seule touche doit pouvoir être coupé).
4. **Lien vers le code source** : au pied du contenu, sur chaque page et à toute taille (AGPL §13), et non dans la barre latérale : elle est repliée sur petit écran.
5. **Panneau de détails ouvert par défaut** sur un écran large, comme sur la maquette.
6. **Mail, Agenda et Contacts** prennent le cadre dès la PR A, avec leur contenu actuel. Aucune recherche affichée là où elle n'existe pas ; celle des contacts monte dans la barre.

## Hors périmètre

Partage et liens publics (1.8, 1.9), recherche dans le contenu, couleurs de dossiers, suppression définitive d'un seul élément, durée de vie de la corbeille, audio et vidéo.

## Contraintes globales

- **Isolation** : chaque route nouvelle répond à Bob (autre tenant) et à Carol (même tenant) comme pour un identifiant inexistant ; `assertRlsCoverage` sur la table ajoutée.
- **Un élément sous un dossier mis à la corbeille n'apparaît nulle part** : ni recherche, ni récents, ni favoris (la corbeille ne marque que l'élément supprimé, D-43).
- **Règles d'analyse inchangées** : toute action passe par `scanPresentation` et les routes actuelles ; aucune n'est offerte dans une vue et refusée dans l'autre.
- **Interface** : FR et EN ; axe sans violation ; rien ne déborde à 320 px ; c'est la page qui défile, pas le contenu seul ; sous 480 px de haut, aucune barre ne reste collée à l'écran ; cibles d'au moins 24 px, 44 px au doigt ; toute action à la souris existe au clavier (WCAG 2.5.7).
- **Préférences** (vue, tri, panneau, raccourcis) : `localStorage`, clés `ng.pref.*`, jamais un nom ni un identifiant de fichier ; appli utilisable si le stockage manque.
- **Journaux** : jamais le texte cherché ni un nom de fichier.
- **Tests** : TDD, `pnpm check` vert avant chaque PR ; commandes lourdes sous `tools/limits/run.ts`. Commits `git commit -s`, trailer de la session.

## Points d'attention en revue

1. **Sélection et liste qui bouge** : un élément disparu (relecture, filtre, autre dossier) sort de la sélection ; une action ne vise jamais un élément invisible. Tâche 8.
2. **Échec partiel** d'une action groupée (nom déjà pris, fichier ouvert dans l'éditeur) : les autres passent, le bilan nomme les échecs, « Annuler » ne défait que ce qui a réussi. Tâche 9.
3. **Annuler après un changement** : l'emplacement d'origine n'existe plus ou le nom est repris ; message clair, rien d'écrasé. Tâche 9.
4. **Glisser un dossier dans lui-même ou dans un de ses descendants** : cible refusée ; le serveur refuse déjà (`MoveCycleError`). Tâche 10.
5. **Recherche rapide au clavier** : une réponse ancienne n'écrase pas la nouvelle ; `%`, `_` et les guillemets sont des caractères ordinaires. Tâches 5 et 7.

---

## PR A : cadre commun

### Tâche 1 : Décisions et préférences

> Précisé le 2026-12-23 : les préférences n'ont aucun usage dans la PR A ; elles sont écrites au début de la PR C.

**Fichiers** : `docs/decisions.md` (D-100 à D-102), `docs/plans/phase-1.md` ; créer `apps/web/src/lib/preferences.ts`, `preferences.test.ts`.

**Produit** : `usePreference<K extends keyof Preferences>(key: K): [Preferences[K], (value: Preferences[K]) => void]`, avec `interface Preferences { driveView: 'list' | 'grid'; driveSort: { by: 'name' | 'modified' | 'size'; order: 'asc' | 'desc' }; driveDetails: boolean; singleKeyShortcuts: boolean }`. Défauts : `list`, nom croissant, `false`, `true`.

- [ ] Tests : valeur par défaut ; valeur relue après remontage ; valeur stockée invalide → défaut (Zod) ; `localStorage` qui lève → défaut, sans erreur ; deux composants suivent le même changement.
- [ ] Les voir échouer, écrire, les voir passer, commiter.

### Tâche 2 : `AppFrame`, icônes, navigation

**Fichiers** : créer `packages/ui/src/icon.tsx` (jeu fermé, tracés de la maquette), `apps/web/src/shell/app-frame.tsx`, `app-rail.tsx` et leurs tests ; modifier `shell-layout.tsx`, `footer.tsx`, `tokens.css` (`--ng-color-tint`, couleurs par type de fichier) ; supprimer `app-launcher.tsx`.

**Produit** : `ShellLayout({ user, title, sidebar?, search?, aside?, children })` ; `Icon({ name: IconName, size?: number })`, toujours décorative.

- [ ] Tests `app-frame.test.tsx` : la page courante porte `aria-current="page"` ; « Mail » absent sans `webmail` ; barre latérale ouverte par un bouton `aria-expanded`, fermée par Échap avec retour du focus ; sans `sidebar`, pas de bouton ; lien `/source` présent une fois ; lien d'évitement vers `contenu` conservé.
- [ ] Test `tokens.test.ts` : chaque couleur ajoutée atteint 4,5:1 sur `bg`, `surface` et `tint`, en clair et en sombre (3:1 pour une icône).
- [ ] Voir échouer, écrire, voir passer, commiter.

### Tâche 3 : Les quatre applis et l'accueil dans le cadre

**Fichiers** : `apps/web/src/apps/{mail,calendar,contacts,drive}/*`, `shell/shell.tsx`, `shell/sync-page.tsx`, `apps/web/e2e/shell.e2e.ts` et les parcours touchés.

- [ ] E2E d'abord, sur les quatre projets : passer d'une appli à l'autre par la barre ; `expectUsableScreen` à 320 px, à 1280 px et à 1280 × 450 ; ouvrir la barre latérale au clavier.
- [ ] Dossiers du mail → `sidebar` ; recherche des contacts → `search` ; quota, « Mes fichiers » et « Corbeille » → `sidebar` de Fichiers. L'éditeur Office garde sa page plein écran.
- [ ] `pnpm e2e` vert, captures montrées à Francis, PR A.

---

## PR B : le serveur de Fichiers

### Tâche 4 : Migration, tri et filtre

**Fichiers** : créer `modules/drive/src/migrations/0009_browse.sql`, `domain/file-type.ts` (+ test) ; modifier `infra/repository.ts`, `application/drive.ts`, `http/routes.ts`, `test/tree.int.test.ts`.

**Migration** : colonne `nodes.search_key text generated always as (regexp_replace(normalize(name_key, NFD), '[\u0300-\u036f]', '', 'g')) stored` (forme exacte à établir par le test : `é` → `e`, `Œ` inchangé) ; index `(tenant_id, root_id, updated_at desc)` pour les fichiers vivants ; table `favorites (tenant_id, user_id, node_id, created_at)`, clé primaire `(tenant_id, user_id, node_id)`, clé étrangère composite vers `nodes` avec `on delete cascade`, RLS forcée, index `(tenant_id, node_id)`.

**Produit** : `type FileType = 'document' | 'spreadsheet' | 'presentation' | 'pdf' | 'image' | 'text' | 'other'` ; `fileTypeOf(name: string): FileType`, par extension ; champ `type` (nul pour un dossier) et `favorite: boolean` sur chaque nœud de l'API ; `GET /drive/nodes/:id/children?sort=name|modified|size&order=asc|desc&type=…`.

- [ ] Tests : dossiers toujours d'abord ; chaque tri, dans les deux sens, parcouru par pages de 2 sans doublon ni oubli, avec des dates et des tailles égales ; curseur d'un autre tri → 400 ; `type=pdf` ne rend que des PDF ; `RAPPORT.PDF` reconnu ; sans paramètre, réponse identique à aujourd'hui.
- [ ] Voir échouer, écrire, voir passer, commiter.

### Tâche 5 : Recherche et récents

**Produit** : `GET /drive/search?q=&type=&cursor=&limit=` et `GET /drive/recent?limit=` (50 au plus) ; éléments `node` avec `path` (comme `getDriveNode`). `q` : 1 à 100 caractères, 8 mots au plus, tous présents dans le nom, comparés par `position()` et jamais par `like`. 60 recherches par minute et par utilisateur.

- [ ] Tests : `imposition` trouve « Avis d'Imposition » ; `resume` trouve `résumé` en NFC et en NFD ; `2026 facture` trouve « Facture mars 2026 » ; `%` ne trouve que les noms qui le contiennent ; fichier sous un dossier à la corbeille absent, revenu après restauration ; Bob et Carol ne trouvent rien ; le texte cherché n'est pas dans les journaux ; récents par date décroissante, sans dossier.
- [ ] Mesure : 50 000 éléments, 10 niveaux, réponse sous 300 ms ; sinon index `pg_trgm`, avec une décision. **Fait le 2026-12-23** : pas d'index ; chiffres dans `docs/securite/drive.md`.
- [ ] Voir échouer, écrire, voir passer, commiter.

### Tâche 6 : Favoris

**Produit** : `PUT` et `DELETE /drive/nodes/:id/favorite` (204, répétables), `GET /drive/favorites?cursor=&limit=` ; 1 000 favoris au plus par utilisateur (`422 /problems/favorite-limit`).

- [ ] Tests : répéter ne change rien ; favori masqué quand un ancêtre est à la corbeille ; effacé quand la corbeille est vidée ; 404 pour Bob et Carol ; `assertRlsCoverage`.
- [ ] Voir échouer, écrire, voir passer. `docs/securite/drive.md` complété, relecture de sécurité de la branche, PR B.

---

## PR C : l'interface de Fichiers

### Tâche 7 : Vues, tri, filtres, recherche

**Fichiers** : créer dans `apps/web/src/apps/drive/` `drive-page.tsx` (barre latérale, outils, contenu), `node-list.tsx`, `node-grid.tsx`, `node-actions.ts` ; réduire `folder-view.tsx` ; routes `/drive/recent`, `/drive/favorites`, `/drive/search?q=&type=`.

**Produit** : `NodeCollection({ nodes, view, selection, actions, showPath })`, la même pour toutes les vues ; `nodeActions(node, context): NodeAction[]`, source unique du menu « ⋯ », du clic droit, du panneau et de la barre de sélection.

- [x] Tests : en-tête de tri avec `aria-sort` ; vue et tri retrouvés au retour ; recherche lancée 250 ms après la frappe, réponse ancienne ignorée, « Retour » revient au dossier, nombre de résultats annoncé ; `/` place le focus, sauf dans un champ ou si la préférence est coupée ; liste et grille offrent exactement les mêmes actions pour un fichier `clean`, `pending`, `infected` et `unscannable`.
- [x] Voir échouer, écrire, voir passer, commiter.

> Précisé par la relecture de sécurité du 2026-12-23 : le texte cherché ne va pas dans l'adresse de la page (`?q=`), que Traefik journalise ; fragment ou état de navigation.

### Tâche 8 : Sélection

**Produit** : `useSelection(ids: readonly string[])` → `{ selected: ReadonlySet<string>; toggle(id): void; range(id): void; only(id): void; all(): void; clear(): void }`.

- [x] Tests : `Ctrl` ajoute, `Maj` étend dans l'ordre affiché, `Ctrl+A` prend les éléments chargés, Échap vide ; un identifiant disparu sort de la sélection ; changer de dossier la vide ; nombre annoncé ; cases à cocher seules suffisantes au clavier ; au doigt, toucher ouvre et la case sélectionne.
- [x] Voir échouer, écrire, voir passer, commiter.

### Tâche 9 : Actions groupées et annulation

**Produit** : `runBatch<T>(items: readonly T[], act: (item: T) => Promise<void>): Promise<{ done: T[]; failed: { item: T; error: unknown }[] }>` (4 à la fois) ; `Toast` dans `@newgate/ui` avec action facultative.

- [x] Tests `runBatch` : jamais plus de 4 à la fois ; un échec n'arrête pas les autres ; 429 → attend `Retry-After` puis reprend une fois.
- [x] Tests d'interface : corbeille, déplacement et renommage s'annulent (bouton ou `Ctrl+Z`) ; seuls les éléments réussis sont défaits ; nom repris entre-temps → message, rien d'écrasé ; le message reste 10 s, et tant qu'il a le focus ou le pointeur ; `Suppr` et `F2`.
- [x] Voir échouer, écrire, voir passer, commiter.

### Tâche 10 : Glisser-déposer et clic droit

- [x] Tests : déposer la sélection sur un dossier, sur le fil d'Ariane ; dossier refusé sur lui-même et sur ses descendants ; fichiers du poste déposés sur un dossier → envoyés dedans ; un glissement interne n'ouvre pas la zone d'envoi ; clic droit sur un élément hors sélection → le sélectionne seul ; menu entier dans l'écran.
- [x] Voir échouer, écrire, voir passer, commiter. « Déplacer » reste l'équivalent au clavier.

### Tâche 11 : Panneau de détails

**Fichiers** : créer `details-panel.tsx` ; extraire la liste des versions de `versions-dialog.tsx` en `version-list.tsx`, partagée.

- [x] Tests : type, taille, dates, emplacement, état d'analyse en texte ; versions et restauration ; plusieurs éléments → nombre et taille totale ; panneau par-dessus le contenu sous 1180 px, focus rendu à la fermeture.
- [x] Voir échouer, écrire, voir passer, commiter.

### Tâche 12 : Parcours complets et recette

- [x] E2E `drive.e2e.ts` sur les quatre projets : chercher sans accents, trier, mettre en favori, sélectionner trois fichiers, les déplacer à la souris (bureau) et par le dialogue (mobile), annuler, corbeille, restaurer. Axe sur chaque vue, clair et sombre.
- [x] Dossier de 2 000 éléments : défilement fluide et sélection sous 100 ms ; sinon affichage par fenêtre, à décider sur mesure. **Fait le 2026-12-23** : 72 à 87 ms par case, 340 ms pour tout sélectionner, défilement à 60 images par seconde sur le poste de développement ; pas d'affichage par fenêtre.
- [ ] Captures à Francis, PR C, puis mise en service (script d'instance) et recette sur son ordinateur et son téléphone.

---

## PR D : téléchargement en ZIP

### Tâche 13 : Archive en flux

**Produit** : `POST /drive/archives` `{ nodeIds }` → `{ url, expiresAt, skipped }` ; contenu écrit en flux, sans compression ni fichier temporaire. Bibliothèque choisie sur licence, ZIP64 et absence de dépendance (agent `juridique` si besoin).

- [x] Limites : 10 000 fichiers et 20 Gio par archive, une à la fois par utilisateur, comptée dans les transferts.
- [x] Tests : `scanAccess` appliqué à chaque fichier **au moment de l'écrire** ; un fichier refusé est absent et nommé dans `skipped` ; noms accentués justes sous Windows, macOS et Linux ; chemins sans `..` ni racine ; archive de plus de 4 Gio lisible ; dossiers vides présents ; client parti → lecture S3 arrêtée ; Bob et Carol → 404.
- [ ] `docs/securite/drive.md` (fait), relecture de sécurité, PR D. Choix retenus : D-104.

## Ensuite

Miniatures (plan et modèle de menace à part), puis maquettes et plans du Mail, de l'Agenda et des Contacts.
