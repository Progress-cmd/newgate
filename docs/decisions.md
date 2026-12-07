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
| D-04 | Architecture backend | Monolithe modulaire ; apps `web`, `core`, `realtime`, `worker` ; modules en couches, frontières vérifiées en CI | Acceptée |
| D-05 | Multi-tenant | Base partagée, `tenant_id` partout, RLS PostgreSQL, tests d'isolation obligatoires | Acceptée |
| D-06 | Identité | Keycloak, **un seul realm** avec *Organizations* (1 organisation = 1 tenant) ; les applis ne parlent qu'OIDC | Acceptée |
| D-07 | Mail / agenda / contacts | Stalwart + webmail NewGate en JMAP | Proposée (confirmer en phase 2) |
| D-08 | Fichiers Office | Hôte WOPI dans `drive` ; Collabora Online par défaut, Euro-Office en alternative | Proposée (confirmer en phase 1) |
| D-09 | Documents natifs | BlockNote + Yjs + Hocuspocus | Acceptée |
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
| D-25 | Marque | « NewGate » reste le **nom de code** tant que la recherche d'antériorité n'est pas faite (risque de confusion avec Netgate, éditeur réseau/sécurité). Noms techniques (`@newgate/*`) faciles à renommer | Ouverte |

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

## Modèle pour une nouvelle décision

```
### D-xx — Titre
- Statut : Proposée | Acceptée (date) | Remplacée par D-yy
- Contexte : quel problème, quelles contraintes
- Choix : ce qu'on fait
- Alternatives écartées : et pourquoi
- Conséquences : ce que ça implique (positif et négatif), comment revenir en arrière
```
