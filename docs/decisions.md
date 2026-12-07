# Registre des décisions (ADR)

Chaque décision : **statut** (Proposée / Acceptée / Remplacée par D-xx / Rejetée), contexte, choix, alternatives, conséquences.
Une décision acceptée n'est pas rediscutée sans information nouvelle ; on la remplace par une nouvelle entrée.
Justifications détaillées : `docs/01-etude-technique.md` et `docs/02-architecture.md`.

Session 2 (2026-12-07) : Francis a répondu aux questions ouvertes. Les décisions qu'il n'a pas contestées sont passées en « Acceptée ». Celles qui concernent une brique d'une phase future restent « Proposée » et seront confirmées au début de cette phase.

| # | Sujet | Choix | Statut |
|---|---|---|---|
| D-01 | Stratégie globale | Assembler des briques open source matures derrière des standards, unifier l'expérience, remplacer plus tard | Acceptée |
| D-02 | Licence | AGPL-3.0 pour tout le dépôt ; DCO (`Signed-off-by`) pour les contributions ; pas de CLA, pas d'open core | Acceptée |
| D-03 | Langage / stack | TypeScript **côté navigateur et côté serveur** (Node.js 24 LTS) : React + Vite (SPA), Fastify, Drizzle, pnpm + Turborepo | Acceptée |
| D-04 | Architecture backend | Monolithe modulaire ; apps `web`, `core`, `realtime`, `worker` ; modules en couches, frontières vérifiées en CI | Remplacée par D-26 |
| D-05 | Multi-tenant | Base partagée, `tenant_id` partout, RLS PostgreSQL, tests d'isolation obligatoires | Acceptée |
| D-06 | Identité | Keycloak, **un seul realm** avec *Organizations* (1 organisation = 1 tenant) ; les applis ne parlent qu'OIDC | Acceptée |
| D-07 | Mail / agenda / contacts | Stalwart + webmail NewGate en JMAP | Proposée (confirmer en phase 2) |
| D-08 | Fichiers Office | Hôte WOPI dans `drive` ; Collabora Online par défaut, Euro-Office en alternative | Proposée (confirmer en phase 1) |
| D-09 | Documents natifs | BlockNote + Yjs + Hocuspocus | Remplacée par D-28 |
| D-10 | Visio | LiveKit + TURN avec UI NewGate | Proposée (confirmer en phase 3) |
| D-11 | Chat | **Matrix** (fédération, E2EE, applis mobiles Element X) avec UI NewGate ; serveur Synapse+MAS ou Tuwunel choisi en phase 3 ; modèle multi-tenant à instruire | Acceptée |
| D-12 | Stockage objet | API S3 ; SeaweedFS (ou S3 managé UE) ; **jamais MinIO** | Acceptée |
| D-13 | Données annexes | PostgreSQL, Valkey, file de tâches et outbox sur Postgres | Acceptée |
| D-14 | Hébergement v1 | Hébergeur UE, VM + Docker Compose ; Kubernetes en phase 2 | Acceptée |
| D-15 | Outils d'infra | OpenTofu, SOPS+age puis OpenBao, OpenTelemetry + Grafana | Acceptée |
| D-16 | IA produit | Passerelle IA multi-fournisseurs, modèles locaux/UE par défaut, RAG filtré par droits | Acceptée |
| D-17 | Forge de code | **GitHub**, avec miroir automatique sur Codeberg ; CI portable (la logique est dans des scripts `pnpm`, pas dans le YAML) | Acceptée |
| D-18 | Dépendances interdites | SSPL, BSL/BUSL, Commons Clause, « source available » ; vérification en CI | Acceptée |
| D-19 | Modèle économique | 100 % open source (AGPL), auto-hébergement libre ; **SaaS freemium** : offre gratuite pour les particuliers, offres payantes pour les pros. Tarifs et limites à définir | Acceptée (principe) |
| D-20 | Comptes | Un compte appartient à **un seul** tenant (`personal` ou `organization`) ; collaboration entre tenants par partage externe et invités | Acceptée |
| D-21 | Offres | Le code teste des **droits d'usage** (`entitlements.custom_domain`), jamais un nom d'offre | Acceptée |
| D-22 | Anti-abus de l'offre gratuite | Plafonds d'envoi progressifs, pool d'IP séparé, pas de domaine personnalisé, outils de modération et de signalement (DSA) dès la phase 2 | Acceptée |
| D-23 | Stockage des fichiers | Clés S3 préfixées par tenant ; **pas de déduplication entre tenants** | Acceptée |
| D-24 | Conventions d'API | REST `/api/v1`, OpenAPI 3.1 généré depuis Zod, erreurs RFC 9457, UUIDv7, pagination par curseur | Acceptée |
| D-25 | Marque | « NewGate » = **nom de code uniquement**. Recherche INPI du 07/12 : marques de l'UE **enregistrées** contenant NEWGATE en classe 42 (logiciels/SaaS) → **trouver un autre nom avant tout lancement public** (recommandé) | Ouverte |
| D-26 | Découpage | **Modules distincts sur un socle commun** : un paquet, un schéma Postgres, un rôle de connexion et un pool par module ; API publique asynchrone à données sérialisables ; aucune transaction entre modules ; déploiement groupé par défaut, extractible par `NEWGATE_MODULES` | Acceptée |
| D-27 | Priorités | **Compatibilité** (formats Office/Google, clients Outlook/Thunderbird/mobiles) et **sécurité** sont des critères d'acceptation de chaque appli ; banc de compatibilité et contrôles de sécurité en CI | Acceptée |
| D-28 | Documents | Les fichiers Word/Excel/PowerPoint restent dans leur format et s'éditent via WOPI (`drive`) : c'est l'éditeur principal. BlockNote + Yjs servent aux **pages** collaboratives (notes, wiki), module `pages` (ex-`docs`) | Acceptée |
| D-29 | Versions d'outillage | Node `^22.12 \|\| >=24` (cible prod : 24 LTS) ; **TypeScript 6.0.x** (pas 7 : typescript-eslint exige < 6.1) ; Postgres 18 ; pnpm 12 | Acceptée |

---

## Détails des décisions de la session 2

### D-11 — Chat sur Matrix
- **Contexte** : Francis veut « partir bien et fort » ; les applis sont développées l'une après l'autre, le chat arrive en phase 3.
- **Choix** : Matrix plutôt qu'un chat maison : chiffrement de bout en bout éprouvé, fédération, ponts, applis mobiles existantes.
- **Conséquences** : un composant lourd de plus à opérer ; le multi-tenant de Matrix (un seul `server_name` par serveur) est un vrai sujet d'architecture ; les salons chiffrés échappent à la recherche et à l'IA côté serveur.

### D-17 — GitHub
- **Risques identifiés** : GitHub appartient à Microsoft (incohérent avec le discours de souveraineté), droit américain (suspension de compte possible, CLOUD Act), dépendance à GitHub Actions. Le code étant public et AGPL, la confidentialité n'est pas un enjeu.
- **Parades** : miroir Codeberg, CI réduite à l'appel de scripts du dépôt, export régulier des issues, aucune donnée de production ni secret sur GitHub, 2FA et protection de `main`.

### D-19 / D-22 — Freemium et abus
- **Conséquence technique majeure** : l'offre gratuite fait de NewGate une cible pour le spam et l'hébergement de contenus illicites. Les mécanismes anti-abus font partie de l'architecture (`tenancy`, `mail`, `admin`), ce ne sont pas des options.

---

## Détails des décisions de la session 3

### D-26 — Modules distincts plutôt que monolithe ou microservices
- **Question de Francis** : ne vaut-il pas mieux des modules bien distincts avec une base commune ?
- **Réponse** : oui pour le code et les données, non (pas encore) pour le déploiement. Chaque module est isolé comme un microservice (paquet, schéma, rôle Postgres, API par contrat), mais tous tournent dans le même processus tant que rien ne justifie de les séparer. On évite ainsi le coût d'exploitation des microservices (réseau, transactions distribuées, 15 déploiements) pour un développeur seul.
- **Gain de sécurité** : le cloisonnement est imposé par Postgres, et pas seulement par des conventions de code.
- **Retour arrière** : sortir un module = le lancer avec `NEWGATE_MODULES=<module>` et remplacer ses appels par un client HTTP au même contrat.

### D-25 — Résultat de la recherche de marque (INPI, 07/12/2026)
- `SEC NEWGATE` : marque de l'UE n° 018681249, enregistrée, classes 35, 41, **42** (SEC Newgate S.p.A., groupe de communication).
- `NEW GATE INVESTMENT` : marque de l'UE n° 018825663, enregistrée, classes 35, 36, 37, 39, 41, **42**, 45.
- `TRUE` (SEC Newgate Italia) : classes **9**, 35, 42.
- `NEW GATE CONSULTING` (FR) : expirée.
- Avec Netgate (réseau et sécurité), le risque d'opposition ou de conflit sur des logiciels et services SaaS (classes 9 et 42) est réel. Recommandation : choisir un autre nom avant le lancement public et faire valider ce choix par un conseil en propriété industrielle.

## Modèle pour une nouvelle décision

```
### D-xx — Titre
- Statut : Proposée | Acceptée (date) | Remplacée par D-yy
- Contexte : quel problème, quelles contraintes
- Choix : ce qu'on fait
- Alternatives écartées : et pourquoi
- Conséquences : ce que ça implique (positif et négatif), comment revenir en arrière
```
