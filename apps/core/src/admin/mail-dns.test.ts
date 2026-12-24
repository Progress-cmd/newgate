import { describe, expect, it } from 'vitest';
import { mailDns } from './mail-dns.ts';

// Forme réelle de `dnsZoneFile` (Stalwart 1.2.4), clés abrégées.
const zone = (domain: string, dkim = true) =>
  [
    ...(dkim
      ? [
          `v1-ed25519-20261212._domainkey.${domain}. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=AAA="`,
          `v1-rsa-20261212._domainkey.${domain}. IN TXT (`,
          '    "v=DKIM1; k=rsa; h=sha256; p=BBB"',
          '    "CCC"',
          ')',
        ]
      : []),
    `${domain}. IN TXT "v=spf1 mx -all"`,
    `${domain}. IN MX 10 mx.example.org.`,
    `_dmarc.${domain}. IN TXT "v=DMARC1; p=reject; rua=mailto:postmaster@${domain}"`,
    `_caldavs._tcp.${domain}. IN SRV 0 1 443 dav.example.org.`,
    `_imaps._tcp.${domain}. IN SRV 0 1 993 dav.example.org.`,
    `_jmap._tcp.${domain}. IN SRV 0 1 443 dav.example.org.`,
    `_pop3s._tcp.${domain}. IN SRV 0 1 995 dav.example.org.`,
    `_submissions._tcp.${domain}. IN SRV 0 1 465 dav.example.org.`,
    `mta-sts.${domain}. IN CNAME dav.example.org.`,
    `_mta-sts.${domain}. IN TXT "v=STSv1; id=1"`,
    `_smtp._tls.${domain}. IN TXT "v=TLSRPTv1; rua=mailto:postmaster@${domain}"`,
    `ua-auto-config.${domain}. IN CNAME dav.example.org.`,
    `_ua-auto-config.${domain}. IN TXT "v=UAAC1; a=sha256; d=x"`,
    `autoconfig.${domain}. IN CNAME dav.example.org.`,
    `autodiscover.${domain}. IN CNAME dav.example.org.`,
    '',
  ].join('\n');

const input = {
  technicalDomain: 'dav.example.org',
  mailHost: 'mx.example.org',
  domains: ['example.org', 'ancien.example'],
};
const zones = [
  { name: 'ancien.example', dnsZoneFile: zone('ancien.example') },
  { name: 'retire.example', dnsZoneFile: zone('retire.example') },
  { name: 'dav.example.org', dnsZoneFile: zone('dav.example.org', false) },
  { name: 'example.org', dnsZoneFile: zone('example.org') },
];

const records = (text: string) =>
  text
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith(';'))
    .join('\n');

describe('mailDns', () => {
  it('lists the records of each declared domain, the primary one first, and no other domain', () => {
    const { text, pending } = mailDns(input, zones);
    expect(pending).toEqual([]);
    expect(text).toContain('example.org. IN MX 10 mx.example.org.');
    expect(text).toContain('example.org. IN TXT "v=spf1 mx -all"');
    expect(text).toContain('_smtp._tls.example.org. IN TXT');
    expect(text).toContain('_imaps._tcp.example.org. IN SRV 0 1 993 dav.example.org.');
    expect(text.indexOf('; example.org')).toBeLessThan(text.indexOf('; ancien.example'));
    expect(text).not.toContain('retire.example');
  });

  it('keeps a key split over several lines whole', () => {
    expect(mailDns(input, zones).text).toContain(
      [
        'v1-rsa-20261212._domainkey.example.org. IN TXT (',
        '    "v=DKIM1; k=rsa; h=sha256; p=BBB"',
        '    "CCC"',
        ')',
      ].join('\n'),
    );
  });

  it('never advertises a service NewGate does not open', () => {
    // MTA-STS se lit en HTTPS depuis Internet : seul le port 25 y est ouvert.
    expect(records(mailDns(input, zones).text)).not.toMatch(
      /_jmap|_pop3s|autodiscover|ua-auto-config|mta-sts/,
    );
  });

  it('points the client configuration of each domain at the private host, never at the MX (D-82)', () => {
    // Stalwart peut viser son nom public, où seul le port 25 répond : sa ligne n'est pas reprise.
    const publicZones = zones.map((z) => ({
      ...z,
      dnsZoneFile: z.dnsZoneFile.replace(
        /^(autoconfig\..*) IN CNAME .*$/m,
        '$1 IN CNAME mx.example.org.',
      ),
    }));
    const lines = records(mailDns(input, publicZones).text).split('\n');
    expect(lines.filter((l) => l.startsWith('autoconfig.'))).toEqual([
      'autoconfig.example.org. IN CNAME dav.example.org.',
      'autoconfig.ancien.example. IN CNAME dav.example.org.',
    ]);
  });

  it('starts DMARC at p=none, to be tightened once the reports are clean', () => {
    const { text } = mailDns(input, zones);
    expect(text).toContain('_dmarc.example.org. IN TXT "v=DMARC1; p=none; rua=');
    expect(text).not.toContain('_dmarc.example.org. IN TXT "v=DMARC1; p=reject');
  });

  it('gives the server name its address, the SPF of its EHLO and the PTR to ask for (D-82)', () => {
    const { text } = mailDns(input, zones);
    expect(text).toMatch(/^; mx\.example\.org\. IN A <.*IPv4.*>$/m);
    expect(text).toMatch(/AAAA/);
    expect(text).toContain('mx.example.org. IN TXT "v=spf1 a -all"');
    expect(text).toMatch(/^; PTR .* mx\.example\.org\.$/m);
  });

  it('gives the technical domain a real MX, for the bounces of forwarded messages (D-105), and its SPF', () => {
    const { text } = mailDns(input, zones);
    expect(text).toContain('dav.example.org. IN MX 10 mx.example.org.');
    expect(text).toContain('dav.example.org. IN TXT "v=spf1 a:mx.example.org -all"');
    expect(text).not.toContain('dav.example.org. IN MX 0');
  });

  it('reports a domain whose DKIM keys are not created yet, or that Stalwart does not know', () => {
    const { pending } = mailDns(input, [
      { name: 'example.org', dnsZoneFile: zone('example.org', false) },
    ]);
    expect(pending).toEqual(['example.org', 'ancien.example']);
  });

  it('waits for both keys: the RSA one takes longer to create than the Ed25519 one', () => {
    const onlyEd25519 = zone('example.org', false).concat(
      'v1-ed25519-20261212._domainkey.example.org. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=AAA="\n',
    );
    const { pending } = mailDns({ ...input, domains: ['example.org'] }, [
      { name: 'example.org', dnsZoneFile: onlyEd25519 },
    ]);
    expect(pending).toEqual(['example.org']);
  });
});
