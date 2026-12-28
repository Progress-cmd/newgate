# Mentions des composants tiers

Composants distribués avec les pages de visionneuse de NewGate (`apps/web/viewer`), sous leur propre licence.
Les fichiers de licence cités sont livrés avec eux, sous `/v/assets/pdfjs-6.5.438/`. Les dépendances déclarées
dans les `package.json` sont contrôlées à part (`pnpm licenses:check`).

| Composant | Titulaire | Licence | Fichier de licence |
|---|---|---|---|
| pdf.js 6.5.438 (build `legacy`) | Mozilla Foundation | Apache-2.0 | `LICENSE` |
| CMaps | Adobe Systems | BSD-3-Clause | `cmaps/LICENSE` |
| Polices Foxit | PDFium Authors | BSD-3-Clause | `standard_fonts/LICENSE_FOXIT` |
| Liberation Sans 2.1.5 | Google Corporation et Red Hat | OFL-1.1 | `standard_fonts/LICENSE_LIBERATION` |
| Profil CGATS001Compat-v2-micro | voir le fichier | CC0-1.0 | `iccs/LICENSE` |
| OpenJPEG | les auteurs d'OpenJPEG (UCL et contributeurs) ; Mozilla Foundation pour l'adaptation | BSD-2-Clause | `wasm/LICENSE_OPENJPEG`, `wasm/LICENSE_PDFJS_OPENJPEG` |
| Décodeur JBIG2 | PDFium Authors et Mozilla Foundation | BSD-3-Clause et Apache-2.0 | `wasm/LICENSE_JBIG2`, `wasm/LICENSE_PDFJS_JBIG2` |
| React, react-markdown, remark-gfm et ce dont ils dépendent (mise en forme du Markdown) | Meta Platforms, Espen Hovlandsdal, Titus Wormer et autres | MIT, ISC | `/v/assets/licences-….txt`, écrit à la construction et cité en tête du script |
| core-js 3.51.0, embarqué dans pdf.js | Denis Pushkarev, CoreJS Company | MIT | ci-dessous |

Les décodeurs OpenJPEG et JBIG2 sont livrés sans modification, sous les noms `openjpeg_nowasm_original.js` et
`jbig2_nowasm_original.js` (répertoire `decoders-2/`). Les noms que pdf.js charge y désignent des enveloppes
écrites par NewGate (AGPL-3.0), qui contrôlent la taille d'une image avant de les appeler.

## core-js 3.51.0 (MIT)

```
Copyright (c) 2013–2025 Denis Pushkarev (zloirock.ru)
Copyright (c) 2025–2026 CoreJS Company (core-js.io)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
