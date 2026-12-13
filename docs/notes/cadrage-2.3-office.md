# Conception de la 2.3 : édition Office de base

> 2026-12-13. Écrite après un essai comparatif de Collabora et d'Euro-Office. **Validée par Francis le 2026-12-13**, avec D-84 à D-87. Plan : [2026-12-13-phase-2.3-office.md](../plans/2026-12-13-phase-2.3-office.md), qui précise deux points : chemin public par `web`, et adresse `/drive/edit/<id>`.

## Intention

Ouvrir un document Word, Excel ou PowerPoint depuis Fichiers, le modifier et le retrouver enregistré **dans son format d'origine** (D-28), avec un retour en arrière toujours possible. C'est le plus gros manque de NewGate face à Microsoft 365, et le socle de l'approfondissement des applis qui suivra.

**Objectifs**

- Ouvrir et modifier DOCX, XLSX, PPTX, ODT, ODS et ODP dans un onglet, sur ordinateur et téléphone.
- Créer un document, un tableur ou une présentation vierge (DOCX, XLSX, PPTX).
- Garder les versions précédentes, les télécharger et les restaurer.

**Hors périmètre** : partage et coédition entre personnes (1.8), aperçus et miniatures (1.7), recherche, antivirus (1.3), téléverser un fichier du même nom comme nouvelle version, modification des anciens formats (DOC, XLS, PPT) et des fichiers à macros, ouverture des pièces jointes du mail.

**Ce qui serait un échec, même si tout fonctionne** : perdre une modification sans le dire, abîmer un fichier sans pouvoir revenir en arrière, ou donner à l'éditeur un accès plus large qu'au seul fichier ouvert.

## Essai comparatif

Collabora CODE 26.04.6.2 et Euro-Office (image `latest` du 2026-12-13), sur un réseau sans Internet, avec un hôte WOPI jetable. 14 fichiers : 8 DOCX générés par programme (équations, graphiques, suivi des modifications, formulaires, écritures), 3 XLSX et 3 PPTX du jeu de test d'Apache POI. Comparaison du contenu des fichiers avant et après, et des captures d'écran.

| | Collabora | Euro-Office |
|---|---|---|
| Mise en forme perdue à l'enregistrement | soulignement « mots seulement » ; option « plusieurs lignes » d'un champ ; 3 fusions de cellules dans un classeur à tableaux croisés | soulignements autres que simple ; contour, ombre, relief, empreinte ; échelle des caractères ; points d'emphase et annotations japonaises ; bordures de tableau en tirets, pointillées et doubles |
| Affichage | plus fidèle sur la typographie et les bordures | texte masqué affiché ; meilleur sur les marqueurs de graphique |
| Suivi des modifications, équations, 10 graphiques, règles Excel | conservés | conservés |
| Mémoire la plus haute relevée | 1,0 Go | 1,25 Go (1,4 Go au démarrage) |
| Écriture dans le fichier | à chaque enregistrement | après la fermeture, par défaut |
| Image publiée | « usage personnel ou petites équipes », déconseillée en production | communautaire, pour les tests |

Francis a ensuite ouvert les fichiers enregistrés dans Microsoft Office : rien à signaler.

Limites : DOCX non écrits par Word, un seul utilisateur, aucun gros classeur. Deux résultats ont été écartés, car ils venaient du banc : un graphique remplacé par une frappe automatique, et un classeur non modifié à cause d'une fenêtre d'accueil. Côté Collabora, la comparaison porte sur une conversion sans modification ; côté Euro-Office, sur un enregistrement depuis l'éditeur.

## Approches envisagées

1. **Collabora (retenue)** : conserve davantage de mise en forme, consomme moins, enregistre à la demande.
2. **Euro-Office** : interface plus proche de Microsoft Office, projet très actif, mais pertes silencieuses à l'enregistrement.
3. **Les deux, au choix** : double la surface à sécuriser et à tester, sans besoin réel.

WOPI garde la porte ouverte : le code de NewGate ne dépend du moteur que par son adresse et quelques réglages. Le banc complet (1.4) pourra rejouer la comparaison.

## Parcours

- **Ouvrir** : un clic sur un document modifiable ouvre `/fichiers/editer/<id>` : barre de NewGate réduite (retour, nom du fichier, versions), éditeur en dessous. Les autres fichiers se téléchargent comme aujourd'hui.
- **Créer** : « Nouveau » propose Document, Tableur et Présentation. Le nom est demandé, puis l'éditeur s'ouvre.
- **Versions** : panneau avec date, auteur et taille ; « Télécharger » et « Restaurer ». Restaurer crée une nouvelle version : rien n'est jamais écrasé. Impossible pendant que le fichier est ouvert dans l'éditeur, avec un message qui le dit.
- **Échecs** : quota atteint, fichier mis à la corbeille ou éditeur injoignable donnent un message clair. Un enregistrement refusé reste visible dans l'éditeur, qui propose de télécharger une copie.

## Décisions

### D-84 : Collabora comme moteur (confirme D-08)

Image `collabora/code` épinglée par empreinte. Suffisante pour l'instance personnelle ; l'offre SaaS demandera un contrat ou une image compilée par NewGate, à instruire par `juridique` avant son ouverture. Fenêtres d'accueil, télémétrie et liens externes coupés.

### D-85 : exposition et isolement

- Nouvel hôte `hosts.office`, sur l'entrée privée de Traefik. Chemins en liste blanche : fichiers de l'interface et connexion du document. Console d'administration, conversion, découverte et mesures répondent 404.
- Collabora et `core` se parlent sur un réseau interne dédié. Collabora n'a ni Internet, ni accès à Postgres, à S3 ou aux autres services.
- Les routes WOPI sont hors de `/api`, donc jamais publiées par Traefik. `core` n'accepte que les demandes signées par Collabora (clés de preuve), en plus du jeton.
- La CSP de `web` autorise cet hôte seulement dans `frame-src` et `form-action`.
- Collabora isole chaque document dans un bac à sable, qui peut demander des privilèges au conteneur. Le plan commence par mesurer le minimum nécessaire ; `SYS_ADMIN` n'est accepté que si `securite` le valide par écrit. Mesuré depuis : aucun privilège n'est nécessaire.

### D-86 : jeton d'édition

- 32 octets aléatoires, seule l'empreinte est stockée (modèle de D-46). Lié à l'utilisateur, au fichier et au droit ; jamais le jeton Keycloak.
- Valable 8 heures, le temps d'une journée d'édition. Compromis acceptable car **chaque** demande revérifie que l'utilisateur est actif, que le fichier existe et que le droit tient : un retrait agit à la demande suivante.
- Absent des journaux. Tout refus répond 404, comme un fichier inexistant.

### D-87 : versions

- Table `drive.versions` ; un contenu remplacé devient une version. `blobs` est déjà séparée pour cela (D-44).
- **Une version par session d'édition**, pas par enregistrement : la session va du verrou au déverrouillage. Sinon, l'enregistrement automatique en créerait des dizaines.
- 30 versions gardées par fichier, valeur à ajuster à l'usage ; la plus ancienne est effacée par le mécanisme de D-48. Elles comptent dans le quota.
- Écriture atomique : le nouveau contenu est entièrement dans S3 avant de remplacer l'ancien. Un fichier vide ou tronqué est refusé.
- Verrou WOPI de 30 minutes, renouvelé par l'éditeur. Pendant l'édition, renommer et déplacer restent possibles ; mettre à la corbeille est refusé.

## Sécurité et compatibilité (D-27)

- Modèle de menace `docs/securite/office.md` écrit **avant** le code : document piégé, vol de jeton, accès à un autre tenant, épuisement de la mémoire, ressources externes.
- Isolation testée sur chaque route WOPI : autre tenant et autre membre reçoivent 404.
- Taille maximale d'un document ouvert : 100 Mo, sous le plafond de D-47.
- Validateur WOPI de Microsoft vert en CI.
- Contrôle manuel : les fichiers enregistrés se rouvrent dans Microsoft Office sans réparation proposée.

## Exploitation

- Collabora plafonné à 1,5 Go. L'instance a environ 5 Go disponibles. Le profil reste optionnel : sans `hosts.office`, la stack ne change pas.
- Rien de neuf à sauvegarder : versions dans Postgres et S3. La répétition vérifie qu'un document et ses versions reviennent à l'identique.
- Sur le serveur : un nom de plus dans le certificat et dans le DNS privé.

## Découpage

1. **Versions** : modèle, API et panneau. Utile seul, et filet de sécurité avant qu'un éditeur n'écrive.
2. **Éditeur en dev** : modèle de menace, Collabora, hôte WOPI, ouverture, création, parcours E2E.
3. **Mise en service** : stack d'instance, répétition, documentation, recette de Francis.

**Critère de fin** : Francis crée un document, le modifie, le retélécharge, l'ouvre dans Word et restaure la version précédente. Même parcours en tableur et en présentation, sur l'instance. Ensuite viennent le partage, la coédition et les aperçus.

## Laissé au plan

Chemins exacts de la liste blanche, privilèges du conteneur, migrations, forme des routes, place de Collabora dans la CI (image d'environ 500 Mo compressée), fabrication des modèles vierges.
