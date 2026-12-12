// Mail de la répétition (D-82) : les parties sans Docker.
import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  acmeStorage,
  attachmentOf,
  type Conversation,
  delivery,
  mailboxLines,
  messageWithAttachment,
  NEIGHBOUR_SCRIPT,
  sha256,
  wildcardCertificate,
} from './mail.ts';

describe('rehearsal mail', () => {
  it('plays the certificate store of Traefik, with more than the ten days the probe asks', () => {
    const pair = wildcardCertificate('rehearsal.test');
    const leaf = new X509Certificate(pair.cert);
    expect(leaf.checkHost('mail.rehearsal.test')).toBeDefined();
    expect(Date.parse(leaf.validTo) - Date.now()).toBeGreaterThan(30 * 86_400_000);
    const store = JSON.parse(acmeStorage(pair, 'rehearsal.test')) as {
      dns: { Certificates: { key: string }[] };
    };
    expect(Buffer.from(store.dns.Certificates[0]?.key ?? '', 'base64').toString()).toBe(pair.key);
  });

  it('carries an attachment whose content comes back unchanged', () => {
    const attachment = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    const raw = messageWithAttachment('carol@courrier.test', 'essai', attachment);
    expect(sha256(attachmentOf(raw))).toBe(sha256(attachment));
  });

  it('tells apart two mailboxes by folder, flag or content, never by delivery state', () => {
    const message = { folder: 'INBOX', flags: ['\\Seen'], raw: 'a' };
    const line = mailboxLines([message]);
    expect(mailboxLines([{ ...message, flags: ['\\Recent', '\\Seen'] }])).toEqual(line);
    for (const change of [{ folder: 'Archive' }, { flags: [] }, { raw: 'b' }]) {
      expect(mailboxLines([{ ...message, ...change }])).not.toEqual(line);
    }
  });

  it('lets a neighbour hold an SMTP conversation and reports every reply', async () => {
    const received: string[] = [];
    const server = createServer((socket) => {
      socket.write('220-bonjour\r\n220 pret\r\n');
      socket.on('data', (chunk) => {
        received.push(chunk.toString());
        socket.write(received.length === 1 ? '250-A\r\n250 B\r\n' : '550 non\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const conversation: Conversation = {
      host: '127.0.0.1',
      port: typeof address === 'object' && address ? address.port : 0,
      lines: delivery('x@ailleurs.test', 'corps').slice(0, 2),
    };
    const output = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, ['-e', NEIGHBOUR_SCRIPT]);
      child.stdin.end(JSON.stringify(conversation));
      let text = '';
      child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString()));
      child.on('close', () => {
        resolve(text);
      });
    });
    server.close();
    expect(JSON.parse(output)).toEqual(['220-bonjour\r\n220 pret', '250-A\r\n250 B', '550 non']);
    expect(received).toEqual([
      'EHLO voisin.externe.test\r\n',
      'MAIL FROM:<expediteur@externe.test>\r\n',
    ]);
  });
});
