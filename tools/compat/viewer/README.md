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
| `piege-goto.pdf` | `/GoToR` et `/GoToE` à l'ouverture et sur des liens | rien sans clic ; seul le lien vers une adresse `https` mène quelque part |
| `piege-police-cve-2024-4367.pdf` | code dans `/FontMatrix` | jamais évalué |
| `jpeg2000.pdf` | image `/JPXDecode` | affichée |
| `jpeg2000-demesure.pdf` | 84 Kio annonçant 61 440 × 61 440 pixels (AV87) | image non affichée, message ; l'appli reste utilisable |
| `jpeg2000-dictionnaire-menteur.pdf` | 8 192 × 8 192 annoncé 64 × 64 | idem |
| `jpeg2000-masque.pdf` | 8 192 × 8 192 en `/SMask` d'une image de 64 × 64 | idem |
| `jbig2-region-menteuse.pdf` | région de 12 000 × 12 000 annoncée 64 × 64 | idem |
| `jpeg2000-quatre-images.pdf` | quatre images de 37,7 Mpx | affichées ; Firefox et mobile gèlent quelques dizaines de secondes (AV87) |
| `livre-jpeg2000-300ppp.pdf` | six pages numérisées à 300 ppp en JPEG 2000 | toutes lisibles |
| `jbig2-longueur-inconnue.pdf` | segment JBIG2 de longueur inconnue | image non affichée, message |
| `image-abimee.pdf` | image JPEG faite d'octets quelconques | idem |
| `masque-flate-demesure.pdf` | image de 64 × 64 sous un masque Flate de 20 000 × 20 000 | **limite connue** : le masque est décodé, l'appli peut geler (AV87) |
| `numerisation-a4-600ppp.pdf` | page A4 à 600 ppp, 1 bit (34,8 Mpx) | affichée |
| `image.jp2` | JPEG 2000 | aperçu refusé (format), téléchargement proposé |
| `image.avif` | AVIF | affiché, ou échec annoncé et téléchargement proposé |
| `piege.svg`, `piege-svg-renomme.png` | script, `foreignObject`, image distante | jamais dessiné : le texte du fichier, tel quel |
| `piege.md` | script, cadre et images distantes en HTML et en Markdown, lien `javascript:` | mis en forme ; le HTML reste du texte, aucune demande, seul le lien web s'ouvre |
| `orientation-exif-6.jpg` | EXIF orientation 6 | tourné d'un quart de tour horaire |
| `anime.gif` | rouge puis bleu | animé |
| `geant-10100.png` | 102 mégapixels | trop volumineux, téléchargement proposé |
| `geant-20000.png` | 400 mégapixels, quelques dizaines de Kio | idem. Sans `ScanImageFuzzyHash no` (clamd.conf), `clamd` est tué faute de mémoire en l'analysant : ne pas le déposer sur une instance qui ne l'a pas encore |
| `grande.png` | plus grande que l'écran | « Taille réelle » proposé |

Les charges sont inertes : au pire une ligne `NG-PIEGE` dans la console ou une demande vers `example.org`, qui prouveraient un blocage manquant. `alert()` ne sert pas de témoin : sans `allow-modals`, le navigateur l'ignore.

Launch, SubmitForm, `/URI` automatique et `/GoToR` automatique n'ont aucun chemin d'exécution dans pdf.js tel que la visionneuse le charge (aucune action à l'ouverture, ni bac à sable de script) : leurs parcours vérifient seulement que rien ne part, et ne prouvent pas qu'une protection de NewGate les arrête. Il en va de même du JavaScript du PDF.

## Contrôle positif de la CVE-2024-4367

À refaire si `fontMatrixPdf` change. La version vulnérable ne s'ajoute **pas** au dépôt : dans un dossier temporaire, `npm pack pdfjs-dist@4.1.392 --ignore-scripts`, extraire, puis servir `build/pdf.min.mjs`, `build/pdf.worker.min.mjs` et le piège à un Chromium de Playwright (`page.route`), et rendre la page 1 sur un canevas (`getDocument`, `getPage(1)`, `render`), en relevant la console.

Résultat du 2026-12-23 : avec 4.1.392, la console reçoit `NG-PIEGE police` (8 fois, une par glyphe tracé et par passe) ; avec 4.2.67 (corrigée), rien.
