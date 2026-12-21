# Corpus de l'antivirus (D-88, D-96)

Aucun fichier binaire ni EICAR en clair dans le dépôt : les antivirus du poste et de GitHub le signaleraient. Tout est produit à l'exécution.

- `corpus.ts` (`pnpm test:antivirus:corpus`) : analyse les fichiers suivis de `tools/compat` avec les **signatures officielles** (`pnpm dev:clamav:signatures`, copie locale hors Git) et échoue sur toute réponse autre que `OK`. Poste seulement, jamais en CI (miroir limité et bloquant, D-96) ; refait sur les vrais fichiers de Francis à la mise en service.
- `make-archives.py` : archives de limites (20 niveaux, 10 001 fichiers, membre de 1,1 Gio, 4 × 600 Mio) pour `MaxRecursion`, `MaxFiles`, `MaxFileSize`, `MaxScanSize` (tâche 2, F4). `usage : python3 -I make-archives.py <dossier>`.
- `zip64-stream.py` : ZIP « zip64 en flux » que `clamd` 1.4.7 n'analyse pas (risque résiduel R12, `docs/securite/antivirus-visionneuse.md`). Le témoin est `NewGate.Test.Marker` (`infra/services/clamav/test-signatures/`).

## Provenance des fichiers publics utilisés pour les mesures (non conservés)

Les mesures de `docs/notes/clamav-pdfjs-1.3.md` ont utilisé, sans les stocker ici : les RAR 4 et 5 chiffrés de la suite de tests de libarchive ; `zbsm.zip` (ZIP à entrées recouvrantes) de bamsoftware.com ; `SimpleMacro.docm` et `.xlsm` de la suite de tests d'Apache POI ; 32 photos de téléphone du jeu `drewnoakes/metadata-extractor-images`. Les ZIP chiffrés, PDF protégés et documents Office chiffrés ont été générés (Python, LibreOffice). Les tests d'intégration (`packages/testing/src/clamav.int.test.ts`) construisent leurs propres archives et PDF en mémoire.
