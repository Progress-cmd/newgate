# Corpus de l'antivirus (D-88, D-96)

Aucun fichier binaire ni EICAR en clair dans le dépôt : les antivirus du poste et de GitHub le signaleraient. Tout est produit à l'exécution.

- `corpus.ts` (`pnpm test:antivirus:corpus`) : analyse les fichiers suivis de `CORPUS_ROOTS` avec les **signatures officielles** (`pnpm dev:clamav:signatures`, copie locale hors Git) et échoue sur toute réponse autre que `OK`. Dossiers : `tools/compat` (échanges iCalendar, vCard, e-mail, code) et `modules/drive/src/office/templates/` (docx, xlsx, pptx, odt, ods, odp, analysés sur place, sans copie). Un test exige au moins un fichier de chaque famille Office et PDF. Poste seulement, jamais en CI (miroir limité et bloquant, D-96) ; refait sur les vrais fichiers de Francis à la mise en service.
- `fixtures/clean.pdf` : PDF d'une page, écrit pour ce dépôt (texte, table xref juste, aucun script ni fichier incorporé), AGPL-3.0 comme le reste.
- `make-archives.py` : archives de limites (20 niveaux, 10 001 fichiers, membre de 1,1 Gio, 4 × 600 Mio) pour `MaxRecursion`, `MaxFiles`, `MaxFileSize`, `MaxScanSize` (tâche 2, F4). `usage : python3 -I make-archives.py <dossier>`.
- `zip64-stream.py` : ZIP dont l’en-tête renvoie les tailles à l’extension zip64, que `clamd` 1.4.7 n'analyse pas (relu par NewGate, D-122 ; `docs/securite/antivirus-visionneuse.md`). Le témoin est `NewGate.Test.Marker` (`infra/services/clamav/test-signatures/`).

## Provenance

Aucun fichier de ce dossier ne vient d'un tiers : les modèles Office du drive et les fichiers de `tools/compat` sont ceux du dépôt (leur provenance est dans leurs dossiers), les générateurs et `clean.pdf` sont écrits ici. Les tests d'intégration (`packages/testing/src/clamav.int.test.ts`) construisent leurs archives et PDF en mémoire.

Les mesures de la tâche 2 (`docs/notes/clamav-pdfjs-1.3.md`) ont aussi utilisé des fichiers publics (RAR chiffrés, ZIP à entrées recouvrantes, documents avec macros, photos de téléphone) téléchargés alors et **non conservés** ; leur URL, version et licence n'ont pu être relevées sans réseau, donc ils ne sont pas cités ici. Les documents Office chiffrés de ces mesures venaient d'un script LibreOffice (`lo-make.py`) retiré : il reste dans l'historique Git (`git show b4eaf01:tools/spikes/clamav/lo-make.py`) ; le corpus des faux positifs ne contient que des documents sains.
