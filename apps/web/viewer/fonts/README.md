# Liberation Sans 2.1.5

Polices de repli de la visionneuse PDF, pour un document qui cite Arial ou Helvetica sans l'embarquer. Elles
remplacent les `LiberationSans-*` 1.07.4 du paquet `pdfjs-dist` (GPL v2, sources non fournies) au moment du
build (`apps/web/vite.viewer.config.ts`).

- Version : 2.1.5, fichiers non modifiés.
- Licence : SIL OFL 1.1 (`LICENSE_LIBERATION`, le `LICENSE` de l'archive).
- Source : https://github.com/liberationfonts/liberation-fonts, archive officielle
  `liberation-fonts-ttf-2.1.5.tar.gz`.

| Fichier | SHA-256 |
|---|---|
| `LiberationSans-Regular.ttf` | `76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8` |
| `LiberationSans-Bold.ttf` | `788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173` |
| `LiberationSans-Italic.ttf` | `e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0` |
| `LiberationSans-BoldItalic.ttf` | `698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee` |

## Différences avec la 1.07.4

Mesurées le 2026-12-22 en lisant les tables `name`, `head`, `cmap` et `hmtx` des deux jeux (les TTF du paquet
`pdfjs-dist` 6.5.438 contre ceux-ci) et en comparant les chasses point de code par point de code.

Identiques : les noms de famille et de style (identifiants 1, 2, 4 et 6), 2048 unités par cadratin.
La 1.07.4 couvre 668 points de code, la 2.1.5 en couvre 2327.

Chasses qui changent (1.07.4 puis 2.1.5, en unités) :

| Style | Points de code |
|---|---|
| Regular, Bold | U+00B7 569/682, U+040D 1479/1472, U+266C 1536/2048 |
| Italic | U+00B7 569/682, U+0129, U+012B, U+012D 569/455, U+043F 1139/1127, U+045D 1158/1139, U+2190 2047/2048, U+2192 2043/2048, U+266C 1536/2048 |
| BoldItalic | U+00B7 569/682, U+040C 1274/1259, U+045D 1268/1251, U+2190 2046/2048, U+2194 2047/2048, U+266C 1536/2048 |

Absents de la 2.1.5 : U+2011 (trait d'union insécable), U+F001, U+F002, U+F005 (zone à usage privé).
