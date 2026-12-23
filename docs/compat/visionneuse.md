# Compatibilité de la visionneuse d'images et de PDF

Sous-phase 1.7 réduite (D-27, D-94 à D-96). Deux niveaux : les parcours automatiques `apps/web/e2e/viewer.e2e.ts` (`pnpm e2e`), et la grille manuelle ci-dessous, sur de vrais appareils.

## Parcours automatiques

Projets Playwright : `chromium`, `firefox`, `webkit`, `mobile-chrome` (Pixel 7 émulé, moteur de bureau), `reflow-320`, et `mobile-safari` (iPhone 15 émulé, en CI seulement). Une émulation n'est pas un appareil : ni le vrai Chrome Android, ni le vrai Safari iOS ne sont couverts ici.

Sur `mobile-chrome` et `reflow-320`, la séparation des cadres `sandbox` en processus est désactivée : avec elle, l'émulation applique deux fois la densité d'écran à la visionneuse (122 px pour un cadre de 320). Ces deux projets ne prouvent donc rien sur cette séparation, que le projet `chromium` garde.

AVIF (mesuré par ces parcours) : affiché sur les six projets.

### Écarts mesurés entre moteurs

Relevés par ces parcours (Chromium 159, Firefox 159, WebKit de Playwright 1.65.2) ; chacun est fixé par un test, sauf le dernier.

| Comportement | Chromium | Firefox | WebKit |
|---|---|---|---|
| Le cadre tente une adresse que `frame-src` refuse, après son premier chargement : la visionneuse se ferme | oui | **non** (pas de second `load` : la fenêtre reste, vide, et se ferme à la main ; rien ne part) | oui |
| Après une fermeture pour navigation du cadre, appuis sur « Précédent » pour quitter le dossier | 2 (le premier sans effet) | 1 | 2 (le premier sans effet) |
| Lien d'un PDF : après un clic sur la page puis sur un lien désarmé (`tel`, `ftp`), le lien suivant répond au premier clic | oui | **non** : un clic ailleurs dans la page le rétablit | oui |

À 320 px **et** texte à 200 %, la fenêtre de la visionneuse ne défile pas en largeur, mais la liste des fichiers derrière elle déborde (en-tête et tableau) : défaut antérieur à la visionneuse, à corriger à part.

## Grille manuelle

Fichiers d'essai : `pnpm exec tsx tools/compat/viewer/build.ts <dossier vide>` (contenu et résultat attendu dans `tools/compat/viewer/README.md`), plus quelques PDF et photos réels. Les déposer dans « Fichiers », puis les ouvrir par leur nom.

Firefox Android vient en tête : le build de pdf.js et l'origine opaque n'y ont été essayés par aucun parcours automatique.

| Contrôle | Firefox Android (réel) | Chrome Android (réel) | Safari iOS (si disponible) | Firefox (bureau) | Chrome (bureau) | Safari macOS |
|---|---|---|---|---|---|---|
| Image : ouverture, pincement, « Taille réelle » | | | | | | |
| Photo du téléphone dans le bon sens | | | | | | |
| GIF animé | | | | | | |
| AVIF : affiché, ou refus et téléchargement | | | | | | |
| PDF de 12 pages : défilement, pincement, « + » et « − », aller à la page 12 | | | | | | |
| PDF de 50 Mio : première page avant la fin, sur le réseau mobile | | | | | | |
| PDF protégé : clavier à l'écran, mauvais puis bon mot de passe | | | | | | |
| Lien d'un PDF : au toucher seulement, dans un nouvel onglet | | | | | | |
| PDF piégés : ni boîte de dialogue, ni onglet, ni téléchargement | | | | | | |
| SVG, PNG géant : refus, téléchargement proposé | | | | | | |
| Précédent, Suivant, Fermer ; geste Retour (Android) | | | | | | |
| Longue lecture (plus de 10 min) : la reprise après expiration | | | | | | |
| Texte agrandi à 200 % : « Fermer » reste atteignable | | | | | | |
| Rotation de l'écran | | | | | | |

Le PNG `geant-20000.png` ne se dépose sur une instance en service qu'une fois le réglage `ScanImageFuzzyHash no` déployé (voir ci-dessous) ; sinon utiliser `geant-10100.png`.

Noter pour chaque colonne la version du navigateur et du système, et la date.

## Limites connues

- L'antivirus ne calcule pas l'empreinte visuelle des images (`ScanImageFuzzyHash no`) : les signatures officielles fondées sur elle (logos d'hameçonnage) ne s'appliquent pas. La calculer décode l'image, et un fichier de quelques dizaines de Kio suffisait à faire tuer `clamd` faute de mémoire.
- **Défaut ouvert** (AV87) : un PDF à JPEG 2000 démesuré fait geler l'appli, pas seulement le cadre, sur Firefox et en émulation mobile de Chromium (mesuré : 14 à 21 s pour une image, 60 s pour quatre ; la durée croît avec le nombre d'images). Chromium de bureau n'est pas touché. Ni Safari ni un appareil réel n'ont été mesurés.
- Une image n'a pas de description : son texte de remplacement est générique. Un PDF scanné ou non balisé reste illisible au lecteur d'écran (drive-visionneuse.md, § 11).
- Au bout de 10 min ou de 512 demandes, l'aperçu est rouvert à la page 1, et le mot de passe redemandé.
