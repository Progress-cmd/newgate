import { describe, expect, it } from 'vitest';
import { createByteReader, MAX_BATCH_BYTES, messageIdsOf, readBatchHeader } from './import.ts';
import { importMark, readImportMark } from './import-mark.ts';
import { InvalidBatchError } from './errors.ts';
import { AUTH_RESULTS, type JmapEmail, toMessage } from './views.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const stream = (...parts: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
function framed(header: unknown): Uint8Array {
  const json = bytes(typeof header === 'string' ? header : JSON.stringify(header));
  const out = new Uint8Array(4 + json.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  return out;
}
const one = { size: 3, receivedAt: '2015-03-03T09:30:05.900+01:00', mailboxIds: ['a'] };
const read = (header: unknown) => readBatchHeader(createByteReader(stream(framed(header))));

describe('lot', () => {
  it('reads the header then each message, whatever the chunks', async () => {
    const whole = new Uint8Array([
      ...framed({ messages: [one, { ...one, seen: true }] }),
      ...bytes('abcdef'),
    ]);
    const reader = createByteReader(stream(...[...whole].map((byte) => new Uint8Array([byte]))));
    expect(await readBatchHeader(reader)).toEqual([
      {
        size: 3,
        receivedAt: '2015-03-03T08:30:05Z',
        mailboxIds: ['a'],
        seen: false,
        flagged: false,
        answered: false,
        draft: false,
      },
      expect.objectContaining({ seen: true }),
    ]);
    expect(new TextDecoder().decode(await reader.read(3))).toBe('abc');
    expect(new TextDecoder().decode(await reader.read(3))).toBe('def');
    await expect(reader.end()).resolves.toBeUndefined();
  });

  it('refuses a batch cut short or followed by something else', async () => {
    await expect(createByteReader(stream(bytes('ab'))).read(3)).rejects.toBeInstanceOf(
      InvalidBatchError,
    );
    const reader = createByteReader(stream(bytes('abc'), bytes('d')));
    await reader.read(3);
    await expect(reader.end()).rejects.toBeInstanceOf(InvalidBatchError);
  });

  it.each([
    ['pas du JSON', '{'],
    ['vide', { messages: [] }],
    ['sans dossier', { messages: [{ ...one, mailboxIds: [] }] }],
    ['champ inconnu', { messages: [{ ...one, folder: 'Travail' }] }],
    ['taille nulle', { messages: [{ ...one, size: 0 }] }],
    ['date impossible', { messages: [{ ...one, receivedAt: '1950-01-01T00:00:00Z' }] }],
    ['trop de messages', { messages: Array.from({ length: 201 }, () => one) }],
    ['trop lourd', { messages: [one, { ...one, size: MAX_BATCH_BYTES }] }],
  ])('refuses a header: %s', async (_label, header) => {
    await expect(read(header)).rejects.toBeInstanceOf(InvalidBatchError);
  });

  it('refuses a header that claims to be huge without reading it', async () => {
    const prefix = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    await expect(readBatchHeader(createByteReader(stream(prefix)))).rejects.toBeInstanceOf(
      InvalidBatchError,
    );
  });
});

describe('marque d’un message importé', () => {
  const id = '01a26a11-94ce-7dfa-a7c4-405c2c6d0ebb';
  const fingerprint = 'ab'.repeat(32);

  it('is read back, from the first header only', () => {
    const value = (importMark(id, fingerprint).split('\r\n')[1] ?? '').replace(
      'X-NewGate-Import:',
      '',
    );
    expect(readImportMark([`${value}\r\n`, ' autre'])).toEqual({ importId: id, fingerprint });
    expect(readImportMark([' autre', value])).toBeNull();
    expect(readImportMark([])).toBeNull();
  });

  it('never lets the sender of an imported message pass for verified, nor for suspicious', () => {
    const email = (results: string[]): JmapEmail => ({
      id: 'a',
      receivedAt: '2015-03-03T08:30:05Z',
      from: [{ name: null, email: 'paul@banque.test' }],
      [AUTH_RESULTS]: results,
    });
    const forged = ' mx.test;\r\n\tdkim=pass header.d=banque.test;\r\n\tdmarc=pass';
    expect(toMessage(email([forged])).senderVerified).toBe(true);
    expect(toMessage(email([' newgate.import; none\r\n', forged])).senderVerified).toBeNull();
    // Suite d'en-tête placée au début du message pour prolonger la marque.
    expect(
      toMessage(email([' newgate.import; none;\r\n\tdmarc=pass\r\n'])).senderVerified,
    ).toBeNull();
  });
});

describe('messageIdsOf', () => {
  it('finds the identifier in the headers, folded or not, never in the body', () => {
    expect(messageIdsOf(bytes('From: a\r\nMessage-ID: <x@y.test>\r\n\r\ncorps'))).toEqual([
      'x@y.test',
    ]);
    expect(messageIdsOf(bytes('From: a\nmessage-id:\n <x@y.test>\n\ncorps'))).toEqual(['x@y.test']);
    expect(messageIdsOf(bytes('From: a\r\n\r\nMessage-ID: <x@y.test>\r\n'))).toEqual([]);
    expect(messageIdsOf(bytes('Message-ID:\r\nFrom: a\r\n\r\n'))).toEqual([]);
    expect(messageIdsOf(bytes('Message-ID: nu\r\nMessage-ID: <b>\r\n\r\n'))).toEqual(['nu', 'b']);
  });
});
