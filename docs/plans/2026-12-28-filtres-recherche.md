# Filtres de recherche

**Demande de Francis, 2026-12-28.** Accepté le même jour (D-130), avec la recherche étendue aux fichiers partagés. Fichiers d'abord, Mail ensuite.

## Dans les deux applis

- Un bouton « Filtres » à côté de la recherche. Il ouvre une fenêtre ; rien n'est demandé avant « Voir les résultats ».
- Les filtres choisis restent au-dessus des résultats. Chacun se retire, et « Tout effacer » les retire tous.
- On peut filtrer sans taper un mot.
- Le texte et les filtres restent dans l'historique du navigateur, jamais dans l'adresse de la page.

## Étape 1 : Fichiers

- **Type** : ceux d'avant, plus « Textes », « Autres fichiers » et « Dossiers ».
- **Modifié** : 7 jours, 30 jours, cette année, ou entre deux dates (jours de l'appareil, compris).
- **Propriétaire** : moi, partagé avec moi, une personne.
- **Dossier** : un dossier et tout ce qu'il contient, à soi ou partagé avec soi.
- La recherche trouve aussi ce qu'on partage avec soi. Chacun ne trouve que ce qu'il peut déjà ouvrir ; un partage retiré disparaît aussitôt.

## Étape 2 : Mail

Expéditeur, destinataire, période, dossier, pièce jointe, non lus, suivis ; ils se combinent, alors qu'un seul est possible aujourd'hui.

## Pas prévu

Chercher dans le contenu des fichiers, et enregistrer une recherche.

## Mesuré le 2026-12-28

100 000 dossiers dans un arbre, 5 essais par recherche, avec et sans statistiques Postgres :

| Recherche | Temps médian |
|---|---|
| Chez soi : un mot, un type, 30 jours, ou rien de trouvé | 28 à 74 ms |
| Dans ce qui est partagé, ou dans un dossier | 470 à 680 ms |

La seconde ligne parcourt les sous-dossiers un à un. La coupure à 5 secondes (503) reste la limite.

## Découpage

| PR | Contenu |
|---|---|
| 1 | Fichiers : serveur et écran. **Écrite le 2026-12-28** |
| 2 | Mail |

Chacune finit par une relecture indépendante, avec des essais sur ordinateur et téléphone.
