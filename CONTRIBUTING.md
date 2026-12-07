# Contribuer à NewGate

## Licence et DCO

NewGate est sous licence AGPL-3.0. Chaque commit doit être signé selon le [Developer Certificate of Origin](https://developercertificate.org/) :

```
git commit -s -m "feat(drive): ajoute la corbeille"
```

Ce qui ajoute `Signed-off-by: Nom <email>` et certifie que vous avez le droit de soumettre ce code sous la licence du projet.

## Règles

- Lire `docs/02-architecture.md` et `docs/decisions.md` avant de contribuer.
- Commits au format [Conventional Commits](https://www.conventionalcommits.org/fr/) : `feat(module): …`, `fix(module): …`, `docs: …`.
- Une PR = un sujet ; CI verte obligatoire ; tests inclus (TDD).
- Code et identifiants en anglais ; documentation et messages de commit en français.
- Toute nouvelle dépendance doit avoir une licence compatible (voir D-18).
