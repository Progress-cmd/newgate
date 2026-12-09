// Stalwart dans la stack de production (D-59, D-66, D-69) : version épinglée de l'image NewGate,
// configuration de démarrage, plan rendu pour l'instance et émetteur statique des jetons dérivés.
import { PUBLISHED_STALWART_IMAGE, renderStalwartPlan } from '@newgate/testing';
import type { Instance } from '../instance.ts';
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
  const plan = renderStalwartPlan({
    issuerUrl: ISSUER_URL,
    technicalDomain: instance.hosts.dav,
    httpBind: `0.0.0.0:${String(STALWART_PORT)}`,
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
  return `${plan.trimEnd()}\n${JSON.stringify(allowCore)}\n`;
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
