// Stalwart dans la stack de production (D-59, D-66, D-69) : version épinglée de l'image NewGate,
// configuration de démarrage, plan rendu pour l'instance et émetteur statique des jetons dérivés.
import { PUBLISHED_STALWART_IMAGE, renderStalwartPlan } from '@newgate/testing';
import type { Instance } from '../instance.ts';
import { unboundIp } from './mail-out.ts';
import { internalHost } from './secrets.ts';

/**
 * Image publiée par stalwart.yml (D-59) : commit de main qui l'a construite et empreinte. Même
 * épinglage que la pile de dev et les tests de contrat ; la stack résout l'étiquette dans le registre
 * de l'instance et la vérifie par cosign (identité stalwart.yml, ce commit).
 */
export const STALWART_PIN = (() => {
  const match = /:sha-([0-9a-f]{40})@(sha256:[0-9a-f]{64})$/.exec(PUBLISHED_STALWART_IMAGE);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error(
      'PUBLISHED_STALWART_IMAGE : étiquette sha-<commit>@sha256:<empreinte> attendue',
    );
  }
  return { commit: match[1], digest: match[2] };
})();

/** Unique écoute HTTP de Stalwart (JMAP pour core, DAV pour Traefik), et celle du mode récupération. */
export const STALWART_PORT = 8080;
export const STALWART_RECOVERY_PORT = 8081;
/**
 * Alias de Stalwart sur le seul réseau groupware : le nom du conteneur répond aussi sur proxy, et core
 * passerait alors par le réseau de Traefik, hors du sous-réseau que Stalwart exempte (D-66).
 */
export const STALWART_GROUPWARE_ALIAS = `${internalHost('stalwart')}-groupware`;
export const STALWART_URL = `http://${STALWART_GROUPWARE_ALIAS}:${String(STALWART_PORT)}`;
export const ISSUER_URL = `http://${internalHost('stalwart-issuer')}:8080`;

/** Configuration de démarrage : tout dans la base stalwart du Postgres de l'instance (D-66). */
export function stalwartConfig(): string {
  return `${JSON.stringify(
    {
      '@type': 'PostgreSql',
      host: internalHost('postgres'),
      port: 5432,
      database: 'stalwart',
      authUsername: 'stalwart',
      authSecret: { '@type': 'EnvironmentVariable', variableName: 'STALWART_DB_PASSWORD' },
    },
    null,
    2,
  )}\n`;
}

/**
 * Plan NDJSON de l'instance, rendu depuis le même modèle que la pile de dev, plus l'exemption du
 * réseau groupware : toutes les requêtes JMAP viennent de core, et la limite par adresse (100 par
 * minute) serait sinon partagée par tous les utilisateurs ; un bannissement de core couperait tout.
 * En dev, core arrive par la boucle locale, déjà exemptée.
 */
export function stalwartPlan(instance: Instance): string {
  const mail = instance.mail;
  const plan = renderStalwartPlan({
    issuerUrl: ISSUER_URL,
    technicalDomain: instance.hosts.dav,
    httpBind: `0.0.0.0:${String(STALWART_PORT)}`,
    ...(mail
      ? {
          mail: {
            binds: {
              smtp: '0.0.0.0:25',
              submissions: '0.0.0.0:465',
              submission: '0.0.0.0:587',
              imaps: '0.0.0.0:993',
            },
            proxyTrustedNetworks: instance.trustedProxies,
            domains: [mail.domains.primary, ...mail.domains.secondary],
          },
        }
      : {}),
  });
  const allowCore = {
    '@type': 'upsert',
    object: 'AllowedIp',
    matchOn: ['address'],
    value: {
      'ip-groupware': {
        address: instance.groupwareSubnet,
        reason: 'NewGate core, réseau groupware (D-66)',
      },
    },
  };
  const network = mail ? mailNetworkPlan(instance) : [];
  const relay = mail?.outbound.mode === 'relay' ? relayPlan(mail.outbound) : [];
  return `${[plan.trimEnd(), JSON.stringify(allowCore), ...network, ...relay].join('\n')}\n`;
}

/** Dossier du certificat dans le conteneur : celui que mail-host.sh exporte de Traefik (D-82). */
export const STALWART_TLS_DIR = '/etc/newgate-tls';

/**
 * Réseau du mail (D-82). `hosts.mail` est le nom public du serveur : MX, PTR et EHLO doivent
 * concorder. Les clients gardent `hosts.dav`, qu'ils joignent déjà par le réseau privé : un seul nom
 * demanderait un DNS qui réponde autrement selon le réseau. Livraison en IPv4 seulement, noms résolus
 * par Unbound.
 */
function mailNetworkPlan(instance: Instance): string[] {
  const client = { hostname: instance.hosts.dav };
  return [
    {
      // Lu au démarrage seulement (fait 37) : mail-host.sh redémarre Stalwart quand il change.
      '@type': 'reconcile',
      object: 'Certificate',
      matchOn: ['certificate'],
      value: {
        'cert-mail': {
          certificate: { '@type': 'File', filePath: `${STALWART_TLS_DIR}/tls.crt` },
          privateKey: { '@type': 'File', filePath: `${STALWART_TLS_DIR}/tls.key` },
        },
      },
    },
    {
      '@type': 'update',
      object: 'SystemSettings',
      value: {
        defaultHostname: instance.hosts.mail,
        defaultCertificateId: '#cert-mail',
        mailExchangers: { 0: { hostname: instance.hosts.mail, priority: 10 } },
        services: { caldav: client, carddav: client, imap: client, smtp: client },
      },
    },
    {
      '@type': 'update',
      object: 'DnsResolver',
      value: {
        '@type': 'Custom',
        // TCP aussi : une réponse longue (clé DKIM RSA, DNSSEC) ne tient pas toujours en UDP.
        servers: {
          0: { protocol: 'udp', address: unboundIp(instance), port: 53 },
          1: { protocol: 'tcp', address: unboundIp(instance), port: 53 },
        },
      },
    },
    {
      '@type': 'upsert',
      object: 'MtaRoute',
      matchOn: ['name'],
      value: { 'route-mx': { '@type': 'Mx', name: 'mx', ipLookupStrategy: 'v4Only' } },
    },
  ].map((operation) => JSON.stringify(operation));
}

/**
 * Mot de passe du relais sortant, dans le conteneur : un fichier du dossier de secrets, monté par
 * la stack de la PR D (D-73). Jamais dans instance.yaml ni dans le plan.
 */
export const MAIL_RELAY_SECRET_PATH = '/run/secrets/mail-relay';

/** Relais sortant (D-73) : TLS implicite et authentification exigés ; tout le non-local y passe. */
function relayPlan(relay: { host: string; port: number; username: string }): string[] {
  return [
    JSON.stringify({
      '@type': 'upsert',
      object: 'MtaRoute',
      matchOn: ['name'],
      value: {
        'route-relay': {
          '@type': 'Relay',
          name: 'relay',
          description: 'Relais sortant (instance.yaml, D-73)',
          host: relay.host,
          port: relay.port,
          protocol: 'smtp',
          implicitTls: true,
          allowInvalidCerts: false,
          auth: {
            '@type': 'Basic',
            username: relay.username,
            secret: { '@type': 'File', filePath: MAIL_RELAY_SECRET_PATH },
          },
        },
      },
    }),
    JSON.stringify({
      '@type': 'update',
      object: 'MtaOutboundStrategy',
      value: {
        route: {
          match: { 0: { if: 'is_local_domain(rcpt_domain)', then: "'local'" } },
          else: "'relay'",
        },
      },
    }),
  ];
}

/**
 * Émetteur statique des jetons dérivés (D-69), lancé par `node -e` dans l'image core (signée, déjà
 * présente) : la découverte OIDC et la clé publique, lue au démarrage, rien d'autre. Stalwart ne lit
 * que `issuer` et `jwks_uri` ; un émetteur réel publie aussi les autres champs.
 */
export const ISSUER_SCRIPT = `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const issuer = process.env.ISSUER_URL;
const jwks = fs.readFileSync(process.env.ISSUER_JWKS || '/issuer/jwks.json');
const discovery = JSON.stringify({
  issuer,
  jwks_uri: issuer + '/jwks.json',
  authorization_endpoint: issuer + '/authorize',
  token_endpoint: issuer + '/token',
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['ES256'],
});
const routes = { '/.well-known/openid-configuration': discovery, '/jwks.json': jwks };
http
  .createServer((req, res) => {
    const body = Object.hasOwn(routes, req.url) ? routes[req.url] : undefined;
    if (body === undefined) return res.writeHead(404).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  })
  .listen(Number(process.env.PORT || 8080), process.env.HOST || '0.0.0.0');
`;
