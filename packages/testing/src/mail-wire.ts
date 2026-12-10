import { connect as connectTcp, type Socket } from 'node:net';
import { connect as connectTls, type TLSSocket } from 'node:tls';

/**
 * Client en ligne minimal pour les faits SMTP et IMAP de Stalwart : il donne la main sur chaque
 * octet envoyé (en-tête PROXY, enveloppe, IDLE), ce qu'une bibliothèque cliente cache.
 */
export class WireClient {
  private buffer = '';
  private closedFlag = false;
  private waiters: (() => void)[] = [];

  private readonly socket: Socket | TLSSocket;

  private constructor(socket: Socket | TLSSocket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.wake();
    });
    const onEnd = () => {
      this.closedFlag = true;
      this.wake();
    };
    socket.on('end', onEnd);
    socket.on('close', onEnd);
    socket.on('error', onEnd);
  }

  /** Connexion TCP en clair, avec éventuellement des octets envoyés avant tout (en-tête PROXY). */
  static async tcp(port: number, preamble?: Buffer): Promise<WireClient> {
    const socket = connectTcp({ host: '127.0.0.1', port });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    if (preamble) socket.write(preamble);
    return new WireClient(socket);
  }

  /** Connexion en TLS implicite ; le certificat auto-signé de Stalwart est accepté. */
  static async tls(port: number): Promise<WireClient> {
    // Boucle locale vers le Stalwart de test, qui n'a qu'un certificat auto-signé.
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    const socket = connectTls({ host: '127.0.0.1', port, rejectUnauthorized: false });
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    return new WireClient(socket);
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  private wake() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter();
  }

  /**
   * Attend que le tampon contienne une ligne complète qui satisfait `pattern`, et rend tout le
   * texte reçu jusqu'à elle (incluse), retiré du tampon. Rejette à la fermeture ou au délai.
   */
  async until(pattern: RegExp, timeoutMs = 10_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const lines = this.buffer.split('\r\n');
      let consumed = 0;
      for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i] ?? '';
        consumed += line.length + 2;
        if (pattern.test(line)) {
          const text = this.buffer.slice(0, consumed);
          this.buffer = this.buffer.slice(consumed);
          return text;
        }
      }
      if (this.closedFlag)
        throw new Error(`connection closed before ${String(pattern)}:\n${this.buffer}`);
      const remaining = deadline - Date.now();
      if (remaining <= 0)
        throw new Error(`timeout waiting for ${String(pattern)}:\n${this.buffer}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Attend la fermeture par le serveur ; rend la durée d'attente en millisecondes. */
  async waitClosed(timeoutMs: number): Promise<number> {
    const start = Date.now();
    while (!this.closedFlag) {
      const remaining = start + timeoutMs - Date.now();
      if (remaining <= 0) throw new Error(`still open after ${String(timeoutMs)} ms`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return Date.now() - start;
  }

  /** Texte reçu et pas encore lu par `until`. */
  pending(): string {
    return this.buffer;
  }

  write(data: string): void {
    this.socket.write(data);
  }

  close(): void {
    this.socket.destroy();
  }
}

/** Réponse SMTP complète (dernière ligne `NNN ` sans tiret) : code et texte. */
export async function smtpReply(client: WireClient): Promise<{ code: number; text: string }> {
  const text = await client.until(/^\d{3} /);
  const last = text.trimEnd().split('\r\n').at(-1) ?? '';
  return { code: Number(last.slice(0, 3)), text };
}

export async function smtpCommand(client: WireClient, line: string) {
  client.write(`${line}\r\n`);
  return smtpReply(client);
}

/** Envoie un message (DATA) ; rend la réponse finale. Le message est en CRLF, sans point final. */
export async function smtpData(client: WireClient, message: string) {
  const data = await smtpCommand(client, 'DATA');
  if (data.code !== 354) return data;
  const body = message
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
  client.write(`${body}\r\n.\r\n`);
  return smtpReply(client);
}

export const plainAuth = (user: string, secret: string) =>
  Buffer.from(`\0${user}\0${secret}`).toString('base64');

let imapTag = 0;

/** Commande IMAP étiquetée : rend tout le texte reçu et l'état final (`OK`, `NO`, `BAD`). */
export async function imapCommand(client: WireClient, command: string) {
  const tag = `t${String(++imapTag)}`;
  client.write(`${tag} ${command}\r\n`);
  const text = await client.until(new RegExp(`^${tag} (OK|NO|BAD)`));
  const status = /\r\n$/.test(text) ? (text.trimEnd().split('\r\n').at(-1) ?? '') : '';
  return { status: status.split(' ')[1] ?? '', text };
}

/** Quote IMAP d'une chaîne (RFC 3501, `quoted`). */
export const imapQuote = (value: string) => `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/** En-tête PROXY v2 (RFC du protocole PROXY de HAProxy) pour une connexion TCP IPv4. */
export function proxyV2Header(
  source: string,
  sourcePort: number,
  destination: string,
  destinationPort: number,
): Buffer {
  const signature = Buffer.from([
    0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a,
  ]);
  const address = Buffer.alloc(12);
  source.split('.').forEach((byte, i) => address.writeUInt8(Number(byte), i));
  destination.split('.').forEach((byte, i) => address.writeUInt8(Number(byte), 4 + i));
  address.writeUInt16BE(sourcePort, 8);
  address.writeUInt16BE(destinationPort, 10);
  const header = Buffer.alloc(4);
  header.writeUInt8(0x21, 0); // version 2, PROXY
  header.writeUInt8(0x11, 1); // TCP sur IPv4
  header.writeUInt16BE(address.length, 2);
  return Buffer.concat([signature, header, address]);
}
