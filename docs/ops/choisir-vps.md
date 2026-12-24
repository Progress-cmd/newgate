# Choisir un VPS pour une instance

> Critères pour passer d'une machine à domicile (D-81, D-82) à un VPS, comme prévu par D-72. Mesures prises le 2026-12-24 sur une instance d'une personne, avec mail, Office et antivirus. Les offres et les prix changent : ceux de la section 6 sont datés, à revérifier avant de commander.

## 1. Éliminatoires

Un seul « non » écarte l'offre.

- [ ] **Port 25 sortant ouvert**, ou ouvert sur simple demande. Beaucoup d'hébergeurs le bloquent au départ : demander la condition et le délai par écrit.
- [ ] **Nom inverse (PTR) modifiable** pour l'IPv4.
- [ ] **IPv4 dédiée et fixe**, pas partagée. Une offre en IPv6 seule ne convient pas.
- [ ] **Adresse IP propre**, ou remplaçable. Elle a pu servir à un spammeur : voir l'essai de la section 4.
- [ ] **Processeur x86-64 (amd64)**. Les images de NewGate n'existent pas en ARM (D-54, reportée).
- [ ] **Machine virtuelle complète (KVM)**, avec son propre noyau et accès root. Pas de conteneur (OpenVZ, LXC) : il faut Docker et nftables.
- [ ] **8 Go de mémoire au moins**, dédiée.
- [ ] **Centre de données dans l'Union européenne** (D-72).
- [ ] **Paiement au mois ou à l'heure**, sans engagement tant que l'essai n'a pas réussi.

## 2. Taille

| | Minimum | Conseillé | Pourquoi |
|---|---|---|---|
| Mémoire | 8 Go | 12 à 16 Go | Les plafonds des services font 6,4 Gio, dont 1,5 pour l'éditeur Office et 1,5 pour l'antivirus. Mesuré : 3,4 Go utilisés, système compris |
| Processeur | 4 vCPU | 4 à 6 vCPU | L'éditeur peut en prendre 2, l'antivirus 1 |
| Disque | 80 Go, SSD ou NVMe | 160 Go et plus | 17 Go occupés avant l'import. Compter 5 fois la taille d'une boîte mail importée, puis la taille des fichiers déposés |
| Trafic | 1 To par mois | illimité | Surtout les fichiers et les sauvegardes |

Mieux vaut pouvoir agrandir le disque plus tard sans réinstaller. Vérifier aussi qu'une offre agrandie peut garder son adresse IP : en changer remet la réputation du mail à zéro.

## 3. À comparer ensuite

- **Réputation de l'hébergeur pour le mail.** Certaines plages d'adresses sont mal notées en entier, quel que soit le client.
- **Console de secours** (écran et clavier à distance) : le seul recours après une erreur de pare-feu ou de SSH.
- **Pare-feu de l'hébergeur**, réglable en plus de celui de la machine.
- **Résolution DNS libre** : le port 53 sortant (UDP et TCP) doit joindre n'importe quel serveur. Le contrôle antispam en dépend (D-73).
- **Nom inverse IPv6** : utile, pas nécessaire. Sans lui, le mail reste en IPv4 seulement, comme aujourd'hui (D-82).
- **Instantanés** : pratiques avant une mise à jour. Ce ne sont pas des sauvegardes, ils disparaissent avec le compte.
- **Double authentification** sur le compte de l'hébergeur : qui le tient a accès à tout le serveur.
- **Contrat de sous-traitance (RGPD)**, dès que d'autres personnes utilisent l'instance.
- **Protection contre les attaques par déni de service**, comprise ou non.
- **Support** : délai de réponse, et langue.

## 4. Essai avant de déménager

À faire le premier jour, avant de payer plus d'un mois. L'instance en place continue de tourner.

1. Port 25, depuis le VPS : `nc -4zvw 5 gmail-smtp-in.l.google.com 25` doit réussir.
2. Nom inverse : le régler vers un nom qui pointe sur l'adresse, puis `dig +short -x <adresse>` et `dig +short A <nom>` doivent se répondre.
3. Listes noires : chercher l'adresse sur <https://check.spamhaus.org> et <https://mxtoolbox.com/blacklists.aspx>. Si elle y est, demander une autre adresse ou annuler.
4. Architecture : `uname -m` doit donner `x86_64`, et `systemd-detect-virt` donner `kvm` (ou un autre hyperviseur, jamais `lxc` ni `openvz`).
5. Résolution DNS : `dig +norecurse @a.root-servers.net fr. NS` doit répondre.
6. Mémoire et disque réels : `free -h`, `df -h`.
7. Envoi réel, une fois le mail installé : vers Gmail **et** Outlook, depuis une adresse neuve vers une boîte qui n'a jamais reçu de courrier d'elle. Un essai ne vaut que pour l'expéditeur et le destinataire essayés.

Un VPS ne garantit pas la boîte de réception. Si l'étape 7 échoue avec SPF, DKIM, DMARC et nom inverse corrects, il reste la montée en charge progressive ou un relais d'envoi (`mail.outbound`, D-73).

## 5. À décider avant de déménager

Le choix du VPS ne règle pas ces points. D-111 y répond ; elle remplace D-81 et D-82 le jour du déménagement. Le déménagement lui-même : [demenager.md](demenager.md).

- **Accès public ou privé.** Ouvrir l'appli à Internet la rend joignable sans VPN et permet Outlook mobile, mais l'expose. Autre choix : garder le VPN et n'ouvrir que le port 25, comme aujourd'hui.
- **Sauvegardes.** Elles doivent quitter le VPS et l'hébergeur. L'ordinateur à domicile peut devenir la copie hors site, chiffrée.
- **Domaine de mail.** Le nom d'essai d'abord ; le domaine principal seulement après un envoi concluant et une restauration réussie sur le VPS (`docs/ops/restauration.md`).
- **Bascule.** Baisser la durée des enregistrements DNS (TTL) la veille, et garder l'ancienne machine prête quelques semaines.

## 6. Comparaison au 2026-12-24

Prix lus dans le catalogue public d'OVHcloud et sur les sites de netcup et de Hetzner. Aucune offre n'a été essayée.

| Offre | Prix par mois | Mémoire, vCPU, disque | Port 25 sortant | PTR | Sans engagement |
|---|---|---|---|---|---|
| OVHcloud VPS-2 2027 | 10,19 € TTC | 8 Go, 4, 75 Go NVMe | Documentation contradictoire, voir plus bas | Oui | Oui |
| **OVHcloud VPS-3 2027** | **14,69 € TTC** | 12 Go, 6, 100 Go NVMe | Idem | Oui | Oui |
| OVHcloud VPS-4 2027 | 28,19 € TTC | 24 Go, 8, 200 Go NVMe | Idem | Oui | Oui |
| netcup VPS 1000 G12.5 | 16,68 € (TVA allemande) | 8 Go, 4, 128 Go SSD | Fermé, le client l'ouvre lui-même | Oui | Prix sur 12 mois ; au mois possible, plus cher |
| netcup VPS 2000 G12.5 | 30,96 € (TVA allemande) | 16 Go, 8, 256 Go SSD | Idem | Oui | Idem |
| Hetzner CPX32 | 30,49 à 35,99 € HT | 8 Go, 4, 160 Go NVMe | Fermé ; demande après un mois et une facture payée, au cas par cas | À vérifier | Oui, à l'heure |

**OVHcloud, à savoir :**

- **Port 25.** La documentation française dit qu'il est bloqué par défaut sur les VPS et s'ouvre sur demande au support ; la version anglaise, de même date, dit qu'il ne l'est pas. À tester dès la livraison.
- **Pas de « Local Zone »** (Marseille, Bruxelles, Amsterdam, Madrid…) : le port 25 y est fermé sans recours. Prendre Gravelines, Roubaix ou Strasbourg.
- **Listes noires.** Toute la plage d'OVHcloud est parfois inscrite chez UCEPROTECT (niveau 3), et des clients signalent des refus de Microsoft. OVHcloud ne paie pas pour en sortir.
- **Options** : disque supplémentaire à 5,17 € TTC par mois pour 100 Go, 10,32 € pour 200 Go.
