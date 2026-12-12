// Enregistrements DNS à publier pour le mail (D-74), depuis la zone que Stalwart calcule pour chaque
// domaine (`dnsZoneFile`, lue par deploy.sh en mode récupération). Rien n'est publié d'ici.

export interface DomainZone {
  name: string;
  dnsZoneFile: string;
}

/**
 * Noms que Stalwart propose et que NewGate n'ouvre pas : JMAP (jamais public, D-60), POP3, et les
 * formats d'autoconfiguration non servis.
 */
const NOT_OPENED = /^(_jmap\._tcp|_pop3s\._tcp|autodiscover|_?ua-auto-config)\./;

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
  input: { technicalDomain: string; domains: readonly string[] },
  zones: readonly DomainZone[],
): { text: string; pending: string[] } {
  const host = input.technicalDomain;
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
        .filter((r) => !NOT_OPENED.test(r))
        .map((r) =>
          r.startsWith('_dmarc.') ? r.replace(/\bp=(reject|quarantine)\b/, 'p=none') : r,
        ),
    );
  }
  lines.push(
    '',
    `; ${host} : serveur de mail et domaine technique des comptes, qui ne reçoit aucun message`,
    `; (MX nul, RFC 7505). Son SPF couvre les avis de non-remise, envoyés à son nom.`,
    `${host}. IN MX 0 .`,
    `${host}. IN TXT "v=spf1 a -all"`,
    `_dmarc.${host}. IN TXT "v=DMARC1; p=reject"`,
    `; PTR de chaque adresse IP publique du serveur, chez l'hébergeur : ${host}.`,
  );
  return { text: lines.join('\n'), pending };
}
