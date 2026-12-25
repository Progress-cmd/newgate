# Tâches à mener seul

Demandé par Francis le 2026-12-24 : une longue liste, pour avancer sans l'attendre. Ce fichier est la file de travail ; le journal garde le récit.

## Règles

- Dans l'ordre. Si une tâche attend Francis, passer à la suivante marquée « seul », puis revenir.
- Deux PR ouvertes au plus. Tests d'abord, relecture indépendante à la fin des grandes PR.
- **Seul** : je code, je fusionne quand la CI est verte, je préviens (D-97).
- **Captures** : je relis moi-même les écrans, sur ordinateur et téléphone, je fusionne, et Francis les reçoit dans le récapitulatif (D-116).
- **Décision** : choix courant, je tranche et je l'écris (« Prise seul », D-116) ; sujet sensible (sécurité, données personnelles, licence, irréversible), j'écris la proposition et je ne code qu'après l'accord de Francis.
- **Francis** : lui seul peut le faire.
- Jamais seul : une décision acceptée à changer, une mise en service sans accès prévu, un achat, le DNS, un envoi à de vraies personnes.
- **Le VPS passe devant tout** dès qu'il est commandé (bloc 5).

## 1. Finir Mail ([plan](2026-12-24-mail-suite.md))

- [x] 1.1 Plan et D-107 à D-110 : acceptés le 2026-12-24
- [x] 1.2 PR A, mise en forme et signatures : **captures**
- [x] 1.3 PR B, conversations : **captures**
- [x] 1.4 PR C, réponse d'absence : **captures**
- [x] 1.5 PR D, invitations reçues : fusionnée (#79) ; mise en service et recette de Francis à faire
- [x] 1.6 Dire dans l'appli que la corbeille s'efface après 30 jours : **captures**, avec 1.2

## 2. Fiabilité, sans rien changer à l'écran

À prendre pendant qu'une PR du bloc 1 attend.

- [x] 2.1 `drive` : requêtes récursives lentes après un gros envoi. Mesuré : seule celle des archives l'était, déjà corrigée ; un test garde les autres hors du piège
- [x] 2.2 `drive` : `sweepExpiredLeases`, `retry` et `discard` étaient déjà corrigés, `emptyTrash` est mesuré linéaire. Fait : une requête de module s'arrête au bout de 5 minutes, et un serveur muet ne garde plus la connexion
- [x] 2.3 Dates des archives ZIP dans le fuseau de l'utilisateur
- [x] 2.4 Commande `admin drive usage` : lit `daily_stats` (l'usage réel des aperçus)
- [x] 2.5 Office : après une découverte en échec, nouvel essai au bout de 5 s et non 60 ; places de transfert propres à l'éditeur ; un test garde égales les deux listes de formats
- [x] 2.6 Essais instables : `editor-page.test.tsx` passe avec 20 % d'un processeur (délais allongés depuis) ; le blocage unique de `module-mail:test` n'est pas expliqué, mais il échouerait maintenant en 12 minutes en disant où
- [x] 2.7 Essais manquants : la cellule ouverte et le vidage après restauration étaient déjà couverts ; ajoutés : fichier infecté puis libéré (par l'API), libération refusée à qui n'a pas déposé, `verify-storage` sans bucket
- [x] 2.8 Purge de la boîte `noreply@`, que personne ne lit : **décision** courte (que garder, combien de temps). Écrit : [propositions](../produit/propositions-2026-12-25.md), section 1 ; **attend Francis**
- [x] 2.9 Dépendances : versions et alertes de sécurité, une PR par famille : **seul** si rien ne change à l'usage. Aucune alerte ; correctifs montés (versions d'au moins 7 jours) ; mineures montées le 2026-12-25. TypeScript 7 attend que typescript-eslint l'accepte (D-29)
- [x] 2.10 Durée de la CI : les parcours fixent la durée totale (16 min pour le plus long, dont 4 de préparation). Répartis en cinq morceaux au lieu de quatre, sans essai retiré. Mesuré sur la PR #82 : le plus long passe de 16 min 27 à 12 min 19, mais la durée totale ne bouge pas (17 min), car des tâches ont attendu une machine libre jusqu'à 5 min, la CI de `main` tournant en même temps. Remesuré le 2026-12-25 sur la PR #87, seule : **14 min 20** au total, sans attente ; `check` (13 min) suit maintenant les parcours de près

## 3. Finitions visibles

Une PR par appli, pour ne demander qu'un regard à chaque fois.

- [x] 3.1 Agenda : export `.ics` ; agendas masqués qui réapparaissent au rechargement (D-117)
- [x] 3.2 Fichiers : visionneuse qui revient à la page 1 après « Réessayer » ; statut d'analyse dans un onglet masqué ; second Échap (aucun écran ne change, donc pas de capture)
- [x] 3.3 Office : bandeau à 320 px ; « Versions » n'est plus jamais grisé (la liste n'a besoin que de l'identifiant) ; un seul menu « Nouveau » (déjà fait par la refonte de Fichiers)
- [x] 3.4 Contacts : échec de suppression affiché même après avoir quitté l'appli ; vaut aussi pour Fichiers, Mail et Agenda, qui partagent ce mécanisme
- [x] 3.5 Accessibilité : clavier, noms lus et repères relevés sur les quatre applis, rien à corriger. Texte à 200 % sur téléphone : titres qui sortaient de l'écran et noms d'applis coupés, corrigés, et un parcours les garde (`large-text.e2e.ts`). Reste : un essai avec un vrai lecteur d'écran
- [x] 3.6 Fichiers : compresser, protéger et extraire des ZIP sur place ([plan](2026-12-24-zip-sur-place.md), D-113 et D-114 acceptées) (demande de Francis, 2026-12-24) : **décision**, puis **captures**

## 4. Préparer les prochaines décisions

Des documents seulement, prêts à valider. Aucun code avant l'accord.

- [x] 4.1 Partage de fichiers entre membres (1.8) : modèle de menace, O6, règle pour les archives et fichiers Office (R12) : **décision**. Écrit : [proposition](2026-12-25-partage-fichiers.md) ; **attend Francis**
- [x] 4.2 Relève continue de Gmail et d'Outlook : accès gardés, sortie Internet, déclaration chez Google et Microsoft : **décision**. Écrit : [propositions](../produit/propositions-2026-12-25.md), section 4 ; **attend Francis**
- [x] 4.3 Inviter des gens depuis l'Agenda ; changer une seule date d'une série : **décision**. Écrit : [propositions](../produit/propositions-2026-12-25.md), section 2 ; **attend Francis**
- [x] 4.4 Relais d'envoi : comparaison, prix, données confiées, à relire après l'essai du VPS : **décision**. Écrit : [propositions](../produit/propositions-2026-12-25.md), section 5 ; **attend Francis**
- [x] 4.5 Copie des sauvegardes hors du site : où, chiffrement, coût, essai de restauration : **décision**. Écrit : [propositions](../produit/propositions-2026-12-25.md), section 6 ; **attend Francis**
- [x] 4.6 Notifications sur téléphone pour le mail et l'agenda : ce que permet le web, ce qui demande une appli : **décision**. Écrit : [propositions](../produit/propositions-2026-12-25.md), section 3 ; **attend Francis**
- [x] 4.7 Avant le premier utilisateur tiers : un seul état des points bloquants, avec leur ordre : [avant-ouverture.md](../securite/avant-ouverture.md), D-112 acceptée

## 5. Le VPS, dès qu'il est commandé

- [x] 5.1 Procédure de déménagement écrite d'avance : [demenager.md](../ops/demenager.md). La durée de coupure sera mesurée à la répétition
- [x] 5.2 Nouvelle décision à la place de D-81 et D-82 (ce qui est ouvert sur Internet, ce qui reste derrière Netbird) : **décision**, D-111 acceptée
- [ ] 5.3 Commande, double authentification chez OVH, accès SSH : **Francis**
- [ ] 5.4 Premier jour : port 25, nom inverse, listes noires, processeur, disque ([critères](../ops/choisir-vps.md)) : **seul**, une fois l'accès donné
- [ ] 5.5 Installation, restauration d'une copie, contrôles : **seul** jusqu'à la bascule
- [ ] 5.6 Bascule du DNS : **Francis**
- [ ] 5.7 Essais d'envoi, puis choix du relais (4.4) : avec Francis
- [ ] 5.8 Import de ses boîtes Gmail et Outlook : **Francis**, avec le [guide](../ops/import-mail.md)

## Ordre conseillé si Francis est absent longtemps

5.1, 5.2, 2.1 à 2.7, 2.9, 2.10, puis 4.1 à 4.7. Tout cela avance sans écran à valider et sans décision déjà prise à changer.
