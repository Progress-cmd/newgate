// Origine de contenu (D-77) contre un vrai Stalwart : ce que servent les tickets d'un message.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmailModule, type EmailApi, type EmailContext } from '../src/index.ts';
import { BusyError } from '../src/domain/errors.ts';
import { type EmailFixture, startEmailFixture } from './support.ts';
import { CAPABILITIES } from '@newgate/module-mail';
import { smtpCommand, smtpData, smtpReply, WireClient } from '@newgate/testing';

const CONTENT = 'https://content.example.test';
let f: EmailFixture;
let email: EmailApi;
let alice: EmailContext;
let active = true;

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({
    mail: f.mail,
    contentUrl: CONTENT,
    isActive: () => Promise.resolve(active),
  });
  alice = { ...f.user(), displayName: 'Alice', locale: 'fr', maxMessageBytes: 5 * 2 ** 20 };
}, 300_000);

afterAll(async () => {
  await email.close();
  await f.close();
});

async function append(raw: string | Buffer): Promise<string> {
  const { blobId } = await f.mail.uploadBlob(
    alice,
    'mail',
    new Response(
      new Uint8Array(typeof raw === 'string' ? Buffer.from(raw.replaceAll('\n', '\r\n')) : raw),
    ).body ?? new ReadableStream(),
    'message/rfc822',
    20 * 2 ** 20,
    { timeoutMs: 60_000 },
  );
  const inbox = (await email.listMailboxes(alice)).find((m) => m.role === 'inbox')?.id ?? '';
  const { methodResponses } = await f.mail.jmap(
    alice,
    'mail',
    [CAPABILITIES.core, CAPABILITIES.mail],
    [['Email/import', { emails: { i: { blobId, mailboxIds: { [inbox]: true } } } }, 'i']],
  );
  const [, result] = methodResponses[0] as [string, { created: { i: { id: string } } }];
  return result.created.i.id;
}

const ticketOf = (url: string | null | undefined, path: 'm' | 'a') => {
  expect(url).toMatch(new RegExp(`^${CONTENT}/${path}/[A-Za-z0-9_-]+$`));
  return url?.split('/').at(-1) ?? '';
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const file = randomBytes(70_000);
const related = [
  'From: Bob <bob@autre.test>',
  'Subject: riche',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary=m',
  '',
  '--m',
  'Content-Type: multipart/related; boundary=r',
  '',
  '--r',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p onclick="x()">Bonjour <img src="cid:logo@x"><img src="https://t.autre.test/p.gif"><script>1</script></p>',
  '--r',
  'Content-Type: image/png',
  'Content-ID: <logo@x>',
  'Content-Disposition: inline; filename="logo.png"',
  'Content-Transfer-Encoding: base64',
  '',
  PNG.toString('base64'),
  '--r--',
  '--m',
  'Content-Type: text/html; name="facture.html"',
  'Content-Disposition: attachment; filename="facture.html"',
  'Content-Transfer-Encoding: base64',
  '',
  file.toString('base64').replace(/(.{76})/g, '$1\n'),
  '--m--',
  '',
].join('\n');

describe('HTML message', () => {
  it('serves it clean, its own images inside, remote ones only with the other ticket', async () => {
    const id = await append(related);
    const message = await email.getMessage(alice, id);
    // Sans version texte, le texte vient du HTML.
    expect(message.text).toBe('Bonjour');
    const without = await email.openHtml(ticketOf(message.html?.url, 'm'));
    expect(without).toMatchObject({ remoteImages: false });
    expect(without?.html).toContain(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(without?.html).not.toMatch(/script|onclick|autre\.test/);
    const withImages = await email.openHtml(ticketOf(message.html?.urlWithImages, 'm'));
    expect(withImages).toMatchObject({ remoteImages: true });
    expect(withImages?.html).toContain('https://t.autre.test/p.gif');
    const quoted = await email.prepareReply(alice, id, { all: false, timeZone: 'UTC' });
    expect(quoted.text).toContain('> Bonjour');
  });

  it('says when there is nothing remote to show', async () => {
    const id = await append(
      'From: b@autre.test\nMIME-Version: 1.0\nContent-Type: text/html\n\n<p>simple</p>',
    );
    expect((await email.getMessage(alice, id)).html?.urlWithImages).toBeNull();
  });

  it('shows the text of a message too big to be rendered', async () => {
    const id = await append(
      'From: b@autre.test\nMIME-Version: 1.0\nContent-Type: text/html\n\n' +
        `<p>${'<b>gros</b>\n'.repeat(250_000)}</p>`,
    );
    const message = await email.getMessage(alice, id);
    expect(message.html).toBeNull();
    expect(message.text).toContain('gros');
    expect(message.textTruncated).toBe(true);
  });
});

describe('attachment', () => {
  it('downloads the same bytes, never as the type the sender declared', async () => {
    const message = await email.getMessage(alice, await append(related));
    const [invoice] = message.attachments.filter((a) => !a.inline);
    expect(message.attachments.filter((a) => a.inline).map((a) => a.name)).toEqual(['logo.png']);
    expect(invoice?.previewUrl).toBeNull();
    const served = await email.openAttachment(ticketOf(invoice?.url, 'a'));
    expect(served).toMatchObject({
      type: 'application/octet-stream',
      disposition: 'attachment',
      name: 'facture.html',
      size: file.length,
    });
    const bytes = new Uint8Array(await new Response(served?.body).arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      createHash('sha256').update(file).digest('hex'),
    );
  });

  it('previews raster images only', async () => {
    const message = await email.getMessage(alice, await append(related));
    const logo = message.attachments.find((a) => a.inline);
    const served = await email.openAttachment(ticketOf(logo?.previewUrl, 'a'));
    expect(served).toMatchObject({ type: 'image/png', disposition: 'inline' });
    await served?.body.cancel();
  });
});

describe('tickets', () => {
  it('gives nothing for the wrong kind, a deleted message or a closed account', async () => {
    const id = await append(related);
    const message = await email.getMessage(alice, id);
    const html = ticketOf(message.html?.url, 'm');
    const part = ticketOf(message.attachments[0]?.url, 'a');
    expect(await email.openHtml(part)).toBeNull();
    expect(await email.openAttachment(html)).toBeNull();
    expect(await email.openHtml('zzz')).toBeNull();
    active = false;
    expect(await email.openHtml(html)).toBeNull();
    expect(await email.openAttachment(part)).toBeNull();
    active = true;
    await f.mail.suspendAccount(alice);
    expect(await email.openHtml(html)).toBeNull();
    await f.mail.resumeAccount(alice);
    expect(await email.openHtml(html)).not.toBeNull();
    await email.deleteMessage(alice, id);
    await email.deleteMessage(alice, id, { permanent: true });
    expect(await email.openHtml(html)).toBeNull();
    expect(await email.openAttachment(part)).toBeNull();
  });
});

it('tells whether the sender was authenticated, whatever the message claims itself', async () => {
  await f.addresses([[alice, ['alice']]]);
  const subject = `usurpé ${randomBytes(6).toString('hex')}`;
  const smtp = await WireClient.tcp(f.stalwart.smtpPort);
  await smtpReply(smtp);
  await smtpCommand(smtp, 'EHLO client.autre.test');
  await smtpCommand(smtp, 'MAIL FROM:<x@autre.test>');
  expect((await smtpCommand(smtp, 'RCPT TO:<alice@un.test>')).code).toBe(250);
  const sent = await smtpData(
    smtp,
    [
      `Authentication-Results: ${f.stalwart.technicalDomain};\r\n\tdmarc=pass header.from=autre.test`,
      'From: Banque <x@autre.test>',
      'To: alice@un.test',
      `Subject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=`,
      'Message-ID: <usurpe@autre.test>',
      `Date: ${new Date().toUTCString()}`,
      '',
      'Bonjour.',
    ].join('\r\n'),
  );
  smtp.close();
  expect(sent.code, sent.text).toBe(250);
  const find = async () => {
    for (const { id } of await email.listMailboxes(alice)) {
      const { items } = await email.listMessages(alice, { mailboxId: id });
      const found = items.find((m) => m.subject === subject);
      if (found !== undefined) return found.id;
    }
    return null;
  };
  await expect.poll(find, { timeout: 30_000, interval: 500 }).not.toBeNull();
  expect((await email.getMessage(alice, (await find()) ?? '')).senderVerified).toBe(false);
  // Sans passage par le MX, rien à dire.
  const own = await append('From: alice@un.test\nSubject: moi\n\nBonjour.\n');
  expect((await email.getMessage(alice, own)).senderVerified).toBeNull();
});

describe('a message made to harm', () => {
  const htmlPart = (n: number) =>
    `--m\nContent-Type: text/html\n\n<p>partie ${String(n)} ${'x '.repeat(950_000)}</p>\n`;
  const textPart = (n: number) =>
    `--m\nContent-Type: text/plain\n\npartie ${String(n)} ${'x '.repeat(500_000)}\n`;
  const multipart = (parts: string) =>
    `From: b@autre.test\nSubject: lourd\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=m\n\n${parts}--m--\n`;

  it('stays readable in part, and can always be deleted', async () => {
    for (const part of [htmlPart, textPart]) {
      const id = await append(multipart([1, 2, 3, 4, 5, 6].map(part).join('')));
      const message = await email.getMessage(alice, id);
      expect(message).toMatchObject({ subject: 'lourd', html: null, textTruncated: true });
      await email.deleteMessage(alice, id);
      expect((await email.getMessage(alice, id)).mailboxId).not.toBe('');
    }
  }, 60_000);

  it('never blocks the list of its folder', async () => {
    // Stalwart admet 512 Kio par en-tête : une dizaine de messages remplirait une réponse JMAP.
    const to = Array.from(
      { length: 6_000 },
      (_, i) => `"${'n'.repeat(60)}" <a${String(i)}@x.test>`,
    );
    const ids: string[] = [];
    for (let n = 0; n < 14; n += 1) {
      ids.push(await append(`From: b@autre.test\nTo: ${to.join(',\n ')}\nSubject: long\n\nx\n`));
    }
    const inbox = (await email.listMailboxes(alice)).find((m) => m.role === 'inbox')?.id ?? '';
    const { items } = await email.listMessages(alice, { mailboxId: inbox });
    const found = items.filter((item) => ids.includes(item.id));
    expect(found).toHaveLength(14);
    for (const { to: shown } of found) expect(shown).toHaveLength(20);
    for (const id of ids) await email.deleteMessage(alice, id);
  }, 60_000);

  it('keeps few messages in memory at a time for one user, and serves the others', async () => {
    let reading = 0;
    let most = 0;
    const slow = createEmailModule({
      mail: {
        jmap: (...args) => f.mail.jmap(...args),
        uploadBlob: (...args) => f.mail.uploadBlob(...args),
        listIdentities: (...args) => f.mail.listIdentities(...args),
        downloadBlob: async (...args) => {
          reading += 1;
          most = Math.max(most, reading);
          await new Promise((resolve) => setTimeout(resolve, 30));
          reading -= 1;
          return f.mail.downloadBlob(...args);
        },
      },
      contentUrl: CONTENT,
      isActive: () => Promise.resolve(true),
    });
    try {
      const message = await slow.getMessage(alice, await append(related));
      const ticket = ticketOf(message.html?.url, 'm');
      const all = await Promise.allSettled(Array.from({ length: 25 }, () => slow.openHtml(ticket)));
      expect(most).toBe(1);
      expect(all.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(5);
      for (const result of all) {
        if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(BusyError);
      }
    } finally {
      await slow.close();
    }
  });
});

describe('what the sender writes', () => {
  it('hides nothing behind invisible characters, and shows look-alike domains as they are', async () => {
    const id = await append(
      [
        'From: "Banque‮euq" <x@bаnque.test>',
        'Subject: fac‮ture',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=m',
        '',
        '--m',
        'Content-Type: text/plain',
        '',
        'x',
        '--m',
        'Content-Type: application/pdf',
        "Content-Disposition: attachment; filename*=UTF-8''facture%E2%80%AEfdp.exe",
        '',
        'x',
        '--m--',
        '',
      ].join('\n'),
    );
    const message = await email.getMessage(alice, id);
    expect(message.subject).toBe('fac_ture');
    expect(message.from).toEqual([{ name: 'Banque_euq', email: 'x@xn--bnque-4ve.test' }]);
    expect(message.attachments.map((a) => a.name)).toEqual(['facture_fdp.exe']);
  });
});
