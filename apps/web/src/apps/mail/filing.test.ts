import { describe, expect, it } from 'vitest';
import type { Mailbox } from '../../lib/api.ts';
import { filed, shownIn } from './filing.ts';

const box = (id: string, role: Mailbox['role'] = null): Mailbox => ({
  ...{ id, role, name: id, parentId: null, total: 0, unread: 0 },
});
const BOXES = [
  ...(['inbox', 'sent', 'archive', 'junk', 'trash'] as const).map((role) => box(role, role)),
  box('work'),
  box('bills'),
];
const to = (id: string) => BOXES.find((b) => b.id === id) ?? box(id);
const file = (mailboxIds: string[], target: string, folder?: string) =>
  filed({ mailboxIds }, to(target), folder, BOXES);

describe('ranger un message (D-106)', () => {
  it('leaves only the folder it is seen from', () => {
    expect(file(['inbox', 'work'], 'archive', 'inbox')).toEqual({
      mailboxIds: ['work', 'archive'],
      changes: { mailboxId: 'archive', from: 'inbox' },
    });
    // Déjà dans l'arrivée : il quitte seulement le départ.
    expect(file(['inbox', 'work'], 'work', 'inbox')).toEqual({
      mailboxIds: ['work'],
      changes: { mailboxId: 'work', from: 'inbox' },
    });
  });

  it('goes whole to the trash or junk, and leaves them whole', () => {
    expect(file(['inbox', 'work'], 'trash', 'work')).toEqual({
      mailboxIds: ['trash'],
      changes: { mailboxId: 'trash' },
    });
    expect(file(['junk', 'work'], 'inbox', 'work')?.mailboxIds).toEqual(['inbox']);
  });

  it('leaves the inbox, else its only folder, when seen from a search', () => {
    expect(file(['inbox', 'work'], 'archive')?.changes).toEqual({
      mailboxId: 'archive',
      from: 'inbox',
    });
    expect(file(['work'], 'bills')?.mailboxIds).toEqual(['bills']);
    // Lequel quitter ? Aucun : le tri reste, le dossier s'ajoute.
    expect(file(['work', 'bills'], 'archive')).toEqual({
      mailboxIds: ['work', 'bills', 'archive'],
      changes: { mailboxIds: ['work', 'bills', 'archive'] },
    });
  });

  it('does nothing when nothing would change', () => {
    expect(file(['work'], 'work', 'work')).toBeNull();
    expect(file(['inbox', 'work'], 'work', 'work')).toBeNull();
    expect(file(['archive', 'work'], 'archive')).toBeNull();
    expect(file(['trash'], 'trash')).toBeNull();
  });

  it('shows a message in the folder looked at, else in the first one that is not the trash', () => {
    expect(shownIn({ mailboxIds: ['inbox', 'work'] }, 'work', BOXES)?.id).toBe('work');
    expect(shownIn({ mailboxIds: ['trash', 'work'] }, undefined, BOXES)?.id).toBe('work');
    expect(shownIn({ mailboxIds: ['trash'] }, 'inbox', BOXES)?.id).toBe('trash');
    expect(shownIn({ mailboxIds: ['gone'] }, 'inbox', BOXES)).toBeUndefined();
  });
});
