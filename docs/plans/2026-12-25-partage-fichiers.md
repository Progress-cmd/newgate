# Partage de fichiers entre membres (1.8)

**Accepté par Francis le 2026-12-25, tel que proposé (D-122).** Ordre : PR A d'abord ; la maquette de l'écran se valide avant la PR C. Le détail des menaces ira dans `docs/securite/drive.md` au début du développement.

## Ce que ça donnerait

- Sur un fichier ou un dossier, **« Partager »** : choisir une personne ou un groupe, puis **Lecture** ou **Modification**.
- La personne le trouve dans une vue **« Partagés avec moi »**. Un dossier partagé donne accès à tout ce qu'il contient, et à ce qu'on y ajoute ensuite.
- Le panneau « Détails » montre qui a accès, et permet de changer ou de retirer.
- Un document Office partagé en modification s'édite **à plusieurs en même temps**.

Pas dans cette étape : lien public (1.9), personne d'un autre espace, notification par mail, commentaires, partage d'agendas.

## À savoir avant de choisir

- **Il faut un espace de type « organisation ».** Un espace personnel est limité à un seul membre (`modules/tenancy/src/domain/entitlements.ts`). Une famille ou une association est donc une organisation, et ses membres se voient entre eux.
- **Le partage ne sert qu'avec une deuxième personne.** La liste A de [avant-ouverture.md](../securite/avant-ouverture.md) passe donc avant, surtout A1 (couper un compte partout).
- Le modèle de droits est déjà prêt : `authz` connaît lecteur, éditeur, groupes, et chaque accès passe déjà par lui (D-43). Le gros du travail est dans l'écran et dans les cas ci-dessous.

## Choix proposés

| # | Question | Proposition | Autre possibilité |
|---|---|---|---|
| P1 | Qui peut partager ? | Le propriétaire seul | Aussi les personnes en « Modification » : pratique, mais le propriétaire ne maîtrise plus qui voit |
| P2 | À qui est un fichier déposé dans le dossier d'un autre ? | Au propriétaire du dossier. L'auteur reste affiché dans les versions | À celui qui dépose : retirer son accès casserait le dossier |
| P3 | Que peut faire « Modification » ? | Ajouter, modifier, renommer, déplacer dans le dossier partagé, mettre à la corbeille | Sans la corbeille : plus sûr, mais on ne range plus rien |
| P4 | Où va ce qu'un autre supprime ? | Dans la corbeille du propriétaire, avec le nom de qui l'a supprimé | |
| P5 | Sortir un fichier d'un dossier partagé | Une copie seulement ; le déplacement hors du partage est réservé au propriétaire | |
| P6 | Retrait d'un accès | Immédiat dans l'appli ; un document ouvert dans l'éditeur se ferme à la vérification suivante, à borner et à mesurer | |
| P7 | Chercher un membre | La liste des membres de l'espace, nom et adresse, visible par tous ses membres | Saisir l'adresse exacte : à garder pour le SaaS, dans les grandes organisations |

## Fichiers dangereux

Aujourd'hui, un fichier piégé ne revient qu'à celui qui l'a déposé. Avec le partage, il atteint quelqu'un d'autre.

1. **Seul un fichier déclaré sain se partage** (règle de D-90, déjà écrite). En attente d'analyse, il apparaît chez l'autre, grisé, avec la raison. Un fichier « libéré » reste à son déposant.
2. **ZIP et documents Office (R12).** ClamAV peut dire « sain » sans avoir tout lu, dans deux cas mesurés : un fichier de plus de 1 Gio à l'intérieur, et une variante rare du format (zip64 « en flux »). Trois solutions :
   - *Ne jamais partager ces fichiers* : exclut tous les Word et Excel. Écarté.
   - *Attendre une correction de ClamAV* : sans date. À signaler tout de même.
   - **Proposé : une seconde lecture par NewGate.** Le lecteur de ZIP écrit pour D-113 relit la structure ; dans ces deux cas, le fichier passe en « non analysable », donc ni partage, ni aperçu, ni éditeur. Les fichiers déjà déposés sont relus une fois.
3. **Macros** : ClamAV ne les signale pas, et l'éditeur ne les exécute pas (`enable_macros_execution=false`). Proposé : `docm`, `xlsm` et `pptm` se partagent, avec la mention « Contient des macros » au téléchargement. Le contenu est lu, pas seulement l'extension.
4. **Virus découvert après coup (R2)** : proposé, une nouvelle analyse des fichiers partagés chaque semaine, la nuit, sous le plafond actuel de l'antivirus.
5. **Noms trompeurs (D6)** : un nom avec des caractères invisibles ou d'un autre alphabet porte un avertissement. Il n'est pas refusé.

## Éditeur à plusieurs

- **O6, à corriger avant** : après un enregistrement refusé, le même document ouvert ailleurs montre le texte refusé, sans rien dire. `core` noterait le refus sur le verrou, et l'annoncerait à chaque ouverture.
- Retrait d'accès en pleine édition : la personne perd l'éditeur, sans pouvoir enregistrer ensuite. Les autres continuent.
- « Restaurer une version » reste refusé tant que quelqu'un édite.

## Principales menaces

| Menace | Réponse | Preuve attendue |
|---|---|---|
| Voir un fichier non partagé, ou deviner qu'il existe | Même 404 pour « inconnu », « autre espace » et « pas partagé » | Chaque route essayée par un membre sans accès et par un autre espace |
| Remonter au dossier parent, au quota ou aux voisins d'un partage | Le chemin affiché commence au dossier partagé | Réponses de l'API relues champ par champ |
| Garder l'accès après un retrait (adresse de téléchargement, éditeur, travail ZIP en cours) | Droit revérifié au retrait du fichier, à chaque appel de l'éditeur, à la fin d'un travail | Un essai par chemin |
| Faire télécharger un fichier refusé par l'antivirus en passant par le dossier d'un autre | La règle suit le déposant du contenu, jamais le propriétaire du dossier (C2) | Dépôt dans le dossier d'un autre |
| Recherche, récents et favoris qui montrent trop | Ces vues ne lisent que sa propre arborescence ; les éléments partagés y entrent seulement après passage par `authz` | Essais de la D-102 étendus |
| Remplir l'espace d'un autre | Le quota est celui de l'espace entier : rien de neuf, sauf un plafond par personne (A8) | Voir A8 |

## Découpage

| PR | Contenu | Visible |
|---|---|---|
| A | Seconde lecture des ZIP et des documents Office, relecture des fichiers existants, O6. **Écrite le 2026-12-25** | Non |
| B | Partager, modifier, retirer : API et droits. **Écrite le 2026-12-25** (précisions : D-123) | Non |
| C | Fenêtre « Partager », « Partagés avec moi », panneau « Détails », « Copier dans mes fichiers » (D-124). **Écrite le 2026-12-25**, maquette validée | Oui |
| C bis | Fichiers dangereux : mention des macros au téléchargement, noms trompeurs, nouvelle analyse chaque semaine de ce qui est partagé (D-125). **Écrite le 2026-12-28** | Oui |
| C ter | Anciens `.ppt` refusés à tort par la seconde lecture (D-126). **Écrite le 2026-12-28** | Non |
| D | Édition à plusieurs, retrait pendant l'édition, essais avec deux personnes (D-128). **Écrite le 2026-12-28** | Oui |

**Ordre demandé par Francis le 2026-12-28** : C ter, puis l'aperçu des fichiers texte et Markdown, puis la PR D, puis leur modification.

- **Aperçu** (D-127, **écrit le 2026-12-28**) : texte tel quel, accents justes même dans un ancien encodage de Windows ; Markdown mis en forme (titres, listes, tableaux, cases à cocher), avec le texte brut à un clic. Le HTML n'y est pas exécuté et les images distantes ne sont pas chargées. Bibliothèque, licence et règles de sécurité à valider par Francis avant de coder.
- **Modification** (D-129, plan `2026-12-28-modifier-textes.md`) : le vrai fichier `.md` ou `.txt`, avec ses versions ; « Nouveau » propose les deux ; une personne à la fois, avec un avertissement si le fichier a changé entre-temps.

La PR A est utile sans le partage : elle corrige un « sain » qui ne l'est pas toujours.

**PR C** : l'action qui manquait, « Copier dans mes fichiers », est ajoutée (D-124). Extraire ou protéger un fichier partagé seul n'est pas proposé, faute de dossier où écrire à côté.

**PR D** : le cas du document que le propriétaire avait fermé avant de retirer l'autre personne est un parcours permanent (`office-duo.e2e.ts`) : il le reprend aussitôt, en modification.

**Pour la PR B** : `share` exige `drive.blobs.read_through` en plus de `clean`. Un contenu sain d'avant la seconde lecture ne se partage pas tant qu'il n'est pas relu.
