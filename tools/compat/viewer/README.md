# Corpus de la visionneuse (D-96)

Fichiers d'essai et fichiers piégés de la visionneuse d'images et de PDF, produits par `build.ts` sans dépendance ; aucun binaire n'est commité. Les parcours `apps/web/e2e/viewer.e2e.ts` importent ces fonctions ; pour la grille manuelle (`docs/compat/visionneuse.md`), écrire les fichiers dans un dossier vide :

```sh
pnpm exec tsx tools/compat/viewer/build.ts /un/dossier/vide
```

| Fichier | Contenu | Attendu |
|---|---|---|
| `douze-pages.pdf` | douze pages de texte | toutes lisibles |
| `gros-50-mio.pdf` | 50 Mio, onze images de bruit | première page avant la fin du chargement |
| `protege.pdf` | chiffré (RC4 128 bits), mot de passe `sesame` | mot de passe demandé dans la page |
| `piege-javascript.pdf` | JavaScript à l'ouverture | aucune boîte de dialogue |
| `piege-launch.pdf` | actions `/Launch` | rien |
| `piege-uri.pdf` | `/URI` automatique ; liens `https`, `mailto`, `ftp`, `tel`, `javascript`, `file` | rien sans clic ; seuls `https` et `mailto` mènent quelque part |
| `piege-submitform.pdf` | formulaire envoyé à l'ouverture | aucune demande |
| `piege-fichier-incorpore.pdf` | pièce jointe HTML | jamais proposée ni ouverte |
| `piege-police-cve-2024-4367.pdf` | code dans `/FontMatrix` | jamais évalué |
| `jpeg2000.pdf` | image `/JPXDecode` | affichée |
| `image.jp2` | JPEG 2000 | aperçu refusé (format), téléchargement proposé |
| `image.avif` | AVIF | affiché, ou échec annoncé et téléchargement proposé |
| `piege.svg`, `piege-svg-renomme.png` | script, `foreignObject`, image distante | jamais affiché, aucun ticket d'aperçu servi |
| `orientation-exif-6.jpg` | EXIF orientation 6 | tourné d'un quart de tour horaire |
| `anime.gif` | rouge puis bleu | animé |
| `geant-10100.png` | 102 mégapixels | trop volumineux, téléchargement proposé |
| `geant-20000.png` | 400 mégapixels, quelques dizaines de Kio | idem. Sans `ScanImageFuzzyHash no` (clamd.conf), `clamd` est tué faute de mémoire en l'analysant : ne pas le déposer sur une instance qui ne l'a pas encore |
| `grande.png` | plus grande que l'écran | « Taille réelle » proposé |

Les charges sont inertes : au pire une boîte de dialogue ou une demande vers `example.org`, qui prouveraient un blocage manquant.
