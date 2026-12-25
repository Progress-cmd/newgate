# Avant d'ouvrir : l'état des points bloquants

Relevé du 2026-12-24, d'après les modèles de menace de ce dossier et le code de la branche. Chaque ligne renvoie au document qui fait foi. L'ordre des travaux est celui de D-112.

## Trois ouvertures différentes

| Ouverture | Ce qui change | Points à fermer |
|---|---|---|
| **A. Un proche** reçoit un compte, derrière le VPN | Des données qui ne sont plus celles de Francis ; une personne qui peut se tromper, ou perdre son mot de passe | Liste A |
| **B. L'appli sur Internet**, même pour Francis seul | N'importe qui peut essayer | Liste B |
| **C. Le SaaS** | Des inconnus, dont certains malveillants, sur les mêmes machines | Listes A, B et C |

A et B sont indépendantes : on peut faire l'une sans l'autre. Le partage de fichiers entre membres (1.8) a ses propres conditions (O6, R2, R12 et D6 du drive), traitées avec son cadrage (tâche 4.1). Sans partage, un proche invité ne voit pas les fichiers de Francis.

**Attention aux noms** : « C2 » à « C4 » désignent deux séries. Ici, « C3 antivirus » et « C4 antivirus » viennent d'[antivirus-visionneuse.md](antivirus-visionneuse.md). Le « C2 » de la phase 1.2 (sauvegardes sur le même site) est le point I2 d'[instance.md](instance.md).

## Déjà fait

- **C1 antivirus** : visionneuse en origine opaque, prouvée le 2026-12-23.
- **C2 antivirus** : les règles suivent la personne qui a déposé le contenu. Prouvé par `modules/drive/test/scan-access.int.test.ts`.
- **Double authentification** : imposée à la création de chaque compte (`realm-prod.json`), et blocage après des essais répétés sur la page de connexion.
- **G1, I4, I5** : réseaux de Stalwart et de Traefik séparés (D-71).

## Liste A : avant un proche

| Ordre | Point | Pourquoi | Travail | Source |
|---|---|---|---|---|
| A1 | **Couper un compte** partout (M3, G3) — [proposition](../plans/2026-12-25-couper-un-compte.md) | Un compte désactivé dans Keycloak garde le mail, l'agenda et les contacts sur ses appareils. **Fait** (`account.sh`, D-119) | Lier les deux : une seule commande, et un contrôle régulier qui rattrape un oubli. Changer de mot de passe propose de révoquer les mots de passe d'application | [mail.md](mail.md), [agenda-contacts.md](agenda-contacts.md) |
| A2 | **Effacer un compte** (G3) | Une personne peut le demander (RGPD) ; rien ne le fait aujourd'hui | Commande d'administration : fichiers, mail, agenda, contacts, signatures, identité ; délai avant l'effacement des sauvegardes, écrit | [agenda-contacts.md](agenda-contacts.md) |
| A3 | **Sauvegarde hors du site** (I2) | Un vol ou un incendie emporte tout | Tâche 4.5 ; réglé avec le VPS (D-111) | [instance.md](instance.md) |
| A4 | **Disque chiffré** (I1) | Un disque volé se lit | À la maison : chiffrement du disque. Sur un VPS : décider ce qu'on accepte de l'hébergeur, et le dire à la personne | [instance.md](instance.md) |
| A5 | **Journal d'audit** (D8, G8) | Savoir qui a supprimé, partagé, créé un mot de passe d'application ou libéré un fichier | Module `audit` : le plus gros morceau de la liste | [drive.md](drive.md) |
| A6 | **PDF piégé** (C4 antivirus) | Il peut encore geler l'appli sur Firefox et sur mobile | Mesurer d'abord un domaine de contenu sur un autre site ; sinon décoder hors du fil principal | [antivirus-visionneuse.md](antivirus-visionneuse.md) |
| A7 | **Antivirus sur le mail** | Seules les extensions dangereuses sont refusées | Réutiliser `clamd`, déjà en service pour les fichiers | [mail.md](mail.md) |
| A8 | **Bornes par personne** (C3 antivirus pour R6, D5, G4) — [proposition](../plans/2026-12-25-couper-un-compte.md) | Une personne peut remplir le disque : 48 h de contenus effacés hors quota (l'extraction d'un petit ZIP très compressible l'accélère, D-113), dossiers vides sans limite, mail sans quota (avant D-119 et D-120). **Fait** : Fichiers (`uploadGbPerDay`, `maxNodes`), débit et requêtes simultanées par adresse sur le DAV, place de chaque boîte bornée, avec une alerte (D-119, D-120) | Reste : limite par personne sur le DAV, borne de la file du mail d'une boîte pleine | [drive.md](drive.md) |
| A9 | **Bannissement de Stalwart** (G2) | Sans réglage, un bannissement ne finissait jamais | **Fait** (D-118, T9) | [agenda-contacts.md](agenda-contacts.md) |
| A10 | **Clé ES256 et journaux** (G5, G10) | Pas de procédure de rotation ; durée de conservation des noms et des IP non fixée | Une procédure essayée, une durée, une page d'information | [agenda-contacts.md](agenda-contacts.md) |

## Liste B : avant Internet

| Ordre | Point | Pourquoi | Travail | Source |
|---|---|---|---|---|
| B1 | **Éditeur Office** (O7) | La clé du presse-papiers part avec le texte copié ; l'éditeur joignable de partout, elle suffit à lire les copies suivantes | Fermer ces adresses ou exiger un cookie. À défaut, laisser l'éditeur derrière le VPN | [office.md](office.md) |
| B2 | **Connexions lentes et places de transfert** (A6 de l'API, D9) | Peu de machines suffisent à occuper `core` | Délai court sur les corps, échéance par transfert, places séparées, journal des refus | [api-core.md](api-core.md), [drive.md](drive.md) |
| B3 | **Jetons hors de la page** (W1) | Un script injecté pourrait se servir du jeton en mémoire | Session côté serveur et cookie `HttpOnly` ; touche à D-38, donc une décision | [interface-web.md](interface-web.md) |
| B4 | **Bannissement** (A9) et **audit** (A5) | Voir et arrêter les essais | Les mêmes travaux que dans la liste A | — |
| B5 | **Domaine de téléchargement séparé** (D2) | Un fichier hostile ne doit rien partager avec l'appli | Un second nom, sur un autre domaine ; sert aussi A6 | [drive.md](drive.md) |
| B6 | **Test d'intrusion externe** | Exigé par [instance.md](instance.md) et l'architecture | Après tout le reste. Coût à demander | [02-architecture.md](../02-architecture.md) |

## Liste C : avant le SaaS

- **M1** : plafonds d'envoi appliqués tout de suite, sans déploiement.
- **G7** : l'isolation entre clients dans Stalwart est seulement applicative. Décision de fond : une instance pour tous, ou une par client.
- **Équité entre clients** : analyses (R5), aperçus (AV88), transferts (D9), lectures d'import, réponses d'absence.
- **Office** : O1 (un conteneur pour tous) et O5 (10 documents, 20 connexions).
- **R10 antivirus** : une identité S3 par usage.
- **Mail** : domaine de contenu distinct (D-77), domaines vérifiés par client (D-74), assainissement dans un processus séparé.
- **Obligations** : contrats, gestion des vulnérabilités (CRA), avec l'agent `juridique`.

## Ordre des travaux

1. **A1, A9, A8** : petits, et utiles dès aujourd'hui à Francis seul.
2. **A3 et A4** avec le VPS.
3. **A5**, le journal d'audit : il sert aux deux ouvertures.
4. **A6 et B5** ensemble : le même domaine séparé peut régler les deux, ce que la mesure dira.
5. **A2, A7, A10** : la liste A est finie, un proche peut entrer.
6. **B1, B2, B3**, puis **B6** : seulement si Francis veut se passer du VPN.

Rester derrière le VPN dispense de la liste B. C'est la recommandation tant que Francis est la seule personne à s'en servir.
