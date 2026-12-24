# Plan : plusieurs adresses et redirections

> **Pour les agents** : exécuter tâche par tâche avec `superpowers:executing-plans`. Les étapes se cochent (`- [ ]`).

**État** : accepté par Francis le 2026-12-23, avec D-105 et l'exception à D-61 (portée `full` du compte de service). PR A et B faites ; le point rouvert par le fait 43 est tranché (voir « Résultat des essais »).

**Objectif** : depuis l'appli Mail, créer et retirer ses adresses, et faire suivre ce qui arrive sur l'une d'elles vers une autre boîte, sans toucher au serveur.

## Aujourd'hui

- Une personne peut déjà avoir plusieurs adresses, mais elles s'écrivent dans `instance.yaml` et ne valent qu'après `deploy.sh`, qui arrête le mail le temps de les poser (D-74).
- On choisit déjà l'expéditeur parmi ses adresses en écrivant un message.
- Aucune redirection : ni la garde JMAP du module `mail`, ni le rôle `user` de Stalwart ne permettent d'écrire une règle (D-59, D-75).

## Ce que montre le code de Stalwart 1.2.4

Lu dans le source de la version épinglée (`efe45e2`), puis essayé par la PR A (faits 40 à 44).

| Point | Lu dans le code | Conséquence |
|---|---|---|
| Alias en service | `sysAccountUpdate` permet d'écrire les alias. Un compte ne peut modifier qu'un compte dont il possède déjà toutes les permissions (`can_set_permissions`) | Un compte de service étroit suffit ; il ne peut ni toucher à un administrateur, ni donner un droit qu'il n'a pas |
| Règles | Un objet `MailRule` porte conditions et actions (`redirect`, `keepCopy`) ; Stalwart en tire le script | NewGate n'écrit jamais de script Sieve |
| Conditions | Adresse de réception (`RecipientAddress`) et note antispam (`SpamScore`) | Une redirection par adresse, sans faire suivre les indésirables |
| Expéditeur d'enveloppe d'une redirection | **Le nom du compte**, donc l'adresse technique `<userId>@<domaine technique>` | Ce domaine annonce un MX nul : les avis de non-remise se perdraient, et un serveur peut refuser un expéditeur qui ne reçoit rien. Voir D-105 |
| Usurpation | Un message non authentifié dont le `From` est du domaine du compte n'est pas redirigé | Ce domaine est le technique, pas les nôtres : contrôle à compléter si l'essai le confirme |

## Résultat des essais (PR A)

Tout ce qui précède est confirmé, avec quatre précisions (`docs/notes/stalwart-1.2.md`, faits 40 à 44) :

- Écrire un alias demande un jeton de portée `full`. Francis a accepté cette exception à D-61.
- Un message qui usurpe notre domaine serait redirigé : chaque règle porte une condition `dmarc=fail` qui le garde ici.
- Les redirections ne comptent pas dans le plafond d'envoi : la PR C doit poser une limite.
- **Une destination qui refuse tout de suite ne produit aucun avis.** Le MX réel ne ramène que les avis envoyés plus tard. Sans copie, le message est perdu en silence.

**Tranché par Francis le 2026-12-24** : « Garder une copie ici » décoché classe le message à la corbeille au lieu de ne rien garder. Essayé, cela marche.

## Décision proposée : D-105 (amende D-59, D-61, D-74, D-75 et D-76)

1. **Adresses.** Une adresse vient soit d'`instance.yaml` (gérée par le serveur, verrouillée dans l'appli), soit de l'utilisateur. NewGate garde les secondes dans `mail.addresses` ; `deploy.sh` pose l'ensemble des deux. Les **domaines** restent réservés à `instance.yaml` : l'appli n'en crée jamais.
2. **Ouverture explicite.** `mail.openTo` d'`instance.yaml` liste les tenants dont les membres peuvent créer des adresses. Absent : rien ne change.
3. **Compte de service `mail-addresses`** dans Stalwart, créé par le plan : permissions du rôle `user`, plus lire et modifier un compte. Jeton de 60 s signé par `core`, pour cette seule opération. Pas de mot de passe, pas de création ni de suppression de compte, pas de domaine.
4. **Redirections** par `MailRule`, avec le jeton de l'utilisateur. Le rôle `user` gagne les droits `sysMailRule*` et `jmapSieveScriptCreate` (exigé pour rediriger). Les mots de passe d'application ne les reçoivent pas : un téléphone volé ne peut toujours pas poser de redirection.
5. **Domaine technique** : MX réel à la place du MX nul, pour que les avis de non-remise reviennent dans la boîte. Une ligne DNS à changer.

### Autres voies écartées

- **Garder `instance.yaml` pour tout** : aucun droit nouveau, mais un `sudo` et une coupure par adresse. Ne répond pas à la demande.
- **Une demande dans l'appli, appliquée au déploiement suivant** : même sûreté que le point 3, mais l'adresse ne marche que plus tard.
- **`core` fait suivre lui-même les messages** : réécrit ce que Stalwart fait déjà, et perd le message si `core` s'arrête entre les deux.

## Règles

**Adresses**

- 10 adresses créées par personne (droit d'usage `mailMaxAddresses`), minuscules, chiffres, `.`, `-` et `_`, 64 caractères au plus.
- **Noms réservés**, seulement par `instance.yaml` : `postmaster`, `abuse`, `hostmaster`, `webmaster`, `admin`, `administrator`, `root`, `security`, `noreply`, `mailer-daemon`. Recevoir le mail de certains suffit pour obtenir un certificat TLS du domaine.
- Une adresse retirée cesse de recevoir aussitôt, mais reste réservée à son ancien propriétaire, qui peut la reprendre. Sinon, une autre personne recevrait ses réinitialisations de mot de passe.
- Une adresse prise répond toujours « indisponible », sans dire par qui ni pourquoi.
- On ne retire pas sa dernière adresse, ni une adresse qui a une redirection active.

**Redirections**

- Une par adresse, vers une seule destination. « Garder une copie ici » est coché d'office ; décoché, le message va à la corbeille, jamais nulle part.
- La destination confirme : un code lui est envoyé (30 minutes, 5 essais), à saisir dans l'appli. Rien n'est redirigé avant.
- Création et changement de destination demandent une connexion récente, comme les mots de passe d'application (D-62).
- Les indésirables ne sont jamais redirigés : ils restent dans la boîte, même sans copie.
- Une redirection active se voit : bandeau dans Mail, et message dans la boîte à sa création.
- `admin mail-suspend` arrête aussi les redirections.
- Une destination qui est une adresse de l'instance ne doit pas former de boucle.

**Limite à connaître** : un message redirigé peut finir en indésirable ou être refusé chez Gmail ou Outlook quand son expéditeur d'origine ne signe pas ses messages (DKIM). Aucun réglage chez nous ne le corrige entièrement.

## Écran

« Adresses et redirections », ouvert depuis la barre latérale de Mail :

```
Mes adresses                                   [ + Ajouter une adresse ]
------------------------------------------------------------------------
francis@example.org      Principale · gérée par le serveur
  Redirection : aucune                                     [ Rediriger ]

achats@example.org                                         [ Retirer ]
  Redirigée vers f…@example.net · copie gardée ici
                                             [ Modifier ] [ Arrêter ]

asso@example.org                                           [ Retirer ]
  En attente du code envoyé à f…@example.net  [ Saisir le code ]
```

D-100 : ce croquis vaut accord de principe. La PR D reste ouverte, sans fusion automatique, jusqu'au oui de Francis sur les captures.

## Hors périmètre

Import des anciennes boîtes et bascule du domaine (chantier suivant), relève continue d'autres boîtes, règles de tri, répondeur automatique, adresse « attrape-tout », adresse partagée entre plusieurs personnes, domaine ajouté par un tenant (SaaS).

## Contraintes

- Aucune dépendance nouvelle. Exemples en `example.org` ; tests en `.test`.
- Bob (autre tenant) et Carol (même tenant) : 404 sur l'adresse ou la redirection d'un autre.
- Ni adresse, ni destination, ni code dans les journaux ou l'outbox.
- Chaque PR attend aussi la tâche CI `mail`. Une relecture indépendante à la fin des PR B et C.

## PR A : faits et décision

Fichiers : `packages/testing/src/mail-world-addresses.int.test.ts`, `packages/testing/src/stalwart-plan.ts`, `infra/stalwart/plan.ndjson.tmpl`, `docs/notes/stalwart-1.2.md`, `docs/securite/mail.md`, `docs/decisions.md`.

- [x] Fait 40 : le compte de service ajoute et retire un alias en service ; livraison et `Identity/get` suivent sans redémarrage ; un alias pris est refusé.
- [x] Fait 41 : ce compte ne peut ni créer de compte, ni toucher à un domaine, ni élargir un rôle, ni poser un secret.
- [x] Fait 42 : une `MailRule` redirige une seule adresse, garde ou non la copie, épargne les indésirables ; un mot de passe d'application ne peut pas en créer.
- [x] Fait 43 : enveloppe, retour d'un avis de non-remise d'un message redirigé ; usurpation de nos propres domaines ; boucle entre deux comptes. Non essayé : la signature DKIM d'origine d'un message signé (les en-têtes et le corps d'origine repartent intacts dans nos essais) ; couvert depuis par l'essai de bout en bout de la PR C, elle reste valide.
- [x] Fait 44 : les redirections comptent-elles dans le plafond d'envoi (D-78) ? Sinon, trouver une limite par compte.
- [x] Modèle de menace, puis D-105. **Si un fait contredit D-105, retour vers Francis avant la PR B.**

## PR B : adresses

Fichiers : `modules/mail/src/migrations/` (table `addresses`), `modules/mail/src/{domain/address.ts,application/addresses.ts,infra/token-issuer.ts,domain/calls.ts,http/routes.ts}`, `modules/tenancy` (droit d'usage), `apps/core/src/admin/mail-addresses.ts`, `tools/ops/instance.ts`, `tools/ops/stack/mail-addresses.ts`.

- [x] Table `mail.addresses` : `tenant_id`, `user_id`, adresse unique sur l'instance, état (`pending`, `active`, `retired`), RLS forcée.
- [x] `GET`, `POST` et `DELETE /api/v1/mail/addresses`. L'adresse est réservée en base, puis posée dans Stalwart ; après une panne entre les deux, le nouvel essai reprend sans doublon.
- [x] `admin mail-addresses` réunit `instance.yaml` et la base. Essai : une adresse créée dans l'appli survit à un déploiement et à une restauration ; un conflit entre les deux arrête le déploiement avec un message clair.
- [x] Isolation, noms réservés, adresse retirée non reprenable par autrui.

## PR C : redirections

Fichiers : `modules/mail/src/migrations/` (table `redirects`), `modules/mail/src/{domain/redirect.ts,application/redirects.ts,http/routes.ts}`, `apps/core/src/admin/` (suspension), `apps/core/src/admin/mail-dns.ts` (MX du domaine technique).

- [x] Table `mail.redirects` : adresse, destination, copie, empreinte et échéance du code, essais, état. La règle n'existe dans Stalwart qu'une fois la destination confirmée.
- [x] `PUT /api/v1/mail/redirects`, `POST` et `DELETE /api/v1/mail/redirects/:id` (`/confirm` pour le code). L'adresse est dans le corps : celles d'`instance.yaml` n'ont pas d'identifiant, et un chemin va aux journaux. Envois de code limités par personne et par destination.
- [x] Connexion récente, boucle, suspension, isolation.
- [x] Essai de bout en bout entre deux serveurs : reçu, redirigé, avis de non-remise revenu.

## PR D : écran

Fichiers : `apps/web/src/apps/mail/{addresses-page.tsx,redirect-dialog.tsx}`, `apps/web/src/apps/mail/mail-folders.tsx`, traductions, `apps/web/e2e/mail.e2e.ts`.

- [x] Écran, bandeau, erreurs près du champ ; clavier, 320 px, clair et sombre, français et anglais (WCAG 2.2 AA).
- [x] Parcours complet : créer, écrire depuis la nouvelle adresse, rediriger, confirmer, arrêter, retirer.
- [x] Captures à Francis (accord du 2026-12-24).

## Mise en service et recette (Francis)

Fait le 2026-12-24 (c0658aa). Recette réussie ; la réponse depuis une adresse neuve et le code de confirmation sont arrivés en indésirables.

1. Ajouter `mail.openTo` à `instance.yaml` et changer le MX du domaine technique dans le DNS.
2. Lancer le script de mise à jour avec `sudo`.
3. Recette : créer une adresse, lui écrire de l'extérieur, répondre depuis elle, la rediriger vers une boîte externe, vérifier où arrive le message, arrêter la redirection.
