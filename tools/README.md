# tools/

Scripts de développement et de CI : données de démonstration, génération du client API, vérification des licences des dépendances (D-18), contrôle des frontières de modules. La CI n'appelle que des scripts d'ici ou de `package.json`, pour rester portable hors GitHub (D-17).

| Dossier | Rôle |
|---|---|
| `boundaries/` | Frontières entre modules et couches (`pnpm boundaries`) |
| `devstack/` | Pile de dev : démarrage, amorçage, migrations, démo, contrôle (`pnpm dev:*`, `pnpm db:*`) |
| `images/` | Construction et contrôle des images Docker (`pnpm images:build`, `pnpm images:check`) |
| `licenses/` | Politique de licences des dépendances (`pnpm licenses:check`) |
| `ops/` | Exploitation d'une instance : configuration (`instance.ts`), rendu de la stack, déploiement, répétition de restauration (`pnpm ops:*`) |
| `runtime/` | Démarrage des apps par Node sans `tsx` (effacement natif des types) |
| `security/` | Secrets, vulnérabilités, analyse statique (`pnpm security`) |
