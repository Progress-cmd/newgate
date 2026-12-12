# Vecteurs d'injection dans un message HTML

Joués par `modules/email/src/infra/sanitize.test.ts` (D-77). Chaque vecteur doit ressortir sans script, sans requête et sans élément interdit.

- `dompurify.json` : les `payload` de `test/fixtures/expect.mjs` de [DOMPurify 3.5.1](https://github.com/cure53/DOMPurify/tree/3.5.1), © Cure53 et contributeurs, sous MPL-2.0 ou Apache-2.0. Extraits tels quels, sans exécuter le fichier.
- `newgate.json` : vecteurs propres au courrier (CSS, `cid:`, pistage, hameçonnage).
