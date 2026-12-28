# Modifier les fichiers texte et Markdown

**Demande de Francis, 2026-12-28.** Accepté par Francis le même jour (D-129), avec les choix proposés. Suite de l'aperçu (D-127) et des versions (D-87).

## Ce que ça donne

- **« Modifier »** sur un fichier texte, dans son menu et dans l'aperçu. Cela vaut pour tout ce que l'aperçu montre comme du texte : `.txt`, `.md`, `.csv`, `.json`, `.yaml`, `.conf`, un script, la source d'un SVG. Cliquer sur le fichier ouvre toujours l'aperçu.
- **« Nouveau »** propose « Fichier texte » et « Markdown », même sans éditeur Office sur l'instance.
- L'éditeur : numéros de ligne, recherche et remplacement, annuler et rétablir, retour à la ligne automatique. Même en-tête que l'éditeur Office : « Retour », nom, « Versions ».
- **Markdown** : le texte à gauche, le résultat mis en forme à droite ; sur téléphone, deux onglets, « Écrire » et « Aperçu ». Boutons gras, italique, titre, liste, case à cocher et lien, avec Ctrl+B et Ctrl+I.
- C'est le vrai fichier qui change : téléchargé, il s'ouvre dans n'importe quel logiciel.

Pas dans cette étape : écrire à plusieurs en même temps dans un texte, exécuter ou vérifier du code, couleurs pour les langages autres que Markdown, images collées dans un Markdown.

## Choix proposés

| # | Question | Proposition | Autre possibilité |
|---|---|---|---|
| M1 | Quel éditeur ? | **CodeMirror 6** (MIT, comme ses 20 dépendances environ). Chargé seulement à l'ouverture d'un texte : 95 Ko compressés, 187 Ko au plus avec les couleurs du Markdown | Une simple zone de saisie : rien à ajouter, mais ni numéros de ligne, ni remplacement, ni couleurs |
| M2 | Markdown en texte, ou directement mis en forme comme dans Word ? | En texte, avec le résultat à côté | L'éditeur de Mail (Tiptap) le ferait, mais il réécrit tout le fichier : puces changées, en-têtes et commentaires perdus. Écarté pour un fichier que d'autres logiciels lisent |
| M3 | Quand enregistrer ? | Tout seul, 5 secondes après la dernière frappe, en quittant, et avec Ctrl+S. L'état est toujours affiché : « Enregistré », « Enregistrement… », « Pas enregistré » | Seulement à la demande : plus de textes perdus |
| M4 | Combien de versions ? | Une par séance de modification, comme pour Word (D-87) : l'état d'avant l'ouverture se retrouve toujours | Une par enregistrement : les 30 versions gardées partiraient en quelques minutes |
| M5 | Deux personnes sur le même texte ? | La première modifie ; l'autre lit, avec « Carol modifie ce fichier ». La main se libère à la fermeture, ou après 10 minutes sans frappe. La même personne sur un autre appareil peut la reprendre aussitôt | Laisser écrire les deux et comparer ensuite : trop facile de perdre du texte |
| M6 | Le fichier a quand même changé (nouvelle version déposée, version restaurée) | Rien n'est écrasé. Le texte reste à l'écran, avec deux boutons : « Enregistrer une copie à côté » et « Voir la version actuelle » | |
| M7 | Anciens encodages (Windows, UTF-16) | Lus correctement, enregistrés en UTF-8, et c'est dit avant le premier enregistrement. Les fins de ligne du fichier sont gardées (Windows ou Linux). Un texte abîmé s'ouvre en lecture seule : l'enregistrer perdrait des octets | Garder l'ancien encodage : un caractère nouveau (€, emoji) ne pourrait pas toujours s'écrire |

Taille : 2 Mio au plus, comme l'aperçu.

## Mesuré le 2026-12-28

Dans Chromium, avec la politique de sécurité de l'appli (`style-src 'self'`, sans exception) :

- monté dans la page, CodeMirror est bloqué : il y écrit ses styles. Monté dans un « shadow root », il marche, sans aucun refus. **La politique n'a pas à être assouplie** ;
- 2 Mo en 140 000 lignes, couleurs du Markdown comprises : ouvert en 33 ms, 13 ms au pire par frappe ;
- 2 Mo sur une seule ligne : 3 ms.

À mesurer pendant la réalisation : Firefox, Safari, clavier de téléphone, lecteur d'écran.

## Sécurité

Aucun droit nouveau : « Modification » permet déjà de remplacer le contenu d'un fichier.

| Menace | Réponse | Preuve attendue |
|---|---|---|
| Un texte piégé s'exécute dans l'appli | Écrit comme du texte, jamais comme du HTML. Le Markdown mis en forme reste sur l'origine de contenu, avec les règles de D-127 (ni HTML, ni image distante) | Fichier contenant des balises et des scripts, ouvert, modifié, mis en forme |
| Un autre site envoie du texte au cadre d'aperçu, ou lit celui qu'on tape | Le cadre n'écoute que l'appli, et ne répond qu'à elle | Message venu d'une autre origine ou d'une autre fenêtre |
| Modifier sans droit, ou après un retrait | Droit relu à l'ouverture, à chaque enregistrement et toutes les 30 secondes. Même 404 pour « inconnu », « autre espace » et « pas partagé » | Chaque route essayée par un lecteur, un membre sans accès et un autre espace |
| Se servir de cette route pour écrire dans un document Word ou une image | Le contenu en place **et** le nouveau doivent être reconnus comme du texte, aux octets | Essai sur un `.docx`, un PDF, une image |
| Contourner l'antivirus | Chaque enregistrement est un contenu neuf, analysé. On continue d'écrire pendant l'analyse, comme pour un document Office ; les autres le voient une fois déclaré sain | Texte de test EICAR tapé dans l'éditeur : refusé ensuite partout |
| Remplir l'espace ou l'antivirus par des enregistrements en boucle | Quota, plafond du jour et limite de débit de l'éditeur Office. L'appli n'enregistre que si le texte a changé | Limite atteinte : le texte reste à l'écran, avec la raison |
| Bloquer un fichier en gardant la main | 10 minutes sans frappe la libèrent, un retrait d'accès aussi. Le propriétaire peut toujours retirer l'accès | Page laissée ouverte, puis accès retiré |
| Caractères invisibles qui font lire autre chose que ce qui est écrit | L'éditeur les montre | Texte avec des caractères de sens d'écriture |

## Technique

- `GET /api/v1/drive/nodes/{id}/text` rend le texte décodé, l'encodage, les fins de ligne et l'identifiant du contenu. `PUT` sur la même adresse envoie le texte et l'identifiant de départ ; 409 si le contenu a changé. `core` décode et encode, pas la page.
- La main sur le fichier et la séance réutilisent le verrou et le jeton de l'éditeur Office (`edit_locks`, `edit_tokens`, règle `replacement()`). « Restaurer une version », « Mettre à la corbeille » et le retrait d'un accès s'y plient déjà.
- « Nouveau » : `text` et `markdown` s'ajoutent aux sortes de documents de `POST …/documents`.
- La page a son adresse, `/drive/text/{id}` : l'appli sait déjà, en ouvrant, que c'est un texte, et l'éditeur Office ne se charge pas pour rien (changé en écrivant la PR B).

## Découpage

| PR | Contenu | Visible |
|---|---|---|
| A | Lire, enregistrer, créer un texte : routes, main sur le fichier, versions, encodages. **Fusionnée le 2026-12-28 (#101)** | Non |
| B | Éditeur, « Modifier », « Nouveau », enregistrement automatique, conflits, téléphone. **Fusionnée le 2026-12-28 (#103)** | Oui |
| C | Markdown : résultat à côté, boutons, couleurs. **Fusionnée le 2026-12-28 (#104)** | Oui |

Chaque PR finit par une relecture indépendante. Les captures (ordinateur et téléphone) sont relues par l'agent (D-116).
