# Mail en développement

Serveur et clients de la phase 2.2 (D-72 à D-79). Le webmail est l'appli « Mail » de https://newgate.localhost (module `email`, D-76 et D-77) : lancer `pnpm dev:mail:addresses` une fois pour que les comptes de démonstration aient une adresse.

## Sur la pile de dev

```bash
pnpm dev:infra             # Stalwart, Mailpit et le reste
pnpm dev:core              # dans un autre terminal
pnpm dev:web               # dans un autre terminal
```

1. Se connecter sur https://newgate.localhost (Alice : `alice@acme.test`) et ouvrir l'agenda une fois : le compte Stalwart est créé.
2. `pnpm dev:mail:addresses` : donne à Alice et à Bob leurs adresses lisibles et leurs plafonds d'envoi, comme `deploy.sh` en production. À relancer après un changement de droits d'usage.
3. Dans la page « Synchronisation », créer un mot de passe d'application de profil « Mail ».

### Brancher Thunderbird

1. Faire confiance à la CA de dev, une seule fois : Paramètres → Vie privée et sécurité → Certificats → Gérer les certificats → Autorités → Importer `infra/compose/.local/caddy-root.crt`, cocher « identifier des sites web », puis redémarrer Thunderbird. Le sélecteur de fichiers cache le dossier `.local` : copier d'abord le fichier ailleurs, par exemple `cp infra/compose/.local/caddy-root.crt ~/newgate-ca.crt`. Les exceptions acceptées pour l'agenda ne suffisent pas : elles ne valent que pour un hôte et un port, et Thunderbird ne signale pas que l'autoconfiguration a été refusée.
2. Nouveau compte → Courrier électronique. Adresse électronique : `alice@newgate.localhost`, et non `alice@acme.test`, qui ne sert qu'à se connecter à NewGate. Mot de passe : le mot de passe d'application `app_…` de profil « Mail », et non celui de NewGate.
3. Thunderbird trouve seul les réglages. S'il propose aussi des agendas ou des carnets d'adresses, les décocher : ils demandent un mot de passe d'application de profil « Agenda et contacts ».

S'il ne trouve rien, choisir la configuration manuelle :

| Réglage | Valeur en dev | En production |
|---|---|---|
| Identifiant | `alice@newgate.localhost` | l'adresse lisible |
| IMAP (SSL/TLS) | `dav.newgate.localhost`, port 993 | `<serveur>`, port 993 |
| SMTP (SSL/TLS) | `dav.newgate.localhost`, port 465 | `<serveur>`, port 465 |
| SMTP (STARTTLS) | `dav.newgate.localhost`, port 587 | `<serveur>`, port 587 |
| Authentification | Mot de passe normal | Mot de passe normal |
| Entrée entre serveurs | `127.0.0.1:2525` | port 25 |

- `pnpm dev:infra` refait le certificat de Stalwart à chaque lancement, signé par la CA de Caddy. Supprimer le volume `caddy-data` change la CA : l'importer de nouveau.
- Si un autre serveur de mail occupe les ports 465, 587 ou 993 du poste, l'arrêter avant `pnpm dev:infra`.
- Un message pour une adresse extérieure finit toujours dans Mailpit (https://mail.newgate.localhost), jamais sur Internet. Un message d'Alice à Bob arrive dans la boîte de Bob.
- Le port 2525 se comporte comme une soumission : les règles de Stalwart ne reconnaissent l'entrée qu'au port 25. Pour éprouver la réception, utiliser le monde mail de test.

## Tests : `pnpm test:mail`

Docker suffit, la pile de dev n'est pas nécessaire. Compter quelques minutes. En CI : tâche `mail`.

`startMailWorld()` (`@newgate/testing`) démarre sur un réseau Docker à part le Stalwart de NewGate, un second serveur « externe » (`externe.test`), CoreDNS, dont les zones se modifient pendant le test, et Mailpit.

| Fichier | Ce qu'il prouve |
|---|---|
| `packages/testing/src/stalwart-mail.int.test.ts` | Les faits de `docs/notes/stalwart-1.2.md` sur lesquels repose la conception |
| `tools/compat/mail/addresses.int.test.ts` | Adresses lisibles, enregistrements DNS, autoconfiguration |
| `tools/compat/mail/limits.int.test.ts` | Plafonds d'envoi et compte suspendu |
| `tools/compat/mail/exchange.int.test.ts` | Échanges avec un autre serveur, refus à l'entrée et à la soumission, corpus |

Pièges :

- Stalwart ferme sans bannière la sixième connexion SMTP d'une même adresse dans la seconde.
- Les clés DKIM d'un domaine apparaissent quelques secondes après le démarrage qui suit son ajout.
- `withRecovery` et `applyPlan` redémarrent Stalwart : les sessions ouvertes tombent.

Le corpus (`tools/compat/mail/corpus/`) imite la forme des messages de Gmail, d'Outlook et d'Apple Mail, avec des noms et des domaines fictifs. Les fichiers sont en CRLF et protégés par `.gitattributes`. Un vrai message reste dans `infra/compose/.local/recette/`, ignoré par Git, et n'entre ici qu'anonymisé.
