# Mail en développement

Serveur et clients de la phase 2.2 (D-72 à D-79). Le webmail arrive avec la PR C.

## Sur la pile de dev

```bash
pnpm dev:infra             # Stalwart, Mailpit et le reste
pnpm dev:core              # dans un autre terminal
pnpm dev:web               # dans un autre terminal
```

1. Se connecter sur https://newgate.localhost (Alice : `alice@acme.test`) et ouvrir l'agenda une fois : le compte Stalwart est créé.
2. `pnpm dev:mail:addresses` : donne à Alice et à Bob leurs adresses lisibles et leurs plafonds d'envoi, comme `deploy.sh` en production. À relancer après un changement de droits d'usage.
3. Dans la page « Synchronisation », créer un mot de passe d'application de profil « Mail ».

| Réglage | Valeur en dev | En production |
|---|---|---|
| Identifiant | `alice@newgate.localhost` | l'adresse lisible |
| IMAP (TLS) | `127.0.0.1:1993` | `<serveur>:993` |
| SMTP (TLS) | `127.0.0.1:1465` | `<serveur>:465` |
| SMTP (STARTTLS) | `127.0.0.1:1587` | `<serveur>:587` |
| Entrée entre serveurs | `127.0.0.1:2525` | port 25 |

- Le certificat n'est pas reconnu en dev : le client demandera une exception.
- L'autoconfiguration répond sur `https://autoconfig.newgate.localhost`, mais annonce les ports de production : saisir les réglages à la main.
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
