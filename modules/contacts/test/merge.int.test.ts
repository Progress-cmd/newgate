// Fusion de fiches (D-136) contre un vrai Stalwart : rien ne se perd, et rien n'est supprimé tant que
// la fiche gardée n'est pas écrite.
import { type MailContext, NotFoundError } from '@newgate/module-mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ContactChangedError, ContactTooLargeError, createContactsModule } from '../src/index.ts';
import { type ContactsFixture, startContactsFixture } from './support.ts';

let f: ContactsFixture;
beforeAll(async () => {
  f = await startContactsFixture();
});
afterAll(async () => {
  await f.close();
});

const PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const list = async (ctx: MailContext) =>
  (await f.contacts.listContacts(ctx, { limit: 50, locale: 'fr' })).items;
async function pair(ctx: MailContext) {
  const a = await f.contacts.createContact(ctx, {
    name: { given: 'Léa', family: 'Durand' },
    emails: [{ type: 'home', value: 'lea@example.org' }],
    note: 'Voisine',
  });
  const vcf =
    'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:deux\r\nN:D.;Léa;;;\r\nFN:Léa D.\r\nEMAIL:LEA@example.org\r\nEMAIL:pro@example.org\r\nTEL;TYPE=CELL:06 12\r\nCATEGORIES:Amis\r\nX-SKYPE:lea.d\r\nEND:VCARD\r\n';
  await f.contacts.importVcf(ctx, new TextEncoder().encode(vcf));
  const b = (await list(ctx)).find((c) => c.id !== a.id);
  if (b === undefined) throw new Error('fiche absente');
  await f.contacts.setPhoto(ctx, b.id, PNG);
  return [a.id, b.id] as const;
}

describe('merging contacts', () => {
  it('finds the pair, shows the result, then keeps one card with everything', async () => {
    const ctx = f.user();
    const [a, b] = await pair(ctx);
    const { items, total } = await f.contacts.listDuplicates(ctx, 'fr');
    expect(total).toBe(1);
    expect(items[0]?.reasons).toEqual(['email']);
    expect(items[0]?.contacts.map((c) => c.id).sort()).toEqual([a, b].sort());

    const preview = await f.contacts.previewMerge(ctx, [a, b]);
    expect(preview.dropped).toEqual([{ field: 'name', value: 'Léa D.' }]);
    // Un aperçu n'écrit rien.
    expect(await list(ctx)).toHaveLength(2);

    const shown = await f.contacts.mergeContacts(ctx, [a, b], preview.version);
    expect(await list(ctx)).toHaveLength(1);
    expect(shown).toMatchObject({
      id: a,
      name: { given: 'Léa', family: 'Durand', full: 'Léa Durand' },
      groups: ['Amis'],
      note: 'Voisine',
    });
    expect(shown.emails.map((e) => e.value)).toEqual(preview.contact.emails.map((e) => e.value));
    expect(shown.emails.map((e) => e.value)).toEqual(['lea@example.org', 'pro@example.org']);
    expect(shown.phones.map((p) => p.value)).toEqual(['06 12']);
    // La photo vient de l'autre fiche, et se lit encore une fois celle-ci supprimée.
    expect((await f.contacts.readPhoto(ctx, a)).bytes).toEqual(PNG);
    await expect(f.contacts.getContact(ctx, b)).rejects.toBeInstanceOf(NotFoundError);
    expect((await f.contacts.listDuplicates(ctx, 'fr')).total).toBe(0);
  });

  it('writes nothing when a card changed since the preview', async () => {
    const ctx = f.user();
    const [a, b] = await pair(ctx);
    const { version } = await f.contacts.previewMerge(ctx, [a, b]);
    await f.contacts.updateContact(ctx, b, { note: 'Nouveau' });
    await expect(f.contacts.mergeContacts(ctx, [a, b], version)).rejects.toBeInstanceOf(
      ContactChangedError,
    );
    expect(await list(ctx)).toHaveLength(2);
  });

  it('deletes nothing that changed while the kept card was being written', async () => {
    const ctx = f.user();
    const [a, b] = await pair(ctx);
    const { version } = await f.contacts.previewMerge(ctx, [a, b]);
    let writes = 0;
    const slow = createContactsModule({
      mail: {
        ...f.mail,
        jmap: async (...args: Parameters<typeof f.mail.jmap>) => {
          const answer = await f.mail.jmap(...args);
          const [name] = args[3][0] as [string];
          // Le téléphone écrit juste après la première écriture.
          if (name === 'ContactCard/set' && (writes += 1) === 1) {
            await f.contacts.updateContact(ctx, b, { note: 'Du téléphone' });
          }
          return answer;
        },
      },
    });
    await expect(slow.mergeContacts(ctx, [a, b], version)).rejects.toBeInstanceOf(
      ContactChangedError,
    );
    expect((await f.contacts.getContact(ctx, b)).note).toBe('Du téléphone');
  });

  it('refuses cards too full to compare', async () => {
    const ctx = f.user();
    const emails = (from: number) =>
      Array.from({ length: 600 }, (_, i) => `EMAIL:a${String(from + i)}@example.org\r\n`).join('');
    const vcf = [0, 600]
      .map(
        (from) =>
          `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u${String(from)}\r\nFN:Jean Dupont\r\n${emails(from)}END:VCARD\r\n`,
      )
      .join('');
    await f.contacts.importVcf(ctx, new TextEncoder().encode(vcf));
    const ids = (await list(ctx)).map((c) => c.id);
    expect(ids).toHaveLength(2);
    await expect(f.contacts.previewMerge(ctx, ids)).rejects.toBeInstanceOf(ContactTooLargeError);
  });

  it('never merges a card with itself', async () => {
    const ctx = f.user();
    const { id } = await f.contacts.createContact(ctx, { name: { full: 'Seule' } });
    await expect(f.contacts.previewMerge(ctx, [id, id])).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.contacts.mergeContacts(ctx, [id, id], 'x')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await list(ctx)).toHaveLength(1);
  });

  it('refuses the card of another account', async () => {
    const alice = f.user();
    const [a] = await pair(alice);
    const bob = f.user();
    const mine = await f.contacts.createContact(bob, { name: { full: 'Bob' } });
    await expect(f.contacts.previewMerge(bob, [mine.id, a])).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.contacts.mergeContacts(bob, [mine.id, a], 'x')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await list(alice)).toHaveLength(2);
  });
});
