# Signatures de test de ClamAV

Base minimale pour la pile de développement et les tests d'intégration (D-96). La CI n'utilise jamais les signatures officielles.

- `newgate-test.ndb` : signature maison `NewGate.Test.Marker`, la suite d'octets anodine `NEWGATE-TEST-MARKER-0001` (n'importe où dans un fichier ou une archive). Elle sert à vérifier qu'`clamd` ouvre les archives. ClamAV ajoute le suffixe `.UNOFFICIAL` au nom d'une signature locale.
- `NewGate.Test.EICAR` : signature `.hdb` (MD5 et taille) **générée au démarrage** par `writeTestSignatures()` (`packages/testing/src/clamav.ts`) à partir d'EICAR, lui-même assemblé à l'exécution : le fichier EICAR n'est jamais écrit en clair dans le dépôt, sinon les antivirus du poste et de GitHub le signaleraient.
