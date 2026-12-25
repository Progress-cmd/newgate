import { describe, expect, it, vi } from 'vitest';
import { ApiError, type MailDraft, type MailMessage, type SentResult } from '../../lib/api.ts';
import { createDraftSaver } from './draft-saver.ts';

const draft = (html: string, blobs: string[] = []): MailDraft => ({
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  html,
  attachments: blobs.map((blobId) => ({ blobId, name: 'a', type: 'text/plain', size: 1 })),
});

/** API qui, comme core, donne un nouvel identifiant au message et à ses pièces à chaque écriture. */
function fakeApi() {
  let n = 0;
  const saved = (input: MailDraft) => {
    n += 1;
    return {
      id: `d${String(n)}`,
      attachments: input.attachments.map((a, i) => ({
        ...a,
        blobId: `d${String(n)}-${String(i)}`,
      })),
    } as MailMessage;
  };
  return {
    createDraft: vi.fn((input: MailDraft) => Promise.resolve(saved(input))),
    deleteMessage: vi.fn(() => Promise.resolve()),
    sendDraft: vi.fn((): Promise<SentResult> => Promise.resolve({ refused: [] })),
    updateDraft: vi.fn((_id: string, input: MailDraft) => Promise.resolve(saved(input))),
  };
}

describe('draft saver', () => {
  it('creates once, then replaces the draft under its latest id', async () => {
    const api = fakeApi();
    const saver = createDraftSaver({ api, draftId: null, inReplyTo: 'm1' });
    // Deux enregistrements lancés ensemble ne créent qu'un brouillon.
    await Promise.all([saver.save(draft('a')), saver.save(draft('ab'))]);
    expect(await saver.save(draft('abc'))).toBe('d3');
    expect(api.createDraft).toHaveBeenCalledExactlyOnceWith({ ...draft('a'), inReplyTo: 'm1' });
    expect(api.updateDraft.mock.calls.map(([id, d]) => [id, d.html])).toEqual([
      ['d1', 'ab'],
      ['d2', 'abc'],
    ]);
  });

  it('follows the attachments, whose content moves with each new version', async () => {
    const api = fakeApi();
    const saver = createDraftSaver({ api, draftId: null });
    await saver.save(draft('a', ['b1', 'b2']));
    await saver.save(draft('a', ['b2', 'b3']));
    await saver.save(draft('a', ['b3']));
    const blobs = api.updateDraft.mock.calls.map(([, d]) => d.attachments.map((a) => a.blobId));
    expect(blobs).toEqual([['d1-1', 'b3'], ['d2-1']]);
  });

  it('creates the draft again when it was deleted elsewhere, and recovers from a failure', async () => {
    const api = fakeApi();
    const saver = createDraftSaver({ api, draftId: 'old' });
    api.updateDraft.mockRejectedValueOnce(new ApiError(404, '/problems/not-found'));
    expect(await saver.save(draft('a'))).toBe('d1');
    api.updateDraft.mockRejectedValueOnce(new ApiError(0, '/problems/network'));
    await expect(saver.save(draft('b'))).rejects.toThrow('network');
    expect(await saver.save(draft('b'))).toBe('d2');
  });

  it('never recreates a message that may have left', async () => {
    for (const lost of [new ApiError(0, '/problems/network'), new ApiError(503, '/problems/x')]) {
      const api = fakeApi();
      const saver = createDraftSaver({ api, draftId: null });
      await saver.save(draft('a'));
      api.sendDraft.mockRejectedValueOnce(lost);
      await expect(saver.send()).rejects.toBe(lost);
      expect(api.sendDraft).toHaveBeenCalledWith('d1');
      api.updateDraft.mockRejectedValueOnce(new ApiError(404, '/problems/not-found'));
      await expect(saver.save(draft('a'))).rejects.toMatchObject({
        type: '/problems/draft-already-sent',
      });
      expect(api.createDraft).toHaveBeenCalledTimes(1);
    }
  });

  it('recreates a draft deleted after a clear refusal to send', async () => {
    // 507, boîte pleine (D-120) : refusé avant tout envoi.
    for (const refusal of [
      new ApiError(429, '/problems/send-limit-reached'),
      new ApiError(507, '/problems/mailbox-full'),
    ]) {
      const api = fakeApi();
      const saver = createDraftSaver({ api, draftId: null });
      await saver.save(draft('a'));
      api.sendDraft.mockRejectedValueOnce(refusal);
      await expect(saver.send()).rejects.toThrow();
      api.updateDraft.mockRejectedValueOnce(new ApiError(404, '/problems/not-found'));
      expect(await saver.save(draft('b'))).toBe('d2');
    }
  });

  it('discards the version being written, not the one it replaces', async () => {
    const api = fakeApi();
    const saver = createDraftSaver({ api, draftId: 'old' });
    const saving = saver.save(draft('a'));
    await saver.discard();
    await saving;
    expect(api.deleteMessage).toHaveBeenCalledExactlyOnceWith('d1');
  });

  it('discards nothing when nothing was ever saved', async () => {
    const api = fakeApi();
    await createDraftSaver({ api, draftId: null }).discard();
    expect(api.deleteMessage).not.toHaveBeenCalled();
  });
});
