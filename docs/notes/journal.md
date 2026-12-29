# Journal de travail

Mémoire de travail entre les sessions. **Ajouter une entrée à la fin de chaque session** : ce qui a été fait, ce qui reste, ce qu'on a appris. Plus récent en haut.

---

## 2026-12-29 — Session 53 : contacts reliés au mail et à l'agenda

**Fait**
- Mise en service de D-135.
- Contacts (D-136, dernière des quatre PR) : ajouter l'expéditeur d'un message, groupes, fusion des doublons, anniversaires dans l'agenda.

**Appris**
- La relecture indépendante a trouvé des pertes silencieuses à la fusion (nom absent, service, date incomplète), une recherche de doublons qui pouvait bloquer `core` 90 s, et une étiquette effacée si le téléphone écrivait au même moment. Mes tests ne prenaient que des fiches bien remplies : essayer aussi les fiches vides, partielles et le pire volume.
- Les agendas masqués sont relus par une liste fermée de valeurs : une valeur nouvelle, refusée, faisait oublier toutes les autres. Le test de l'écran l'a trouvé.
- Casser le code exprès (six endroits) a montré un trou dans des tests écrits en même temps que lui.
- `/tmp` est en mémoire vive et vidé au redémarrage : commiter à chaque étape. Les suites lourdes passent par `tools/limits/run.ts`, une à la fois : lancées ensemble, elles ont pris la mémoire du PC et fait échouer deux tests sans raison.

**Reste**
- Essai sur un vrai téléphone : groupes et fusion (`docs/compat/agenda-contacts.md`).
- « Écrire » à un groupe met tout le monde dans « À » : à revoir si Francis préfère la copie cachée.
- Un doublon écarté revient à chaque recherche : ajouter « ce n'est pas un doublon » si cela gêne.

## 2026-12-29 — Session 52 : fiches de contact complètes

**Fait**
- Contacts (D-135, troisième des quatre PR) : photo, anniversaire, plusieurs adresses postales, fonction, surnom, sites web.
- Deux défauts anciens corrigés : retirer la première de plusieurs lignes décalait les étiquettes des suivantes (e-mails, téléphones) ; deux lignes ajoutées ensemble pouvaient recevoir la même clé, et la première était perdue.

**Appris**
- Sonder Stalwart avant d'écrire a évité trois pièges : l'année 1604 d'Apple, le type de l'ancienne photo qui reste sur la nouvelle, et la limite de 512 Kio par fiche (fait 64).
- La relecture indépendante a trouvé ce que mes tests ne voyaient pas : une fiche venue d'ailleurs (rue sur deux lignes, deux photos) bloquait ou trompait le formulaire, et une modification faite sur le téléphone pendant l'édition était écrasée.
- Le port 5173 peut être pris par un autre projet : Playwright réutilise alors le mauvais site, et les tests échouent à la connexion sans dire pourquoi.

**Reste**
- Essai sur un vrai téléphone (`docs/compat/agenda-contacts.md`) : photo et anniversaire sans année, dans les deux sens.
- Un onglet resté ouvert pendant la mise en service ne peut plus enregistrer l'adresse d'une fiche : le recharger.
- PR 4 : contacts reliés au mail et à l'agenda. Une photo dans la liste, si elle manque à l'usage.

## 2026-12-29 — Session 51 : une seule date d'une série

**Fait**
- Agenda (D-134, deuxième des quatre PR) : changer, déplacer ou supprimer une seule date d'une série ; une date changée à part ne fige plus la série.
- Partage de fichiers : un changement d'accès demandé pendant que le précédent finissait était perdu sans rien dire ; il passe maintenant juste après.

**Appris**
- Une réponse « modifié » de Stalwart ne prouve rien : un rappel propre à une date est accepté puis ignoré. Relire ce qui a été écrit, à chaque nouvelle forme d'écriture.
- Les exceptions d'une série sont rangées sous leur heure d'origine : changer l'heure de la série sans y toucher aurait fait revenir les dates supprimées.

- La relecture indépendante a trouvé une perte que mes tests ne voyaient pas : une date ajoutée par un autre logiciel après la fin de la série disparaissait à tout changement d'heure. Mes exemples avaient tous leurs dates avant la fin.

**Reste**
- Agenda, petites suites : une série dont toutes les dates ont été supprimées une à une reste trouvée par la recherche, qui annonce aussi une « première date » supprimée ; un déplacement annulé compte encore comme une date changée.
- Mise en service de D-133, puis essai sur un vrai téléphone (`docs/compat/agenda-contacts.md`).
- PR 3 : fiches de contact complètes. PR 4 : contacts reliés au mail et à l'agenda.

## 2026-12-29 — Session 50 : l'agenda au quotidien

**Fait**
- Mise en service de D-132.
- Agenda (D-133, première des quatre PR de l'agenda et des contacts) : rappels, répétitions plus riches, recherche, duplication d'un événement.

**Appris**
- Les téléphones écrivent la répétition la plus simple de façon détournée (`BYMONTHDAY`, `WKST`) : la reconnaître rend modifiables des séries qui paraissaient figées.
- Convertir l'heure de chaque événement coûte bien plus que le chercher : trier d'abord, convertir seulement ce qui est montré (1,3 s, puis 0,4 s).

- La relecture indépendante a trouvé ce que mes tests confirmaient à tort : des séries en cours rangées dans le passé, un premier jour de semaine perdu, et une recherche qui pouvait figer `core` sur de très longs textes. Mesurer aussi le pire contenu, pas seulement le plus courant.

**Reste**
- Essai sur un vrai téléphone (`docs/compat/agenda-contacts.md`).
- PR 2 : changer ou supprimer une seule date d'une série. PR 3 : fiches de contact complètes. PR 4 : contacts reliés au mail et à l'agenda.

## 2026-12-29 — Session 49 : contenus pris pour un tar ou un disque

**Fait**
- Archives cachées (D-131) en service sur l'instance.
- Antivirus (D-132) : un `.gz` ou un mail enregistré qui porte la marque d'un tar ou d'un disque n'est plus dit sain. Un vrai tar est relu jusqu'au bout.

**Appris**
- Mesurer la famille avant de corriger le cas : parti du `.gz`, l'essai a montré que les mails et une troisième marque étaient touchés aussi.
- Effacer la marque pour faire relire le contenu semblait plus simple ; mais placée dans des données compressées, l'effacer les abîme, et rien n'est mieux lu. Refuser ce qui n'est pas exactement ce qu'il prétend tient mieux.
- L'essai au hasard a trouvé un trou que la lecture du code n'avait pas montré (7-Zip et les noms longs) ; la relecture indépendante en a trouvé cinq familles que l'essai ne pouvait pas voir, sur des tar bien formés. Les deux sont nécessaires.
- L'essai doit ouvrir les mêmes possibilités que le format : il ne fabriquait que des tar portant « ustar ».

**Reste**
- Mise en service.
- Ensuite : agenda et contacts, à enrichir.

## 2026-12-29 — Session 48 : archives cachées dans une photo ou un PDF

**Fait**
- Antivirus (D-131) : chaque entrée d'archive est relue, où qu'elle soit dans un fichier qui n'est pas un ZIP, et donnée à part à ClamAV s'il la saute. Les places sont relevées pendant la première lecture : une photo ou une vidéo n'est pas relue en entier.
- Un ZIP que ClamAV prenait pour un tar, à cause d'un nom d'entrée, passait sans être lu. Trou ancien, trouvé en suivant la relecture indépendante ; fermé.
- Filtres de Fichiers et de Mail en service sur l'instance.

**Appris**
- Essayer au hasard contre les vrais logiciels a trouvé ce que le raisonnement avait manqué : 7-Zip remonte, par une table placée loin de la fin, à une entrée qu'il avait d'abord écartée.
- La relecture indépendante a percé cinq fois la première version, dont l'exception faite aux signatures de hasard. Une règle simple et large (rien n'est du hasard dès qu'il y a une vraie entrée) a mieux tenu que des cas particuliers.
- Un essai au hasard ne prouve rien s'il ne retrouve pas les trous connus : le lancer aussi sur l'ancienne version.
- Mesurer les refus sur de vrais fichiers avant de croire une règle : la première version refusait Chromium.
- Le PC a redémarré et `/tmp` a été vidé, avec du travail non enregistré. Dans une copie de travail placée là, faire un commit à chaque étape.

**Reste**
- Un gzip dont le nom interne porte « ustar » trompe ClamAV de la même façon : petite PR à suivre (session 49).

## 2026-12-28 — Session 47 : filtres de recherche dans Mail

**Fait**
- Étape 2 des filtres (D-130) : expéditeur, destinataire, période, dossier, non lus, suivis et pièce jointe, tous cumulables, avec ou sans mot. Ce qui sert aux deux applis est dans `apps/web/src/shell/filters.ts` et `search-filters.tsx`.
- PR des filtres de Fichiers fusionnée (#105). Éditeur de texte et Markdown (PR B et C) en service sur l'instance.

**Appris**
- Stalwart cherche une personne par mot entier et distingue les accents : « chloe » ne trouve pas « Chloé ». Même chose pour le texte.
- `pnpm security` lancé dans une copie de travail (`git worktree`) réussit sans rien lire : 0 commit pour les secrets. Corrigé ensuite : l'analyse fonctionne dans une copie de travail, et échoue si aucun commit n'a été lu.
- La relecture indépendante a retiré six protections sans qu'un test échoue, dont le dossier d'où part un message archivé depuis une recherche. Chacune a maintenant le sien, vérifié en la retirant.
- `pnpm dev:mail:addresses` arrête Stalwart et ne le relance pas si le plan échoue. `pnpm dev:infra` le remet en route.

**Reste**
- Une mise en service pour les deux PR des filtres.
- Pile de dev : l'adresse d'Alice y est tenue par un ancien compte Stalwart ; les parcours de Mail n'y passent plus. La CI part d'une pile neuve.

## 2026-12-28 — Session 46 : filtres de recherche dans Fichiers

**Fait**
- Étape 1 des filtres (D-130) : type, date, propriétaire et dossier, avec ou sans mot. La recherche trouve aussi ce qui est partagé avec soi. Mesuré sur 100 000 dossiers : 0,7 s au pire.
- PR C des textes fusionnée (#104).

**Appris**
- Deux fichiers de test qui ne diffèrent que par `.ts` et `.tsx` : TypeScript n'en voit qu'un, et ESLint refuse l'autre.
- `instanceof Map` sur un `ReadonlyMap` donne un `Map<any, any>` sans rien dire. Le lint le voit, pas le typage.
- Mesurer par le chemin que prend l'appli. `authz` rend aussi la racine de la personne parmi ce qui lui est ouvert : sa propre arborescence était parcourue deux fois (0,5 s), et ma mesure, faite plus bas, ne le voyait pas. Trouvé par la relecture indépendante.
- La même relecture a retiré la seconde lecture des droits : aucun test n'échouait. Une protection contre un retrait simultané demande un test qui retire au milieu.

**Reste**
- Étape 2 : les filtres de Mail.

## 2026-12-28 — Session 45 : le Markdown et son résultat à côté

**Fait**
- PR C des textes (D-129) : le résultat mis en forme à côté du texte, ou dans un second onglet au téléphone ; boutons gras, italique, titre, liste, case à cocher et lien ; couleurs dans l'éditeur. L'aperçu reste sur l'origine de contenu et n'écoute que l'appli.

**Appris**
- Chrome Android simulé dessine un cadre de l'origine de contenu 2,6 fois trop étroit : défaut de la simulation, déjà noté dans `playwright.config.ts`. Un parcours qui regarde dans ce cadre va dans les projets `*-viewer`.
- Mettre en forme 100 Ko prend environ 0,4 s. Dans un autre processus, la frappe ne le sent pas (22 ms au pire) ; dans le même, elle s'arrêterait. D'où l'attente d'une pause pour les textes lourds.
- La relecture indépendante a retiré les contrôles de sécurité du cadre : tous les tests restaient verts, car le message piégé partait avant que la page soit prête. Un test de refus commence par un cas accepté.
- Semgrep refuse `postMessage(…, '*')`, seul envoi direct possible vers un cadre d'origine opaque. Un `MessageChannel` remis par le cadre à l'appli s'en passe, et vaut mieux. Lancer `pnpm security` avant de publier : la CI l'a dit à ma place.

**Reste**
- Une seule mise en service pour les PR B et C.
- **Filtres de recherche**, demandés par Francis le 2026-12-28 (acceptés depuis, D-130). Proposé : Fichiers d'abord (type avec « Textes », date, propriétaire, dossier), puis Mail (expéditeur, destinataire, période, dossier, pièce jointe, non lus). Un plan court à lui montrer avant de commencer. Chercher dans le contenu des fichiers n'en fait pas partie.

## 2026-12-28 — Session 44 : l'éditeur de texte

**Fait**
- PR B des textes (D-129) : « Modifier » sur un texte, « Nouveau » propose « Fichier texte » et « Markdown », enregistrement automatique, une personne à la fois, copie à côté quand le fichier a changé ailleurs. Parcours permanents sur les trois navigateurs et les téléphones, dont deux personnes et une coupure de réseau.
- Les messages d'erreur sans titre court ne sont plus écrasés par leurs boutons sur un téléphone, dans l'éditeur Office aussi.

**Appris**
- Un robot qui tape sans aucune pause perd des retours à la ligne sur Chrome Android simulé. À 20 ms entre deux touches, plus rien ne manque : mesurer avant d'y voir un défaut.
- La relecture indépendante a trouvé deux pertes de texte que 1 320 tests ne voyaient pas : une ouverture ratée une seule fois, après quoi rien ne s'enregistrait plus, et des mots tapés pendant que la page suivante se chargeait. Les essais partaient tous d'une ouverture réussie, et finissaient tous au clic sur « Retour ». Essayer aussi ce qui précède et ce qui suit.
- Un espace plein répond 507 et un volume du jour atteint 429 : juger une panne passagère au seul statut faisait dire « le serveur ne répond pas ».
- Déposer un fichier du même nom ne crée pas de version : c'est refusé. Un texte ne change donc « ailleurs » que par une autre séance ou une restauration.

**Reste**
- PR C (le Markdown avec son résultat à côté), puis une seule mise en service.
- Petit défaut ancien : à 200 % de taille de texte sur un téléphone, un nom de fichier fait d'un très long mot dépasse de 19 px.

## 2026-12-28 — Session 43 : modifier un texte, côté serveur

**Fait**
- PR #100 (édition à plusieurs) mise en service.
- Plan de la modification des textes et du Markdown accepté (D-129). PR A : lire, enregistrer et créer un texte par l'API, une personne à la fois, avec versions et anciens encodages. Rien de visible encore.
- L'enregistrement atomique d'Office est devenu commun aux deux éditeurs (`edit-access.ts`).

**Appris**
- La relecture indépendante a trouvé une séance qui ne pouvait plus enregistrer après un passage par un autre appareil : chaque règle était juste seule, leur suite ne l'était pas. Les essais doivent suivre une personne d'un appareil à l'autre, pas seulement chaque appel.
- Sur 2 Mio, une expression régulière avec une fonction ou un tableau coûte jusqu'à dix fois plus qu'une boucle, sur le fil unique de `core`. Mesurer avec un fichier fait exprès, pas avec de la prose.

**Reste**
- PR B (l'éditeur), puis PR C (le Markdown avec son résultat à côté).

## 2026-12-28 — Session 42 : à plusieurs dans le même document

**Fait**
- PR D du partage (D-128) : `core` relaie la connexion de l'éditeur et coupe tout de suite la personne qui perd son droit. Parcours permanents avec deux personnes et le vrai Collabora.
- PR #98 (vieux `.ppt`) et #99 (aperçu des textes) mises en service.

**Appris**
- Collabora ne relit jamais le droit d'une session ouverte. Il enregistre aussi avec le jeton du dernier parti : retirer quelqu'un pouvait effacer le texte des autres.
- Une connexion coupée net n'est pas oubliée : Collabora la garde 5 secondes pour une reconnexion. Il faut la fermer en règle.
- Mettre `core` sur le trajet a créé une perte que tous les parcours rataient : redémarrer `core` fermait les documents, et Collabora abandonnait leur texte au bout de 10 secondes. Trouvé en se demandant « que casse ce nouveau maillon quand il tombe ? », puis en le mesurant.
- La relecture indépendante a trouvé une page qui partait sans dire qu'un texte était perdu, et trois protections que les tests ne couvraient pas : retirer chaque protection et regarder un test échouer le montre en quelques secondes.

**Reste**
- Modification des fichiers texte et Markdown.

## 2026-12-28 — Session 41 : aperçu des textes et du Markdown

**Fait**
- Aperçu des fichiers texte et Markdown dans la visionneuse (D-127), à la demande de Francis : accents justes, Markdown mis en forme avec le texte brut à un clic. Un SVG ou une page HTML montrent leur source.
- Les licences des paquets embarqués par les pages de visionneuse sont rassemblées par la construction, qui échoue s'il en manque une.

**Appris**
- Un analyseur Markdown a beaucoup de cas lents, et aucune règle sur le contenu ne les attrape tous. Une construction qui ne reconnaît jamais rien, mais que l'analyseur essaie à chaque signe, suffit à l'interrompre.
- La relecture indépendante l'a démenti en partie : l'analyse n'est pas le seul coût. Un tableau de 6 Ko demandait un million de cases, après le dernier contrôle de temps. Il faut aussi compter ce qu'on va écrire. Le navigateur, lui, peine sur une ligne de 2 Mo, pas sur 200 morceaux.
- Un onglet resté ouvert pendant la mise à jour ne connaît pas le nouveau genre d'aperçu : la liste se recharge en erreur jusqu'à ce qu'on actualise la page.

**Reste**
- PR D (à plusieurs dans le même document), puis la modification des textes et du Markdown.

## 2026-12-28 — Session 40 : vieux `.ppt` refusés à tort

**Fait**
- PR C ter du partage (D-126) : la seconde lecture relit une à une les entrées d'archive d'un ancien document Office, et fait analyser à part ce que ClamAV aurait sauté. Les contenus refusés sont relus une fois au déploiement.
- Demande de Francis notée au plan du partage : aperçu puis modification des fichiers texte et Markdown.

**Appris**
- Une première règle, qui suivait la table des archives comme `unzip`, passait tous ses tests. L'essai au hasard contre de vrais logiciels l'a démentie en une minute : 7-Zip suit les en-têtes, pas la table. Toute règle sur « ce qu'un logiciel saurait ouvrir » s'essaie contre plusieurs logiciels.
- zlib, 7-Zip et ClamAV ne s'arrêtent pas au même endroit dans un contenu abîmé.
- La première relecture indépendante a refusé cette PR, à raison : contenus tronqués sans le dire, mémoire sans borne (650 octets en faisaient occuper 346 Mio). Réécrite plus simplement : une entrée entière est vérifiée puis envoyée en flux à ClamAV, une entrée coupée passe par un lecteur tolérant à petites bornes, le reste est refusé.
- La seconde relecture l'a refusée aussi : signature d'un fichier entier manquée quand un logiciel s'arrête plus tôt que nous, et une demande au stockage par entrée séparée d'un octet (9 900 demandes, 36 s ; 3 demandes, 0,5 s maintenant). Abîmer au hasard des données valides ne produit presque jamais les blocs en cause : il a fallu les construire, et comparer à l'octet près. Trois écarts de plus en sont sortis.
- Le lecteur recopiait à chaque entrée tout ce qu'il avait reçu d'avance : 400 petites entrées dans 40 Mio prenaient 7,7 s, 0,3 s maintenant. Les documents ordinaires y gagnent aussi.

**Reste**
- Une archive loin de la fin d'une photo, d'un PDF ou d'un programme n'est toujours pas regardée (R12). Le même procédé la couvrirait ; à mesurer d'abord sur les gros contenants (images disque, sauvegardes), qu'il ne faut pas refuser à tort.
- Aperçu des fichiers texte et Markdown (session 41), puis PR D.

## 2026-12-28 — Session 39 : fichiers à risque

**Fait**
- PR C bis du partage (D-122, D-125) : mention « Contient des macros » dans la liste, les détails et au téléchargement ; « Nom trompeur possible » ; nouvelle analyse chaque nuit de ce qui est partagé (`admin drive rescan-shared`, `newgate-scan-shared.timer`, posée par `deploy.sh`).
- Le repérage des macros est essayé sur de vrais fichiers, en plus des fichiers fabriqués des tests.

**Appris**
- La seconde lecture ouvre déjà chaque entrée d'un ZIP : les macros s'y repèrent au passage, sans relire le fichier.
- L'alerte de santé part dès qu'une analyse attend 10 minutes : tout ce qui remet des contenus en file doit avancer par petits lots et attendre leurs verdicts.

- La relecture indépendante n'a trouvé aucune fuite, mais onze défauts, corrigés. À retenir : un rappel par octet sur une entrée de ZIP géante coûte trente fois la lecture ; un contenu illisible ne doit pas arrêter un travail de nuit ; un avertissement sur les noms s'essaie sur de vraies langues (persan, russe, arabe).
- **Défaut de la seconde lecture (D-122), déjà en service** : un ancien `.ppt` enregistré par un PowerPoint récent contient de petites archives, que le format coupe en morceaux ; elles sont prises pour des archives cassées, et le fichier devient « trop complexe à analyser ». Sur 180 vrais fichiers d'Apache POI : 10 `.ppt` sur 60, 1 `.doc` sur 60 (document rangé dans un autre), aucun `.xls`.

**Reste**
- Corriger ce refus à tort des vieux `.ppt` dans une PR à part : il faut mesurer ce que `clamd` lit d'une archive coupée en morceaux avant d'admettre quoi que ce soit.
- L'écran de partage est en service depuis ce jour ; reste cette PR. Au premier déploiement, tous les contenus sains sont relus une fois : la santé peut alerter le temps que la file se vide.
- PR D (à plusieurs dans le même document).
- `otpPolicyLookAheadWindow` dans `realm-prod.json`, toujours à vérifier.

## 2026-12-25 — Session 38 : partage entre membres, l'écran

**Fait**
- PR C du partage (D-122) : fenêtre « Partager », « Partagés avec moi », accès dans « Détails », « Copier dans mes fichiers » (D-124). D-123 et la maquette sont acceptées ; la PR B est en service.
- Compte de dev `carol@acme.test`, pour essayer à deux dans le même espace. Parcours complet : `apps/web/e2e/share.e2e.ts`.

**Appris**
- Un membre ne se trouve dans la recherche qu'après sa première connexion : c'est elle qui crée son compte.
- Un bouton grisé qui flotte sur téléphone masque la liste sans servir : `actionOnlyWide` le retire.
- La relecture indépendante n'a trouvé aucune fuite d'accès, mais treize défauts, tous corrigés. Les deux importants : une annonce faite derrière une fenêtre modale n'est lue par personne (`useLiveRegion` dans la fenêtre), et un refus 404 doit relire l'affichage, pas seulement un 409.
- `eslint` sur tout le dépôt dépassait 3 Go et faisait échouer `check` : `pnpm lint` passe en trois fois (web, modules, reste), moins de 2 Go chacune.
- Un test peut passer pour une autre raison que la bonne : un fichier « en attente » dans les données d'essai faisait relire la vue toutes les quelques secondes.

**Reste**
- PR C bis (macros, noms trompeurs, nouvelle analyse) avant d'annoncer le partage, puis PR D (à plusieurs dans le même document).
- `otpPolicyLookAheadWindow` dans `realm-prod.json`, toujours à vérifier.

## 2026-12-25 — Session 37 : partage entre membres, API et droits

**Fait**
- PR B du partage (D-122), sans écran : partager un fichier ou un dossier avec un membre ou un groupe, changer ou retirer l'accès, « Partagés avec moi », recherche d'un membre. Menaces et preuves : `docs/securite/drive.md`, « Partage entre membres ».
- Un élément rendu par l'API dit ce que la personne peut en faire (`access`), à qui il est (`owner`) et qui l'a supprimé (`trashedBy`).

**Appris**
- « Modification » laissait deux portes : renommer l'élément partagé lui-même révèle les noms voisins, et une ancienne version peut contenir ce qui a été retiré avant de partager. Les deux sont fermées (D-123, à confirmer).
- La relecture indépendante n'a trouvé aucun accès pour un membre sans droit, mais trois restes après un retrait : un lien déjà donné rendait l'ancienne version, le verrou de l'éditeur bloquait le propriétaire 30 minutes, une compression en cours gardait son archive. Un droit se relit aussi à la fin de chaque travail, pas seulement au début.

**Reste**
- D-123 à confirmer par Francis, puis la maquette de l'écran avant la PR C.
- Une action « Copier » manque (note dans le plan, PR C).
- À vérifier : `realm-prod.json` ne fixe pas `otpPolicyLookAheadWindow`. Si Keycloak retient alors 0, un téléphone décalé de quelques secondes voit ses codes refusés. La répétition de restauration a échoué une fois sur un code à cheval sur deux périodes ; le script d'essai le supporte désormais.

## 2026-12-25 — Session 36 : seconde lecture des ZIP et O6

**Fait**
- PR A du partage (D-122) : un ZIP, un Word, un Excel ou un PowerPoint n'est « sain » que si NewGate l'a relu en entier, archives imbriquées comprises (`zip-check.ts`). Sinon il est « non analysable ». Les fichiers déjà déposés sont relus une fois, par la commande de rattrapage de `deploy.sh`.
- O6 : un enregistrement refusé se dit à chaque ouverture du document, jusqu'à ce qu'un enregistrement réussisse.

**Appris**
- ClamAV saute bien plus de cas que les deux connus, et la note sur le « zip64 en flux » était fausse. Un essai aléatoire contre le vrai clamd a trouvé deux trous que la liste de cas ne montrait pas. La relecture indépendante en a trouvé huit autres, et une panne de stockage prise pour un verdict ; l'essai, élargi aux champs qu'il ne touchait pas, en a montré encore deux familles (archive derrière un gzip, un tar ou un MP3 ; tailles tardives derrière un autre contenu). Tout est corrigé. Un essai aléatoire ne vaut que par ce qu'il fait varier.

**Reste**
- Partage : PR B (API et droits), puis la maquette de l'écran à valider avant la PR C.
- Des mails de BlaBlaCar transférés par Gmail arrivent dans les indésirables : cause à lire dans l'en-tête `X-Spam-Result`.

## 2026-12-25 — Session 35 : limite de place des boîtes

**Fait**
- D-120 : 2 / 25 / 50 Go par personne pour le mail, l'agenda et les contacts. Boîte pleine : écritures nouvelles refusées avec un message clair, courrier reçu en attente ; jauge dans Mail et avertissement à partir de 90 %. `deploy.sh` revoit les limites de tous les comptes (`admin mailbox-limits`).
- D-121 : un document Office déjà ouvert s'enregistre jusqu'à deux fois le volume du jour.
- D-122 : le plan du partage de fichiers est accepté.

**Appris**
- Un message qui attend une boîte pleine est livré dès qu'il y a de la place, au prochain essai. Les redirections s'arrêtent aussi pendant ce temps : pas de doublon, mais rien ne part (fait 60).

**Reste**
- Non attendu dans un essai : l'avis à l'expéditeur après 1 jour et l'abandon après 3 jours.
- Ensuite : seconde lecture des ZIP et des documents Office, et O6 (PR A du partage).

## 2026-12-25 — Session 34 : mot de passe dans le fichier lui-même

**Fait**
- « Protéger par mot de passe » met le mot de passe dans le PDF, le docx, le xlsx ou le pptx lui-même, ou dans un ZIP ; « Retirer le mot de passe » fait l'inverse (D-115). Plan, mesures et constats : `docs/plans/2026-12-25-mot-de-passe-fichier.md`.
- Limite de 25 Mio, et non 100 comme annoncé : au-delà, `core` manquerait de mémoire.
- D-116 : Claude relit les captures et tranche les choix courants ; les sujets sensibles restent à Francis.
- Fichiers : après « Réessayer », le PDF se rouvre à la page lue ; un onglet masqué ne demande plus l'état des analyses et le relit au retour ; un second Échap ne ferme plus un dialogue dont l'action est en cours.
- Office : « Versions » toujours accessible dans l'éditeur, bandeau du verrou lisible à 320 px. Dans toutes les applis, une suppression qui échoue après qu'on a quitté la page se dit sur la suivante.
- Accessibilité : audit des quatre applis ; en texte à 200 % sur un téléphone de 390 px, plus rien ne sort de l'écran (à 320 px, il reste un petit débordement, au backlog).
- Agenda : « Télécharger (.ics) » et agendas masqués qui le restent (D-117). Dépendances mineures montées.
- Stalwart : ses bannissements étaient sans fin faute de réglage ; ils ont maintenant une durée (D-118, acceptée par Francis), prouvée par un essai (T9, point A9 de `docs/securite/avant-ouverture.md`).
- D-118 en service sur l'instance.
- D-119 acceptée. PR A : `account.sh` coupe ou rétablit un compte partout, en deux moitiés pour ne donner aucun droit de plus à `core` (`docs/plans/2026-12-25-couper-un-compte.md`). PR B : rattrapage toutes les 15 minutes, et « Tout révoquer » dans « Synchronisation ». Relecture indépendante : onze remarques, neuf corrigées. Pas de seuil au-delà duquel le rattrapage refuserait de couper des comptes absents de Keycloak : après une vraie suppression en nombre, leurs appareils resteraient ouverts. Pas de reprise des coupures ratées d'avant la migration `0005` : relancer `disable` sur ces comptes. Les deux en service (a0c14e2) ; coupure et rétablissement essayés par Francis.
- D-119, PR C : volume envoyé par personne et par 24 h, nombre d'éléments par organisation. Le compteur d'éléments part de ce qui existe à la première création : la RLS forcée empêche une migration de compter pour tous les tenants.
- D-119, PR D : place de chaque boîte (mail, agenda et contacts) affichée dans Mail, listée par `admin mail-space`, alerte au-delà de 20 Go ; 600 requêtes par minute et par adresse sur le DAV. Trouvé en route : le routeur `dav` tenait un journal d'accès, contrairement au modèle de menace (T21) ; corrigé.
- Propositions écrites pour Francis : partage de fichiers (`docs/plans/2026-12-25-partage-fichiers.md`) et six sujets courts (`docs/produit/propositions-2026-12-25.md`).

**Appris**
- `clamd` déclare sain un document chiffré (`AlertEncryptedDoc no`, D-88) : seul le parcours complet, avec le vrai antivirus, l'a montré. La protection se lit dans `blobs.locked`.
- La relecture indépendante a trouvé que `pdf-lib` laissait du texte en clair dans un PDF « protégé ». Mes essais relisaient ses fichiers avec elle-même, ou sur des PDF trop simples : un chiffrement se vérifie aussi en cherchant le texte dans les octets. `qpdf` la remplace.
- Arrêter un fil de force (`worker.terminate()`) pendant qu'il ouvre une compression fait échouer Node sur une assertion et tue **tout** le processus : annuler un ZIP pouvait donc, rarement, faire tomber `core` (environ un arrêt sur un à deux milliers ; Node 22 et 24). Vu parce qu'un processus d'essai est tombé une fois : un plantage isolé se lit jusqu'au bout, il ne se relance pas. Les fils partent maintenant d'eux-mêmes (`modules/drive/src/infra/stop-worker.ts`). Sur `main` depuis la PR #83, jamais mis en service.
- `zod` essaie `eval` au premier schéma chargé : un module qui l'importait avant `api.ts` violait la CSP. Vu seulement par le garde-fou des parcours, pas par les tests unitaires ; toute l'interface passe maintenant par `apps/web/src/lib/zod.ts`.

**Reste**
- Essais de Francis : une copie protégée dans le vrai Word et sur téléphone (`docs/compat/archives.md`).
- Prochain déploiement : PR #80 à #83 et celle-ci (migrations `0011` et `0012`).

## 2026-12-24 — Session 33 : ZIP sur place dans Fichiers

**Fait**
- Compresser, protéger par mot de passe (ZIP AES-256) et extraire, depuis Fichiers (D-113, D-114). Travaux en arrière-plan dans `core`, avec avancement et annulation ; tout ou rien. Plan et mesures : `docs/plans/2026-12-24-zip-sur-place.md` ; menaces : `docs/securite/drive.md` ; outils à essayer : `docs/compat/archives.md`.
- La relecture indépendante y a trouvé un défaut bloquant et quatre importants, corrigés avec un test chacun : un ZIP de 3 Mo aux noms identiques figeait `core` plusieurs minutes, un échec laissait ses contenus 48 h hors quota, les travaux finis pouvaient remplir la mémoire, un original modifié pendant le travail partait à la corbeille, un travail disparu ne disait rien. Les six mineurs aussi.
- Trouvé en corrigeant, présent depuis la 1.1 : un fichier dont l'« extension » dépasse 250 caractères, restauré alors que son nom est pris, figeait `core` pour de bon. Il faut être connecté pour le provoquer ; corrigé ici, donc encore en service jusqu'au prochain déploiement.
- Suite de Mail en service sur l'instance (fd93ecb, 2026-12-24), contrôles au vert.

**Appris**
- Une table des travaux, prévue au plan, n'aurait rien apporté : le mot de passe n'étant écrit nulle part, un arrêt abandonne le travail de toute façon. Les réservations d'espace existantes suffisent à tout rendre.
- ClamAV classe nos ZIP en AES comme `encrypted`, donc sans signature à ajouter.
- Un nettoyage après échec ne doit pas supposer que rien n'a été validé : si la connexion tombe juste après la validation, il effacerait des contenus en service. Il n'efface que ce qu'aucun fichier n'utilise.

**Reste**
- Chiffrement du fichier lui-même, sans ZIP (demande de Francis) : décision D-115 à proposer.
- Essais de Francis : ZIP avec Windows, macOS et les téléphones ; suite de Mail (signature, conversations, absence, invitations).
- Prochain déploiement : PR #80 à #82 et celle-ci.

## 2026-12-23 — Session 32 : visionneuse en service, CI plus courte

**Fait**
- PR #40 (visionneuse) et #43 (deux tests instables) fusionnées. Tâche 20 : visionneuse en service sur l'instance (946c2f0), recette de Francis réussie sur Firefox.
- CI : `e2e`, `office` et `restore` en morceaux simultanés. Une PR attendait 38 min, puis 17 min 30 avec les deux premières.
- Tickets expirés : chaque émission en efface jusqu'à 100 du même tenant.

- PR A de l'interface : cadre commun (barre du haut, applis, barre latérale repliable), appliqué aux quatre applis. Aspect vérifié avec des données factices à 320, 390, 820 et 1366 px, et sur fenêtre basse.
- PR B de l'interface : tri, filtre par type, recherche sans accents, récents et favoris côté serveur (`0009_browse.sql`). La date de modification est désormais celle du contenu : déplacer, renommer ou restaurer ne la change plus. Corrigé au passage : ouvrir un document pendant qu'il s'enregistre pouvait répondre « introuvable » (vu par un test instable de la CI).
- PR C de l'interface : Fichiers complet (liste et grille, tri, filtres, recherche, sélection, actions groupées, annulation, glisser-déposer, clic droit, favoris, récents, panneau de détails). Une relecture indépendante y a trouvé sept défauts, corrigés avec un test chacun : actions sur des lignes invisibles après une erreur de lecture, `Ctrl+Z` qui défaisait l'action précédente pendant une autre, dossier et contenu choisis ensemble, focus perdu.
- PR E (façade du mail) et recherche en français fusionnées (#49, #50) : recherche, filtres, suivi, dossiers. Stalwart racinisait les mots cherchés en anglais ; le plan pose maintenant le français par défaut, appliqué au prochain déploiement.
- PR F (interface du mail) : liste et message côte à côte, sélection et actions groupées, annulation, recherche, dossiers, touches, destinataires proposés. Une relecture indépendante y a trouvé trois défauts importants (focus volé pendant la frappe, touches qui visaient une sélection cachée, focus perdu après une action) et douze mineurs, corrigés, avec un test pour chaque comportement corrigé. Fusionnée après l'accord de Francis.
- PR H (interface des contacts) : liste par lettre et fiche côte à côte, carnets, sélection, export `.vcf`, suppression annulable, copie, rédaction dans NewGate Mail, avertissement de doublon. La relecture indépendante y a trouvé cinq défauts importants, tous autour de la suppression différée ou du focus, et treize mineurs. Tous corrigés ; les plus graves ont un test. Reste connu : un échec de suppression n'est pas affiché si l'on a déjà quitté Contacts (la fiche réapparaît). Fusionnée après l'accord de Francis.
- PR #48 (Fichiers) fusionnée.
- PR G (interface de l'agenda) : petit mois, agendas à cocher, à créer et à colorer, vue Liste, création et déplacement à la souris avec annulation, heure actuelle, répétition simple et séries entières. D-103 acceptée. Les agendas masqués réapparaissent au rechargement : leurs identifiants n'ont pas leur place dans les préférences (D-101). La relecture indépendante y a trouvé trois défauts importants (annulation qui écrasait une modification plus récente, geste gardé après un relâchement hors de la grille, heure sautée au passage à l'heure d'été), corrigés avec un test chacun.
- Les quatre interfaces en service sur l'instance (f0f4fd9), recette de Francis réussie. Défaut qu'il a vu : dans le formulaire d'un contact, le bouton « Retirer » écrasait le champ de l'adresse. Corrigé, avec une largeur vérifiée par le parcours.
- Version téléphone aérée dans les quatre applis (listes, fiches, formulaires, barre de recherche, barre d'outils de l'agenda), après une revue de tous les écrans. Trouvé au passage : en vue Mois, une page de téléphone pouvait dépasser l'écran de plus de 200 px dès qu'un événement avait un titre long. En vue Semaine, les jours se lisent en entier.
- Recette de la version téléphone réussie. Défaut vu par Francis : dans la visionneuse, un nom long et la barre du PDF prenaient presque la moitié de l'écran. Le nom tient maintenant sur une ligne, la position est à côté des boutons, et la barre du PDF tient sur une ligne à 390 px.
- Mail : un message sans objet demande confirmation avant de partir ; « Annuler » ramène au champ « Objet ». Demande de Francis après un nouvel essai d'envoi réussi.
- PR D des Fichiers : un dossier ou une sélection se télécharge en ZIP, écrit en flux (D-104). Droit et statut d'analyse relus fichier par fichier ; ce qui manque est dit à l'écran et dans l'archive. La relecture indépendante y a trouvé trois défauts sérieux, corrigés avec un test : mémoire du serveur épuisable par des chemins très longs, contrôles qui continuaient après le départ du client, refus coûteux.
- PR A des adresses et redirections : D-105 acceptée, droits et compte de service dans le plan Stalwart, 14 essais contre un vrai serveur (faits 40 à 44). Aucune route ne s'en sert encore. Une destination qui refuse ne produit aucun avis : sans copie, le message ira à la corbeille (accord de Francis).
- PR B des adresses : une personne crée et retire ses adresses dans l'appli (API seulement, l'écran vient en PR D), fermé tant que `mail.openTo` est vide. Une panne entre la base et Stalwart se répare au passage suivant. `deploy.sh` réunit les adresses d'`instance.yaml` et celles de l'appli ; un conflit l'arrête avant de toucher au mail. La relecture indépendante y a trouvé quatre défauts importants, corrigés avec un test : réservation refusée qui bloquait le compte, adresse créée pendant un déploiement et défaite par lui, adresse sortie d'`instance.yaml` que n'importe qui pouvait prendre, requêtes simultanées du compte de service non limitées.
- PR C des redirections (API seulement) : la destination confirme par un code avant que rien ne parte, une règle manquante se repose seule, la suspension d'un compte arrête tout. Essai entre deux vrais serveurs : la signature de l'auteur reste valide (DMARC passe) et un refus tardif revient dans la boîte. Limite de débit trouvée côté Stalwart (fait 44) : elle retarde. La relecture indépendante y a trouvé six défauts importants : règle qui survivait à une suspension ou à un retrait, limite par destination qu'un tenant fermé pouvait épuiser, plafond atteint sans le dire, avis perdu après une panne (corrigés, avec un test pour chaque comportement sauf le plafond), et consigne de restauration absente (écrite).
- PR #58 en service sur l'instance (b50a44d), contrôles au vert.
- PR D des adresses : écran « Adresses et redirections » dans Mail, dialogue du code, bandeau tant qu'une redirection est active. Le formulaire revient rempli après une reconnexion, sans rien envoyer seul. La pile de dev ouvre la création d'adresses à Acme. Fusionnée après l'accord de Francis sur les captures (D-100).
- Adresses et redirections en service sur l'instance (c0658aa, 2026-12-24) : MX du domaine technique publié, création ouverte à l'organisation de Francis. Sa recette est réussie : créer, recevoir, répondre, rediriger, arrêter. Deux envois sont arrivés en indésirables : la réponse depuis l'adresse neuve et le code de confirmation. Les serveurs d'en face les ont acceptés.
- Plan d'import et D-106 acceptés (PR #60). PR A de l'import : un message rangé dans plusieurs dossiers ne quitte que celui d'où on le déplace, l'annulation les rend tous, et le message les affiche. Trouvé au passage : vider la corbeille détruisait un message rangé aussi ailleurs ; corrigé. Faits 45 à 48 et mesure de volume.
- La CI de `main` après #58 a échoué sur un essai de la visionneuse : la touche fermait le cadre qui l'avait reçue, et Playwright attendait un accusé sans fin. La trace montre l'appli au bon endroit ; l'essai a été corrigé.
- Fichiers : le menu d'une ligne se fermait sous le doigt quand les verdicts de l'antivirus arrivaient. Les étiquettes « Analyse en cours » disparaissent, la page raccourcit, le navigateur la remonte, et le menu prenait cela pour un défilement de l'utilisateur. C'était l'échec inexpliqué du parcours iPhone, vu deux fois : un vrai défaut, pas un test instable.
- Mail : dans un message en tableau, une colonne étroite s'affichait une lettre par ligne (vu par Francis sur un avis de GitHub). Un mot n'est plus coupé que s'il ne tient pas.
- PR B de l'import (API seulement, l'écran vient en PR C) : lots de messages bruts, reprise sans doublon même après une panne, messages déjà arrivés par le renvoi reconnus, annulation, bornes. Le module `email` a ses premières tables : `sudo ./secrets.sh` avant le prochain déploiement. Faits 49 et 50. La relecture indépendante y a trouvé cinq défauts importants, corrigés avec un test chacun : message oublié par l'annulation, copie dans la corbeille comptée « déjà là », lignes sans borne, places bloquées par des envois lents, contrôle incomplet de `deploy.sh`.
- PR C de l'import : écran « Importer des messages ». Le fichier `.mbox` est lu dans le navigateur, sans jamais tenir en mémoire ; chaque libellé reçoit un dossier, puis les messages partent par lots, avec pause, reprise après une coupure et annulation. Les sous-dossiers s'affichent sous leur dossier. Corrigé au passage : le dernier message d'un fichier gardait une ligne vide de trop, et la barre de progression vide passait pour pleine. La relecture indépendante y a trouvé deux défauts critiques et huit importants, corrigés avec un test pour les plus graves : lecture annulée qui revenait effacer l'écran, messages collés quand le fichier n'a pas de ligne vide entre eux, sous-libellé d'un dossier standard ou nom avec « \\ » qui bloquait tout, message trop lent ou illisible qui arrêtait l'import, messages écartés sans le dire, en-tête `Date` fabriqué qui figeait l'onglet. Reste : essai sur un vrai export de Gmail et de Thunderbird (PR D).
- PR D de l'import : guide `docs/ops/import-mail.md`, et essai d'un vrai export de Gmail sur la pile de dev, comptes exacts. Il a montré deux libellés français inconnus de l'appli (« Messages archivés », « Favoris ») et qu'un message supprimé garde ses libellés : l'écran le dit désormais. Reste : un dossier d'Outlook par Thunderbird, puis l'import complet.
- Mail : supprimer un message juste après l'avoir ouvert pouvait répondre « Le service est momentanément indisponible ». L'ouvrir le marque lu, et Stalwart refuse la seconde écriture simultanée (fait 51). `core` recommence désormais. Même cause, plus gênant : une suppression définitive répondait « introuvable » alors que le message restait, et l'enregistrement d'un brouillon pouvait effacer la nouvelle version. C'était l'échec inexpliqué du parcours iPhone de Mail ; il a bloqué la publication des images de la PR #70.
- Import de messages en service sur l'instance (4e0b9fd, 2026-12-24), contrôles au vert. Francis n'importe pas ses boîtes pour l'instant : il attend le passage sur un VPS. L'essai d'Outlook par Thunderbird et l'import complet attendent donc aussi.
- Choix d'un fichier (imports de Mail, de l'agenda et des contacts) : le champ du navigateur s'affichait sans aspect de bouton et dans la langue du navigateur (vu par Francis). Un composant `FilePicker` le remplace dans les trois écrans.
- Fichiers : à l'arrivée d'un verdict, l'étiquette « Analyse en cours » disparaissait, les lignes remontaient et un clic sur « … » tombait à côté. La ligne garde maintenant sa hauteur tant qu'elle est affichée. C'était l'échec de `drive.e2e.ts` sur WebKit.
- Mail sortant : nouvel essai de Francis vers une adresse neuve, encore en indésirables. L'envoi reste en pause ; à reprendre avec le VPS (nom inverse, réputation de l'adresse IP, relais ou non).
- Critères de choix du VPS : `docs/ops/choisir-vps.md` (éliminatoires, taille d'après les mesures de l'instance, essai du premier jour, points à décider avant de déménager).
- PR A de la suite de Mail (D-107) : écrire en gras, en liste, avec des liens et des citations (Tiptap, dans `@newgate/ui/rich-text`), et une signature par adresse, réglée dans « Adresses et redirections ». `core` refait le tri du texte reçu et en tire lui-même la version simple ; un message sans mise en forme part toujours en texte simple. La signature suit l'adresse choisie tant qu'on n'y a pas touché. Un brouillon mis en forme ailleurs prévient avant d'être simplifié. La corbeille et les Indésirables disent qu'ils se vident après 30 jours. La relecture indépendante y a trouvé cinq défauts importants, corrigés avec un test chacun : liste commencée à 24 et envoyée à partir de 1, long message refusé comme une panne passagère, brouillon illisible ouvert vide, gras porté par un style perdu sans le dire, signature qui ne suivait plus l'adresse après une reprise. Huit des neuf mineurs aussi ; les listes imbriquées au doigt sont au backlog.
- PR B de la suite de Mail (D-108) : une ligne par échange dans un dossier, l'échange ouvert avec ses envois, et un réglage pour revenir à une ligne par message. Une action ne touche que les messages montrés du dossier. Un message replié ne charge rien. La relecture indépendante y a trouvé quatre défauts importants, corrigés avec un test chacun : un inconnu nommé « moi » passait pour l'utilisateur, un message de la corbeille ouvert par un lien direct s'ouvrait en échange et marquait lus ceux de la réception, un message seul se changeait en échange pendant la lecture, un brouillon rangé dans le dossier partait sans avoir été montré. Les sept mineurs sont traités aussi. Captures validées par Francis.
- PR C de la suite de Mail (D-109) : réponse d'absence, avec premier et dernier jours compris, aperçu avant d'activer et bandeau tant qu'elle est active. Appris (fait 56) : elle échappe au plafond d'envoi et ne peut pas être limitée par compte. Une suspension l'arrête donc, et le plan de Stalwart limite les réponses par domaine destinataire. La relecture indépendante y a trouvé quatre défauts importants, corrigés : deux écritures qui se gênaient pendant une suspension, jours décalés quand on relit l'absence depuis un autre fuseau, « une fois tous les 30 jours » faux après un changement de redirection, objet accentué envoyé sans encodage (fait 57). Le prochain déploiement change le plan de Stalwart.
- PR D de la suite de Mail (D-110) : invitations reçues. Une carte dans le message, réponse à l'organisateur, événement tenu à jour dans l'agenda ; rien sans un clic. Parcours complet entre deux comptes. La relecture indépendante y a trouvé quatre défauts importants, corrigés avec un test chacun : un fuseau horaire piégé glissait un second événement dans la réponse signée par la personne, deux lecteurs du même fichier pouvaient voir deux organisateurs, un billet sans organisateur passait pour « un autre événement » juste après son ajout, une retouche faite sur le téléphone empêchait de refuser ou de retirer. Les huit mineurs sont traités ; l'un reste une limite écrite : une invitation annulée puis retirée peut être acceptée de nouveau.
- Tâches seules 2.1 et 2.2 : un test garde les grands arbres de Fichiers rapides même sans statistiques, et une requête de module s'arrête au bout de 5 minutes (un serveur muet ne garde plus la connexion).
- Tâche seule 2.3 : dans une archive ZIP, les fichiers portent l'heure lue à l'écran et non plus l'heure universelle.
- Tâches seules 2.4 et 2.5 : `admin drive usage` lit l'usage réel de la visionneuse ; des envois en cours ne font plus refuser un enregistrement de l'éditeur, et un redémarrage de Collabora ne le bloque plus une minute.
- Tâches seules 2.6, 2.7 et 2.9 (en partie) : garde de durée sur les essais du mail, essais de libération par l'API, correctifs des dépendances. Aucune alerte de sécurité.
- Déménagement vers un VPS : procédure écrite (`docs/ops/demenager.md`, à éprouver par une répétition) et D-111 acceptée.
- Points bloquants avant un proche, avant Internet et avant le SaaS réunis dans `docs/securite/avant-ouverture.md`, D-112 acceptée.
- Après la fusion de la PR C (réponse d'absence), la tâche `build` de l'image Stalwart échouait : le contrôle du fait 52 attendait un refus que le rôle `user` ne donne plus. Il retire maintenant les permissions lui-même. À retenir : changer les permissions mail demande `pnpm test:stalwart`, et `build` (workflow `stalwart`), non obligatoire, doit être verte avant la fusion, sinon l'image n'est pas publiée.
- Cadre des applis : avec beaucoup de dossiers, la barre des applis remontait sur le titre en bas de page. Les textes réservés aux lecteurs d'écran sortaient de la zone qui défile et allongeaient la page. Vu sur les captures ; les parcours contrôlent maintenant la hauteur de chaque page.

**Appris**
- jsdom ne sait pas où est une sélection de texte (`Range.getClientRects`) : sans remplaçant, l'éditeur lève des erreurs après le test, sans rapport visible avec lui.
- La signature d'essai GTUBE ne compte que dans l'objet d'un message, pas dans son corps ; et les règles antispam de Stalwart se chargent environ 2 s après son démarrage.
- Une requête récursive de Postgres peut devenir quadratique juste après un gros envoi, faute de statistiques à jour : 4,5 s pour 10 000 éléments, 56 ms en lisant un niveau de dossiers à la fois.
- `sr-only` est en position absolue : dans un bouton qui coupe son texte, il s'échappe et élargit la page si le bouton n'est pas `relative`. Les parcours ne le voyaient pas, faute d'événement au titre long.
- Une permission de plus se juge en rejouant les tests d'isolation, pas en la comparant aux autres : `jmapCalendarUpdate` semblait ne rien ouvrir de neuf, et laissait partager un agenda avec un autre compte. CalDAV fait le même travail sans elle.
- Une action envoyée plus tard doit survivre à tout ce qui peut arriver avant : onglet fermé, déconnexion, import, retour du navigateur. Au `pagehide`, seules les requêtes lancées tout de suite partent.
- Deux actions qui se croisent sont la règle, pas l'exception : les actions sur les fichiers passent une par une, et un test qui répond aussitôt ne voit pas ces défauts. Retenir la réponse du faux serveur les montre.
- Postgres : sans statistiques, un `in (select …)` sur les favoris prenait 10 s ; et la compilation JIT ajoutait 270 ms à une requête de 5 ms. Mesurer sur un gros arbre, avec et sans `analyze`, et avec une corbeille pleine : la relecture y a trouvé une recherche de plus de 60 s que ma mesure ne montrait pas.
- Trois tests échouaient selon la vitesse de la machine ou le hasard : morceaux de flux de WebKit, certificat de Caddy pas encore prêt, ticket « altéré » qui redonnait les mêmes octets (180 000 tickets essayés : aucun ticket différent n'est accepté).
- Un code à huit chiffres se lit à sa place dans le texte, pas à la première suite de huit chiffres : adresses d'essai et comptes techniques en contiennent aussi. Et une deuxième demande attend un code nouveau, sinon le test relit le premier.
- Arrêter des conteneurs pendant un parcours peut le faire échouer : le réseau de la machine change, et Chromium coupe ses requêtes (`ERR_NETWORK_CHANGED`). Ne rien lancer d'autre avec Docker à ce moment-là.
- Stalwart borne les envois de fichiers à 50 Mo par heure et par compte : vu en mesurant, pas en lisant la documentation.
- Stalwart vide la Corbeille et les Indésirables après 30 jours, et détruit alors le message même s'il est rangé aussi ailleurs. Vu en lisant son code, puis confirmé par un essai : une corbeille n'est pas un dossier comme un autre.
- Un identifiant d'objet rendu par un autre serveur n'est pas forcément stable : celui d'un message change quand deux fils fusionnent. « Introuvable » se vérifie avant de conclure « détruit ».
- Mail : l'envoi direct depuis le sous-domaine d'essai n'arrivait plus en indésirables avec l'adresse habituelle de Francis, mais une adresse neuve du même domaine y tombe encore : un essai réussi ne vaut que pour l'expéditeur et le destinataire essayés.
- Suite de Mail : plan en quatre PR, D-107 à D-110 acceptées par Francis, menaces écrites avant le code, faits 52 à 55 essayés sur un vrai Stalwart (`docs/plans/2026-12-24-mail-suite.md`). Liste des tâches à mener seul, à la demande de Francis : `docs/plans/2026-12-24-taches-autonomes.md`. Les deux parcours en échec notés au backlog sont expliqués et corrigés (#67 et #71) : ligne retirée.
- Recopier une ligne reçue dans un fichier que l'on signe est une injection, même si la ligne vient d'un bloc anodin comme un fuseau : refaire chaque ligne à partir de valeurs dont la forme est fixée. Et quand deux programmes lisent le même fichier hostile, comparer ce qu'ils ont compris.
- Sans statistiques, Postgres croit un index partiel vide et le choisit : un filtre `trashed_at is null` dans la jointure récursive rend alors la requête quadratique (3 à 6 s pour 10 000 dossiers). Filtrer après la récursion.

**Reste**
- Suite de Mail : quatre PR faites. Au déploiement : migrations `0002_signatures.sql` (`email`) et `0004_absence.sql` (`mail`), et nouveau plan de Stalwart. Puis essais de Francis : absence vers Gmail et Outlook, invitations de Google Agenda et d'Outlook (`docs/compat/agenda-contacts.md`). Ensuite, suivre `docs/plans/2026-12-24-taches-autonomes.md`.
- Indésirables : refaire dans quelques jours l'essai depuis une adresse neuve et l'envoi d'un code, avant de décider d'un relais.
- Import des anciennes boîtes : en service (4e0b9fd) ; Francis importera les siennes une fois sur le VPS.
- CI : le job `check` de la #67 est resté bloqué jusqu'à sa limite de 30 minutes ; seuls les tests de `modules/mail` n'avaient pas fini. Pas reproduit en local (deux passages verts). Cause inconnue : si cela revient, borner la durée des tests par module pour savoir lequel bloque.
- Ensuite, à cadrer avec Francis : relève d'autres boîtes, partage, autres espaces de fichiers.
- Francis préfère compléter les applis avant la migration du mail (D-100) : maquette du cadre et de Fichiers et plan `docs/plans/2026-12-23-interface-fichiers.md` validés. Ensuite Mail, Agenda, Contacts.
- Mail, plus tard : confirmer l'envoi direct sur plusieurs jours (Gmail et Outlook), copie des sauvegardes hors du site, puis domaine principal.
- Lire l'indicateur de la 1.7 sur l'instance, après la prochaine mise en service : `admin drive usage`.

## 2026-12-23 — Session 31 : visionneuse d'images et de PDF (PR E)

**Fait**
- Tâches 14 à 19 : tickets d'aperçu, pages `/v/` en origine opaque, visionneuse dans Fichiers, corpus piégé et parcours sur les moteurs de Chromium, Firefox et WebKit, stack d'instance, répétition derrière un vrai Traefik. C1 satisfaite pour l'instance personnelle.
- Précisions de D-88, D-94 et D-95 validées par Francis.
- PR #41 (lien « Gérer mon compte ») et #42 (éditeur Office compact, D-99) fusionnées.
- Éditeur Office compact essayé sur la pile de dev (`ui_defaults` dans le formulaire d'ouverture), captures montrées à Francis : affichage compact retenu, volet « Propriétés » fermé, barre d'état gardée dans le tableur.
- D-98 appliquée sur l'instance le 2026-12-23, valeurs relues.

**Appris**
- Une image de 49 Kio (20 000 × 20 000 pixels) suffisait à arrêter `clamd`, donc l'antivirus de tous : `ScanImageFuzzyHash no`. Le banc d'essai le cachait, faute de borner le swap.
- Un fichier piégé doit être vu agir sans la protection : la première police de CVE-2024-4367 n'atteignait pas le code vulnérable, et le premier contrôle des erreurs de Traefik ne pouvait pas échouer (journaux colorés).
- Le dictionnaire d'un PDF peut mentir sur la taille d'une image : `maxImageSize` ne suffit pas, il faut relire les dimensions devant le décodeur.
- `web` était tué faute de mémoire sous quelques dizaines de demandes compressées en `zstd` : `gzip` seul et 128 Mio.
- `deploy.sh` ne recréait pas un service dont seul un fichier monté changeait.
- La documentation demandait Traefik 3.1 ; l'observabilité par routeur date de la 3.3.
- `Origin-Agent-Cluster` sur l'appli met l'éditeur Office dans un autre processus de Chrome : le texte tapé pendant une coupure revient dans le désordre. Gardé sur `/v/` seulement ; c'est la tâche `office` de la CI qui l'a montré.
- Un script de module n'attend pas les feuilles de style : rouvert depuis le cache, il les devançait sur WebKit et pdf.js refusait de démarrer (« Impossible d'afficher ce fichier », au hasard). La page attend `load`. Un échec rare en CI était donc un vrai défaut.
- WebKit livre parfois plusieurs Mio en un morceau : une coupure simulée doit couper le morceau.
- Les parcours E2E ont besoin du `worker` : sans lui, l'antivirus ne rend aucun verdict et tous attendent.

**Reste**
- Tâche 20 : faite (session 32). Indicateur de la 1.7 (D-56) à lire, avec une commande pour `daily_stats`.
- Avant tout tiers : un PDF piégé peut encore geler l'appli sur Firefox et sur mobile (AV87, C4).
- Backlog : page courante gardée après « Réessayer » ; fichier qui tue `clamd` à répétition à mettre à part, sans jamais le dire sain ; flux Flate corrompu affiché vide sans avis ; liste des fichiers qui déborde à 320 px avec un texte à 200 % ; mentions de licence des dépendances absentes de `apps/web/dist`.
- Sur une instance sans webmail, `/mail` saisi à la main ouvre encore l'appli, qui échoue.

## 2026-12-23 — Session 30 : durée des sessions

**Fait**
- Retour d'usage de Francis : reconnexions trop fréquentes, second facteur compris. Cause : durées par défaut de Keycloak (30 minutes sans activité, 10 heures au plus) et `rememberMe` à `false`.
- D-98 : case « Se souvenir de moi », 14 jours sans activité et 30 jours au plus. Essayé sur un Keycloak jetable, realm d'avant mis à jour par `kcadm` : cookie persistant, jeton de rafraîchissement de 14 jours, retour silencieux, `max_age=0` qui redemande toujours le mot de passe, fermeture des sessions par l'API.

**Reste**
- Appliquer le réglage sur l'instance (une instance existante ne relit pas le realm).
- Éditeur Office : essayer l'interface compacte et la barre d'état masquée de Collabora, avec un avant et un après pour Francis.

## 2026-12-22 — Session 29 : antivirus en service sur l'instance

**Fait**
- Tâche 13 : antivirus en service sur l'instance (e73c78e), migration `0007_scan.sql` passée, 9 contenus existants analysés, tous sains, aucun événement en échec.
- Recette de Francis réussie : EICAR bloqué, archive protégée bloquée puis téléchargée après libération, document Office ouvert juste après son dépôt.
- Essai de l'alerte réussi : `clamd`, `freshclam` et la minuterie de santé arrêtés, notification ntfy reçue, santé de nouveau verte au redémarrage.
- Mesures de mémoire écrites dans `docs/ops/instance.md` (`clamd` : 951 Mio pendant le rattrapage).
- Visionneuse (PR E) commencée.

**Appris**
- La sonde « push » n'a d'abord rien surveillé de visible : le script de mise en service acceptait toute adresse en `https://`, et l'intervalle par défaut d'Uptime Kuma (60 secondes) ne convient pas. Une sonde se vérifie en la regardant passer au vert, puis au rouge.

**Reste**
- `scan-host.sh` : lire la réponse d'Uptime Kuma (`"ok":true`) au lieu du seul code HTTP.
- Mémoire de `clamd` pendant un rechargement des signatures sur l'instance.
- À proposer : une mise à niveau depuis la dernière version publiée dans la tâche CI `restore`.
- L'indicateur de fiabilité de la 1.3 commence à courir (D-56).

## 2026-12-22 — Session 28 : mise en service de l'antivirus, première tentative

**Fait**
- Publication des images réparée (#35, #36) : GHCR accepte une couche puis répond 404 à la vérification du client (« unknown blob ») ; `publish.ts` repousse la même image après 10, 30 puis 60 secondes. Un nouvel essai a suffi au premier run.
- Première tentative sur l'instance arrêtée par `admin migrate` (`MigrationInvariantError`), avant tout démarrage de la nouvelle version ; l'ancienne est restée en service. Cause : les modules étaient provisionnés puis contrôlés un par un, alors que le contrôle des invariants porte sur toute la base et refuse les droits d'outbox d'avant D-91 des modules pas encore repris. `migrateInstance` et `pnpm db:migrate` provisionnent maintenant tous les modules avant la première migration.
- Mise à niveau rejouée sur une base jetable avec les images publiées : version en service, version en échec, version corrigée (événements en attente conservés, relance sans effet).
- Répétition de restauration : le client SMTP de test attend 60 secondes au lieu de 15 (l'analyse d'un message par Stalwart a dépassé 15 secondes sur un runner lent).
- Tâche CI `e2e` : limite portée de 30 à 60 minutes. Deux fois de suite, le miroir Ubuntu du runner, très lent, a épuisé les 30 minutes pendant `pnpm e2e:install`, avant le premier test.

**Appris**
- Tous les essais partaient d'une base neuve, la répétition de restauration comprise : aucun ne mettait à niveau la version en service. Un test d'intégration couvre désormais ce cas pour les outbox.

**Reste**
- Reprendre la tâche 13 avec les images corrigées : mise en service, mesures de mémoire, recette de Francis.
- À proposer : une mise à niveau depuis la dernière version publiée dans la tâche CI `restore`.

## 2026-12-22 — Session 27 : PR D de l'antivirus (stack d'instance, répétition de restauration)

**Fait**
- PR C fusionnée (#33) après trois corrections venues de la CI : banc WOPI sans worker (fichier déclaré sain avant l'édition), clic forcé sur l'entrée `aria-disabled` dans le parcours e2e, et libération sans corps refusée en 400 par le schéma (trouvée par l'e2e, test ajouté).
- Tâche 11 : `clamd` et `freshclam` dans la stack (réseaux `scan` interne et `scan-out` filtré par `scan-firewall.nft`), `scan-host.sh` (pare-feu, unité et minuterie de santé de 15 min, canari EICAR, redémarrage de `clamd`), `secrets.sh` qui complète une instance existante, `deploy.sh` (garde mémoire, signatures officielles seules, rattrapage, sondes de sortie).
- Tâche 12 : répétition de restauration avec antivirus (statuts conservés, effacement différé, rattrapage, isolement, rechargement raté, `clamd` arrêté pendant un dépôt), worker strict (`SCAN_REQUIRED = true`), docs (`instance.md` § Antivirus, `restauration.md`, architecture, README).
- Relecture finale (Opus) : le rattrapage tournait avant le démarrage de la stack, or l'ancien worker d'une instance non encore mise à jour acquitte et supprime les événements qu'il ne connaît pas ; il passe maintenant après tous les contrôles d'étanchéité. Retour arrière documenté réécrit (arrêt à chaud, redéploiement du rendu précédent).
- D-96 précisée : en répétition, `freshclam` démarre tel que rendu mais sur un miroir qui ne se résout pas, puis est arrêté ; `clamav-db` porte les signatures de test (`NEWGATE_SCAN_TEST_SIGNATURES=1`, lue par `scan-host.sh`, absente par défaut).

**Appris**
- Un correctif de schéma peut passer tous les tests d'intégration et échouer en vrai : les tests envoyaient toujours `{}`, l'interface n'envoie aucun corps.
- Le DNS de l'hôte du serveur passe par un routeur du réseau local (systemd-resolved en bouclage) : `scanResolver` est donc à renseigner dans `instance.yaml` privé (lire `resolvectl status`).
- Mémoire de l'hôte au repos : environ 4,9 Gio disponibles sur 7,2 Gio, 80 Gio de disque libres : la garde de `deploy.sh` (clamd 1,5 Gio + 512 Mio) passe.

**Reste**
- Francis : valider la précision de D-96 avant la fusion de la PR D.
- Tâche 13 après la fusion et la publication des images : script de mise en service dans le dossier privé (`scanOutSubnet`, `scanResolver`, `secrets.sh`, `scan-host.sh install`, `deploy.sh`), sonde « push » à créer dans Uptime Kuma, mesures de mémoire et recette de Francis.
- Mineurs reportés dans le registre : sonde de sortie qui passe sur un `exec` impossible, IP fixe de `freshclam` avec `compose run`, `checkScanFirewall` jamais exécuté hors CI (la première CI `restore` est l'essai réel), chemin de log du test `scan.test.ts`.

## 2026-12-22 — Session 26 : PR C de l'antivirus (analyse en dev, statuts dans Fichiers)

**Fait**
- Tâche 5 : `clamd` dans la pile de dev (image officielle épinglée, signatures de test, santé par EICAR assemblé à l'exécution), serveur de test sans réseau, corpus anti faux positifs (`pnpm test:antivirus:corpus`, poste seulement).
- Tâche 6 : migration `0007_scan` (statut par contenu, déclencheur `blobs_scan_guard`, droits par colonne de `ngw_drive` posés par `migrateModule`) et `scanAccess`, seule fonction de décision (D-90).
- Tâche 7 : job d'analyse dans le worker (INSTREAM, taille et SHA-256 contrôlés en flux, verdict écrit seulement pour la dernière génération), médias de la liste fermée de D-94.
- Tâche 8 : contrôle d'analyse à l'émission et au service de chaque accès au contenu (tickets, versions, restauration, éditeur, WOPI) ; libération par le déposant et par l'administration ; `admin drive rescan`.
- Tâche 9 : rattrapage des contenus existants (`admin drive scan-backfill`, reprise dans `newgate_admin.data_migrations`), `scan-status`, `admin health`.
- Tâche 10 : statuts d'analyse dans Fichiers (badge, raisons d'indisponibilité, libération, avertissement avant de télécharger un infecté libéré), `scan.mine` dans l'API, `StatusBadge` et jeton `warning-text` dans `@newgate/ui`, Échap bloqué pendant une libération ; le worker tourne dans la tâche CI `e2e`.
- Relecture finale (Opus) : aucun chemin ne sert un contenu sans `scanAccess` ; `origin` et `created_by` gelés pour `ng_drive` ; D-89 et D-90 précisées (délai d'analyse, préfixes `Heuristics.*`, restauration soumise à `download`, membre `reason`, tout nouveau verdict efface la libération).

**Appris**
- Le `<dialog>` natif se ferme sur Échap même si l'appli l'ignore : il faut annuler l'événement `cancel` (et Chrome laisse passer un second Échap rapide).
- `eslint` sur tout le dépôt a besoin de 3 Gio de tas (`pnpm lint` les donne).

**Reste**
- Francis : valider les précisions de D-89 et D-90 avant la fusion de la PR C ; recréer la base de dev (0007 a changé).
- Ne pas déployer l'instance entre les PR C et D. PR D (antivirus sur l'instance) puis PR E (visionneuse). Mineurs reportés dans le registre (libération par la CLI indiscernable pour la base avant le SaaS, `aria-describedby` du message hors ligne, interrogation onglet masqué…).

## 2026-12-21 — Session 25 : PR B de l'antivirus (faits, outbox différée, effacement à 48 h)

**Fait**
- D-97 : Claude ouvre les PR avec `gh` et active leur fusion automatique quand la CI est verte ; jamais `--admin`, jamais de push sur `main` ; une PR qui change une décision acceptée est montrée à Francis avant fusion.
- Tâche 2 : faits ClamAV et pdf.js mesurés (`docs/notes/clamav-pdfjs-1.3.md`) ; D-88, D-89, D-94 et D-95 précisées (image officielle sans root, sonde EICAR au lieu de `PING`, segments JPEG jusqu'à 1 Mio, visionneuse en origine opaque, pdf.js sans WASM).
- Tâche 3 (D-91) : événements différés (`available_at`), reprise espacée de 1 à 60 min, file des échecs à la 10e tentative, y compris pour un bail expiré sans erreur captée ; voies du worker ; rôle `ngw_<module>` sans droit ; INSERT de `ng_` sur l'outbox limité à quatre colonnes.
- Tâche 4 (D-92) : tout effacement de contenu attend 48 h, quota rendu tout de suite ; `core admin events failed list|retry|discard`, avec les URL du relais ajoutées à `newgate-admin.env`.
- Relecture finale (`securite`) : rien de critique ; CLAUDE.md corrigé (cinq tâches requises, `mail` surveillée à la main) ; délai réel avant la file des échecs : environ 4 h.

**Appris**
- Un gestionnaire qui plante ou dépasse son bail n'alimentait jamais la file des échecs : il faut balayer les baux expirés.
- Sans statistiques fraîches, la suppression récursive de `drive.nodes` devient quadratique (test des 70 000 fichiers) ; à surveiller en production.
- Sous la charge de tous les paquets en parallèle, `editor-page.test.tsx` (web) et le test des 70 000 fichiers (drive) dépassent leur délai ; seuls, ils passent.

**Reste**
- Francis : valider les précisions de D-88, D-89, D-94 et D-95 avant la fusion de la PR B ; rendre `mail` requise et cocher « à jour avec `main` » dans la règle de `main`.
- PR C à E du plan ; mineurs reportés dans le registre (index du tri de `claim`, liste blanche `ngw_` en tâche 6, `ngw_` par module et noms à figer avant la tâche 12, alerte sur la file des échecs en tâches 12-13).

## 2026-12-21 — Session 24 : conception de l'antivirus et de la visionneuse

**Fait**
- Cadrage (`produit`) : 1.3 réduite (ClamAV, statut par version, quarantaine, file des échecs, effacement à 48 h, rattrapage) puis 1.7 réduite (images et PDF). Francis a validé les cinq recommandations.
- Décisions D-88 à D-96 (`architecte`), plan en 5 PR et 20 tâches, modèle de menace `docs/securite/antivirus-visionneuse.md` (`securite`) ; réserves V1 à V4 validées par Francis : domaine de contenu séparé ou visionneuse en origine opaque avant tout tiers, rôle `ngw_drive` limité aux colonnes d'analyse, ticket d'aperçu en en-tête, libération réservée au déposant.
- Mail sortant : essai d'un relais par le serveur d'envoi de l'offre mail de l'hébergeur du domaine. SPF et DKIM valides, 10/10 chez mail-tester, expéditeur autre que le compte accepté ; Outlook en boîte de réception, Gmail encore en indésirables. DMARC publié (`p=none`), chauffe du domaine en cours.

**Appris**
- Chrome n'affiche pas un PDF dans un cadre isolé, et Chrome Android pas du tout : pdf.js est nécessaire.
- Le relais de l'hébergeur ajoute l'adresse IP du poste d'envoi dans les en-têtes.

**Reste**
- Francis : ouvrir la PR de conception (`docs/plan-1.3-1.7`) ; chauffe du domaine (redirection de l'adresse d'envoi vers une vraie boîte).
- PR B à E du plan ; petite PR du relais d'envoi (décision sur `mail.outbound`, D-73) une fois la chauffe engagée.

## 2026-12-21 — Session 23 : mise en service de l'éditeur, clôture de la 2.3

**Fait**
- PR C fusionnée (#28). Éditeur mis en service sur l'instance (tâche 12) par un script du dossier privé : contrôles (Landlock, cœurs, mémoire, disque), sauvegarde, certificat avec le nom de l'éditeur, `secrets.sh`, `deploy.sh`. Les migrations de `drive` sont passées et les 11 conteneurs sont sains. La sonde de l'hôte depuis Collabora trouve 15 accès fermés (passerelle, adresse du réseau privé et adresse du réseau local ; SSH et ports de Traefik). `/health` répond 200, la découverte 404, sans redémarrage ; Collabora occupe 382 Mio sur 1,5 Gio.
- Recette de Francis réussie : document, tableur et présentation créés, modifiés, téléchargés et ouverts dans Microsoft 365, versions restaurées, essai depuis le téléphone (`docs/compat/office.md`).
- Restaurer juste après la sortie de l'éditeur était refusé quelques secondes, le temps que Collabora rende le fichier. Le panneau des versions l'annonce désormais et réessaie seul pendant 15 s.
- Documentation de la sonde de l'hôte (`docs/ops/instance.md`, README de la stack) alignée sur le script réellement joué : passerelle vide → arrêt, toutes les adresses où Traefik publie, ports du mail.
- Indicateurs d'usage de la 2.3 proposés (`docs/plans/phase-2.md`). Visionneuse d'images et de PDF, demandée à la recette, notée au backlog.

**Appris**
- Après « Retour », Collabora garde le verrou WOPI quelques secondes, le temps du dernier enregistrement : tout ce qui dépend du verrou doit attendre ou réessayer, pas échouer.
- Un `<dialog>` natif ne se ferme pas par Échap dans jsdom : envoyer l'évènement `close`.

**Reste**
- Francis : ouvrir la PR de clôture (`docs/cloture-2.3`), fusionner après la CI verte ; confirmer les indicateurs de la 2.3 ; regarder pourquoi la sauvegarde signale « sonde Uptime Kuma injoignable » et ajouter le moniteur `/health` de l'éditeur dans Kuma.
- 2.3 en service ; close quand son indicateur est mesuré (règle de la tournée).
- Mineurs reportés (registre de la 2.3) : bandeau du verrou à 320 px, `lockedUntil` mal formé, phrase masquée après « Réessayer », `freeSession` qui crée un jeton par essai, exception `newgate-mail-relay` dans le contrôle des droits restaurés, et ceux des PR A et B.
- Envoi du mail toujours en pause (relais à choisir) ; O6 avant le partage de fichiers, O7 avant le SaaS.

## 2026-12-21 — Session 22 : PR C, éditeur dans la stack d'instance (2.3, tâches 10 et 11)

**Fait**
- PR B fusionnée (#25). Dependabot : les versions majeures de Node et .NET ne sont plus proposées (Node 25 n'a plus `corepack`, le validateur est en .NET 10) ; branche `fix/dependabot-versions-majeures`, la PR #26 est à fermer.
- PR C écrite et relue sur `feat/phase-2.3-instance` (poussée) :
  - l'appli dit jusqu'à quelle heure une session interrompue réserve le fichier (`lockedUntil`) ;
  - journaux Docker bornés pour tous les services ;
  - stack : `hosts.office`, Collabora durci sur le réseau interne `office`, site `web:8081` (liste blanche, `/health`), trois routeurs Traefik sans journal d'accès ni trace (débit par adresse, 10 WebSockets et 4 envois à la fois), clé de preuve ajoutée par `secrets.sh` à une instance en service, contrôles de `deploy.sh` (Landlock, clé, 2 cœurs, accès de `office revoke`) ;
  - le journal de Caddy n'écrit plus la demande (jeton et clé du presse-papiers y passaient sur une réponse coupée, par l'adresse et par `Referer`) ;
  - répétition : document écrit en deux sessions par le vrai Collabora, contenu et versions identiques après chaque restauration, éditeur limité à `core` et `web`, procédure d'incident jouée, aucun jeton dans les journaux ; elle restaure de nouveau comme `restauration.md` (à part, puis en place) ;
  - `drive` : un ticket de téléchargement pendant un enregistrement ne répond plus 500, sans interblocage avec l'élagage des versions.
- Relectures : `devops` par tâche, `securite` sur la branche ; tout corrigé. `pnpm check` vert (lint sans `infra/compose/.local`), répétition verte en 12 min 47.

**Appris**
- Arrêter Collabora perd le texte non enregistré, quel que soit le délai d'arrêt : faire fermer les documents avant `deploy.sh`.
- `inFlightReq` de Traefik compte par hôte demandé si l'on ne donne pas `ipstrategy.depth=0`.
- Le DNAT de Docker passe avant `ufw` : seule une sonde depuis le conteneur prouve que l'hôte est fermé.
- Le drapeau `OOMKilled` passe à vrai quand un processus fils est tué, sans redémarrage.

**Reste**
- Francis : ouvrir la PR C (et celle de Dependabot), fusionner après la CI verte.
- Tâche 12 après la fusion : vérifier sur le serveur Landlock, mémoire, disque, `allowEncodedSlash` ; sonde de l'hôte depuis Collabora (passerelle et adresse du réseau privé, arrêt si la passerelle est vide) avant le DNS ; scripts dans `~/newgate/` ; recette de Francis.
- Mineurs reportés : bandeau du verrou à 320 px, test « rendu inchangé » par mots, `freeSession` qui crée un jeton par essai, exception `newgate-mail-relay` dans le contrôle des droits restaurés.

---

## 2026-12-16 — Session 21 : fin de la PR B (éditeur Office en dev)

**Fait**
- Lot 9b terminé en trois tours de corrections relus par `securite` : « Retour » ne part qu'avec une preuve d'enregistrement (cellule ouverte, formule fausse, commentaire), coupure du réseau signalée même sur un document enregistré, très grande sélection sans fausse question, cellule tapée puis onglet fermé : question posée.
- Revue finale de la branche (aucun défaut critique) et une vague de corrections : cellule cherchée de nouveau après une reconnexion, « Restaurer » retiré du panneau des versions ouvert depuis l'éditeur.
- Garde CSP des parcours resserrée (seuls les styles de Collabora sous Firefox sont excusés) ; tâche CI `office` à 45 min.
- Francis a ouvert dans Word, Excel et PowerPoint trois fichiers enregistrés par l'éditeur : corrects. Il accepte O6 (avant le partage), O7 (avant le SaaS), O8 et la frappe des 250 dernières millisecondes. D-84, D-86 et D-87 datées « amendée le 2026-12-16 ».
- Contrôles : format, lint, types, frontières, licences, sécurité verts ; tests verts (`drive` 355 relancé seul, ses essais de charge dépassent leur temps quand tous les paquets tournent ensemble) ; `test:office` 9/9 ; parcours de l'éditeur Chromium 25/25.

**Appris**
- L'éditeur ignore parfois la demande de rouvrir une cellule (une fois sur dix) : réessayer avant de conclure.
- Un message envoyé à l'éditeur pendant la fermeture de l'onglet n'arrive jamais : seule la question du navigateur protège la frappe.
- La clé du presse-papiers de Collabora vit tant que le document est ouvert, moins de 40 s après.

**Reste**
- Francis : ouvrir la PR B, rendre la tâche CI `office` requise, fusionner.
- PR C (tâches 10 à 12) : stack d'instance, explication du verrou après un arrêt brutal, mise en service.
- Mineurs reportés : boîte « Partir ? » non rafraîchie au délai d'une seconde, relecture de la découverte en échec (500 pendant 60 s), places de transfert partagées avec l'API, liste des formats en double, bandeau à déplacer dans `@newgate/ui`.
- Envoi du mail toujours en pause.

---

## 2026-12-14 — Session 20 : éditeur Office en dev (2.3, PR B, tâches 4 à 9)

**Fait**
- PR A (versions) fusionnée. PR B écrite sur `feat/phase-2.3-editeur`, **pas encore poussée** : Collabora en dev, preuves WOPI, jetons et verrous, routes WOPI, `core admin office revoke`, documents vierges, page de l'éditeur.
- Tâches 4 à 8 et premier lot de la 9 relus et validés par `securite` (et `designer` pour l'interface). Validateur WOPI de Microsoft : 45 cas réussis, 85 ignorés avec leur raison, aucun échec.
- Modèles vierges Word, Excel et PowerPoint ouverts par Francis dans Microsoft Office : corrects.

**Appris**
- Après un refus, Collabora annonce quand même un enregistrement réussi à l'appli : seule la date donnée par `core` fait foi.
- Un 409 ouvre dans Collabora une fenêtre « Abandonner » qui efface le texte ; un 428 garde le document ouvert.
- Dès le niveau `error`, Collabora écrit le jeton d'édition dans ses journaux à chaque refus : niveau `fatal`.
- Un renouvellement automatique du jeton annulait la révocation : il n'a lieu qu'à l'échéance.
- Collabora signe ses demandes mais ne signale pas une cellule de tableur en cours de saisie : l'appli l'interroge.

**Reste**
- PR B : relire le second lot de la tâche 9 (`7947e82..13ccf87`), puis toute la branche, lancer tous les contrôles, pousser et ouvrir la PR. Rendre la tâche CI `office` obligatoire sur GitHub.
- À trancher à la relecture : une formule fausse se perd même par « Retour » ; certains commentaires non validés se perdent à la fermeture ; après un arrêt brutal de Collabora, le fichier reste en lecture seule 30 minutes au plus, sans explication.
- Francis : ouvrir dans Microsoft Office trois fichiers enregistrés par l'éditeur.
- Ensuite PR C : éditeur sur l'instance (tâches 10 à 12).
- Toujours en attente : autoconfiguration de Thunderbird sur l'instance, envoi de mail en pause.

---

## 2026-12-13 — Session 19 : feuille de route et conception de la 2.3

**Fait**
- Chat et visio retirés de la feuille de route (D-83). Après la 2.3, l'effort va à l'approfondissement des applis existantes.
- Essai comparé de Collabora et d'Euro-Office sur 14 fichiers, par un hôte WOPI jetable et sans Internet. Conception de la 2.3 : `docs/notes/cadrage-2.3-office.md`, D-84 à D-87 acceptées. Fichiers d'essai ouverts par Francis dans Microsoft Office : rien à signaler.
- Plan de la 2.3 : `docs/plans/2026-12-13-phase-2.3-office.md`, 12 tâches en 3 PR, après mesure des privilèges de Collabora.
- PR A de la 2.3 (`feat/phase-2.3-versions`) : modèle, API et panneau des versions de fichiers. Sans éditeur, rien ne crée encore de version depuis l'interface : le panneau montre le seul contenu actuel.

**Appris**
- Euro-Office remplace à l'enregistrement les soulignements autres que simple et les bordures en tirets, pointillées ou doubles ; Collabora les garde.
- Un banc qui clique puis tape au clavier peut remplacer un graphique : toujours refaire la comparaison sans modification avant d'accuser le moteur.
- Collabora tourne sans aucune capacité et en lecture seule : il isole alors les documents avec Landlock. Son image ne crée pas sa clé de preuve : sans elle, il ne signe rien.

**Reste**
- 2.3 : fusion de la PR du plan, puis de la PR A ; ensuite PR B (éditeur en dev).
- Installer l'autoconfiguration de Thunderbird sur l'instance (PR #21 fusionnée).
- Envoi de mail toujours en pause.

---

## 2026-12-13 — Session 18 : mise en service du mail, étapes 1 et 2 (tâche 17)

**Fait** (avec Francis, sur son instance)
- Étape 1 : instance mise à jour avec le mail, redémarrage complet de la machine, tout revient seul.
- `deploy.sh` redémarre un Keycloak plus ancien que Postgres (PR #16, fusionnée).
- Étape 2, réception : DNS du sous-domaine d'essai publié, port 25 redirigé, messages de Gmail reçus et affichés (mise en forme, image, pièce jointe), expéditeur vérifié. Relais refusé aux inconnus.
- Étape 2, envoi direct : messages acceptés par Gmail et par Microsoft 365, SPF, DKIM et DMARC validés par Gmail, nom inverse reconnu, échange chiffré. **Classés en indésirables par les deux.** Aucun réglage en défaut trouvé ; cause probable : réputation d'une adresse de particulier et d'un domaine neuf.
- Francis met l'envoi de côté. La réception d'essai reste ouverte ; le domaine principal ne bouge pas.
- Recette DAVx⁵ sur le téléphone de Francis : agenda et contacts dans les deux sens, révocation comprise (`docs/compat/agenda-contacts.md`). La page « Synchronisation » dit maintenant d'afficher les comptes non Google dans Google Agenda.
- Recette Thunderbird 162 sur l'instance : mail (réception, envoi interne, pièce jointe accentuée, dossiers), agenda et contacts, révocation des deux mots de passe. Réglages du mail saisis à la main.
- Sauvegardes : ménage quotidien en place sur la machine qui les reçoit, avec sa propre clé restic révocable. Exercice réel de restauration par les journaux réussi en 143 s.

**Appris**
- Les entrées mail de Traefik doivent garder leurs vrais ports dans le conteneur : Stalwart reçoit ce numéro et exige une identification hors du 25. Premier message de Gmail refusé (503) pour cette raison.
- Un contrôle du port 25 qui ne lit que la bannière passe au vert quand aucun message n'entre. Il faut aller jusqu'à `RCPT TO`, pour une adresse à soi et pour une adresse étrangère.
- Un CNAME sur `hosts.dav` empêche de publier son MX et son TXT.
- Nom inverse : les serveurs du fournisseur d'accès ne changent pas ensemble, et les caches publics gardent l'ancien nom des heures. Interroger chaque serveur faisant autorité, et plusieurs fois le même résolveur, avant le premier envoi.
- Changer le format d'une sauvegarde casse les scripts de restauration privés, en silence : les rejouer dans la même session. `restic forget --keep-daily` compte les jours qui ont une copie, pas les jours écoulés : préférer `--keep-within-daily`.
- Microsoft 365 : `550 5.4.1 Recipient address rejected: Access denied` veut dire que l'adresse du destinataire n'existe pas, pas que l'expéditeur est refusé.
- `pool.end()` (`pg`) rend la main avant la coupure de ses connexions : l'arrêt du Postgres de test faisait échouer la CI au hasard, tous les tests verts (branche `fix/arret-postgres-de-test`).

**Reste**
- **En pause, à la demande de Francis : l'envoi.** Pour reprendre, un relais (`mail.outbound`, D-73). Comparés le 2026-12-13 : Resend (compte existant ; données aux États-Unis, courrier personnel non prévu clairement, `Message-ID` peut-être réécrit), SMTP2GO (usage personnel admis, serveurs dans l'UE, société néo-zélandaise), Brevo (orienté entreprises), Scaleway (types de pièces jointes limités).
- Étape 4 (migration) bloquée tant que l'envoi n'est pas fiable. Étape 3 terminée : téléphone, Thunderbird, et machine éteinte 55 min (un message de Gmail envoyé pendant l'arrêt est arrivé moins de 10 min après le redémarrage).
- Autoconfiguration de Thunderbird (branche `feat/autoconfig-instance`) : route Traefik privée sur `autoconfig.<domaine>`, deux chemins, et enregistrement dans `dns-records.txt`. Elle avait été écartée parce que seul le port 25 est ouvert sur Internet ; les clients la lisent par le réseau privé, comme l'IMAP (D-82 inchangée). Reste à l'installer : nom ajouté au certificat de Traefik, stack mise à jour, puis DNS.
- `docs/ops/mail.md` à écrire. Copie des sauvegardes hors du site avant la migration.
- Mineur : une image insérée dans le corps apparaît aussi dans la liste des pièces jointes ; les avis de non-remise sont en anglais, avec deux « pièces jointes sans nom ».
- La répétition ne joue pas la mise à jour d'une instance existante.

---

## 2026-12-12 — Session 17 : mail à domicile, réseau et sauvegarde (PR D, tâches 15 et 16)

**Fait** (branche `feat/phase-2.2-mise-en-service`, mode « Native », TDD ; rien n'est ouvert sur Internet, l'instance en service n'est pas touchée)
- D-82 acceptée : mail à domicile, seul le port 25 redirigé, le reste derrière Netbird.
- Entrées TCP par Traefik avec l'adresse réelle du correspondant (PROXY v2), certificat de Traefik copié vers Stalwart, résolveur Unbound (DNSSEC, adresses privées refusées), pare-feu de sortie. Sur l'hôte : `mail-host.sh`.
- Sauvegarde continue : journaux de Postgres vers une autre machine toutes les 5 minutes, copie complète chaque jour, restauration en une commande (`wal-backup.sh`).
- Répétition : un message reçu par Traefik, lu en IMAP, retrouvé après deux restaurations (vidage, puis journaux) avec ses dossiers, ses drapeaux et les mêmes clés DKIM.
- Relecture finale : sept points importants traités, dont deux façons d'avoir des copies réussies et impossibles à restaurer.
- Port 25 sortant ouvert depuis le poste et le serveur (Gmail et Free répondent).

**Appris**
- Stalwart ne relit pas un certificat changé sur le disque : il faut le redémarrer (fait 37). Un résolveur muet retarde le courrier sans le perdre (fait 38).
- `pg_basebackup` réussit même quand Postgres n'archive pas, et la copie ne démarre alors jamais : vérifier `archive_mode` avant de s'y fier.
- La sortie d'un conteneur passe par les journaux de Docker, clé privée comprise : `--log-driver none`.
- Une variable d'environnement est limitée à 128 Kio : passer un gros message par l'entrée standard.
- IMAP : copier « le message 1 » d'un dossier vide répond OK. Un contrôle qui ne compte pas ce qu'il compare peut être vert pour rien.
- La répétition échoue si un programme du poste ouvre un port pendant `deploy.sh` (LocalSend) : le relever avant de chercher un défaut.
- Postgres recréé sous un Keycloak qui tourne : Keycloak garde des connexions mortes et refuse les jetons (HTTP 400 `unauthorized_client`, ou 500). `deploy.sh` redémarre désormais un Keycloak plus ancien que Postgres. La répétition ne pouvait pas le voir : elle démarre toujours les deux ensemble, sans jouer une mise à jour.

**Reste**
- Tâche 17, avec Francis : mise à jour de son instance, essai sur un sous-domaine, nom inverse, délivrabilité, copie hors du site, migration. Sa sauvegarde quotidienne est à adapter (vidage non compressé, `wal/` exclu, étiquettes).
- `ufw` de l'hôte : vérifier qu'il refuse les connexions entrantes par défaut.
- Courriels de Keycloak non branchés (le realm n'en envoie aucun). MTA-STS non publié (443 fermé à Internet).

---

## 2026-12-12 — Session 16 : webmail (PR C, tâches 11 à 14)

**Fait** (branche `feat/phase-2.2-webmail`, mode « Native », TDD)
- Module `email` : façade REST sur Stalwart (dossiers, messages, brouillons, envoi, réponse, transfert, pièces jointes), sans table ni cache.
- Origine de contenu séparée : messages HTML assainis dans un worker, pièces jointes, tickets de 5 minutes ; hôte `content` dans Caddy (dev) et Traefik (`ops:stack`), facultatif sans mail.
- Appli « Mail » : lecture isolée, images distantes bloquées, bandeau si l'expéditeur n'est pas vérifié, rédaction en texte brut avec brouillon automatique. Masquée sur une instance sans origine de contenu.
- Revues `designer` et `securite` : leurs points critiques et importants sont corrigés, avec un test pour chacun.
- Relecture finale de la branche : cinq points corrigés, test d'abord. Un envoi sans réponse claire ne repart plus en double ; quitter une rédaction enregistre d'abord et demande si l'enregistrement échoue ; quitter pendant l'envoi attend son résultat ; un message déjà à la corbeille n'est détruit que sur demande explicite (`permanent=true`) ; la feuille de style des messages Outlook est gardée.

**Appris**
- La CI joue les parcours sur Safari, que le poste ne lançait pas : y penser avant de dire un parcours vert.
- Un worker arrêté après son délai peut encore émettre `error` : sans écouteur permanent, Node arrête tout le processus.
- Une expression rationnelle sur un en-tête reçu se mesure sur 512 Kio : la première version bloquait `core` 35 secondes.
- Stalwart n'ajoute `Authentication-Results` que sur le port 25, au-dessus de ceux de l'expéditeur, sans les retirer. Il admet 512 Kio par en-tête : une liste de 50 messages peut dépasser la réponse JMAP admise.
- Outlook écrit ses styles entre `<!--` et `-->` : DOMPurify jette alors toute la feuille. Elle est maintenant lue et nettoyée à part.
- Touche Entrée dans un champ d'une ligne : le navigateur envoie le formulaire, donc le message.
- `eslint .` dépasse les 2 Gio de tas par défaut de Node : mémoire fixée dans le script.

**Reste**
- Avant la migration (tâche 17) : un message importé de Gmail ou d'Outlook porte l'`Authentication-Results` de son ancien serveur ; vérifier que le bandeau « expéditeur non vérifié » ne s'affiche pas à tort.
- Bordure des champs trop pâle dans toute la suite (1,7:1 pour 3:1 demandé, WCAG 1.4.11) : jeton à corriger dans `packages/ui`.
- PR D : mise en service du mail à domicile ; D-82, plan des tâches 15 à 17 révisé. Vérifié : IPv4 entière. Reste à lever : port 25 sortant encore bloqué par la box (redémarrage attendu), nom inverse à régler.

---

## 2026-12-12 — Session 15 : première instance en service (D-81)

**Fait**
- PR B (#10) et correctif du test des transferts (#11) fusionnés ; images de `main` publiées et signées.
- Instance installée sur un ordinateur dédié chez Francis : pare-feu, SSH par clé, Docker, Netbird, Traefik à elle (certificat par défi DNS, port 443 sur l'adresse Netbird seulement), puis NewGate. Configuration et scripts propres au serveur gardés hors du dépôt.
- Contrôles de surface conformes à `docs/ops/instance.md`.
- Deux arrêts forcés, dont un sans aucune extinction (`sysrq b`) : la stack revient seule en 30 s à 1 min, Postgres récupère, `verify-storage` rend 0 écart, données d'essai présentes.
- Sauvegarde quotidienne restic vers une autre machine, par `rest-server` en ajout seulement (l'instance ne peut pas effacer ses sauvegardes), puis premier exercice de restauration réel réussi (`docs/ops/restauration.md`).

**Appris**
- Un nom DNS interrogé avant d'être créé reste en cache avec la réponse du générique (`*`) pendant tout son TTL : créer l'enregistrement avant de tester.
- Publier un port sur l'adresse Netbird demande `net.ipv4.ip_nonlocal_bind=1` et Docker après Netbird, sinon Traefik peut ne pas démarrer après une coupure.
- Quad9 (`9.9.9.9`) refuse des requêtes venant de France : ne pas l'utiliser comme résolveur du défi DNS.
- Traefik : un routeur en TLS sans résolveur trouve le certificat demandé par un autre routeur.

**Reste**
- Ménage du dépôt de sauvegarde (`forget`, `prune`), à faire depuis la machine qui le reçoit ; copie hors du site.
- Supervision (D-55), recette sur téléphone (DAVx⁵), démarrage au retour du courant (BIOS).
- Puis PR C (webmail).

---

## 2026-12-12 — Session 14 : phase 2.2, mail côté serveur et clients (PR A et B)

**Fait** (plan `docs/plans/2026-12-10-phase-2.2-mail.md`, mode « Native », TDD ; PR A fusionnée, PR B sur `feat/phase-2.2-mail-dev`)
- PR A : décisions D-72 à D-80, faits de Stalwart pour le mail, image avec règles antispam épinglées ; correctif du mot de passe de récupération (#9).
- Monde mail de test (`startMailWorld`) et tâche CI `mail`.
- Plan Stalwart : écoutes 25, 465, 587 et 993, rôle mail, contrôle de l'expéditeur, entrant, antispam.
- Adresses lisibles en alias (`instance.yaml`, `admin mail-addresses`), enregistrements DNS à publier (`admin mail-dns`), autoconfiguration Thunderbird ; en dev, `pnpm dev:mail:addresses`.
- Mots de passe d'application à profils (agenda et contacts, ou mail), page « Synchronisation » complétée.
- Plafonds d'envoi par droit d'usage (`mailSendPerDay`, `mailMaxMessageMb`), suspension immédiate d'un compte (`admin mail-suspend`, `admin mail-resume`).
- Échanges avec un serveur extérieur simulé : DKIM, SPF et DMARC vérifiés par `mailauth`, refus à l'entrée, corpus identique octet pour octet.
- Docs : `docs/dev/mail.md`, `docs/compat/mail.md`, modèle de menace mis à jour.
- Mail de dev aux vrais ports (465, 587, 993), avec un certificat signé par la CA de Caddy : Thunderbird peut se configurer seul.
- Plafond de CPU et de RAM (90 %) sur les commandes lourdes, quota sur chaque conteneur de test (`tools/limits`).

**Appris**
- Voir les faits 15 à 35 de `docs/notes/stalwart-1.2.md`.
- Un secret tiré en base64url peut commencer par « - » ou « _ » : la CLI ou Stalwart le lisent de travers. Hexadécimal pour tout mot de passe passé à Stalwart.
- Une clé DKIM RSA ne tient pas dans une réponse DNS en UDP : un résolveur de test doit aussi répondre en TCP.
- Node 24 ajoute `type` aux réponses de `resolveMx` : la tâche CI `mail` échouait alors que tout passait en Node 22. Lancer les suites avec la version de `.nvmrc` avant de pousser.
- Thunderbird refuse sans message une autoconfiguration dont la CA lui est inconnue, même si l'agenda marche par exception : importer la CA de dev.
- Un test qui attend une durée fixe finit par échouer en CI : attendre un état observable (`drive.int.test.ts`).
- imapflow ne voit les nouveaux messages d'une boîte déjà ouverte qu'après un `NOOP`.

**Reste**
- Francis ouvre la PR B ; CI verte (`check`, `e2e`, `images`, `restore`, `mail`) ; fusion.
- Thunderbird : connexion mail, agenda et contacts faite sur la pile de dev ; finir la grille de `docs/compat/mail.md` (envoi, réception, dossiers, révocation).
- Serveur disponible : un ordinateur chez Francis, pas un VPS. D-72 (VPS, IPv4 fixe, PTR, port 25) est à amender par une nouvelle décision avant la PR D.
- PR C : webmail (tâches 11 à 14). PR D : mise en service, attend le serveur ; la livraison vers une adresse privée n'est pas bloquée avant elle (M7).
- Recette sur téléphone de la 2.1, une fois le serveur en place.

---

## 2026-12-09 — Session 13 : D-71 (réseau dédié Traefik ↔ NewGate)

**Fait** (branche `feat/d-71-reseau-proxy`, TDD ; PR 2.1 fusionnée avant)
- Rendu : `web`, `core`, Keycloak et Stalwart sur le réseau `proxy` (externe, nom dans `instance.yaml`, ex. `newgate-proxy`) au lieu d'`edge` ; plus aucune sortie Internet pour eux.
- `deploy.sh` : refuse un réseau absent ou non interne (avant tout téléchargement) ; après le démarrage, arrête la stack si l'adresse de Traefik manque, si un service de NewGate la porte ou si un conteneur d'une autre stack est sur le réseau.
- `trustedProxies` n'accepte plus qu'une adresse en /32 (celle de Traefik) : un sous-réseau ferait croire `web`.
- Répétition : Traefik sur `edge` (partagé) et `proxy` (interne, `.2` hors de `ip_range`) ; un voisin sur `edge` joint Traefik et aucun des 8 accès directs (noms et adresses), tous ouverts depuis `proxy` ; aucun des 4 services n'a de sortie Internet, Internet étant joint depuis `edge`.
- Revues `securite` et `devops` : adresse de Traefik non réservée (corrigé par `--ip-range` et le contrôle des membres), procédure du serveur complétée, docs de sécurité corrigées (G1, I4, I5 levés ; résidu de `newgate-proxy` vers Stalwart accepté et décrit).
- Corpus : exports réels de Francis anonymisés (`google-export.ics`, `android-export.vcf`), dans la PR 2.1.

**Appris**
- Docker distribue les adresses d'un réseau à partir de `.2` : une adresse fixe doit être hors de `--ip-range`, sinon un conteneur démarré avant la prend.
- Un réseau interne n'est pas choisi comme passerelle : un conteneur sur un réseau normal et un réseau interne publie ses ports et sort par le premier.
- L'hôte (et tout conteneur en réseau hôte) joint les conteneurs d'un réseau interne : le pont a une adresse.

**Reste**
- Pousser la branche ; Francis ouvre la PR ; CI verte (`check`, `e2e`, `images`, `restore`) ; fusion.
- À la mise en service (pas encore de serveur) : créer `newgate-proxy`, y joindre Traefik à `.2`, `trustedProxies` en /32 (`docs/ops/instance.md`, section 1), puis recette sur téléphone.

---

## 2026-12-09 — Session 12 : phase 2.1 (agenda et contacts)

**Fait** (branche `feat/phase-2.1-agenda-contacts` ; plan `docs/plans/2026-12-08-phase-2.1-agenda-contacts.md`, mode « Native », TDD ; registre `.superpowers/sdd/2026-12-08-phase-2.1-agenda-contacts/`)
- Tournée de bases et décisions D-56 à D-70 (D-70 : racines DAV sans barre finale, à valider). Image `newgate-stalwart` sans la partie Enterprise, épinglée et signée (`stalwart.yml`). Faits de Stalwart 1.2 dans `docs/notes/stalwart-1.2.md`.
- Modules `mail` (comptes Stalwart, jetons dérivés, client JMAP gardé, mots de passe d'application limités au DAV), `calendar` (événements, fuseaux, occurrences, import `.ics` idempotent sans invitation) et `contacts` (fiches, recherche, import `.vcf` 2.1/3.0/4.0).
- Web : applis « Agenda » et « Contacts », page « Synchronisation » (mots de passe d'application, réglages DAV).
- `pnpm dav:sync` : synchronisation CalDAV et CardDAV scriptée (tsdav), dans la tâche CI `e2e`.
- Stack de production : Stalwart, émetteur statique des jetons dérivés, hôte `dav`, routes DAV filtrées et limites de taille par Traefik, base et rôle `stalwart`, clé ES256 tirée par `secrets.sh`, plan appliqué par `deploy.sh` en mode récupération, sonde `core admin check-stalwart` (D-69).
- Répétition : 20 événements et 20 contacts par utilisateur, mêmes empreintes après restauration, événement d'après la sauvegarde signalé manquant, mot de passe d'application (connexion par navigateur avec enrôlement d'un TOTP) qui ouvre encore le DAV. Mémoire au repos : 1,36 Go, dont Stalwart 40 à 70 Mio.
- Revue finale (Opus) : aucun critique ; corrigés en TDD : recherches de contacts dans les journaux, Stalwart qui attend son émetteur, sonde D-69 après déploiement, tests T7 et T13. D-71 proposée (voir Reste).
- CI : le délai d'affichage des 2 000 contacts n'est plus mesuré sous jsdom (4,2 s sur la machine de la CI) mais dans Playwright (`apps/web/e2e/contacts.e2e.ts`, environ 1,4 s) ; le test unitaire vérifie une seule requête et 200 liens.
- Corpus : exports réels de Francis (Google Agenda, contacts Android en vCard 2.1) anonymisés dans `tools/compat/calendar/google-export.ics` et `tools/compat/contacts/android-export.vcf` (dates décalées de 364 jours, photo tronquée gardée) ; les originaux restent dans `infra/compose/.local/recette/`.

**Appris**
- Stalwart limite par adresse les requêtes non authentifiées (100 par minute) et celles de `core` y entrent : en production, tous les utilisateurs partageaient cette limite. En dev, `core` arrive par la boucle locale, exemptée, et ne la voyait pas. Correction : réseau `groupware` à sous-réseau fixe, alias propre, `AllowedIp` (fait 13).
- Un conteneur sur deux réseaux communs à un autre peut le joindre par l'un ou l'autre : seul un alias déclaré sur un réseau garantit le chemin.
- `docker push` d'un index multi-plateforme avec attestations échoue avec le magasin containerd : copier de registre à registre (`docker buildx imagetools create`).
- Le realm de production impose un TOTP à la première connexion par navigateur ; un utilisateur enrôlé n'a plus de jeton par mot de passe sans code, et Keycloak refuse un code déjà servi dans la fenêtre.
- Dans le thème de Keycloak, `action` précède `id` sur le formulaire TOTP : ne pas dépendre de l'ordre des attributs.
- Stalwart borne lui-même l'expansion d'une série `FREQ=SECONDLY` sans fin (fait 14).
- WebKit de Playwright ne démarre pas sur ce poste (bibliothèques système absentes) : un test `e2e` en échec local, sans lien avec le code.

**Reste**
- PR ouverte, CI verte (`check`, `e2e`, `images`, `restore`, `stalwart`) : fusion par Francis.
- D-70 et D-71 acceptées (2026-12-09). **D-71 à appliquer** (réseau dédié Traefik ↔ NewGate) avant la mise en service de la 2.1 : modification de la stack Traefik du serveur.
- Mise en service, puis recette sur le téléphone de Francis : DAVx⁵ avec un mot de passe d'application, import de l'export Google Agenda et de l'export `.vcf` Android depuis le téléphone (déjà vérifiés par les tests du corpus) ; grille de `docs/compat/agenda-contacts.md` (Thunderbird compris) ; captures DAVx⁵ et exports réels.
- Mineurs de la revue finale, reportés au backlog (`docs/produit/backlog.md`).

---

## 2026-12-08 — Session 11 : phase 1.2 (instance personnelle)

**Fait** (branche `feat/phase-1.2-instance` ; plan `docs/plans/2026-12-08-phase-1.2-instance-personnelle.md`, exécuté en mode « Native » : une tâche après l'autre, en TDD)
- Décisions D-49 à D-55 (D-54, images arm64, reportée : l'hôte envisagé est amd64). Modèle de menace `docs/securite/instance.md`.
- Configuration d'instance (`tools/ops/instance.ts`, exemple fictif `infra/instance.example/`), hors du dépôt public.
- Interface : configuration lue au démarrage du conteneur `web` (D-50), une seule image.
- `core` : limitation de débit par IP avant l'authentification et par utilisateur, sémaphore des transferts, débit minimal, `connection: close` sur un corps non lu ; l'interface respecte `Retry-After` (D-51).
- `core admin <bootstrap|migrate|create-bucket|create-tenant|verify-storage>`.
- `pnpm ops:stack` : vérification `cosign` liée au commit, puis rendu de la stack au modèle `/srv/stacks` (compose durci, réseaux internes, realm de production avec OTP obligatoire, `secrets.sh`, `deploy.sh`, README) (D-53). Découverte OIDC de `core` par le réseau interne.
- `pnpm ops:rehearse` et tâche CI `restore` : déploiement, 40 fichiers, écart provoqué, sauvegarde (`pg_dumpall`, `fs.meta.save`, restic), machine vierge, restauration, contrôles. `publish` l'attend (D-52). `docs/ops/restauration.md`, `docs/ops/instance.md`.
- Mobile : projets Playwright `mobile-chrome`, `mobile-safari` (CI) et `reflow-320` ; corrections de mise en page revues par l'agent `designer`.
- Revues `securite` et `devops` à chaque tâche sensible, intégrées.
- Le domaine réel était entré dans le plan : historique de la branche réécrit avant la première poussée.
- Revue finale de toute la branche (Opus) : aucun constat critique ; corrigés en TDD : délais du client S3 réellement appliqués (`throwOnRequestTimeout`, `socketTimeout`), services joints par leur `container_name` (`edge` est partagé avec les autres stacks), `create-tenant` trouve une organisation par son seul alias (et `kcadm create -i` dans le README), contrôle des ports de `deploy.sh` sans faux arrêt (boucle locale ignorée, `ss` en échec = échec).

**Appris**
- Keycloak 26.8 répond `UP` sur `/health/ready` avant la fin de l'import du realm (503 entre-temps) : sonder la découverte du realm.
- Le maître SeaweedFS 4.56 peut mettre 2 minutes à être élu ; S3 répond avant mais les écritures échouent. Sous charge, SeaweedFS dépasse 256 Mio.
- `kc.sh bootstrap-admin` dans le conteneur Keycloak en marche : conflit sur le port 9000 et second Java tué par la limite de mémoire. Le lancer dans un conteneur ponctuel de la même image.
- L'API d'administration de Keycloak 26.8 exige la portée `kc-admin-api` ; les organisations ont leurs propres rôles (`query-organizations`, `view-organizations`).
- `sort` et `comm` suivent la locale : forcer `LC_ALL=C` dans les scripts qui comparent des listes.
- Docker Hub limite les accès anonymes à 100 requêtes par heure : les relevés d'empreintes comptent.
- Mémoire au repos de la stack : environ 1,25 Go (Keycloak 573 Mio, SeaweedFS ~400 Mio).
- `@smithy/node-http-handler` : `requestTimeout` sans `throwOnRequestTimeout` n'écrit qu'un avertissement ; `socketTimeout` est le vrai délai d'inactivité.
- La recherche d'organisations de Keycloak porte sur le nom et le domaine, jamais sur l'alias.
- Sur un réseau Docker partagé entre stacks, le nom court d'un service peut désigner le conteneur d'un voisin.

**Reste**
- PR, CI verte (`check`, `e2e`, `images`, `restore`) ; Francis ajoute `restore` aux tâches requises de `main`, puis fusionne.
- Mise en service sur le serveur (`docs/ops/instance.md`) : Traefik (version ≥ 3.1, `readTimeout`, `tls13`), DNS, rendu, installation, sauvegarde, Kuma, compte et tenant (début du J1), premier exercice de restauration réel.
- Reportés (registre de la branche, revue finale) : secrets par fichier plutôt que par l'environnement, réseau `newgate-proxy` dédié, uid dédié, propriétaires root non répétés, `fs.meta.load` non exercé, fermeture du lanceur par Échap, échéance par transfert et plafond par tenant avant l'ouverture publique.
- Mineurs de la revue finale, reportés : `web-entrypoint.sh` à durcir contre les valeurs multilignes ; `trustedProxies` non vide exigé avec le profil `traefik` ; place de retrait indexée sur le /64 ; `/health/ready` sans limite depuis l'extérieur ; `create-tenant` qui réécrit sans avertir un membre d'un autre tenant ; worker non exercé par la répétition.

---

## 2026-12-08 — Session 10 : phase 1.1 (Fichiers)

**Fait** (branche `feat/phase-1.1-fichiers` ; plan `docs/plans/2026-12-08-phase-1.1-fichiers.md`)
- Décisions D-42 à D-48 : chemin des octets, droits du drive, données, quota, téléchargement, droits d'usage, effacement des contenus. Modèle de menace `docs/securite/drive.md`.
- Module `drive` (couche 4, schéma et rôle `ng_drive`, RLS forcée, clés étrangères composites) :
  - arborescence : CTE récursives, verrou consultatif par racine, profondeur 64, cycles refusés ;
  - noms : NFC, règles Windows, unicité sans casse ;
  - corbeille : restauration au parent d'origine ou à la racine, suffixe `nom (2).ext` en cas de conflit ;
  - téléversement en deux temps, en flux vers S3, avec quota réservé et SHA-256 au passage ;
  - téléchargement par ticket court (5 min, 32 usages), en flux, avec `Range` ;
  - vidage de la corbeille, puis effacement S3 par le worker (`drive.blobs.discarded`, premier gestionnaire réel).
- `core` : routes `/api/v1/drive/*`, ticket masqué dans le journal des requêtes, configuration S3, sondes. `worker` : gestionnaire d'effacement. Pile de dev : bucket, Caddy (taille et flux du contenu), contrôle `drive upload and download`.
- `@newgate/ui` : `Breadcrumb`, `FileList`, `Dialog` (`<dialog>` natif), `Progress`, `QuotaMeter`, `DropZone`, `LiveRegionProvider`, `VisuallyHidden`, bouton `danger`.
- `apps/web` : appli « Fichiers » (`/drive`, `/drive/$folderId`, `/drive/trash`, chargées à la demande), file de téléversement (3 envois, fichiers déjà présents sautés), lecture complète d'un dossier déposé, entrée dans le lanceur. Revue de l'agent `designer` intégrée.
- E2E `drive.e2e.ts` : vert sur Chromium et Firefox en local ; WebKit tourne dans la CI (bibliothèques système absentes ici).
- Revue finale (opus) : 5 constats importants et 2 mineurs regradés, tous corrigés avec un test d'abord : deux `PUT` simultanés qui effaçaient le contenu d'un fichier acquitté, corbeille de plus de 65 535 fichiers, index manquant (vidage quadratique), dossiers de plus de 500 sous-dossiers, focus perdu dans deux dialogues, fichier créé au niveau 65, `HEAD` qui lisait tout l'objet S3.

**Appris**
- Firefox (moteur actuel) plante quand axe parcourt une `<section>` nommée par `aria-labelledby` : nommer la section par `aria-label`.
- Chrome rend les entrées d'un dossier déposé par lots de 100 : relire `readEntries` jusqu'à un lot vide.
- Un `<input webkitdirectory>` ne transmet pas les dossiers vides ; seul le glisser-déposer les voit.
- `inject` de Fastify ajoute `Content-Length` à un corps `Buffer` : pour tester l'absence de longueur, envoyer un flux.
- Le type des paramètres de TanStack Router devient circulaire (`any`) dans un fichier que le routeur importe.

**Reste à faire**
1. Pousser la branche, ouvrir la PR, CI verte (`check`, `e2e` avec WebKit, `images`) ; Francis fusionne. Puis marquer 1.1 ✅ dans `docs/plans/phase-1.md`.
2. Faire valider les valeurs de `maxFileSizeMb` (agent `produit`).
3. Reportés de la revue designer : annuler ou réessayer un fichier dans la file, jalons d'annonce pendant un long lot, emplacement d'origine dans la corbeille.
4. Sémaphore global des transferts dans `core` (1.2), file des événements en échec (A2, 1.3), purge automatique de la corbeille (1.3).
5. Mineurs reportés de la revue finale 1.1 :
   - la file de téléversement n'est jamais purgée et se recopie à chaque progression (lent sur 10 000 fichiers) ;
   - une session n'est pas annulée après un échec côté client avant réception (quota réservé 1 h) ;
   - une entrée illisible dans un dossier déposé fait échouer tout le dépôt ; un dossier au nom invalide fait échouer tout le lot, sans dire lequel ;
   - `CONIN$`, `CONOUT$` et `CON .txt` passent le contrôle des noms Windows.

---

## 2026-12-07 — Session 9 : phase 0.6 (CI/CD, images signées, dépôt public)

**Fait** (branche `feat/phase-0.6-ci`, PR n° 1 sur https://github.com/Progress-cmd/newgate ; plan `docs/plans/2026-12-07-phase-0.6-ci.md`)
- Décisions D-40 (intégration continue) et D-41 (images et publication).
- Syntaxe TypeScript effaçable (`erasableSyntaxOnly`) : `core` et `worker` démarrent par `node` sans `tsx` (test `tools/runtime`).
- Images :
  - `infra/docker/node-app.Dockerfile` (`core`, `worker`) et `web.Dockerfile` (Caddy, CSP stricte émise par `apps/web/emit-csp.ts`, en-têtes de production, y compris sur les erreurs) ;
  - `.dockerignore` en liste d'autorisation ;
  - `pnpm images:build` et `pnpm images:check` (15 contrôles : non-root, chemins interdits, démarrage, en-têtes, repli SPA, cache).
- `.github/workflows/ci.yml` :
  - tâches `check`, `e2e`, `images`, puis `publish` (GHCR, SBOM `syft`, signature et attestation `cosign` sans clé) et `mirror` (Codeberg) sur `main` ;
  - Dependabot pour les actions et les images de base ;
  - `tools/ci/workflows.test.ts` et `zizmor` dans `pnpm security`.
- `docs/dev/ci.md` : tâches, réglages GitHub, miroir, vérification des signatures.
- Revue finale de la branche : le constat critique (Playwright introuvable à la racine dans `e2e`), l'important (en-têtes absents des erreurs de l'image `web`, 404 en cache immuable) et trois mineurs sont corrigés.
- `pnpm e2e` relancé sur la version construite : 9 parcours sur 9. Cela valide aussi les correctifs de la 0.5.
- Historique réécrit avant publication : adresse `noreply` de GitHub pour l'auteur, le committer et les `Signed-off-by`. Sauvegarde dans `.git/sauvegarde-avant-noreply.bundle`, à supprimer après fusion. Dépôt public, `origin` en SSH.
- `CLAUDE.md` : désormais, fin de phase = PR, CI verte, puis fusion par Francis sur GitHub.

**Appris**
- `pnpm install --filter "pkg..."` suit aussi les `devDependencies` des paquets du dépôt : il faut `--filter-prod`, sinon Testcontainers entre dans l'image.
- Node refuse d'effacer les types sous `node_modules`. Les paquets du dépôt passent par des liens symboliques résolus hors de `node_modules`, donc ça marche ; avec `pnpm deploy`, non.
- Caddy rend différé tout bloc `header` qui contient une suppression (`-Server`). Un bloc différé n'est pas appliqué aux réponses d'erreur : séparer les en-têtes de sécurité, et traiter les erreurs dans `handle_errors`.
- `docker run -v fichier:…` crée un **dossier** root si le fichier n'existe pas. Utiliser `--mount type=bind`, qui échoue proprement.
- `--tmpfs /tmp` n'est pas inscriptible par un utilisateur non-root sans `mode=1777`.
- Dependabot ne suit pas une image déclarée dans un `ARG` : écrire `FROM image@sha256:…`.
- Codeberg déconseille les miroirs « pull » : c'est GitHub qui pousse.

**Reste à faire**
1. Passer la PR n° 1 au vert sur GitHub, puis Francis la fusionne. Réglages dans `docs/dev/ci.md` : protection de `main`, environnements `release` et `mirror`, paquets GHCR publics, miroir Codeberg facultatif. Au premier push sur `main`, vérifier la signature (`cosign verify`).
2. Phase 1 (premières applis) : plan à écrire (agents `produit` puis `architecte`).
3. Avant toute exposition publique : limitation de débit (A1), BFF (W1), Caddy de bord.
4. Faire valider les valeurs des offres (agent `produit`).
5. Mineurs reportés de la revue 0.6 :
   - l'image `web` publiée vise l'émetteur de dev ;
   - l'essai local de `images:publish` échoue au SBOM ;
   - `tsconfig.web.json` sans `erasableSyntaxOnly` ;
   - le vérificateur de workflows est contournable (`&&`, `if` par sous-chaîne) ;
   - `:main` est poussée avant la signature ;
   - le chemin `playwright-report` n'est jamais produit ;
   - la doc de vérification ne précise pas cosign ≥ v3.
6. Mineurs reportés des revues 0.4 et 0.5 (voir session 8).

---

## 2026-12-07 — Session 8 : phase 0.5 (apps/web et packages/ui)

**Fait** (branche `feat/phase-0.5-web` ; plan `docs/plans/2026-12-07-phase-0.5-web.md`)
- Décisions D-37 (interface web), D-38 (authentification de la SPA : jetons en mémoire, restauration silencieuse, BFF reporté) et D-39 (Caddy en réseau hôte en dev).
- `@newgate/ui` : jetons CSS (thèmes clair et sombre, contraste AA testé), thème Tailwind 4, `Button`, `Menu`, `SkipLink`, `Spinner`, `Alert` ; tests de composants avec axe.
- `apps/web` : Vite 8, React 19, TanStack Router et Query, i18next FR/EN ; accueil public, shell (lanceur vide, menu de compte, langue, déconnexion), page `/source`, page introuvable ; client API validé par contrat ; erreurs traduites selon leur type RFC 9457.
- Connexion OIDC + PKCE (`oidc-client-ts`) : jetons en mémoire, restauration par iframe `prompt=none`, renouvellement avec rotation, un seul renouvellement sur 401.
- CSP stricte en preview (`apps/web/csp.ts`), assouplie en dev pour le rechargement à chaud.
- Pile de dev : Caddy en réseau hôte, `https://newgate.localhost/api/*` → `core`, le reste → Vite ; realm en FR/EN avec rotation des jetons de rafraîchissement ; `dev:infra:check` passe à 17 vérifications ; `pnpm dev:web`.
- `pnpm e2e` : 9 parcours Playwright (connexion d'Alice et de Bob, jetons hors du stockage, rechargement, langue, clavier seul jusqu'à la déconnexion, retour d'erreur, page source), axe sans violation, échec sur toute violation de CSP.
- Modèle de menace : `docs/securite/interface-web.md`.
- `.env` local (ignoré par git) avec les identifiants de la pile de dev, à la demande de Francis.
- Revue finale de la branche, correctifs :
  - session refusée ou expirée : état terminal (jetons et minuteurs oubliés). Avant, le shell revenait toutes les 4 minutes pour un compte que l'API refuse ; message distinct « compte non autorisé » ;
  - renouvellement unique : deux 401 simultanés ne présentent plus deux fois le même jeton de rafraîchissement (refusé par la rotation) ;
  - stockage du navigateur bloqué : repli en mémoire au lieu d'une page blanche ;
  - élément de menu actif en couleurs d'accent (focus visible) ;
  - Radix sans exception au délai de publication de pnpm (voir Appris) ;
  - arrêt clair des E2E si `pnpm dev:web` occupe le port 5173.

  Huit points mineurs reportés (voir Reste à faire).
- Limite : après ces correctifs, `pnpm e2e` n'a pas été relancé sur la version construite, car le port 5173 était occupé par `pnpm dev:web`. Les parcours de connexion passent contre le serveur de dev avec le code corrigé, et `pnpm check` est vert. À relancer : arrêter `pnpm dev:web`, puis `pnpm e2e`.

**Appris**
- La sonde `new Function` de Zod 4 déclenche une violation de CSP même rattrapée : `z.config({ jitless: true })`.
- Le menu modal de Radix injecte une balise `<style>` (blocage du défilement) : refusée par `style-src 'self'`, d'où un menu non modal.
- Avec les organisations activées, Keycloak demande l'identifiant puis le mot de passe sur deux écrans.
- `eslint-plugin-jsx-a11y` 6.10 fonctionne avec ESLint 10 malgré sa dépendance paire (vérifié par une sonde).
- pnpm 12 demande l'autorisation d'installer les « skills » d'agent livrées par certains paquets (`@tanstack/react-router`) : refusée.
- `pnpm add paquet@version` avec une version plus jeune que le délai minimal (24 h) l'ajoute **sans prévenir** à `minimumReleaseAgeExclude`. Relire `pnpm-workspace.yaml` après chaque ajout ; préférer une version plus ancienne.
- Une interception Playwright (`context.route`) casse les appels de la page vers Keycloak (certificat de dev) : pas de contournement possible par ce moyen.

**Reste à faire**
1. Phase 0.6 : CI/CD (dont `pnpm e2e`), dépôt GitHub (+ Codeberg), images signées, SBOM, en-têtes de production par Caddy (CSP stricte), limitation de débit (A1).
2. URL du dépôt public dans `VITE_NEWGATE_SOURCE_URL` dès sa création.
3. Faire valider les valeurs des offres (agent `produit`).
4. BFF (W1) à réexaminer avant l'ouverture publique.
5. Points mineurs reportés des revues 0.4 et 0.5. Pour 0.5 :
   - E2E de déconnexion : attendre la requête `end_session` avant le rechargement ;
   - aucun écouteur `accessTokenExpired` (W4) ;
   - erreur de `signoutRedirect` (et de `signinRedirect`) non rattrapée ;
   - lien `<noscript>` circulaire vers `/source`, phrase anglaise sans `lang="en"` ;
   - `completeLogin` modifie l'URL hors de l'historique du routeur ;
   - `build.test.ts` code en dur l'émetteur ;
   - `NEWGATE_HTTPS_PORT` ≠ 443 incomplet (émetteur `VITE_`, URL Playwright) ;
   - classement `invalid_state` dépendant du texte des erreurs d'`oidc-client-ts`.

---

## 2026-12-07 — Session 7 : phase 0.4 (apps/core et apps/worker)

**Fait** (branche `feat/phase-0.4-apps`, fusionnée dans `main` ; plan `docs/plans/2026-12-07-phase-0.4-core-worker.md`)
- Décisions D-35 (API `core` : jetons, routes authentifiées par défaut, compte créé à la première requête, erreurs RFC 9457) et D-36 (worker : lots, au moins une fois, pas encore de file des événements en échec).
- `@newgate/platform/http` : vérification des jetons (jose), erreurs `application/problem+json`, authentification Fastify par défaut. `parseModuleList`, `moduleDatabaseUrls`, `ModuleDatabase.ping`.
- `identity` : `ensureUser` et `GET /api/v1/me` (compte, tenant, droits d'usage ; ni `sub` Keycloak ni nom d'offre).
- `apps/core` : assemblage des modules (`NEWGATE_MODULES`), OpenAPI 3.1 (`/api/v1/openapi.json`), `/health/live` et `/health/ready`, arrêt propre.
- `apps/worker` : relais par module, gestionnaires par type d'événement, nouvelle tentative après le bail, arrêt propre.
- Keycloak : attribut `newgate_tenant_id` réservé aux administrateurs, mappers `tenant_id` et audience `newgate-api`. `pnpm db:seed`, `pnpm dev:realm:reset`, `pnpm dev:core`, `pnpm dev:worker`. `dev:infra:check` passe à 16 vérifications, dont `/me` de bout en bout pour Alice et Bob.
- Modèle de menace de l'API : `docs/securite/api-core.md`.
- Revue finale de la branche, trois correctifs :
  - premières requêtes simultanées sur un tenant personnel : plus de 403 « limite de membres » pour son propre propriétaire ;
  - profil Keycloak hors des limites de `identity` (nom long ou vide, e-mail IDN) : plus d'erreur 500 ;
  - délais de connexion et de requête sur les pools : une base qui ne répond pas ne bloque plus le worker ni `/health/ready`.

  Sept points mineurs reportés.

**Appris**
- Dans Keycloak, la recherche `exact` des organisations porte sur le nom, pas sur l'alias.
- Définir `clientScopes` dans un realm importé supprime les portées par défaut : les mappers sont posés sur les clients.
- Avec le type pino complet, une instance Fastify n'est assignable à aucune signature commune : le logger est passé en `FastifyBaseLogger`.
- Si l'attribut de tenant devenait modifiable par l'utilisateur, `identity` bloquerait quand même un compte existant (409) : défense en profondeur vérifiée par mutation.

**Reste à faire**
1. Phase 0.5 (`apps/web`) : shell React, OIDC + PKCE, `packages/ui`, i18n, lien « Code source » ; routage `/api` par Caddy.
2. Faire valider les valeurs des offres (agent `produit`).
3. Dépôt GitHub (+ Codeberg) avant 0.6 ; limitation de débit de l'API (A1) avant toute exposition.
4. Points mineurs reportés de la revue 0.4 : erreurs d'URL mal formée hors RFC 9457, journal des 500 (sqlState, pile), OpenAPI des réponses d'erreur de `/me`, `NEWGATE_MODULES` vide, tests à rendre indépendants de l'ordre, pagination des membres dans `db:seed`.

---

## 2026-12-07 — Session 6 : phase 0.3 (modules socle)

**Fait** (branche `feat/phase-0.3-modules-socle`, fusionnée dans `main` ; plan `docs/plans/2026-12-07-phase-0.3-modules-socle.md`)
- Décisions D-30 à D-34 acceptées : tenant dans le jeton, outbox par module, catalogue des offres dans le code, `authz` v1 en SQL récursif, migrations de données en TypeScript.
- `@newgate/platform` : `newId()` (UUIDv7), `@newgate/platform/testing` (`startModuleTestDatabase`), outbox par module (`publishEvent`, `createOutboxRelay`) avec rôle relais `ngr_<module>` limité à cette table.
- Modules `tenancy` (tenants, offres provisoires, droits d'usage), `identity` (utilisateurs liés à Keycloak, groupes, limite de membres), `authz` (relations, héritage, groupes imbriqués, `check`, `listObjects`). Chacun testé sur deux tenants : un objet d'un autre tenant est introuvable.
- `pnpm db:migrate` installe les modules dans la pile de dev ; `dev:infra:check` le vérifie (12 vérifications).
- Revue finale de la branche : le contrôle d'état après migration vérifie aussi les privilèges des rôles `ng_*` et `ngr_*` (un `GRANT` en SQL dynamique ne peut plus ouvrir les tables d'un module à un autre). Neuf points mineurs reportés (pagination de `listObjects` et `listGroups`, perte silencieuse au-delà de 16 niveaux, bail non vérifié par `ack`, etc.).
- Avant la phase : correction du realm (les utilisateurs importés n'avaient pas le rôle par défaut : l'espace compte d'Alice affichait une erreur) ; montages Docker périmés après un changement de branche (doc de dépannage).

**Appris**
- Un utilisateur importé avec un realm Keycloak ne reçoit pas `default-roles-<realm>` : il faut le lister dans `realmRoles`.
- Changer de branche git peut supprimer puis recréer un dossier monté dans un conteneur : le conteneur garde l'ancien. Recréer les conteneurs.
- Les fonctions de `pg_catalog` (dont `pg_advisory_xact_lock`) restent exécutables par les rôles de module : seul `set_config` a été retiré.

**Reste à faire**
1. Phase 0.4 (`apps/core`, `apps/worker`) : validation JWT, claim `tenant_id` dans Keycloak (D-30), worker qui lit les outbox.
2. Faire valider les valeurs des offres (agent `produit`).
3. Lien « Code source » de la page d'attente et dépôt GitHub (+ Codeberg) avant 0.6.

---

## 2026-12-07 — Session 5 : phase 0.2 (infra de dev)

**Fait** (branche `feat/phase-0.2-infra-dev`, fusionnée dans `main` ; plan `docs/plans/2026-12-07-phase-0.2-infra-dev.md`)
- Base durcie dans `@newgate/platform` :
  - `bootstrapDatabase` : seul usage du superutilisateur ; crée `newgate_owner` (propriétaire, ni `SUPERUSER` ni `BYPASSRLS`) et `newgate_backup` (lecture seule, `BYPASSRLS`) ;
  - mots de passe des rôles envoyés uniquement en vérificateur SCRAM-SHA-256 calculé côté client ;
  - `provisionModule` tourne en `newgate_owner` et refuse un rôle de module aux attributs dangereux ;
  - `lintMigration` : toutes les migrations sont contrôlées avant la première exécution (transactions, `search_path`, `security definer`, vues sans `security_invoker`, droits, affaiblissement de la RLS).
  - après chaque migration, contrôle de l'état réel de la base (RLS forcée, politiques, `SECURITY DEFINER`, vues, règles, appartenances des rôles `ng_*`) : couvre le SQL dynamique ;
  - les rôles de module reçoivent `EXECUTE` sur les fonctions de leur schéma.
  - Points M2, M4, F1 et R4 traités (`docs/securite/socle-base-de-donnees.md`).
- Pile Docker de dev (`infra/compose/dev.yml`) : Postgres 18, Valkey, SeaweedFS (S3), Keycloak, Caddy (HTTPS, CA interne), Mailpit. `pnpm dev:infra`, `pnpm dev:infra:check` (10 vérifications), `pnpm dev:infra:down`.
- Realm Keycloak `newgate` : organisations `acme` et `globex`, `alice@acme.test` et `bob@globex.test` ; le jeton porte le claim `organization`.
- Doc : `docs/dev/environnement.md`, README « Démarrer ».
- Corrigé au passage : le contrôle des frontières excluait `node_modules`, donc un import npm résolu dans `domain/` n'était pas détecté.

**Appris**
- `newgate_owner` possède les tables des modules : sans superutilisateur, il pourrait tout de même retirer la RLS forcée. La frontière tient grâce au contrôle d'état après migration, pas au rôle seul (revue finale).
- Un rôle `CREATEROLE` non superutilisateur ne peut pas écrire `NOSUPERUSER` ou `NOBYPASSRLS` dans un `ALTER ROLE` : on laisse les valeurs par défaut et on vérifie `pg_roles` ensuite.
- Keycloak derrière Caddy : sans `KC_HOSTNAME`, l'issuer vient des en-têtes `X-Forwarded-*` (`KC_PROXY_HEADERS=xforwarded`), ce qui garde un port HTTPS configurable.
- L'image Keycloak n'a ni curl ni wget : healthcheck par `/dev/tcp` sur le port de gestion 9000.
- `--import-realm` ignore un realm existant : pour réimporter, remettre la pile à zéro.

**Reste à faire**
1. ~~Fusionner `feat/phase-0.2-infra-dev` dans `main`~~ : fait, `pnpm check` vert sur `main` après fusion.
2. Phase 0.3 (modules socle `tenancy`, `identity`, `authz`, outbox) : écrire le plan. Y décider des migrations de données (M5 : une migration SQL de données ne touche aucune ligne sous RLS forcée).
3. Lien « Code source » de la page d'attente : mettre l'URL du dépôt public dès sa création.
4. Créer le dépôt GitHub (+ miroir Codeberg) avant la phase 0.6, activer le signalement privé de vulnérabilités.

---

## 2026-12-07 — Sessions 3-4 : décisions D-26 à D-29 et phase 0.1 (socle)

**Fait**
- Décisions : modules distincts sur socle commun (D-26), priorités compatibilité et sécurité (D-27), fichiers Office édités via WOPI et module `pages` (D-28), TypeScript 6.0 (D-29), recherche de marque (D-25).
- Phase 0.1 exécutée sur la branche `feat/phase-0.1-socle` (plan : `docs/plans/2026-12-07-phase-0.1-socle.md`) :
  - outillage : pnpm 12, TypeScript 6.0.3, ESLint 10, Prettier, Vitest 5, Turborepo ;
  - contrôles : frontières de modules (`pnpm boundaries`), licences (`pnpm licenses:check`), secrets, vulnérabilités et analyse statique (`pnpm security`, via gitleaks, osv-scanner et Semgrep dans Docker) ;
  - `@newgate/platform` : configuration validée, logs masqués, schéma et rôle par module, migrations, `withTenant` (RLS forcée) ;
  - `@newgate/testing` : Postgres 18 via Testcontainers, `assertRlsCoverage` ;
  - **`pnpm check`** lance tout.
- Revue de l'agent `securite` : 3 défauts élevés corrigés, chacun avec un test (changement de tenant par injection de `set_config`, référence de transaction réutilisée, historique des migrations modifiable), ainsi que noms réservés et tables temporaires. Points restants : `docs/securite/socle-base-de-donnees.md`.

**Appris**
- pnpm 12 bloque les scripts d'installation : on les autorise au cas par cas dans `pnpm-workspace.yaml` (`allowBuilds`).
- drizzle enveloppe les erreurs Postgres (`Failed query: …`) : dans les tests, vérifier `error.cause`.
- `pg` n'utilise le protocole étendu que s'il y a des paramètres : on l'impose (`queryMode: 'extended'`).
- `tsconfig` hérité à travers un lien de paquet : Vitest résout `../../` depuis `node_modules`. La base est donc dans `packages/config`.

**Reste à faire**
1. ~~Fusionner `feat/phase-0.1-socle` dans `main`~~ : fait, `pnpm check` vert sur `main` après fusion.
2. Phase 0.2 (infra de dev) : écrire le plan, puis traiter le rôle d'administration non superutilisateur, le SCRAM côté client (M2, M4) et le droit `set_config` du rôle de sauvegarde (R4).
3. Créer le dépôt GitHub (+ miroir Codeberg) avant la phase 0.6, activer le signalement privé de vulnérabilités.

---

## 2026-12-07 — Session 2 : décisions et architecture

**Réponses de Francis**
- Modèle économique flou, mais avec un accès gratuit → freemium (D-19), avec l'anti-abus dans l'architecture (D-22).
- TypeScript accepté, y compris côté serveur (D-03).
- Chat : « partir bien et fort » → Matrix (D-11).
- GitHub, avec miroir Codeberg (D-17).
- Marque : incertain → « NewGate » reste un nom de code (D-25).

**Fait**
- `docs/02-architecture.md` réécrit (v1 acceptée) : apps `web/core/realtime/worker` (`collab` renommé `realtime`), tenants `personal`/`organization`, offres et droits d'usage, Keycloak un seul realm + Organizations, modules en 8 couches, cycle d'une requête (JWT → RLS → authz → outbox), modèle de droits Zanzibar dans Postgres, Matrix, déploiement.
- `docs/decisions.md` : D-01 à D-25, la plupart acceptées.
- `git init`, squelette du monorepo (README par dossier), `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, LICENSE AGPL-3.0, SECURITY.md, CONTRIBUTING.md (DCO), backlog produit.

**Appris**
- Versions du registre npm (déc. 2026) : pnpm 12.26.0, turbo 2.11.14, typescript 7.0.2 (compilateur natif en Go : vérifier la compatibilité de typescript-eslint et des outils avant de l'adopter, sinon rester en 6.x).
- Node installé sur le poste : 22.23 ; le projet vise Node 24 LTS (`.nvmrc`), à installer (fnm ou nvm).
- Matrix : Element X exige MAS (Matrix Authentication Service) pour l'OIDC avec Synapse ; Tuwunel a un serveur OIDC intégré compatible Keycloak.
- Risque de marque : Netgate (éditeur réseau et sécurité, marques déposées) est proche de « NewGate » ; une demande « NEWGATE » est en cours aux États-Unis (logiciels de paiement et SaaS).

**Reste à faire / prochaine session**
1. Francis : recherche d'antériorité de la marque (data.inpi.fr, TMview, classes 9, 38, 42) ; décider de la réutilisation du code de La Suite numérique.
2. Installer Node 24 et activer pnpm via corepack.
3. Phase 0, dans l'ordre : outillage (TypeScript, ESLint, Prettier, Vitest, dependency-cruiser) → `packages/platform` → `infra/compose/dev.yml` → modules `tenancy`, `identity`, `authz` avec tests d'isolation → `apps/core` → `apps/web` (shell + login OIDC) → CI GitHub + miroir Codeberg.

---

## 2026-12-07 — Session 1 : étude initiale

**Fait**
- Étude technique : `docs/01-etude-technique.md` (stratégie, à faire / à ne pas faire, briques, stack, sécurité, juridique, IA, feuille de route).
- Architecture et rangement du dépôt : `docs/02-architecture.md`.
- Registre des décisions : `docs/decisions.md` (D-01 à D-18, toutes « Proposées » ou « Ouvertes »).
- 8 agents IA spécialisés dans `.claude/agents/` : architecte, securite, juridique, designer, qa, devops, produit, protocoles.
- `CLAUDE.md` à la racine (mémoire projet).

**Faits vérifiés pendant la recherche (déc. 2026)**
- MinIO Community : maintenance depuis déc. 2025, dépôt archivé début 2026 → SeaweedFS ou Garage.
- Stalwart 1.0 stable le 26/10/2026 (migration obligatoire depuis 0.x).
- Euro-Office : fork d'OnlyOffice (Nextcloud, IONOS, Proton), première version sortie en 2026, litige AGPL avec OnlyOffice.
- Zitadel en AGPL depuis la v3 (2025) ; Keycloak reste Apache-2.0.
- LiveKit server en Apache-2.0, E2EE disponible en auto-hébergé.
- CRA : signalement des vulnérabilités depuis le 11/09/2026 pour les fabricants ; stewards open source probablement le 11/12/2027 (à confirmer).
- La Suite numérique (DINUM) : Docs = Django + Next.js + BlockNote + Yjs ; Visio sur LiveKit ; code MIT/AGPL.

**Reste à faire / prochaine session**
1. Francis valide ou modifie les décisions D-01 à D-18 (surtout D-02 licence, D-03 stack, D-11 chat, D-17 forge) et répond aux questions ouvertes de l'étude (§10).
2. `git init` + premier commit.
3. Vérifier la marque « NewGate » (INPI/EUIPO) et les noms de domaine.
4. Phase 0 : scaffolding du monorepo, CI, Docker Compose de dev, module tenancy/identity/authz, shell web.
