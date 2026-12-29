// Module contacts contre un vrai Stalwart (D-58, US-2.1.7, US-2.1.8) : recherche sans accents, tri
// Intl.Collator, N et FN écrits, numéro gardé tel quel, correctif minimal vérifié par CardDAV,
// groupes non listés, isolation entre comptes.
import { MailboxFullError, type MailContext, NotFoundError } from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ContactChangedError,
  ContactTooLargeError,
  PHOTO_MAX_BYTES,
  PhotoTooLargeError,
  UnreadablePhotoError,
} from '../src/index.ts';
import { type ContactsFixture, corpus, FULL_TENANT, startContactsFixture } from './support.ts';

let f: ContactsFixture;
beforeAll(async () => {
  f = await startContactsFixture();
});
afterAll(async () => {
  await f.close();
});

const bytes = (text: string) => new TextEncoder().encode(text);

async function dav(ctx: MailContext, method: string, path: string, body?: string) {
  const { accountName } = await f.mail.ensureAccount(ctx);
  const response = await fetch(`${f.stalwart.baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await f.tokens.sign(accountName, ['contacts'])}`,
      'content-type': method === 'PROPFIND' ? 'application/xml' : 'text/vcard; charset=utf-8',
      ...(method === 'PROPFIND' ? { depth: '1' } : {}),
    },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
}

const bookPath = async (ctx: MailContext) =>
  `/dav/card/${encodeURIComponent((await f.mail.ensureAccount(ctx)).accountName)}/default/`;

/** Les cartes d'un carnet, lues par CardDAV. */
async function cardsOverDav(ctx: MailContext): Promise<string[]> {
  const collection = await bookPath(ctx);
  const listing = await dav(
    ctx,
    'PROPFIND',
    collection,
    '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>',
  );
  const hrefs = [...listing.text.matchAll(/<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/g)]
    .map((m) => m[1] ?? '')
    .filter((href) => href !== collection && href.startsWith(collection));
  return Promise.all(hrefs.map(async (href) => (await dav(ctx, 'GET', href)).text));
}

const PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);
/** En-tête JPEG suivi d'octets quelconques : le contenu n'est jamais décodé par le serveur. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);

const unfold = (vcard: string) => vcard.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);

describe('contacts', () => {
  it('lists the default address book', async () => {
    expect(await f.contacts.listAddressBooks(f.user())).toEqual([
      { id: expect.any(String) as string, name: 'Contacts', isDefault: true },
    ]);
  });

  it('writes N and FN, and keeps « +33 6 12 34 56 78 » as typed', async () => {
    const ctx = f.user();
    const created = await f.contacts.createContact(ctx, {
      name: { given: 'Jean', family: 'Valjean' },
      emails: [{ type: 'home', value: 'jean@example.org' }],
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });
    expect(created).toMatchObject({
      name: { given: 'Jean', family: 'Valjean', full: 'Jean Valjean' },
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });
    const [card] = await cardsOverDav(ctx);
    const lines = unfold(card ?? '');
    expect(lines.some((l) => /^N[:;].*Valjean;Jean/.test(l))).toBe(true);
    expect(lines).toContain('FN:Jean Valjean');
    expect(lines.some((l) => /^TEL[:;].*:\+33 6 12 34 56 78$/.test(l))).toBe(true);
  });

  it('adds a first e-mail and a first phone to a contact that had none', async () => {
    const ctx = f.user();
    const created = await f.contacts.createContact(ctx, {
      name: { given: 'Hélène', family: 'Durand' },
      emails: [],
      phones: [],
    });
    const updated = await f.contacts.updateContact(ctx, created.id, {
      emails: [{ type: 'work', value: 'helene@example.org' }],
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });
    expect(updated.emails).toMatchObject([{ type: 'work', value: 'helene@example.org' }]);
    expect(updated.phones).toMatchObject([{ type: 'mobile', value: '+33 6 12 34 56 78' }]);
  });

  it('finds Hélène Durand with « helene » and « dur », and sorts with Intl.Collator', async () => {
    const ctx = f.user();
    for (const full of ['Zoé Martin', 'Ève Abel', 'Eva Adam', 'Émile Zola', 'Hélène Durand']) {
      const [given, family] = full.split(' ');
      await f.contacts.createContact(ctx, {
        name: { given: given ?? '', family: family ?? '' },
        emails: [],
        phones: [],
      });
    }
    for (const query of ['helene', 'dur', 'HÉLÈNE Durand']) {
      const { items } = await f.contacts.listContacts(ctx, { query, limit: 50, locale: 'fr' });
      expect(
        items.map((c) => c.name.full),
        query,
      ).toEqual(['Hélène Durand']);
    }
    const all = await f.contacts.listContacts(ctx, { limit: 50, locale: 'fr' });
    const names = all.items.map((c) => c.name.full);
    expect(names).toEqual([...names].sort(new Intl.Collator('fr').compare));
    expect(names).toHaveLength(5);
  });

  it('lists one address book when asked', async () => {
    const ctx = f.user();
    await f.contacts.createContact(ctx, { name: { family: 'Seule' }, emails: [], phones: [] });
    const [book] = await f.contacts.listAddressBooks(ctx);
    const names = async (addressBookId: string) =>
      (await f.contacts.listContacts(ctx, { addressBookId, limit: 10, locale: 'fr' })).items.map(
        (c) => c.name.full,
      );
    expect(await names(book?.id ?? '')).toEqual(['Seule']);
    expect(await names('autre')).toEqual([]);
    // Le carnet d'un autre ne rend jamais que les contacts de qui demande.
    const other = f.user();
    const page = await f.contacts.listContacts(other, {
      addressBookId: book?.id ?? '',
      limit: 10,
      locale: 'fr',
    });
    expect(page.items).toEqual([]);
  });

  it('pages with an opaque cursor', async () => {
    const ctx = f.user();
    for (const family of ['A', 'B', 'C']) {
      await f.contacts.createContact(ctx, { name: { family }, emails: [], phones: [] });
    }
    const first = await f.contacts.listContacts(ctx, { limit: 2, locale: 'fr' });
    expect(first.items.map((c) => c.name.full)).toEqual(['A', 'B']);
    expect(first.next).not.toBeNull();
    const second = await f.contacts.listContacts(ctx, {
      limit: 2,
      locale: 'fr',
      cursor: first.next ?? '',
    });
    expect(second).toMatchObject({
      items: [expect.objectContaining({ name: { family: 'C', full: 'C' } })],
      next: null,
    });
  });

  it('keeps PHOTO, BDAY and X- properties when the web changes name and phone (D-58)', async () => {
    const ctx = f.user();
    const zoe = corpus('icloud.vcf').split(/(?<=END:VCARD\r\n)/)[0] ?? '';
    expect((await dav(ctx, 'PUT', `${await bookPath(ctx)}zoe.vcf`, zoe)).status).toBe(201);
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    const id = items[0]?.id ?? '';
    const updated = await f.contacts.updateContact(ctx, id, {
      name: { given: 'Zoë' },
      phones: [{ type: 'mobile', value: '07 00 00 00 00' }],
    });
    expect(updated).toMatchObject({
      name: { given: 'Zoë', family: 'Martin', full: 'Zoë Martin' },
      phones: [{ type: 'mobile', value: '07 00 00 00 00' }],
      emails: [{ type: 'other', value: 'zoe@example.org' }],
    });
    const [after] = await cardsOverDav(ctx);
    const lines = unfold(after ?? '');
    // Après le correctif, Stalwart écrit la photo en vCard 4 (`data:` URI) : on compare son contenu.
    const photo = (vcard: string) =>
      /^PHOTO[^\n]*?[:,]([A-Za-z0-9+/]{40,}=*)$/m.exec(vcard.replace(/\r?\n[ \t]/g, ''))?.[1];
    expect(photo(after ?? '')).toBeDefined();
    expect(photo(after ?? '')).toBe(photo(zoe));
    expect(lines.some((l) => /^BDAY[:;].*1990-?03-?16/.test(l))).toBe(true);
    expect(lines.some((l) => /^X-SOCIALPROFILE[:;].*social\.example\/zoe/.test(l))).toBe(true);
    expect(lines.some((l) => /zoe@example\.org/.test(l))).toBe(true);
    expect(lines.some((l) => /07 00 00 00 00/.test(l))).toBe(true);
  });

  it('keeps every field of a complete card between the web and a phone', async () => {
    const ctx = f.user();
    const created = await f.contacts.createContact(ctx, {
      name: { given: 'Léa', family: 'Roux' },
      nickname: 'Lé, Lélé',
      title: 'Directrice',
      websites: ['https://a.example.org'],
      birthday: '--02-29',
      addresses: [
        { type: 'home', extra: 'Bât. C', street: '1 rue A', locality: 'Lyon' },
        { type: 'work', street: '2 rue B', locality: 'Paris' },
      ],
    });
    expect(created).toMatchObject({
      nickname: 'Lé, Lélé',
      title: 'Directrice',
      websites: ['https://a.example.org'],
      birthday: '--02-29',
      addresses: [
        { type: 'home', extra: 'Bât. C', street: '1 rue A', locality: 'Lyon' },
        { type: 'work', street: '2 rue B', locality: 'Paris' },
      ],
    });
    const lines = unfold((await cardsOverDav(ctx))[0] ?? '');
    expect(lines.some((l) => /^BDAY[:;].*--0229$/.test(l))).toBe(true);
    expect(lines.some((l) => /^TITLE[:;].*:Directrice$/.test(l))).toBe(true);
    expect(lines.filter((l) => /^ADR[:;]/.test(l))).toHaveLength(2);

    const [home] = created.addresses;
    const updated = await f.contacts.updateContact(ctx, created.id, {
      birthday: '1988-02-29',
      nickname: null,
      addresses: home === undefined ? [] : [{ ...home, locality: 'Metz' }],
    });
    expect(updated.birthday).toBe('1988-02-29');
    expect(updated.nickname).toBeUndefined();
    expect(updated.addresses).toEqual([{ ...home, locality: 'Metz' }]);
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    // La liste ne porte pas la version : elle ne sert qu'à modifier.
    const { version, ...shown } = updated;
    expect(version).toBeDefined();
    expect(items).toEqual([shown]);
  });

  it('refuses to overwrite a card changed elsewhere since it was read', async () => {
    const ctx = f.user();
    const read = await f.contacts.createContact(ctx, {
      name: { given: 'Léa' },
      emails: [{ type: 'home', value: 'a@example.org' }],
    });
    expect((await f.contacts.getContact(ctx, read.id)).version).toBe(read.version);
    // Un autre contact qui change ne gêne pas.
    await f.contacts.createContact(ctx, { name: { given: 'Autre' } });
    const phone = await f.contacts.updateContact(ctx, read.id, { note: 'écrit ailleurs' });
    expect(phone.version).not.toBe(read.version);
    const late = { title: 'Directrice', version: read.version };
    await expect(f.contacts.updateContact(ctx, read.id, late)).rejects.toBeInstanceOf(
      ContactChangedError,
    );
    const after = await f.contacts.updateContact(ctx, read.id, {
      ...late,
      version: phone.version,
    });
    expect(after).toMatchObject({ title: 'Directrice', note: 'écrit ailleurs' });
  });

  it('keeps two changes made at the same time', async () => {
    const ctx = f.user();
    const { id } = await f.contacts.createContact(ctx, { name: { given: 'Léa' } });
    await Promise.all([
      f.contacts.updateContact(ctx, id, { title: 'Directrice' }),
      f.contacts.updateContact(ctx, id, { note: 'n' }),
      f.contacts.setPhoto(ctx, id, PNG),
    ]);
    const after = await f.contacts.getContact(ctx, id);
    expect(after).toMatchObject({ title: 'Directrice', note: 'n' });
    expect(after.photo).toBeDefined();
  });

  it('says that a card is too heavy when a text no longer fits', async () => {
    const ctx = f.user();
    const heavy = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:pleine\r\nN:Pleine;;;;\r\nFN:Pleine\r\nX-DATA:${'a'.repeat(520_000)}\r\nEND:VCARD\r\n`;
    expect((await dav(ctx, 'PUT', `${await bookPath(ctx)}pleine.vcf`, heavy)).status).toBe(201);
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    await expect(
      f.contacts.updateContact(ctx, items[0]?.id ?? '', { note: 'n'.repeat(9000) }),
    ).rejects.toBeInstanceOf(ContactTooLargeError);
  });

  it('puts, reads, replaces and removes a photo', async () => {
    const ctx = f.user();
    const { id } = await f.contacts.createContact(ctx, { name: { given: 'Léa' }, note: 'x' });
    await expect(f.contacts.readPhoto(ctx, id)).rejects.toBeInstanceOf(NotFoundError);
    const png = await f.contacts.setPhoto(ctx, id, PNG);
    expect(png.photo).toBeDefined();
    expect(await f.contacts.readPhoto(ctx, id)).toEqual({ type: 'image/png', bytes: PNG });
    const jpeg = await f.contacts.setPhoto(ctx, id, JPEG);
    expect(jpeg.photo).not.toBe(png.photo);
    expect(await f.contacts.readPhoto(ctx, id)).toEqual({ type: 'image/jpeg', bytes: JPEG });
    const photos = unfold((await cardsOverDav(ctx))[0] ?? '').filter((l) => l.startsWith('PHOTO'));
    expect(photos).toHaveLength(1);
    // Le type de l'ancienne photo ne reste pas sur la nouvelle.
    expect(photos[0]).not.toMatch(/png/i);
    const removed = await f.contacts.removePhoto(ctx, id);
    expect(removed.photo).toBeUndefined();
    expect(removed.note).toBe('x');
    expect((await f.contacts.removePhoto(ctx, id)).photo).toBeUndefined();
  });

  it('refuses a photo that is too big or not a picture', async () => {
    const ctx = f.user();
    const { id } = await f.contacts.createContact(ctx, { name: { given: 'Léa' } });
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(f.contacts.setPhoto(ctx, id, svg)).rejects.toBeInstanceOf(UnreadablePhotoError);
    const big = new Uint8Array(PHOTO_MAX_BYTES + 1);
    big.set(JPEG);
    await expect(f.contacts.setPhoto(ctx, id, big)).rejects.toBeInstanceOf(PhotoTooLargeError);
    const largest = big.slice(0, PHOTO_MAX_BYTES);
    expect((await f.contacts.setPhoto(ctx, id, largest)).photo).toBeDefined();
  });

  it('says that a card already too heavy cannot take a photo', async () => {
    const ctx = f.user();
    const heavy = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:lourde\r\nN:Lourde;;;;\r\nFN:Lourde\r\nX-DATA:${'a'.repeat(400_000)}\r\nEND:VCARD\r\n`;
    expect((await dav(ctx, 'PUT', `${await bookPath(ctx)}lourde.vcf`, heavy)).status).toBe(201);
    const { items } = await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' });
    const photo = new Uint8Array(PHOTO_MAX_BYTES);
    photo.set(JPEG);
    await expect(f.contacts.setPhoto(ctx, items[0]?.id ?? '', photo)).rejects.toBeInstanceOf(
      PhotoTooLargeError,
    );
  });

  it('never fetches a photo that is only an address, and lets it be replaced', async () => {
    const ctx = f.user();
    const card =
      'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:loin\r\nN:Loin;;;;\r\nFN:Loin\r\nPHOTO;VALUE=uri:https://pist.example.org/p.png\r\nEND:VCARD\r\n';
    expect((await dav(ctx, 'PUT', `${await bookPath(ctx)}loin.vcf`, card)).status).toBe(201);
    const [contact] = (await f.contacts.listContacts(ctx, { limit: 10, locale: 'fr' })).items;
    expect(contact).toMatchObject({ remotePhoto: true });
    const id = contact?.id ?? '';
    await expect(f.contacts.readPhoto(ctx, id)).rejects.toBeInstanceOf(NotFoundError);
    const after = await f.contacts.setPhoto(ctx, id, PNG);
    expect(after.remotePhoto).toBeUndefined();
    expect(after.photo).toBeDefined();
  });

  it('does not list groups (KIND:group, X-ADDRESSBOOKSERVER-KIND:group) as contacts', async () => {
    const ctx = f.user();
    await f.contacts.importVcf(ctx, bytes(corpus('icloud.vcf')));
    await f.contacts.importVcf(
      ctx,
      bytes('BEGIN:VCARD\r\nVERSION:4.0\r\nKIND:group\r\nFN:Amis\r\nUID:v4-group\r\nEND:VCARD\r\n'),
    );
    const { items } = await f.contacts.listContacts(ctx, { limit: 50, locale: 'fr' });
    expect(items.map((c) => c.name.full)).toEqual(['Zoé Martin']);
  });

  it('moves a contact into the trash of history: delete, then 404', async () => {
    const ctx = f.user();
    const created = await f.contacts.createContact(ctx, {
      name: { full: 'Temporaire' },
      emails: [],
      phones: [],
    });
    await f.contacts.deleteContact(ctx, created.id);
    await expect(f.contacts.getContact(ctx, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lists 2 000 contacts in less than 2 s', async () => {
    const ctx = f.user();
    const cards = Array.from(
      { length: 2000 },
      (_, i) =>
        `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:perf-${String(i)}\r\nN:Nom${String(i)};Prénom;;;\r\nFN:Prénom Nom${String(i)}\r\nEMAIL:p${String(i)}@example.org\r\nEND:VCARD\r\n`,
    ).join('');
    expect((await f.contacts.importVcf(ctx, bytes(cards))).created).toBe(2000);
    const started = performance.now();
    const page = await f.contacts.listContacts(ctx, { limit: 100, locale: 'fr' });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(page.items).toHaveLength(100);
  });
});

describe('birthdays', () => {
  it('lists who has one, year known or not, and nobody else’s', async () => {
    const ctx = f.user();
    const people = [
      ['Zoé', '1985-04-12'],
      ['Ana', '--02-29'],
      ['Paul', undefined],
    ] as const;
    const ids = new Map<string, string>();
    for (const [given, birthday] of people) {
      const { id } = await f.contacts.createContact(ctx, {
        name: { given },
        ...(birthday === undefined ? {} : { birthday }),
      });
      ids.set(given, id);
    }
    expect(await f.contacts.listBirthdays(ctx)).toEqual([
      { contactId: ids.get('Ana'), name: 'Ana', birthday: '--02-29' },
      { contactId: ids.get('Zoé'), name: 'Zoé', birthday: '1985-04-12' },
    ]);
    expect(await f.contacts.listBirthdays(f.user())).toEqual([]);
  });
});

describe('contacts isolation', () => {
  it('answers NotFoundError to Bob (other tenant) and Carol (same tenant) for Alice’s contact', async () => {
    const alice = f.user();
    const created = await f.contacts.createContact(alice, {
      name: { full: 'Contact d’Alice' },
      emails: [],
      phones: [],
    });
    await f.contacts.setPhoto(alice, created.id, PNG);
    for (const other of [f.user(parseTenantId(newId())), f.user()]) {
      await expect(f.contacts.getContact(other, created.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        f.contacts.updateContact(other, created.id, { note: 'volé' }),
      ).rejects.toBeInstanceOf(NotFoundError);
      for (const refused of [
        () => f.contacts.readPhoto(other, created.id),
        () => f.contacts.setPhoto(other, created.id, PNG),
        () => f.contacts.removePhoto(other, created.id),
      ]) {
        await expect(refused()).rejects.toBeInstanceOf(NotFoundError);
      }
      await expect(f.contacts.deleteContact(other, created.id)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      expect((await f.contacts.listContacts(other, { limit: 10, locale: 'fr' })).items).toEqual([]);
    }
    expect((await f.contacts.getContact(alice, created.id)).name.full).toBe('Contact d’Alice');
  });
});

it('says that a full mailbox cannot take a new contact (D-120)', async () => {
  const ctx = f.user(FULL_TENANT);
  const contact = { name: { full: 'Zoé' }, emails: [], phones: [] };
  await expect(f.contacts.createContact(ctx, contact)).rejects.toBeInstanceOf(MailboxFullError);
});
