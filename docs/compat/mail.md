# Compatibilité du mail (IMAP, SMTP)

Grille de la phase 2.2 (D-27, D-79). Les clients se connectent avec l'**adresse lisible** de l'utilisateur et un **mot de passe d'application** de profil « Mail », créé dans la page « Synchronisation » (D-75). Le mot de passe du compte NewGate n'ouvre ni IMAP ni SMTP.

| Réglage | Valeur |
|---|---|
| Réception | IMAP, `<serveur>`, port 993, SSL/TLS |
| Envoi | SMTP, `<serveur>`, port 465, SSL/TLS (ou 587, STARTTLS) |
| Identifiant | l'adresse complète, par exemple `alice@example.org` |
| Authentification | mot de passe normal |

`<serveur>` est le domaine technique affiché dans la page. POP3 et les filtres Sieve ne sont pas ouverts.

## Tests automatiques (`pnpm test:mail`, en CI)

`imapflow` 2.12 et `nodemailer` 10.6 contre un vrai Stalwart ; `mailauth` 8.2 vérifie les signatures sans passer par Stalwart.

| Cas | Attendu |
|---|---|
| Alice → Bob, Alice → autre serveur, autre serveur → Alice | Livré, pièce jointe identique (SHA-256), nom accentué compris |
| Message reçu par l'autre serveur | DKIM (Ed25519 et RSA), SPF et DMARC valides |
| Messages à la façon de Gmail, d'Outlook, d'Apple Mail ; nom de fichier en plusieurs morceaux (RFC 2231) ; corps en windows-1252 | Déposés puis relus en IMAP, identiques octet pour octet |
| Autoconfiguration au format de Thunderbird | 993 et 465 en TLS, adresse comme identifiant |
| Message externe qui se dit d'Alice (DMARC durci), pièce `.exe`, destinataire inconnu | Refusé pendant la session, sans avis de non-remise |
| GTUBE | Classé en indésirable, ou refusé |
| `AUTH` sans TLS, adresse d'un autre, relais vers l'extérieur | Refusé |
| Plafonds du jour et de taille | 452 ou 552, mêmes règles pour toutes les adresses du compte |

## Clients réels (recette manuelle)

À remplir à la main. Thunderbird peut se tester sur la pile de dev (`docs/dev/mail.md`). Gmail et Outlook mobile demandent une instance en service : Outlook passe par les serveurs de Microsoft, qui doivent joindre le port 993.

| Client | Version | Autoconfiguration | Réception | Envoi | Pièce jointe | Dossiers (envoyés, corbeille) | Notification | Révocation | Date | Remarques |
|---|---|---|---|---|---|---|---|---|---|---|
| Thunderbird (Linux) | 162.0 | non | oui | oui | oui | oui | | oui | 2026-12-13 | Instance en service. Réglages saisis à la main : l'hôte `autoconfig.<domaine>` n'y est pas publié. Envoi essayé entre adresses de l'instance seulement ; pièce jointe au nom accentué relue dans le webmail |
| Gmail (Android) | | sans objet | | | | | | | | |
| Outlook (Android) | | sans objet | | | | | | | | Le mot de passe passe par les serveurs de Microsoft |
| Apple Mail (iOS) | | | | | | | | | | Pas d'appareil disponible |

Pour chaque client :

1. Créer un mot de passe d'application nommé d'après le client, profil « Mail ».
2. Ajouter le compte avec l'adresse et les réglages affichés dans la page.
3. Recevoir un message, y répondre avec une pièce jointe au nom accentué, vérifier qu'il arrive et qu'il apparaît une seule fois dans « Envoyés ».
4. Déplacer un message, le supprimer, le marquer lu : vérifier l'effet dans un second client.
5. Révoquer le mot de passe : la connexion suivante échoue.
