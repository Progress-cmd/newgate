# Compatibilité de la visionneuse d'images et de PDF

Sous-phase 1.7 réduite (D-27, D-94 à D-96). Deux niveaux : les parcours automatiques `apps/web/e2e/viewer.e2e.ts` (`pnpm e2e`), et la grille manuelle ci-dessous, sur de vrais appareils.

## Parcours automatiques

Projets Playwright : `chromium`, `firefox`, `webkit`, `mobile-chrome` (Pixel 7 émulé, moteur de bureau), `reflow-320`, et `mobile-safari` (iPhone 15 émulé, en CI seulement). Une émulation n'est pas un appareil : ni le vrai Chrome Android, ni le vrai Safari iOS ne sont couverts ici.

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

Noter pour chaque colonne la version du navigateur et du système, et la date.

## Limites connues

- Une image n'a pas de description : son texte de remplacement est générique. Un PDF scanné ou non balisé reste illisible au lecteur d'écran (drive-visionneuse.md, § 11).
- Au bout de 10 min ou de 512 demandes, l'aperçu est rouvert à la page 1, et le mot de passe redemandé.
