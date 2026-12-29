// Import `.vcf` contre un vrai Stalwart (D-64, US-2.1.9) : vCard 2.1, 3.0 et 4.0, accents gardés,
// aucun doublon même sans UID, aucune URL suivie, photo trop grosse refusée avec sa raison.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IMPORT_MAX_CARDS, ImportTooLargeError, MalformedImportError } from '../src/index.ts';
import { type ContactsFixture, corpus, startContactsFixture } from './support.ts';

let f: ContactsFixture;
beforeAll(async () => {
  f = await startContactsFixture();
});
afterAll(async () => {
  await f.close();
});

const bytes = (text: string) => new TextEncoder().encode(text);
const card = (uid: string, extra = '') =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\n${uid === '' ? '' : `UID:${uid}\r\n`}N:Nom;${uid};;;\r\nFN:${uid} Nom\r\n${extra}END:VCARD\r\n`;

describe('contacts import: corpus', () => {
  it('keeps the accents of vCard 2.1 QUOTED-PRINTABLE, in UTF-8 and Windows-1252', async () => {
    const ctx = f.user();
    expect(await f.contacts.importVcf(ctx, bytes(corpus('android.vcf')))).toEqual({
      created: 3,
      skipped: 0,
      failed: [],
    });
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    expect(items.map((c) => c.name.full)).toEqual([
      'Émile Zola',
      'François Lévesque',
      'Hélène Durand',
    ]);
    expect(items[1]).toMatchObject({
      name: { given: 'François', family: 'Lévesque' },
      organization: 'Société Générale des Eaux',
      note: 'Rencontré au salon\r\nÀ rappeler en août',
      phones: [{ type: 'work', value: '01 23 45 67 89' }],
    });
    expect(items[2]).toMatchObject({
      phones: [
        { type: 'mobile', value: '+33 6 12 34 56 78' },
        { type: 'home', value: '04 78 00 00 00' },
      ],
      addresses: [
        {
          street: '12 rue de l’Église',
          locality: 'Lyon',
          postcode: '69002',
          country: 'France',
        },
      ],
    });
  });

  it('imports a real Android export: accents, duplicated numbers and a truncated photo', async () => {
    const ctx = f.user();
    expect(await f.contacts.importVcf(ctx, bytes(corpus('android-export.vcf')))).toEqual({
      created: 4,
      skipped: 0,
      failed: [],
    });
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    expect(items.map((c) => c.name.full)).toEqual(['B Jérôme', 'Lucas Bérenger', 'Paul D', 'test']);
    expect(items[0]).toMatchObject({
      name: { given: 'B', family: 'Jérôme' },
      emails: [{ type: 'home', value: 'jerome.b@example.org' }],
    });
    expect(items[1]).toMatchObject({ name: { given: 'Lucas', family: 'Bérenger' } });
  });

  for (const file of ['android.vcf', 'android-export.vcf', 'google.vcf', 'icloud.vcf']) {
    it(`imports ${file} twice without a duplicate, even without UID`, async () => {
      const ctx = f.user();
      const first = await f.contacts.importVcf(ctx, bytes(corpus(file)));
      expect(first.created).toBeGreaterThan(0);
      expect(first.failed).toEqual([]);
      expect(await f.contacts.importVcf(ctx, bytes(corpus(file)))).toEqual({
        created: 0,
        skipped: first.created,
        failed: [],
      });
    });
  }
});

describe('contacts import: safety', () => {
  it('never fetches the URL of a PHOTO', async () => {
    let hits = 0;
    const witness: Server = createServer((_req, res) => {
      hits += 1;
      res.end('jpeg');
    });
    await new Promise<void>((resolve) => witness.listen(0, '127.0.0.1', resolve));
    const { port } = witness.address() as AddressInfo;
    try {
      const ctx = f.user();
      const result = await f.contacts.importVcf(
        ctx,
        bytes(card('photo-url', `PHOTO;VALUE=URI:http://127.0.0.1:${String(port)}/me.jpg\r\n`)),
      );
      expect(result.created).toBe(1);
      await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(hits).toBe(0);
    } finally {
      await new Promise((resolve) => witness.close(resolve));
    }
  });

  it('refuses a photo over 1 MiB with its reason, and imports the other cards', async () => {
    const ctx = f.user();
    const photo = Buffer.alloc(2 ** 20 + 1, 7).toString('base64');
    const result = await f.contacts.importVcf(
      ctx,
      bytes(card('big-photo', `PHOTO;ENCODING=b;TYPE=JPEG:${photo}\r\n`) + card('small')),
    );
    expect(result).toEqual({
      created: 1,
      skipped: 0,
      failed: [{ uid: 'big-photo', reason: 'photoTooLarge' }],
    });
  });

  it('refuses a file that is not a vCard, and imports nothing', async () => {
    const ctx = f.user();
    for (const text of ['hello, not a vcard', 'PK\u0003\u0004zip archive']) {
      await expect(f.contacts.importVcf(ctx, bytes(text))).rejects.toBeInstanceOf(
        MalformedImportError,
      );
    }
    expect((await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' })).items).toEqual([]);
  });

  it(`refuses more than ${String(IMPORT_MAX_CARDS)} cards without importing any`, async () => {
    const ctx = f.user();
    const many = Array.from({ length: IMPORT_MAX_CARDS + 1 }, (_, i) => card(`m${String(i)}`)).join(
      '',
    );
    await expect(f.contacts.importVcf(ctx, bytes(many))).rejects.toBeInstanceOf(
      ImportTooLargeError,
    );
    expect((await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' })).items).toEqual([]);
  });
});
