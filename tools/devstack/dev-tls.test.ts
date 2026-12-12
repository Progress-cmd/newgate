import { execFileSync } from 'node:child_process';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueServerCertificate } from './dev-tls.ts';

/** CA jetable : une clé EC et son certificat, sortis ensemble sur la sortie standard. */
function throwawayCa(): { cert: string; key: string } {
  const pem = execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', '-', '-out', '-', '-days', '2', '-subj', '/CN=CA de test'],
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const block = (label: string) =>
    new RegExp(`-----BEGIN ${label}-----[\\s\\S]+?-----END ${label}-----\\n`).exec(pem)?.[0] ?? '';
  return { cert: block('CERTIFICATE'), key: block('PRIVATE KEY') };
}

describe('issueServerCertificate', () => {
  it('issues a server certificate for the host, signed by the given CA, with its own key', () => {
    const ca = throwawayCa();
    const issued = issueServerCertificate(ca, 'dav.newgate.localhost');
    const cert = new X509Certificate(issued.cert);
    expect(cert.verify(new X509Certificate(ca.cert).publicKey)).toBe(true);
    expect(cert.checkHost('dav.newgate.localhost')).toBe('dav.newgate.localhost');
    expect(cert.checkHost('newgate.localhost')).toBeUndefined();
    expect(cert.ca).toBe(false);
    expect(cert.checkPrivateKey(createPrivateKey(issued.key))).toBe(true);
    expect(issued.key).not.toBe(ca.key);
  });

  it('stays under the 398 days that clients accept', () => {
    const cert = new X509Certificate(issueServerCertificate(throwawayCa(), 'a.localhost').cert);
    const days = (Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / 86_400_000;
    expect(days).toBeGreaterThan(30);
    expect(days).toBeLessThan(398);
  });
});
