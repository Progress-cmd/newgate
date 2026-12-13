# NewGate — Étude technique initiale

> Date : 2026-12-07 · Statut : **proposition**, à valider par Francis.
> Les choix marqués *(à vérifier)* reposent sur des informations qui changent vite (licences, versions, réglementation) : les revérifier avant de s'engager.

---

## 1. Le constat qui conditionne tout

Microsoft 365, c'est plusieurs milliers d'ingénieurs et 30 ans de compatibilité de formats. Un développeur seul, même avec des agents IA, **ne peut pas tout réécrire**. Les projets publics qui y arrivent partiellement le font en **assemblant des briques open source matures** :

| Projet | Qui | Approche |
|---|---|---|
| **La Suite numérique** (FR) | DINUM + ANCT | Applis neuves (Docs, Visio, Drive, Messages…) en Django + React, sur des briques existantes (BlockNote/Yjs, LiveKit, OnlyOffice pour les fichiers Office). Code MIT/AGPL sur GitHub `suitenumerique`. |
| **openDesk** (DE) | ZenDiS | Intégration pure de briques existantes (Nextcloud, Open-Xchange, Element/Matrix, Jitsi, Collabora, XWiki, OpenProject) derrière un SSO commun. Release mensuelle. |
| **Euro-Office** | Nextcloud, IONOS, Proton | Fork d'OnlyOffice lancé en 2026. Conflit de licence ouvert avec OnlyOffice (AGPL). |

**Conséquence pour NewGate** : la valeur que tu peux créer seul n'est pas dans le moteur de rendu DOCX ni dans le serveur SMTP. Elle est dans :
1. **une expérience unifiée** (une seule appli, une seule recherche, un seul partage, un seul modèle de droits), ce que openDesk n'a pas parce que c'est un patchwork d'interfaces ;
2. **l'intégration profonde entre applis** (un mail devient une tâche, une réunion génère un doc, un fichier se partage pareil partout) ;
3. **la simplicité d'exploitation** (un `docker compose up` ou un chart Helm, pas 15 produits à configurer) ;
4. **l'IA souveraine intégrée** (modèles européens ou locaux, données qui ne sortent pas).

### Stratégie recommandée : « assembler, unifier, puis remplacer »

- **Assembler** : les moteurs difficiles (mail, visio, fichiers Office, identité) viennent de projets existants, utilisés **derrière des API standard** (JMAP, WOPI, OIDC, WebRTC).
- **Unifier** : NewGate écrit l'interface, le modèle de données transverse (utilisateurs, organisations, droits, partage, recherche, notifications, audit) et la colle.
- **Remplacer** : une brique n'est réécrite que quand elle bloque l'expérience **et** qu'on a du temps. Les standards ouverts rendent le remplacement possible sans tout casser.

---

## 2. À FAIRE / À NE PAS FAIRE

### À faire

1. **Un monolithe modulaire, pas des microservices.** Un seul service « core » découpé en modules aux frontières strictes. Seul, tu ne peux pas opérer 20 services. On extrait un module quand il y a une vraie raison (charge, langage, isolation).
2. **Des standards ouverts à chaque frontière** : OIDC/SAML/SCIM (identité), JMAP/IMAP/SMTP (mail), CalDAV/CardDAV/iCalendar/vCard (agenda/contacts), WebDAV (fichiers), WOPI (édition Office), ODF + OOXML (formats), WebRTC (visio). C'est ce qui rend chaque brique remplaçable et ce qui permet aux clients (Thunderbird, Outlook, mobiles) de fonctionner dès le premier jour.
3. **Le multi-tenant dès le premier commit** : `tenant_id` sur chaque ligne, Row-Level Security PostgreSQL, tests automatiques d'isolation. L'ajouter après coup est une réécriture.
4. **Un seul modèle de permissions** (type Zanzibar : relations `utilisateur → rôle → ressource`) partagé par Drive, Docs, Agenda, Chat. C'est le cœur de l'« expérience unifiée ».
5. **Une interface unique (shell)** avec les applis chargées à la demande, un design system maison, l'i18n FR/EN dès le départ, l'accessibilité (RGAA 4.1 / WCAG 2.2 AA) dès le départ.
6. **Le « dogfooding » le plus tôt possible** : utilise NewGate toi-même dès qu'une appli marche (Drive puis Docs puis Mail). C'est le meilleur test.
7. **Un import depuis Microsoft 365** (mail via IMAP/Graph, fichiers OneDrive/SharePoint, agendas, contacts). Sans migration facile, personne ne change.
8. **De l'observabilité, des sauvegardes testées et un audit log** avant le premier utilisateur externe.
9. **Des décisions écrites** (`docs/decisions.md`) : seul + agents IA + plusieurs conversations = la mémoire doit être dans le dépôt.
10. **Des tests automatisés obligatoires** sur tout ce que les agents produisent (TDD), plus une revue sécurité systématique des modules sensibles.

### À ne pas faire

| Piège | Pourquoi | À la place |
|---|---|---|
| Réécrire un moteur DOCX/XLSX/PPTX fidèle | Des années de travail, la fidélité OOXML est un puits sans fond | Collabora Online (ou Euro-Office) via WOPI pour les fichiers Office |
| Écrire son propre serveur SMTP/IMAP | Sécurité, conformité RFC, anti-spam, délivrabilité | Stalwart (Rust, AGPL, 1.0 sorti en octobre 2026) |
| Écrire son propre SFU vidéo | Très spécialisé (WebRTC, congestion, simulcast) | LiveKit (Apache-2.0) |
| Écrire son propre fournisseur d'identité, sa crypto, son MFA | Surface d'attaque énorme | Keycloak (ou Zitadel), WebAuthn/passkeys standard |
| Démarrer en microservices + Kubernetes | Coût d'exploitation qui tue un projet solo | Monolithe modulaire + Docker Compose, Kubernetes plus tard |
| Chiffrement de bout en bout partout dès la v1 | Empêche recherche, aperçus, IA, co-édition côté serveur | Chiffrement en transit et au repos d'abord ; E2EE ciblé ensuite (visio, coffre-fort, chat privé) |
| Lancer toutes les applis en parallèle | Rien n'est fini, rien n'est utilisable | Une appli à la fois jusqu'à « je l'utilise tous les jours » |
| Dépendre de composants à licence piège (SSPL, BSL, « open core » qui verrouille) | Changements de licence fréquents (MinIO, Redis, Terraform, Vault, Elasticsearch…) | Valkey, OpenTofu, OpenBao, SeaweedFS/Garage : voir §6 |
| Utiliser la marque, les icônes ou l'apparence de Microsoft | Risque juridique, et ça te positionne en copie | Identité visuelle propre, vocabulaire générique (« Documents », « Tableur ») |
| Laisser les agents IA committer sans tests ni revue | Dette et failles silencieuses | Revue par les agents `securite`/`architecte` + CI verte obligatoire |
| Coder l'IA en dur sur un fournisseur américain | Contredit la promesse de souveraineté | Passerelle IA abstraite : modèles locaux (vLLM/Ollama) ou européens (Mistral), fournisseur configurable par organisation |

---

## 3. Panorama des briques (état décembre 2026)

### 3.1 Identité et accès

| Option | Licence | Pour | Contre |
|---|---|---|---|
| **Keycloak** (recommandé) | Apache-2.0 | Le plus mature : SAML, LDAP/AD, « Organizations » pour le multi-tenant, énorme écosystème | Java, lourd en mémoire, thèmes pénibles |
| Zitadel | AGPL-3.0 depuis la v3 (2025) | Multi-tenant natif, API moderne, Go | Licence AGPL (compatible si NewGate est AGPL), écosystème plus petit |
| Authentik | MIT (+ partie enterprise) | Simple, bon proxy | Moins adapté au multi-tenant SaaS |

**Règle** : les applis NewGate ne parlent qu'OIDC. Le fournisseur d'identité reste remplaçable. SCIM pour le provisioning depuis l'annuaire des clients, passkeys/WebAuthn + TOTP pour le MFA.

### 3.2 Mail, agenda, contacts

- **Stalwart** : serveur tout-en-un en Rust (SMTP, IMAP, POP3, JMAP, CalDAV, CardDAV, WebDAV, Sieve, anti-spam, DKIM/SPF/DMARC/ARC, MTA-STS). Version 1.0 stable le 26/10/2026, avec une migration obligatoire depuis les versions 0.x. Passe la suite de tests JMAP et implémente JMAP for Calendars/Contacts/Files. **Brique recommandée.** Licence AGPL-3.0 avec offre entreprise *(vérifier quelles fonctions multi-tenant sont réservées à l'offre entreprise)*.
- **Webmail** : NewGate écrit son propre client web **en JMAP** (protocole JSON moderne, synchro efficace, conçu pour le web). C'est là qu'on se différencie (UX, intégration Drive/Agenda/IA).
- **Délivrabilité** : c'est le vrai risque opérationnel du mail. IP dédiées avec bonne réputation, rDNS, SPF/DKIM/DMARC alignés, BIMI plus tard, inscription aux feedback loops, relais sortant de secours. Prévoir un plan anti-abus (comptes compromis qui envoient du spam = IP blacklistée pour tous les clients).

### 3.3 Documents, tableurs, présentations

Deux couches à ne pas confondre :

**a) Documents natifs NewGate** (collaboratifs, web-first, type Notion/Google Docs)
- Éditeur : **BlockNote** (blocs, au-dessus de Tiptap → ProseMirror), comme La Suite Docs. Alternative plus bas niveau : Tiptap directement.
- Synchro temps réel : **Yjs** (CRDT) + serveur **Hocuspocus** (Node). Persistance des mises à jour Yjs en PostgreSQL, instantanés compactés en stockage objet.
- Export : DOCX/ODT/PDF via des convertisseurs côté serveur (pandoc ou Collabora en mode conversion).

**b) Fichiers Office existants** (DOCX/XLSX/PPTX/ODF, fidélité de mise en page)
- **Collabora Online** (moteur LibreOffice, MPL-2.0) piloté par le protocole **WOPI** : NewGate Drive est l'« hôte WOPI » (il fournit le fichier, les droits, l'enregistrement), Collabora fait le rendu et l'édition. *(Vérifier les limites de l'édition gratuite CODE pour une offre commerciale ; un partenariat ou une compilation maison peuvent être nécessaires.)*
- Alternative : **Euro-Office** (fork d'OnlyOffice, meilleure compatibilité OOXML et UX plus proche de MS Office), mais projet jeune et litige de licence en cours avec OnlyOffice. OnlyOffice Community a historiquement une limite de connexions simultanées. **Concevoir l'intégration WOPI pour pouvoir passer de l'un à l'autre.**

**Tableur natif** : plus tard. Pistes : Univer (Apache-2.0, SDK complet, mais import/export XLSX en partie réservé à l'offre payante), IronCalc (moteur Rust/WASM, MIT/Apache, encore jeune). Moteur de formules : attention à HyperFormula (GPLv3 ou licence commerciale).

**Présentations natives** : le plus dur et le moins bien servi en open source. À traiter en dernier ; d'ici là, Collabora Impress via WOPI.

### 3.4 Visio, téléphonie, chat

- **Visio : LiveKit** (SFU WebRTC en Go, Apache-2.0, E2EE disponible, SDK web/mobile, enregistrement via Egress, agents IA pour transcription). C'est le choix de La Suite (Visio/Meet, code MIT réutilisable comme référence). Jitsi est l'alternative historique, moins flexible pour une UI maison.
- **TURN** : coturn (ou TURN intégré à LiveKit) obligatoire pour les réseaux d'entreprise.
- **Chat : Matrix** (décision D-11, session 2). Options étudiées :
  - *Option A, Matrix* (Synapse + MAS, ou Tuwunel en Rust) : fédération, E2EE, ponts, applis mobiles Element X. Lourd à opérer, multi-tenant délicat (un seul `server_name` par serveur). **Retenue** : Francis préfère « partir bien et fort ».
  - *Option B, chat natif* sur PostgreSQL + WebSocket : plus simple, mais sans E2EE éprouvé ni fédération. Écartée.

### 3.5 Données et infrastructure

| Besoin | Recommandé | Licence | Notes |
|---|---|---|---|
| Base principale | **PostgreSQL 17/18** | PostgreSQL | RLS pour l'isolation des tenants, FTS pour la recherche v1, `pgvector` pour l'IA |
| Cache, sessions, pub/sub | **Valkey** | BSD | Fork communautaire de Redis (Redis a changé de licence en 2024) |
| Stockage objet (S3) | **SeaweedFS** ou **Garage** | Apache-2.0 / AGPL-3.0 | **MinIO CE est en maintenance et archivé depuis début 2026 : ne pas l'utiliser.** RustFS : trop jeune. En cloud, le S3 managé d'un hébergeur européen marche aussi. |
| File de tâches | **pg-boss** ou **graphile-worker** (sur Postgres) | MIT | Pas de broker en plus au départ. NATS JetStream (Apache-2.0) quand un bus d'événements devient nécessaire. |
| Recherche | Postgres FTS → **Meilisearch** ou **OpenSearch** | MIT / Apache-2.0 | Commencer simple ; index unifié multi-applis ensuite |
| Antivirus des fichiers | **ClamAV** | GPL | En worker asynchrone, à chaque upload et pièce jointe |
| Aperçus/miniatures | Collabora (conversion), libvips, ffmpeg | — | Dans les workers, isolés (fichiers non fiables) |
| Reverse proxy / TLS | **Caddy** (v1) | Apache-2.0 | En Kubernetes : Gateway API (ingress-nginx est arrêté depuis 2026) |
| Secrets | **SOPS + age**, puis **OpenBao** | MPL-2.0 | OpenBao = fork libre de Vault (passé en BSL) |
| Infra as Code | **OpenTofu** | MPL-2.0 | Fork libre de Terraform (passé en BSL) |
| Observabilité | **OpenTelemetry** + Prometheus + Grafana/Loki/Tempo | Apache / AGPL | Traces dès le premier jour (indispensable en debug multi-composants) |
| Sauvegardes | pgBackRest (Postgres), restic (objets) | MIT / BSD | **Restauration testée automatiquement** chaque semaine |

### 3.6 Hébergement « cloud » v1

- Hébergeur **européen** (Scaleway, OVHcloud, Hetzner, Clever Cloud, Outscale…). Pour le secteur public FR, SecNumCloud est un objectif long terme, pas un prérequis v1.
- **Phase 1** : 2-3 VM + Docker Compose (ou Swarm), Postgres managé si possible. **Phase 2** : Kubernetes (k3s ou managé) + Helm quand la charge ou la HA l'exige.
- Séparer dès le départ les environnements `dev` / `staging` / `prod`.

---

## 4. Stack applicative recommandée

**Principe : un seul langage principal (TypeScript) pour un développeur seul.** Les composants qui demandent un autre langage (Rust, Go) sont des briques tierces qu'on n'écrit pas.

| Couche | Choix | Pourquoi |
|---|---|---|
| Monorepo | **pnpm workspaces + Turborepo** | Partage de code front/back, builds incrémentaux |
| Frontend | **React + Vite + TypeScript** (SPA) | Pas besoin de SSR derrière une authentification ; écosystème éditeurs (BlockNote, Tiptap, Yjs) ; Next.js serait une complexité inutile |
| Routing / données | TanStack Router + TanStack Query | Typé, cache, compatible SPA modulaire |
| UI | Design system maison sur **Radix UI** (primitives accessibles) + Tailwind CSS | Accessibilité de base fournie, look propre à NewGate |
| Backend core | **Node.js 22+/TypeScript, Fastify** | Performant, schémas JSON natifs, OpenAPI généré |
| Contrat d'API | **OpenAPI 3.1** généré depuis des schémas **Zod** ; client TS généré | API publique propre, documentée, utilisable par des tiers et des agents |
| ORM / migrations | **Drizzle** (ou Kysely) | SQL explicite, bon support RLS, migrations versionnées |
| Temps réel | Hocuspocus (Yjs) + passerelle WebSocket (notifications, présence) | Standard de fait pour Yjs |
| Tests | Vitest, Playwright (E2E), Testcontainers (intégration avec vrais Postgres/Keycloak/Stalwart), k6 (charge) | |
| Qualité | ESLint + règles de frontières (dependency-cruiser), Prettier, TypeScript strict | Les frontières de modules sont **vérifiées par la CI** |

*Alternative crédible* : backend en Go (plus robuste en production, binaires simples) ou Django comme La Suite (dont tu pourrais réutiliser du code MIT). Je recommande TypeScript parce qu'un seul langage = contexte partagé, types partagés et agents IA plus efficaces. **Décision D-03 à valider.**

---

## 5. Sécurité (résumé, détaillé dans `docs/securite/` plus tard)

- **Cible** : OWASP ASVS niveau 2 pour tout, niveau 3 pour l'authentification, le partage et l'administration.
- **Modèle de menace** par appli (STRIDE), maintenu par l'agent `securite`.
- **Isolation des tenants** : RLS Postgres + `tenant_id` obligatoire dans le contexte de requête + tests d'isolation automatisés (un utilisateur du tenant A ne voit jamais rien du tenant B, testé sur chaque endpoint).
- **Contenu non fiable** (mails HTML, documents, SVG, liens) : rendu des mails dans une iframe `sandbox` + DOMPurify + CSP stricte ; proxy d'images (anti-tracking, anti-SSRF) ; conversions de fichiers dans des workers isolés sans réseau.
- **Authentification** : passkeys + TOTP, sessions courtes, détection de connexion suspecte, mots de passe d'application pour IMAP/CalDAV.
- **Chaîne d'approvisionnement** : lockfile, Renovate, osv-scanner/Trivy, Semgrep (SAST), gitleaks, SBOM (Syft, CycloneDX), images signées (cosign), builds reproductibles, provenance SLSA.
- **Chiffrement** : TLS 1.3 partout, chiffrement au repos (disques + S3), clés par tenant à terme. E2EE ciblé plus tard (visio via LiveKit, coffre-fort de fichiers).
- **Exploitation** : journal d'audit immuable (qui a fait quoi, consultable par l'admin du client), `SECURITY.md` + adresse de divulgation, bug bounty plus tard, pentest externe avant ouverture commerciale.

## 6. Juridique et conformité (résumé, à faire valider par un professionnel)

- **Licence de NewGate : AGPL-3.0** (recommandé). Elle empêche qu'un cloud reprenne le code en SaaS sans reverser ses modifications. Compatible avec Stalwart, Garage, Zitadel (AGPL) et avec les briques Apache/MIT/MPL.
- **Contributions** : DCO (simple) par défaut. CLA seulement si tu veux pouvoir vendre une licence commerciale (double licence). **Décision D-02.**
- **Licences des dépendances** : liste autorisée (MIT, BSD, Apache-2.0, MPL-2.0, LGPL, AGPL/GPL compatibles), liste interdite (SSPL, BSL/BUSL, Commons Clause, « source available »). Vérification automatique en CI.
- **Marque « NewGate »** : vérifier la disponibilité (INPI, EUIPO, WIPO) et les noms de domaine **avant** d'investir dans l'identité visuelle. Le nom est générique, il y a un risque d'antériorité.
- **RGPD** : registre des traitements, DPA (contrat de sous-traitance) pour les clients, liste des sous-traitants ultérieurs, hébergement UE, durées de conservation, export et suppression des données (portabilité), privacy by design, AIPD pour l'IA et l'analyse de contenu.
- **Cyber Resilience Act (UE)** : obligations de signalement des vulnérabilités actives depuis le 11/09/2026 pour les fabricants ; pour les « stewards » open source, la date semble être le 11/12/2027 *(à vérifier)*. Un SaaS pur relève plutôt de NIS2 ; une version auto-hébergeable distribuée commercialement peut faire de toi un fabricant au sens du CRA. Prévoir dès maintenant : processus de gestion des vulnérabilités, SBOM, mises à jour de sécurité.
- **NIS2** : les clients (entités essentielles et importantes) vont exiger des garanties de sécurité contractuelles.
- **AI Act** : obligations de transparence (contenu généré par IA, interaction avec un système d'IA) *(calendrier d'application à vérifier, il a été ajusté)*.
- **Accessibilité** : RGAA obligatoire pour vendre au secteur public FR ; European Accessibility Act en vigueur depuis juin 2025.

## 7. IA dans le produit

- **Passerelle IA interne** (module `ai`) : une seule interface, plusieurs fournisseurs (modèle local via vLLM/Ollama, Mistral, autres), choix par organisation, quotas, journalisation, **aucune donnée envoyée hors UE sans consentement de l'admin**.
- Cas d'usage dans l'ordre : résumé de fil de mails, aide à la rédaction (Docs/Mail), transcription et compte rendu de réunion (LiveKit Agents + Whisper), recherche sémantique (pgvector) dans les fichiers de l'utilisateur, **en respectant ses droits** (l'IA ne doit jamais remonter un document que l'utilisateur ne peut pas lire).
- Exposer un **serveur MCP** NewGate à terme : les assistants des utilisateurs pourraient agir sur leur mail, agenda et documents.

## 8. Agents IA pour développer NewGate

Définis dans `.claude/agents/` (utilisables par Claude Code). Chacun a un rôle étroit et des consignes de sortie :

| Agent | Rôle | Quand l'appeler |
|---|---|---|
| `architecte` | Cohérence de l'architecture, frontières de modules, respect des décisions | Avant d'implémenter une fonctionnalité, revue de PR structurelle |
| `securite` | Modèle de menace, revue de code OWASP, isolation des tenants, dépendances | Sur tout ce qui touche à l'auth, aux droits, au partage, aux uploads, au rendu de contenu |
| `juridique` | Licences, RGPD, CRA, NIS2, AI Act, marque, CGU/DPA (brouillons) | Ajout de dépendance, nouvelle donnée personnelle, textes légaux |
| `designer` | Design system, UX, accessibilité RGAA/WCAG | Nouvel écran, nouveau composant |
| `qa` | Stratégie de tests, tests unitaires/intégration/E2E, cas limites | Chaque fonctionnalité (TDD) et chaque bug |
| `devops` | Docker, CI/CD, infra, observabilité, sauvegardes, PRA | Infra, déploiement, incidents |
| `produit` | Priorisation, user stories, critères d'acceptation, **garde-fou contre l'éparpillement** | Début de chaque itération, avant d'ajouter une fonctionnalité |
| `protocoles` | Interopérabilité : JMAP, IMAP/SMTP, CalDAV/CardDAV, WebDAV, WOPI, OIDC/SCIM, ODF/OOXML | Intégration d'une brique tierce, compatibilité client |

**Flux de travail conseillé** : `produit` (quoi et pourquoi) → `architecte` (comment) → implémentation en TDD (avec `qa`) → revue `securite` (+ `designer` si UI) → CI verte → merge → mise à jour de `docs/notes/journal.md`.

## 9. Feuille de route proposée

| Phase | Contenu | Critère de sortie |
|---|---|---|
| **0. Fondations** | Monorepo, CI, Docker Compose de dev (Postgres, Valkey, S3, Keycloak, Caddy), module tenants/utilisateurs/droits, shell web + design system, observabilité, sauvegardes | Je me connecte en SSO, je vois le shell vide, la CI est verte, les tests d'isolation passent |
| **1. Drive + Docs** | Fichiers (upload, dossiers, partage, corbeille, versions, aperçus, antivirus), Docs natifs (BlockNote + Yjs), édition Office via WOPI + Collabora | Je range et co-édite mes propres documents dans NewGate |
| **2. Mail + Agenda + Contacts** | Stalwart, webmail JMAP, agenda, carnet d'adresses, domaines par tenant, import M365/IMAP | J'utilise NewGate comme boîte mail principale |
| **3. Visio + Chat** (retirée de la feuille de route, D-83) | LiveKit, salles, invitations depuis l'agenda, chat natif, notifications | Je fais mes réunions dans NewGate |
| **4. Transverse** | Recherche unifiée, assistant IA, console d'admin, facturation, import M365 complet, applis mobiles (PWA d'abord) | Une petite équipe pilote utilise NewGate au quotidien |
| **5. Durcissement** | HA, multi-région, pentest, conformité, tableur/présentations natifs | Ouverture commerciale |

Ne pas passer à la phase suivante tant que le critère de sortie n'est pas atteint **et utilisé au quotidien**.

## 10. Questions ouvertes et réponses (session 2, 2026-12-07)

1. Modèle économique → **freemium** : open source intégral + SaaS avec offre gratuite (D-19). Tarifs à définir.
2. Cible : particuliers (offre gratuite) et pros ; secteur public à préciser plus tard (impact : RGAA, SecNumCloud).
3. Langage → **TypeScript côté navigateur et côté serveur** (D-03).
4. Chat → **Matrix** (D-11).
5. Forge → **GitHub** + miroir Codeberg (D-17).
6. Réutiliser du code de La Suite numérique (MIT) comme base ou référence ? **Toujours ouverte.**
7. Marque « NewGate » : recherche d'antériorité à faire (D-25).

## Sources consultées (décembre 2026)

- La Suite numérique : [heise – Visio remplace Teams/Zoom](https://heise.de/-11155347), [README Docs](https://raw.githubusercontent.com/suitenumerique/docs/HEAD/README.md), [JDN – coulisses de la Suite](https://www.journaldunet.com/collaboratif/1538785-les-secrets-de-la-suite-numerique-de-l-etat-devoiles/), [présentation DINUM mars 2026](https://indico.math.cnrs.fr/event/15889/contributions/15215/attachments/6380/11212/2026-03-11-journees-mathrice-la-suite-DINUM.pdf)
- openDesk : [docs.opendesk.eu](https://docs.opendesk.eu/operations/introduction), [Cybernews – openDesk secteur privé](https://cybernews.com/tech/opendesk-private-sector/)
- Euro-Office : [heise – première version](https://heise.de/-11322160), [It's FOSS – fork et débat de licence](https://itsfoss.com/news/onlyoffice-forked/), [AlternativeTo – fin du partenariat OnlyOffice/Nextcloud](https://alternativeto.net/news/2026/4/onlyoffice-ends-its-partnership-with-nextcloud-over-new-unauthorized-euro-office-fork/)
- Stalwart : [Linuxiac – Stalwart 1.0](https://linuxiac.com/stalwart-1-0-open-source-mail-server-reaches-its-first-stable-release/), [JMAP Calendars/Contacts/Files](https://stalw.art/blog/jmap-collaboration/)
- MinIO et alternatives : [InfoQ](https://www.infoq.com/news/2025/12/minio-s3-api-alternatives), [Elest.io – RustFS vs SeaweedFS vs Garage](https://blog.elest.io/rustfs-vs-seaweedfs-vs-garage-which-minio-alternative-should-you-pick/)
- Identité : [Authgear – Keycloak vs Zitadel](https://www.authgear.com/post/keycloak-vs-zitadel), [WZ-IT – Authentik vs Zitadel](https://wz-it.com/en/blog/authentik-vs-zitadel-identity-provider-comparison/)
- LiveKit : [README](https://github.com/livekit/livekit/blob/master/README.md), [chiffrement](https://docs.livekit.io/transport/encryption/)
- Tableur : [Univer](https://github.com/dream-num/univer), [IronCalc](https://openalternative.co/ironcalc)
- CRA : [Goodwin – sept. 2026](https://www.goodwinlaw.com/en/insights/publications/2026/09/alerts-lifesciences-technology-preparing-for-eu-cyber-resilience-act), [anwalt.de – stewards 2026 ou 2027](https://www.anwalt.de/rechtstipps/cyber-resilience-act-reporting-for-open-source-software-stewards-11-september-2026-or-11-december-2027-282162.html)
