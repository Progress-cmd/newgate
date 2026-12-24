import { describe, expect, it } from 'vitest';
import { MAIL_PERMISSIONS } from './stalwart-mail.ts';
import {
  DKIM_ROTATE_AFTER_MS,
  MAIL_MAX_MESSAGE_BYTES,
  recoveryAdminPassword,
  renderStalwartPlan,
  SPAM_RULES_FILE_URL,
  type StalwartPlanValues,
  ADDRESS_SERVICE_ID,
} from './stalwart-plan.ts';

const values: StalwartPlanValues = {
  issuerUrl: 'http://127.0.0.1:3000/internal/stalwart-oidc',
  technicalDomain: 'dav.newgate.test',
  httpBind: '127.0.0.1:18090',
};

type Operation = { '@type': string; object: string; value: Record<string, unknown> };

const operations = (plan: string): Operation[] =>
  plan
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Operation);

/** Corps des objets d'un type donné, toutes opérations confondues. */
const bodies = (plan: string, object: string): Record<string, unknown>[] =>
  operations(plan)
    .filter((op) => op.object.replace(/^x:/i, '') === object)
    .flatMap((op) =>
      // `update` porte un correctif ; `upsert` et `reconcile`, une table identifiant → corps.
      op['@type'] === 'update'
        ? [op.value]
        : (Object.values(op.value) as Record<string, unknown>[]),
    );

describe('renderStalwartPlan with an explicit template', () => {
  it('replaces each quoted placeholder by the JSON encoding of its value', () => {
    const plan = renderStalwartPlan(
      { ...values, technicalDomain: 'a"b' },
      '{"@type":"update","object":"X","value":{"d":"{{technicalDomain}}"}}\n',
    );
    expect(JSON.parse(plan.trim())).toEqual({
      '@type': 'update',
      object: 'X',
      value: { d: 'a"b' },
    });
  });

  it('refuses a placeholder it has no value for', () => {
    expect(() => renderStalwartPlan(values, '{"a":"{{nope}}"}')).toThrow(/nope/);
  });

  it('refuses a placeholder that is not a whole JSON string', () => {
    expect(() => renderStalwartPlan(values, '{"a":"x{{technicalDomain}}"}')).toThrow(/placeholder/);
  });

  it('refuses a line that is not JSON', () => {
    expect(() => renderStalwartPlan(values, '# comment\n')).toThrow(/line 1/);
  });
});

describe('renderStalwartPlan with the versioned template (D-59, D-66)', () => {
  const plan = renderStalwartPlan(values);

  it('produces one JSON operation per line', () => {
    expect(operations(plan).length).toBeGreaterThan(0);
  });

  it('declares the issuer as the only directory, with a strict audience', () => {
    const [directory, ...others] = bodies(plan, 'Directory');
    expect(others).toEqual([]);
    expect(directory).toMatchObject({
      '@type': 'Oidc',
      issuerUrl: values.issuerUrl,
      usernameDomain: values.technicalDomain,
      acceptedAudiences: { 'newgate-stalwart': true },
      unscopedTokens: 'reject',
      skipAudienceValidation: false,
      allowIdTokenClaims: false,
    });
  });

  it('turns off directory queries, free/busy sharing and scheduling', () => {
    expect(bodies(plan, 'Sharing')).toContainEqual(
      expect.objectContaining({ allowDirectoryQueries: false }),
    );
    expect(bodies(plan, 'Calendar')).toContainEqual(
      expect.objectContaining({ shareFreeBusy: false }),
    );
    expect(bodies(plan, 'CalendarScheduling')).toContainEqual(
      expect.objectContaining({ enable: false, httpRsvpEnable: false }),
    );
  });

  it('listens on HTTP only, on the given address', () => {
    const listeners = bodies(plan, 'NetworkListener');
    expect(listeners).toEqual([
      expect.objectContaining({ protocol: 'http', bind: { [values.httpBind]: true } }),
    ]);
  });

  it('disables the bundled web interface, which Stalwart would fetch from GitHub', () => {
    const applications = bodies(plan, 'Application');
    expect(applications.length).toBeGreaterThan(0);
    for (const application of applications) expect(application).toMatchObject({ enable: false });
  });

  it('logs to the console only, unbuffered', () => {
    expect(bodies(plan, 'Tracer')).toEqual([
      expect.objectContaining({ '@type': 'Stdout', buffered: false, enable: true }),
    ]);
  });

  it('never grants the full scope, a tenant or a licence', () => {
    expect(plan).not.toMatch(/scope:full|Tenant|Enterprise|licen[cs]e/i);
  });
});

describe('renderStalwartPlan with mail (D-74, D-75, D-78)', () => {
  const mail = {
    binds: {
      smtp: '0.0.0.0:25',
      submissions: '0.0.0.0:465',
      submission: '0.0.0.0:587',
      imaps: '0.0.0.0:993',
    },
    domains: ['example.org', 'ancien.example.org'],
  };
  const plan = renderStalwartPlan({ ...values, mail });
  const expression = (object: string, property: string) =>
    bodies(plan, object).find((body) => property in body)?.[property];

  it('gives the user role the mail permissions, and never POP3, Sieve, IMAP ACL or a copy between accounts', () => {
    const [role] = bodies(plan, 'Role');
    const granted = Object.keys(role?.enabledPermissions ?? {});
    for (const permission of MAIL_PERMISSIONS) expect(granted).toContain(permission);
    expect(
      granted.filter((p) =>
        /^(pop3|sieve|manageSieve)|^imapAcl|^(jmap|dav).*Copy$|IdentitySet|Identity(Create|Update|Destroy)/i.test(
          p,
        ),
      ),
    ).toEqual([]);
    expect(granted).not.toContain('jmapEmailSubmissionUpdate');
    expect(granted).not.toContain('jmapEmailSubmissionDestroy');
    // L'absence se lit et se change (D-109) ; l'objet unique ne se crée ni ne se supprime.
    expect(granted.filter((p) => p.startsWith('jmapVacation'))).toEqual([
      'jmapVacationResponseGet',
      'jmapVacationResponseUpdate',
    ]);
  });

  it('lets a user manage their own redirections, by rules only (D-105)', () => {
    const [role] = bodies(plan, 'Role');
    const granted = Object.keys(role?.enabledPermissions ?? {});
    expect(granted.filter((p) => /MailRule|Sieve/.test(p)).sort()).toEqual([
      'jmapSieveScriptCreate',
      'sysMailRuleCreate',
      'sysMailRuleDestroy',
      'sysMailRuleGet',
      'sysMailRuleQuery',
      'sysMailRuleUpdate',
    ]);
    expect(granted.filter((p) => /^sys(Account|Domain|Role)/.test(p))).toEqual([]);
  });

  it('gives the addresses account the user role plus reading and changing accounts, nothing else (D-105)', () => {
    const roles = bodies(plan, 'Role');
    expect(roles).toHaveLength(2);
    expect(roles[1]).toEqual({
      description: 'NewGate addresses (D-105)',
      roleIds: { '#role-user': true },
      enabledPermissions: {
        sysAccountGet: true,
        sysAccountQuery: true,
        sysAccountUpdate: true,
        sysDomainGet: true,
        sysDomainQuery: true,
      },
    });
    const accounts = bodies(plan, 'Account');
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      name: ADDRESS_SERVICE_ID,
      roles: { '@type': 'Custom', roleIds: { '#role-addresses': true } },
    });
    expect(accounts[0]).not.toHaveProperty('credentials');
  });

  it('listens on 25 (STARTTLS offered), 465 and 993 (implicit TLS) and 587 (STARTTLS), never 110, 143 or 4190', () => {
    expect(bodies(plan, 'NetworkListener')).toEqual([
      expect.objectContaining({
        name: 'http',
        protocol: 'http',
        bind: { [values.httpBind]: true },
      }),
      expect.objectContaining({
        name: 'smtp',
        protocol: 'smtp',
        bind: { '0.0.0.0:25': true },
        useTls: true,
        implicitTls: false,
      }),
      expect.objectContaining({
        name: 'submissions',
        protocol: 'smtp',
        bind: { '0.0.0.0:465': true },
        useTls: true,
        implicitTls: true,
      }),
      expect.objectContaining({
        name: 'submission',
        protocol: 'smtp',
        bind: { '0.0.0.0:587': true },
        useTls: true,
        implicitTls: false,
      }),
      expect.objectContaining({
        name: 'imaps',
        protocol: 'imap',
        bind: { '0.0.0.0:993': true },
        useTls: true,
        implicitTls: true,
      }),
    ]);
    expect(plan).not.toMatch(/:(110|143|4190)"|"protocol":"(pop3|manageSieve|lmtp)"/);
  });

  it('offers AUTH only after TLS, never on 25, and binds the envelope sender to the account', () => {
    expect(expression('MtaStageAuth', 'saslMechanisms')).toEqual({
      match: { 0: { if: 'local_port != 25 && is_tls', then: '[plain, login]' } },
      else: 'false',
    });
    expect(expression('MtaStageAuth', 'require')).toEqual({ match: {}, else: 'local_port != 25' });
    expect(expression('MtaStageAuth', 'mustMatchSender')).toEqual({ match: {}, else: 'true' });
  });

  it('relays for authenticated sessions only, never for an address, with at most 100 recipients', () => {
    expect(expression('MtaStageRcpt', 'allowRelaying')).toEqual({
      match: {},
      else: '!is_empty(authenticated_as)',
    });
    expect(JSON.stringify(expression('MtaStageRcpt', 'allowRelaying'))).not.toMatch(
      /remote_ip|local_ip/,
    );
    expect(expression('MtaStageRcpt', 'maxRecipients')).toEqual({ match: {}, else: '100' });
  });

  it('refuses, for an authenticated session, a From header other than the envelope sender', () => {
    expect(expression('MtaStageData', 'script')).toEqual({
      match: { 0: { if: '!is_empty(authenticated_as)', then: "'newgate-from-check'" } },
      else: 'false',
    });
    const [script] = bodies(plan, 'SieveSystemScript');
    expect(script).toMatchObject({ name: 'newgate-from-check', isActive: true });
    expect(script?.contents).toMatch(/envelope :matches "from" "\*"/);
    expect(script?.contents).toMatch(/reject "550 5\.7\.1 /);
  });

  it('turns VRFY and EXPN off for everyone', () => {
    expect(expression('MtaExtensions', 'vrfy')).toEqual({ match: {}, else: 'false' });
    expect(expression('MtaExtensions', 'expn')).toEqual({ match: {}, else: 'false' });
  });

  it('caps the message size at the highest entitlement', () => {
    expect(MAIL_MAX_MESSAGE_BYTES).toBe(50 * 1024 * 1024);
    expect(expression('MtaStageData', 'maxMessageSize')).toEqual({
      match: {
        0: { if: 'is_empty(authenticated_as)', then: String(MAIL_MAX_MESSAGE_BYTES) },
        1: {
          if: "key_exists('newgate-size', authenticated_as)",
          then: "key_get('newgate-size', authenticated_as)",
        },
      },
      // Compte sans plafond déclaré : le plus bas droit d'usage.
      else: String(10 * 1024 * 1024),
    });
    expect(bodies(plan, 'Email')).toContainEqual(
      expect.objectContaining({ maxMessageSize: MAIL_MAX_MESSAGE_BYTES }),
    );
  });

  it('gives an account without a declared limit the lowest one, and lets no suspended account send', () => {
    expect(bodies(plan, 'MtaInboundThrottle')).toEqual([
      {
        enable: true,
        description: "NewGate : plafond d'envoi par défaut",
        key: { authenticatedAs: true },
        match: {
          match: {},
          else: "rcpt != '' && !is_empty(authenticated_as) && !key_exists('newgate-send', authenticated_as)",
        },
        rate: { count: 50, period: 86_400_000 },
      },
    ]);
    // Redirections (D-105) : au-delà, un message attend, il n'est pas perdu (fait 44).
    expect(bodies(plan, 'MtaOutboundThrottle')).toEqual([
      {
        enable: true,
        description: 'NewGate : débit des redirections par compte (D-105)',
        key: { sender: true },
        match: { match: {}, else: "matches('^[0-9a-f-]{36}@', sender)" },
        rate: { count: 100, period: 3_600_000 },
      },
      // Réponses d'absence (D-109) : sans expéditeur d'enveloppe, donc pas de débit par compte (fait 56).
      {
        enable: true,
        description: "NewGate : débit des réponses d'absence par domaine destinataire (D-109)",
        key: { rcptDomain: true },
        match: { match: {}, else: "source == 'autogenerated' && sender == ''" },
        rate: { count: 100, period: 3_600_000 },
      },
    ]);
    expect(expression('MtaStageMail', 'isSenderAllowed')).toEqual({
      match: {
        0: {
          if: '!is_empty(authenticated_as)',
          then: "key_get('newgate-send', authenticated_as) != '0'",
        },
      },
      else: "!key_exists('spam-block', sender_domain)",
    });
  });

  it('checks SPF, DKIM and DMARC on the MX, and rejects a DMARC failure during the session', () => {
    expect(expression('SenderAuth', 'dmarcVerify')).toEqual({
      match: { 0: { if: 'local_port == 25', then: 'strict' } },
      else: 'disable',
    });
    expect(expression('SenderAuth', 'spfFromVerify')).toEqual({
      match: { 0: { if: 'local_port == 25', then: 'relaxed' } },
      else: 'disable',
    });
    expect(expression('SenderAuth', 'dkimVerify')).toEqual({ match: {}, else: 'relaxed' });
  });

  it('filters spam with the rules of the image, without any HTTP list, and refuses dangerous attachments', () => {
    expect(bodies(plan, 'SpamSettings')).toContainEqual(
      expect.objectContaining({ enable: true, spamFilterRulesUrl: SPAM_RULES_FILE_URL }),
    );
    expect(SPAM_RULES_FILE_URL).toBe('file:///usr/share/stalwart/spam-filter-rules.json');
    const lookups = bodies(plan, 'HttpLookup');
    expect(lookups.map((l) => l.namespace).sort()).toEqual([
      'stwt_disposable_domains',
      'stwt_free_domains',
      'stwt_openphish',
      'stwt_phishtank',
    ]);
    for (const lookup of lookups) expect(lookup).toMatchObject({ enable: false });
    const rejected = bodies(plan, 'SpamTag')
      .filter((t) => t['@type'] === 'Reject')
      .map((t) => t.tag);
    expect(rejected).toEqual(
      expect.arrayContaining([
        'MIME_BAD_EXTENSION',
        'MIME_DOUBLE_BAD_EXTENSION',
        'MIME_BAD_EXT_WITH_BAD_UNICODE',
      ]),
    );
  });

  it('signs the mail domains with automatic DKIM, never the technical domain', () => {
    const domains = bodies(plan, 'Domain');
    expect(domains).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: values.technicalDomain,
          dkimManagement: { '@type': 'Manual' },
        }),
        expect.objectContaining({
          name: 'example.org',
          dkimManagement: { '@type': 'Automatic', rotateAfter: DKIM_ROTATE_AFTER_MS },
        }),
        expect.objectContaining({
          name: 'ancien.example.org',
          dkimManagement: { '@type': 'Automatic', rotateAfter: DKIM_ROTATE_AFTER_MS },
        }),
      ]),
    );
    expect(domains).toHaveLength(3);
  });

  it('leaves the plan without mail listeners nor mail domains when mail is not given', () => {
    const dav = renderStalwartPlan(values);
    expect(bodies(dav, 'NetworkListener')).toHaveLength(1);
    expect(bodies(dav, 'Domain')).toHaveLength(1);
  });
});

describe('recoveryAdminPassword', () => {
  it('never starts with a dash (read as an option) nor an underscore (read as a hash)', () => {
    const passwords = Array.from({ length: 500 }, () => recoveryAdminPassword());
    for (const password of passwords) expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(new Set(passwords).size).toBe(passwords.length);
  });
});
