// « Importer des messages » (D-106) : fichier, rangement, envoi, bilan, reprise, annulation.
import { Blob as NodeBlob } from 'node:buffer';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';
import { type FixtureMessage, mboxFile } from './mbox-fixture.ts';

const t = fr.mail.import;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  // jsdom n'a ni File.stream ni un Blob que Response sache lire.
  vi.stubGlobal('Blob', NodeBlob);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type Mail = ReturnType<typeof fakeMail>;
function open(change?: (mail: Mail) => void, path = '/mail/import') {
  const mail = fakeMail();
  change?.(mail);
  return { mail, view: renderApp({ path, api: mail.api }), user: userEvent.setup() };
}
type User = ReturnType<typeof userEvent.setup>;
async function choose(user: User, messages: readonly FixtureMessage[], name = 'Export.mbox') {
  const file = mboxFile(name, messages);
  const text = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.readAsText(file);
  });
  Object.assign(file, { stream: () => new NodeBlob([text]).stream() });
  await user.upload(await screen.findByLabelText(t.file), file);
}
const press = async (user: User, name: string | RegExp) =>
  user.click(await screen.findByRole('button', { name }));
const INBOX = { labels: 'Inbox' };
const running = (mail: Mail) => {
  mail.imports.push({
    ...{ id: 'i1', state: 'running', createdAt: '2026-12-24T09:00:00Z' },
    ...{ imported: 2, existing: 0, refused: 0, kept: 0 },
  });
};

describe('import', () => {
  it('goes from the folder list to the report, new folders included', async () => {
    const { user, mail } = open(undefined, '/mail');
    await user.click(await screen.findByRole('link', { name: t.title }));
    await choose(user, [INBOX, { labels: 'Clients/Acme,Unread' }, { labels: 'Spam' }]);
    const title = await screen.findByRole('heading', { name: '3 messages trouvés' });
    await waitFor(() => {
      expect(document.activeElement).toBe(title);
    });
    // Rien n'est parti avant l'accord ; le spam n'est pas coché d'avance.
    expect(mail.api.startImport).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /^Spam/ }).checked).toBe(false);
    expect(await axeViolations()).toEqual([]);
    await press(user, t.start);
    await screen.findByRole('heading', { name: t.finished });
    expect(screen.getAllByText('2 importés').length).toBeGreaterThan(0);
    expect(mail.received.map(({ seen }) => seen)).toEqual([true, false]);
    const folders = within(screen.getByRole('navigation', { name: fr.mail.folders }));
    expect(await folders.findByRole('link', { name: /^Clients \/ Acme/ })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('files where the person says, and warns about a folder that empties itself', async () => {
    const { user, mail } = open();
    await choose(user, [{}], 'Voisins.mbox');
    const select = await screen.findByRole('combobox', { name: 'Dossier où ranger « Voisins »' });
    expect(within(select).getByRole('option', { name: 'Nouveau dossier : Voisins' })).toBeTruthy();
    await user.selectOptions(select, fr.mail.roles.trash);
    expect(screen.getByText(t.purged)).toBeTruthy();
    await user.selectOptions(select, 'Projets');
    expect(screen.queryByText(t.purged)).toBeNull();
    await press(user, t.start);
    await screen.findByRole('heading', { name: t.finished });
    expect(mail.received[0]?.mailboxIds).toEqual(['pro']);
    expect(mail.api.createMailbox).not.toHaveBeenCalled();
  });

  it('asks for at least one label', async () => {
    const { user } = open();
    await choose(user, [INBOX]);
    await user.click(await screen.findByRole('checkbox', { name: /^Inbox/ }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t.start }).disabled).toBe(true);
  });

  it('says what is wrong with a file that holds no message', async () => {
    const { user } = open();
    await choose(user, []);
    expect(await screen.findByText(t.noMessages)).toBeTruthy();
    await choose(user, [INBOX]);
    expect(await screen.findByRole('heading', { name: '1 message trouvé' })).toBeTruthy();
    expect(screen.queryByText(t.noMessages)).toBeNull();
  });

  it('comes back to the choices after a refusal, and continues the same import', async () => {
    const { user, mail } = open();
    mail.api.importMessages.mockRejectedValueOnce(
      new ApiError(409, '/problems/import-quota-reached'),
    );
    await choose(user, [INBOX]);
    await press(user, t.start);
    expect(await screen.findByText(fr.problems['import-quota-reached'])).toBeTruthy();
    await press(user, t.continue);
    await screen.findByRole('heading', { name: t.finished });
    expect(mail.api.startImport).toHaveBeenCalledTimes(1);
    expect(mail.api.knownImportMessages).toHaveBeenCalled();
  });

  it('pauses, resumes, and asks before the page is left', async () => {
    const { user, mail } = open();
    let answer: () => void = () => undefined;
    mail.api.listMailboxes.mockClear();
    const list = mail.api.importMessages.getMockImplementation();
    mail.api.importMessages.mockImplementationOnce(async (id, batch) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return list?.(id, batch);
    });
    await choose(user, [INBOX]);
    await press(user, t.start);
    await waitFor(() => {
      expect(mail.api.importMessages).toHaveBeenCalled();
    });
    await press(user, t.pause);
    answer();
    await screen.findByRole('heading', { name: t.paused });
    expect(await axeViolations()).toEqual([]);
    expect(mail.api.finishImport).not.toHaveBeenCalled();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    await user.click(screen.getByRole('link', { name: fr.mail.addresses.title }));
    const dialog = within(await screen.findByRole('dialog', { name: t.leaveTitle }));
    await user.click(dialog.getByRole('button', { name: fr.common.dialog.cancel }));
    await press(user, t.unpause);
    await screen.findByRole('heading', { name: t.finished });
    expect(mail.api.finishImport).toHaveBeenCalledTimes(1);
  });

  it('stops where it is, and can be left; the import stays open', async () => {
    const { user, mail } = open();
    mail.api.importMessages.mockRejectedValue(new ApiError(0, '/problems/network'));
    await choose(user, [INBOX]);
    await press(user, t.start);
    expect(await screen.findByText(t.waiting.network)).toBeTruthy();
    await press(user, t.stop);
    expect(await screen.findByText(t.resume)).toBeTruthy();
    expect(mail.imports[0]?.state).toBe('running');
    expect(mail.api.finishImport).not.toHaveBeenCalled();
  });

  it('finishes or cancels an import left open, after a question', async () => {
    const { user, mail } = open(running);
    await press(user, /^Annuler cet import/);
    const dialog = within(await screen.findByRole('dialog', { name: t.cancelTitle }));
    expect(dialog.getByText(t.cancelText_other.replace('{{count}}', '2'))).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: t.cancelConfirm }));
    expect(await screen.findByText(t.state.cancelled)).toBeTruthy();
    expect(mail.api.cancelImport).toHaveBeenCalledTimes(2);
    expect(await axeViolations()).toEqual([]);

    const other = open(running);
    await press(other.user, /^Terminer l'import/);
    await waitFor(() => {
      expect(other.mail.imports[0]?.state).toBe('done');
    });
  });

  it('names the messages that were too large', async () => {
    const { user, mail } = open();
    mail.api.importMessages.mockRejectedValue(new ApiError(413, '/problems/message-too-large'));
    await choose(user, [{ ...INBOX, subject: 'Vidéo' }]);
    await press(user, t.start);
    expect(await screen.findByText('Vidéo')).toBeTruthy();
    expect(screen.getByText(t.aside.tooLarge_one.replace('{{count}}', '1'))).toBeTruthy();
  });

  it('drops a reading that was cancelled, even when it ends well', async () => {
    const { user } = open();
    const picker = await screen.findByLabelText<HTMLInputElement>(t.file);
    let end: () => void = () => undefined;
    const slow = new File([''], 'archive.zip');
    Object.assign(slow, {
      stream: () =>
        new ReadableStream({
          start: (controller) => {
            end = () => {
              controller.close();
            };
          },
        }),
    });
    await user.upload(picker, slow);
    await press(user, fr.common.dialog.cancel);
    await choose(user, [INBOX]);
    await screen.findByRole('heading', { name: '1 message trouvé' });
    end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { name: '1 message trouvé' })).toBeTruthy();
    expect(screen.queryByText(t.noMessages)).toBeNull();
  });

  it('has the same keys in both languages', () => {
    const keys = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'object' ? keys(v as object).map((s) => `${k}.${s}`) : [k],
      );
    expect(keys(en.mail.import)).toEqual(keys(t));
  });
});
