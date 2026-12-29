// Groupes de contacts (D-136) contre un vrai Stalwart : une étiquette `CATEGORIES` par fiche, celle
// qu'écrivent aussi les téléphones.
import { type MailContext, NotFoundError } from '@newgate/module-mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContactsModule } from '../src/index.ts';
import { type ContactsFixture, startContactsFixture } from './support.ts';

let f: ContactsFixture;
beforeAll(async () => {
  f = await startContactsFixture();
});
afterAll(async () => {
  await f.close();
});

const add = async (ctx: MailContext, full: string, groups: string[] = []) =>
  (await f.contacts.createContact(ctx, { name: { full }, groups })).id;
const groupsOf = async (ctx: MailContext, id: string) =>
  [...(await f.contacts.getContact(ctx, id)).groups].sort();
const names = async (ctx: MailContext, group: string) =>
  (await f.contacts.listContacts(ctx, { limit: 50, locale: 'fr', group })).items.map(
    (c) => c.name.full,
  );

describe('contact groups', () => {
  it('reads the categories of a phone, and lists the groups with their size', async () => {
    const ctx = f.user();
    const vcf = ['A', 'B']
      .map(
        (n) =>
          `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${n}\r\nN:${n};;;;\r\nFN:${n}\r\nCATEGORIES:Été,Sport\\, club${n === 'A' ? ',Amis' : ''}\r\nEND:VCARD\r\n`,
      )
      .join('');
    await f.contacts.importVcf(ctx, new TextEncoder().encode(vcf));
    expect(await f.contacts.listGroups(ctx, 'fr')).toEqual([
      { name: 'Amis', count: 1 },
      { name: 'Été', count: 2 },
      { name: 'Sport, club', count: 2 },
    ]);
    expect(await names(ctx, 'Amis')).toEqual(['A']);
    expect(await names(ctx, 'Sport, club')).toEqual(['A', 'B']);
    expect(await names(ctx, 'amis')).toEqual([]);
  });

  it('creates and edits the groups of a card, down to none', async () => {
    const ctx = f.user();
    const id = await add(ctx, 'Léa', ['Famille', 'A/B ~ c']);
    expect(await groupsOf(ctx, id)).toEqual(['A/B ~ c', 'Famille']);
    await f.contacts.updateContact(ctx, id, { groups: ['Travail'] });
    expect(await groupsOf(ctx, id)).toEqual(['Travail']);
    await f.contacts.updateContact(ctx, id, { groups: [] });
    expect(await groupsOf(ctx, id)).toEqual([]);
    await f.contacts.updateContact(ctx, id, { groups: ['Retour'] });
    expect(await groupsOf(ctx, id)).toEqual(['Retour']);
  });

  it('adds and removes several contacts, keeping their other groups', async () => {
    const ctx = f.user();
    const a = await add(ctx, 'A', ['Famille']);
    const b = await add(ctx, 'B');
    expect(await f.contacts.setMembers(ctx, 'A/B ~ c', [a, b, 'inconnu'], true)).toEqual({
      changed: 2,
    });
    expect(await groupsOf(ctx, a)).toEqual(['A/B ~ c', 'Famille']);
    expect(await groupsOf(ctx, b)).toEqual(['A/B ~ c']);
    // Déjà dedans : rien n'est écrit.
    expect(await f.contacts.setMembers(ctx, 'A/B ~ c', [a, b], true)).toEqual({ changed: 0 });
    expect(await f.contacts.setMembers(ctx, 'A/B ~ c', [a, b], false)).toEqual({ changed: 2 });
    expect(await groupsOf(ctx, a)).toEqual(['Famille']);
    expect(await groupsOf(ctx, b)).toEqual([]);
  });

  it('renames a group, joining one that exists, and removes it without touching the cards', async () => {
    const ctx = f.user();
    const a = await add(ctx, 'A', ['Boulot', 'Travail']);
    const b = await add(ctx, 'B', ['Boulot']);
    const c = await add(ctx, 'C', ['Amis']);
    expect(await f.contacts.renameGroup(ctx, 'Boulot', 'Travail')).toEqual({ changed: 2 });
    expect(await groupsOf(ctx, a)).toEqual(['Travail']);
    expect(await groupsOf(ctx, b)).toEqual(['Travail']);
    expect(await f.contacts.removeGroup(ctx, 'Travail')).toEqual({ changed: 2 });
    expect(await f.contacts.listGroups(ctx, 'fr')).toEqual([{ name: 'Amis', count: 1 }]);
    expect(await groupsOf(ctx, c)).toEqual(['Amis']);
    expect((await f.contacts.getContact(ctx, a)).name.full).toBe('A');
    await expect(f.contacts.renameGroup(ctx, 'Travail', 'X')).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.contacts.removeGroup(ctx, 'Travail')).rejects.toBeInstanceOf(NotFoundError);
    // Même nom : rien à faire, et surtout rien à perdre.
    expect(await f.contacts.renameGroup(ctx, 'Amis', 'Amis')).toEqual({ changed: 0 });
    expect(await groupsOf(ctx, c)).toEqual(['Amis']);
  });

  it('keeps the label a phone writes at the same moment', async () => {
    const ctx = f.user();
    const id = await add(ctx, 'Léa');
    let raced = false;
    const slow = createContactsModule({
      mail: {
        ...f.mail,
        jmap: async (...args: Parameters<typeof f.mail.jmap>) => {
          const [name] = args[3][0] as [string];
          // Le téléphone écrit entre la lecture et l'écriture.
          if (name === 'ContactCard/set' && !raced) {
            raced = true;
            await f.contacts.updateContact(ctx, id, { groups: ['Famille'] });
          }
          return f.mail.jmap(...args);
        },
      },
    });
    expect(await slow.setMembers(ctx, 'Chorale', [id], true)).toEqual({ changed: 1 });
    expect(await groupsOf(ctx, id)).toEqual(['Chorale', 'Famille']);
  });

  it('changes a group of more than 500 contacts', async () => {
    const ctx = f.user();
    const vcf = Array.from(
      { length: 620 },
      (_, i) =>
        `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:n${String(i)}\r\nN:N${String(i)};;;;\r\nFN:N${String(i)}\r\nCATEGORIES:Tous\r\nEND:VCARD\r\n`,
    ).join('');
    await f.contacts.importVcf(ctx, new TextEncoder().encode(vcf));
    expect(await f.contacts.renameGroup(ctx, 'Tous', 'Chorale')).toEqual({ changed: 620 });
    expect(await f.contacts.listGroups(ctx, 'fr')).toEqual([{ name: 'Chorale', count: 620 }]);
  });

  it('never reaches the contacts of another account', async () => {
    const alice = f.user();
    const id = await add(alice, 'Léa', ['Famille']);
    const bob = f.user();
    expect(await f.contacts.listGroups(bob, 'fr')).toEqual([]);
    expect(await f.contacts.setMembers(bob, 'Pris', [id], true)).toEqual({ changed: 0 });
    await expect(f.contacts.removeGroup(bob, 'Famille')).rejects.toBeInstanceOf(NotFoundError);
    expect(await groupsOf(alice, id)).toEqual(['Famille']);
  });
});
