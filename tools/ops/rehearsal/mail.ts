// Mail dans la répétition (D-82) : certificat « de Traefik », messages venus d'un voisin, lecture en
// IMAP par Traefik, comme un client. Le déroulé est dans rehearse.ts.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { imapCommand, imapQuote, proxyV2Header, smtpReply, WireClient } from '@newgate/testing';

/** Ports de Traefik publiés sur la boucle locale (infra/stack/rehearsal/traefik.yml). */
export const MAIL_PORTS = { smtp: 28025, submissions: 28465, submission: 28587, imaps: 28993 };
export const MAIL_DOMAIN = 'courrier.test';
/** Adresse du voisin qui écrit, sur le réseau partagé : elle doit arriver dans `Received`. */
export const SENDER_IP = '10.213.77.50';
/** Adresse qu'un en-tête PROXY forgé voudrait faire croire. */
export const FORGED_IP = '203.0.113.7';

export interface Certificate {
  cert: string;
  key: string;
}

/** Certificat générique auto-signé, 90 jours, comme celui que Traefik obtiendrait. */
export function wildcardCertificate(domain: string): Certificate {
  const dir = mkdtempSync(join(tmpdir(), 'newgate-rehearsal-cert-'));
  try {
    const result = spawnSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-keyout', 'k.pem', '-out', 'c.pem', '-days', '90', '-subj', `/CN=*.${domain}`],
        ...['-addext', `subjectAltName=DNS:*.${domain}`],
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(`openssl : ${result.stderr}`);
    return {
      cert: readFileSync(join(dir, 'c.pem'), 'utf8'),
      key: readFileSync(join(dir, 'k.pem'), 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Stockage ACME de Traefik (acme.json) qui contient ce certificat. */
export function acmeStorage({ cert, key }: Certificate, domain: string): string {
  const base64 = (text: string) => Buffer.from(text).toString('base64');
  return JSON.stringify({
    dns: {
      Certificates: [
        { domain: { main: `*.${domain}` }, certificate: base64(cert), key: base64(key) },
      ],
    },
  });
}

/** Conversation SMTP d'un voisin : octets envoyés avant tout, puis commandes, une par réponse. */
export interface Conversation {
  host: string;
  port: number;
  /** En-tête PROXY forgé, en base64. */
  preamble?: string;
  lines: string[];
}

/** Programme `node -e` du voisin, conversation sur l'entrée standard : rend les réponses du serveur, une par commande. */
export const NEIGHBOUR_SCRIPT = `
const net = require('node:net');
const { host, port, preamble, lines } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const replies = [];
let buffer = '';
const socket = net.connect({ host, port, timeout: 15000 });
const end = () => { console.log(JSON.stringify(replies)); process.exit(0); };
socket.on('connect', () => preamble && socket.write(Buffer.from(preamble, 'base64')));
socket.on('data', (chunk) => {
  buffer += chunk;
  for (;;) {
    const match = /^(?:\\d{3}-.*\\r\\n)*\\d{3} .*\\r\\n/.exec(buffer);
    if (!match) return;
    buffer = buffer.slice(match[0].length);
    replies.push(match[0].trim());
    const next = lines.shift();
    if (next === undefined) return end();
    socket.write(next + '\\r\\n');
  }
});
for (const event of ['timeout', 'error', 'close']) socket.on(event, end);
`;

export const forgedHeader = (): string =>
  proxyV2Header(FORGED_IP, 40_000, '198.51.100.1', 25).toString('base64');

/** Dépôt d'un message, jusqu'au point final. */
export function delivery(to: string, message: string): string[] {
  const dotted = message
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
  return [
    'EHLO voisin.externe.test',
    'MAIL FROM:<expediteur@externe.test>',
    `RCPT TO:<${to}>`,
    'DATA',
    `${dotted}\r\n.`,
    'QUIT',
  ];
}

/** Message avec une pièce jointe binaire. */
export function messageWithAttachment(to: string, subject: string, attachment: Buffer): string {
  const body = (attachment.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
  return [
    'From: Voisin <expediteur@externe.test>',
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${createHash('sha256').update(subject).digest('hex').slice(0, 24)}@externe.test>`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="repetition"',
    '',
    '--repetition',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    'Bonjour, voici la pièce.',
    '--repetition',
    'Content-Type: application/octet-stream; name="piece.bin"',
    'Content-Disposition: attachment; filename="piece.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '--repetition--',
  ].join('\r\n');
}

export const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

/** Noms du certificat vérifié par `ca` pour `host`, ou l'erreur de vérification. */
export function verifyTls(port: number, host: string, ca: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, servername: host, ca, timeout: 10_000 });
    socket.once('secureConnect', () => {
      socket.destroy();
      resolve('ok');
    });
    socket.once('error', (error: Error) => {
      resolve(error.message);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve('délai dépassé');
    });
  });
}

/** Bannière et réponse à EHLO sur une entrée en clair (25, 587). */
export async function ehlo(port: number): Promise<{ banner: string; extensions: string }> {
  const client = await WireClient.tcp(port);
  try {
    const banner = (await smtpReply(client)).text.trim();
    client.write('EHLO client.test\r\n');
    return { banner, extensions: (await smtpReply(client)).text };
  } finally {
    client.close();
  }
}

export interface MailboxMessage {
  folder: string;
  flags: string[];
  /** Message brut (RFC 5322). */
  raw: string;
}

export interface Credentials {
  username: string;
  secret: string;
}

/** Session IMAP par Traefik, ouverte avec un mot de passe d'application « Mail ». */
export async function withImap<T>(
  { username, secret }: Credentials,
  work: (command: (line: string) => Promise<string>) => Promise<T>,
): Promise<T> {
  const client = await WireClient.tls(MAIL_PORTS.imaps);
  try {
    await client.until(/^\* OK/);
    const command = async (line: string) => {
      const { status, text } = await imapCommand(client, line);
      if (status !== 'OK') throw new Error(`IMAP ${line.split(' ')[0] ?? ''} : ${text.trim()}`);
      return text;
    };
    await command(`LOGIN ${imapQuote(username)} ${imapQuote(secret)}`);
    return await work(command);
  } finally {
    client.close();
  }
}

/** Tous les messages du compte, dossier par dossier, sans rien marquer comme lu. */
export function readMailbox(credentials: Credentials): Promise<MailboxMessage[]> {
  return withImap(credentials, async (command) => {
    const list = await command('LIST "" "*"');
    const folders = [
      ...list.matchAll(/^\* LIST \(([^)]*)\) \S+ (?:"((?:[^"\\]|\\.)*)"|(\S+))\r$/gm),
    ]
      .filter((m) => !/\\Noselect/i.test(m[1] ?? ''))
      .map((m) => m[2] ?? m[3] ?? '');
    const messages: MailboxMessage[] = [];
    for (const folder of folders) {
      const opened = await command(`EXAMINE ${imapQuote(folder)}`);
      const count = Number(/^\* (\d+) EXISTS/m.exec(opened)?.[1] ?? '0');
      for (let i = 1; i <= count; i++) {
        const text = await command(`FETCH ${String(i)} (FLAGS BODY.PEEK[])`);
        const literal = /\{(\d+)\}\r\n/.exec(text);
        if (!literal) throw new Error(`message illisible dans ${folder}`);
        // Taille en octets : le client lit en UTF-8.
        const rest = Buffer.from(text.slice(literal.index + literal[0].length));
        messages.push({
          folder,
          flags: (/FLAGS \(([^)]*)\)/.exec(text)?.[1] ?? '').split(' ').filter(Boolean).sort(),
          raw: rest.subarray(0, Number(literal[1])).toString('utf8'),
        });
      }
    }
    return messages;
  });
}

/** Contenu de la pièce jointe du message de la répétition. */
export function attachmentOf(raw: string): Buffer {
  const part = raw.split('--repetition')[2] ?? '';
  return Buffer.from(part.slice(part.indexOf('\r\n\r\n')).replace(/\s/g, ''), 'base64');
}

/** Une ligne par message : dossier, drapeaux et empreinte du contenu. `\\Recent` dépend de la session. */
export const mailboxLines = (messages: readonly MailboxMessage[]): string[] =>
  messages
    .map(
      ({ folder, flags, raw }) =>
        `${folder} | ${flags.filter((flag) => flag !== '\\Recent').join(' ')} | ${sha256(raw)}`,
    )
    .sort();

/** Dossier de l'utilisateur, avec des accents : « Clients/Été » en UTF-7 modifié (RFC 3501). */
const OWN_FOLDER = 'Clients/&AMk-t&AOk-';

/**
 * Ce qu'une boîte a de plus que ses messages : sous-dossier, drapeaux du standard et mot-clé. Part du
 * premier message, où qu'il soit : celui d'un domaine inconnu peut arriver dans les indésirables.
 * Rend la boîte rangée, et échoue si rien n'a bougé (COPY sur un dossier vide répond OK).
 */
export async function arrangeMailbox(credentials: Credentials): Promise<MailboxMessage[]> {
  const first = (await readMailbox(credentials))[0];
  if (first === undefined) throw new Error('boîte vide : rien à ranger');
  await withImap(credentials, async (command) => {
    await command(`CREATE ${imapQuote(OWN_FOLDER)}`);
    await command(`SELECT ${imapQuote(first.folder)}`);
    await command(`COPY 1 ${imapQuote(OWN_FOLDER)}`);
    await command('STORE 1 +FLAGS (\\Seen \\Flagged repetition)');
  });
  const arranged = await readMailbox(credentials);
  const copied = arranged.some((m) => m.folder === OWN_FOLDER && m.raw === first.raw);
  const flagged = arranged.some((m) => m.flags.includes('repetition'));
  if (!copied || !flagged) throw new Error('boîte non rangée : copie ou drapeaux absents');
  return arranged;
}

/**
 * Client resté à l'écoute (IDLE) à travers Traefik : rend une fonction qui vérifie, passé `ms`, que la
 * session vit encore. Les entrées de Traefik ont un délai de lecture d'une minute par défaut.
 */
export async function idleSession({ username, secret }: Credentials, ms: number) {
  const client = await WireClient.tls(MAIL_PORTS.imaps);
  const start = Date.now();
  await client.until(/^\* OK/);
  await imapCommand(client, `LOGIN ${imapQuote(username)} ${imapQuote(secret)}`);
  await imapCommand(client, 'SELECT INBOX');
  client.write('i1 IDLE\r\n');
  await client.until(/^\+/);
  return async (): Promise<boolean> => {
    await new Promise((r) => setTimeout(r, Math.max(0, start + ms - Date.now())));
    try {
      client.write('DONE\r\n');
      return /^i1 OK/m.test(await client.until(/^i1 /));
    } catch {
      return false;
    } finally {
      client.close();
    }
  };
}
