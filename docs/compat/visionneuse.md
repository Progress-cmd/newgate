# Compatibilité de la visionneuse d'images, de PDF et de textes

Sous-phase 1.7 réduite (D-27, D-94 à D-96). Deux niveaux : les parcours automatiques `apps/web/e2e/viewer.e2e.ts` (`pnpm e2e`), et la grille manuelle ci-dessous, sur de vrais appareils.

## Parcours automatiques

Projets Playwright de la visionneuse : `chromium`, `firefox`, `webkit`, `mobile-chrome-viewer` (Pixel 7 émulé, moteur de bureau), `reflow-320-viewer`, et `mobile-safari` (iPhone 15 émulé, en CI seulement). Une émulation n'est pas un appareil : ni le vrai Chrome Android, ni le vrai Safari iOS ne sont couverts ici.

Sur `mobile-chrome-viewer` et `reflow-320-viewer`, la séparation des cadres `sandbox` en processus est désactivée : avec elle, l'émulation applique deux fois la densité d'écran à la visionneuse (122 px pour un cadre de 320). Ces deux projets ne prouvent donc rien sur cette séparation, que le projet `chromium` garde.

AVIF (mesuré par ces parcours) : affiché sur les six projets.

### Écarts mesurés entre moteurs

Relevés par ces parcours (Chromium 159, Firefox 159, WebKit de Playwright 1.65.2) ; chacun est fixé par un test, sauf le dernier.

| Comportement | Chromium | Firefox | WebKit |
|---|---|---|---|
| Le cadre tente une adresse que `frame-src` refuse, après son premier chargement : la visionneuse se ferme | oui | oui, par l'évènement `securitypolicyviolation` de l'appli (Firefox n'émet pas de second `load`) | oui |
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
| PNG géant : refus, téléchargement proposé ; SVG : son texte | | | | | | |
| Texte accentué (UTF-8, ancien Windows, UTF-16) : accents justes | | | | | | |
| Markdown : titres, tableau, cases, « Texte brut », lien dans un nouvel onglet | | | | | | |
| Précédent, Suivant, Fermer ; geste Retour (Android) | | | | | | |
| Longue lecture (plus de 10 min) : la reprise après expiration | | | | | | |
| Texte agrandi à 200 % : « Fermer » reste atteignable | | | | | | |
| Rotation de l'écran | | | | | | |

Le PNG `geant-20000.png` ne se dépose sur une instance en service qu'une fois le réglage `ScanImageFuzzyHash no` déployé (voir ci-dessous) ; sinon utiliser `geant-10100.png`.

Noter pour chaque colonne la version du navigateur et du système, et la date.

### Recette sur l'instance, 2026-12-23

Francis, sur Firefox, version 946c2f0 : tout est bien. Contrôles proposés : photo du téléphone, PDF de plusieurs pages, PDF protégé, SVG refusé. Les autres lignes et les autres navigateurs restent à remplir ; le modèle d'appareil n'a pas été noté, donc aucune case n'est cochée ci-dessus.

## Limites connues

- **Textes** (D-127) : 2 Mio au plus. Encodages reconnus : UTF-8, UTF-16 avec sa marque, et l'ancien encodage de Windows (occidental) ; un vieux fichier russe ou grec s'affiche avec de mauvaises lettres. Markdown : ni formules, ni schémas (Mermaid), ni liens entre notes `[[…]]`, ni images ; au-delà de 500 Ko, d'environ 2 secondes de calcul, de 20 000 cases de tableau ou de 2 000 blocs de code, texte brut seul. Un texte qui cite `%PDF-` dans son premier kilo-octet, ou commence comme une image (`GIF89a`), est pris pour ce format et n'a pas d'aperçu lisible.
- **Avertissement de Firefox sur le mot de passe d'un PDF** : « Cette connexion n'est pas sécurisée ». La page est en HTTPS et le mot de passe reste dans le navigateur. Firefox semble l'afficher pour tout champ de mot de passe en origine opaque (cause non prouvée par un essai). Laissé tel quel : un champ de texte masqué ferait retenir le mot de passe par des claviers, et lire à voix haute par des lecteurs d'écran.
- L'antivirus ne calcule pas l'empreinte visuelle des images (`ScanImageFuzzyHash no`) : les signatures officielles fondées sur elle (logos d'hameçonnage) ne s'appliquent pas. La calculer décode l'image, et un fichier de quelques dizaines de Kio suffisait à faire tuer `clamd` faute de mémoire.
- **Images non affichées** (AV87) : au-delà de 40 millions de pixels, une image d'un PDF n'est pas affichée. Comme pour une image abîmée ou un flux que le contrôle ne sait pas lire, la page le dit (un avis par document) et le fichier reste téléchargeable. pdf.js compare ce plafond au dictionnaire du PDF ; pour JPEG 2000 et JBIG2, la taille réelle du flux est aussi contrôlée avant le décodage (y compris les masques). Un flux JPEG 2000 ou JBIG2 que ce contrôle ne sait pas lire n'est pas décodé (JBIG2 à longueur de segment inconnue compris). Un flux Flate corrompu peut en revanche donner une image vide sans avis.
- **Restent ouverts** (AV87) : sur Firefox et en émulation mobile de Chromium, le décodage d'images sous le plafond gèle l'appli (« Fermer » compris) jusqu'à la dernière image. Relevé sur un poste de bureau, sans bridage, pour des images JPEG 2000 :

  | Une page | Firefox | `mobile-chrome-viewer` |
  |---|---|---|
  | 1 image de 39,7 Mpx, contenu bruité | 9,9 s | 7,8 s |
  | 4 images de 39,7 Mpx, contenu bruité | 37,2 s | 21,7 s |
  | 4 images de 37,7 Mpx, unies | 29,5 s | 20,0 s |

  pdf.js lance les décodages d'une page à la suite et le décodeur est synchrone : rien ne rend la main entre deux images sans le modifier. Le nombre d'images n'est pas borné. Les images JPEG (`/DCTDecode`) passent aussi le plafond quand le dictionnaire ment (20 000 × 20 000 annoncé 64 × 64 : gel de 0,7 s sur Firefox, 11,8 s sur `mobile-chrome-viewer`). La taille des symboles JBIG2 n'est pas contrôlée (celle des motifs est bornée par le décodeur). Ni Safari ni un appareil réel n'ont été mesurés.
- **Masques Flate démesurés** (AV87) : ni pdf.js ni NewGate ne bornent un masque (`/SMask`) en Flate. Une image de 64 × 64 sous un masque de 20 000 × 20 000 sur 8 bits (quelques centaines de Kio) s'affiche après un gel de l'appli de 8,0 s sur Firefox et 13,8 s en `mobile-chrome-viewer` (poste de bureau, sans bridage).
- **Grands plans** : un plan A1 ou A0 numérisé à 300 ppp en une seule image (environ 70 et 139 millions de pixels) dépasse le plafond et ne s'affiche pas ; la page le dit et propose de télécharger le fichier.
- Une image n'a pas de description : son texte de remplacement est générique. Un PDF scanné ou non balisé reste illisible au lecteur d'écran (drive-visionneuse.md, § 11).
- Au bout de 10 min ou de 512 demandes, ou après une coupure, ce qui est affiché reste, sous l'avis « Une partie du fichier peut manquer » ; « Réessayer » rouvre l'aperçu à la page 1, et le mot de passe est redemandé.
