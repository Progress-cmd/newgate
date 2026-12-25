# Mot de passe dans le fichier lui-même

**Demande de Francis, 2026-12-24.** Décision : D-115. Suite de `docs/plans/2026-12-24-zip-sur-place.md`, dont elle reprend les travaux en arrière-plan.

## Ce que fait l'appli

- **Protéger** un PDF, un docx, un xlsx ou un pptx : « Dans le fichier » ou « Dans un ZIP ». Tout autre type, une sélection ou un fichier de plus de 25 Mio : ZIP seulement, et l'écran dit pourquoi.
- **Retirer le mot de passe** : sur un fichier reconnu comme protégé. Un mauvais mot de passe est redemandé.
- Le résultat est toujours un nouveau fichier à côté, jamais un remplacement : les versions garderaient sinon le contenu en clair sous un fichier dit protégé.

## Mesures (2026-12-25, processus Node seul)

| Taille | Office : durée, mémoire | PDF : durée, mémoire |
| ------ | ----------------------- | -------------------- |
| 1 Mo   | 0,7 s, 85 Mio           | 0,2 s, 105 Mio       |
| 25 Mo  | 0,9 s, 206 Mio          | 2,2 s, 277 Mio       |
| 100 Mo | 1,5 s, 588 Mio          | 8 s, 505 Mio         |

`core` a 512 Mio en service : d'où 25 Mio, et un seul à la fois.

## Sécurité

| Menace                                                                 | Règle                                                                                                                         |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Fichier fait pour planter ou bloquer l'outil | PDF : processus `qpdf` à part, mémoire, temps et taille écrite limités. Office : fil séparé, sans variable d'environnement, 2 minutes au plus |
| Petit fichier au contenu énorme                                        | Taille bornée à l'entrée et à la sortie ; tas du fil borné                                                                    |
| Nombre de tours de dérivation démesuré dans un document Office hostile | Le fil est arrêté au bout de 2 minutes ; le reste de `core` continue                                                          |
| Faire passer un virus par un fichier protégé                           | « Retirer » crée un contenu neuf, `pending`, analysé. « Protéger » exige un contenu sain                                      |
| Fuite du mot de passe                                                  | Comme D-114 : corps de requête et mémoire seulement                                                                           |
| Croire protégé ce qui ne l'est pas                                     | Le résultat est relu avant d'être rangé : un PDF doit exiger un mot de passe et garder ses pages ; un document Office doit redonner l'original |
| Agir chez autrui                                                       | Règles des travaux ZIP : 404, droits revérifiés sous le verrou                                                                |

## Étapes

| #   | Étape                                            | Preuve                                                                                          | État |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---- |
| 1   | Chiffrer et déchiffrer dans un fil séparé        | Aller-retour ; `pdfinfo` et LibreOffice ouvrent le résultat ; fichiers abîmés, signés, hostiles | fait |
| 2   | Reconnaître un fichier protégé pendant l'analyse | Vrai clamd, migration `0012`                                                                    | fait |
| 3   | Travaux `protect` et `unprotect`, routes         | Droits, quota, antivirus, corbeille                                                             | fait |
| 4   | Interface                                        | Captures validées par Francis                                                                   | fait |
| 5   | Relecture indépendante, grille de compatibilité  | `docs/compat/archives.md`                                                                       |      |

## Constaté en route

- `clamd` déclare **sain** un document chiffré : `AlertEncryptedDoc no`, choix de D-88, parce que beaucoup de PDF ne sont chiffrés que pour limiter l'impression. La mention « Protégé par mot de passe » vient donc de `blobs.locked`, pas du verdict, et pour les documents Office seulement : un PDF à `/Encrypt` peut s'ouvrir sans rien demander.
- `core` refusait déjà d'ouvrir dans l'éditeur un document Office chiffré : ce n'est plus un ZIP. L'écran l'explique au lieu d'essayer.
- Un fichier analysé avant la migration `0012` a `locked` nul : « Retirer le mot de passe » n'y est proposé qu'après une nouvelle analyse.
- **`@cantoo/pdf-lib` remplacé par `qpdf`** après la relecture indépendante (2026-12-25). Elle ne chiffrait pas les textes rangés hors des paquets d'objets (annotations, langue), en perdait au retour, refusait les PDF/A, et dépliait un PDF piégé dans la mémoire de `core` (265 Ko en prenaient 556 Mio). Les mesures PDF du tableau ci-dessus la concernent ; `qpdf` prend 87 Mio pour un PDF de 24 Mio, hors du processus `core` mais dans son conteneur : s'il manque de mémoire, le noyau l'arrête, lui. Vers 100 000 objets, il atteint sa limite et le fichier est refusé.
- Un PDF abîmé est refusé, même si `qpdf` sait le réparer : la moitié d'un PDF de 6 pages donnait une copie de 3 pages annoncée prête.
- Un PDF qui limite seulement l'impression est chiffré sans demander de mot de passe : « Retirer » le dit, au lieu de refuser chaque mot de passe.
