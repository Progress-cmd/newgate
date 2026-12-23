// Enregistrements DNS à publier pour le mail (D-74), depuis la zone que Stalwart calcule pour chaque
// domaine (`dnsZoneFile`, lue par deploy.sh en mode récupération). Rien n'est publié d'ici.

export interface DomainZone {
  name: string;
  dnsZoneFile: string;
}

/**
 * Lignes de Stalwart qui ne sont pas reprises. Services que NewGate n'ouvre pas : JMAP (jamais public,
 * D-60), POP3, Outlook, et MTA-STS, lu en HTTPS depuis Internet où seul le port 25 est ouvert (D-82).
 * `autoconfig` est réécrit plus bas, vers l'hôte privé que les clients joignent.
 */
const NOT_KEPT = /^(_jmap\._tcp|_pop3s\._tcp|_?mta-sts|autoconfig|autodiscover|_?ua-auto-config)\./;

/** Enregistrements d'un fichier de zone ; une valeur entre parenthèses tient sur plusieurs lignes. */
function splitRecords(zone: string): string[] {
  const records: string[] = [];
  let open: string[] | null = null;
  for (const line of zone.split('\n')) {
    if (open !== null) {
      open.push(line);
      if (line.trim() === ')') {
        records.push(open.join('\n'));
        open = null;
      }
    } else if (line.trimEnd().endsWith('(')) {
      open = [line];
    } else if (line.trim() !== '') {
      records.push(line);
    }
  }
  return records;
}

/**
 * Texte au format de zone, commenté. `pending` : domaines déclarés dont Stalwart n'a pas encore les
 * clés DKIM (créées par une tâche après son démarrage) ; un second passage les donnera.
 */
export function mailDns(
  input: { technicalDomain: string; mailHost?: string | undefined; domains: readonly string[] },
  zones: readonly DomainZone[],
): { text: string; pending: string[] } {
  const technical = input.technicalDomain;
  const host = input.mailHost ?? technical;
  const pending: string[] = [];
  const lines = [
    '; Enregistrements DNS du mail, à publier chez le gestionnaire de chaque domaine.',
    '; SPF : avec un relais sortant, y ajouter l’« include: » donné par le relais.',
    '; DMARC : p=none au début, puis p=quarantine quand les rapports sont propres. Les rapports',
    '; arrivent à postmaster@ : attribuer cette adresse à un utilisateur (mail.addresses).',
  ];
  for (const domain of input.domains) {
    const records = splitRecords(zones.find((z) => z.name === domain)?.dnsZoneFile ?? '');
    const signs = (key: string) =>
      records.some((r) => r.includes('._domainkey.') && r.includes(`k=${key};`));
    if (!signs('ed25519') || !signs('rsa')) pending.push(domain);
    lines.push(
      '',
      `; ${domain}`,
      ...records
        .filter((r) => !NOT_KEPT.test(r))
        .map((r) =>
          r.startsWith('_dmarc.') ? r.replace(/\bp=(reject|quarantine)\b/, 'p=none') : r,
        ),
      '; Réglages trouvés seuls par Thunderbird, en réseau privé ; nom à couvrir par le certificat HTTPS.',
      `autoconfig.${domain}. IN CNAME ${technical}.`,
    );
  }
  lines.push(
    '',
    `; ${host} : nom public du serveur (MX, PTR et EHLO). Pas d'AAAA : le mail n'entre et ne sort`,
    `; qu'en IPv4 (D-82).`,
    `; ${host}. IN A <adresse IPv4 publique du serveur>`,
    `${host}. IN TXT "v=spf1 a -all"`,
    `; PTR de cette adresse, chez le fournisseur d'accès ou l'hébergeur : ${host}.`,
    '',
    `; ${technical} : domaine technique des comptes. Il ne reçoit que les avis de non-remise des`,
    `; messages redirigés, envoyés à son nom (D-105).`,
    `; Son SPF couvre les messages redirigés et les avis de non-remise.`,
    `${technical}. IN MX 10 ${host}.`,
    `${technical}. IN TXT "v=spf1 a:${host} -all"`,
    `_dmarc.${technical}. IN TXT "v=DMARC1; p=reject"`,
  );
  return { text: lines.join('\n'), pending };
}
