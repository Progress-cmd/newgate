import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFragment } from './ticket.ts';
import { TICKET } from './test-support.ts';

const at = (hash: string) => {
  history.replaceState(null, '', `/v/pdf.html${hash}`);
  return readFragment(window);
};

describe('readFragment', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the ticket and the language, then removes the whole fragment', () => {
    const before = history.length;
    expect(at(`#t=${TICKET}&lang=fr`)).toEqual({
      ticket: TICKET,
      lang: 'fr',
      page: 1,
      markdown: false,
      live: false,
    });
    expect(at(`#t=${TICKET}&md=1`).markdown).toBe(true);
    expect(location.hash).toBe('');
    expect(location.href).not.toContain(TICKET);
    expect(location.pathname).toBe('/v/pdf.html');
    expect(history.length).toBe(before);
  });

  it('follows a text only when no file is asked for (D-129)', () => {
    expect(at('#live=1&lang=fr')).toMatchObject({ ticket: null, live: true });
    expect(at('#live=2').live).toBe(false);
    expect(at(`#t=${TICKET}&live=1`)).toMatchObject({ ticket: TICKET, live: false });
    expect(at('#t=faux&live=1')).toMatchObject({ ticket: null, live: false });
  });

  it.each([
    '',
    '#t=',
    '#t=abc',
    `#t=${TICKET}x`,
    `#t=${TICKET}%0d%0aX`,
    `#t=${TICKET}&t=${TICKET}`,
    `#t=../${TICKET}`,
  ])('refuses a malformed ticket (%j), and still removes the fragment', (hash) => {
    expect(at(hash).ticket).toBeNull();
    expect(location.hash).toBe('');
  });

  it.each([
    ['12', 12],
    ['0', 1],
    ['-3', 1],
    ['1e3', 1],
    ['1234567', 1],
    ['2"><x', 1],
  ])('opens at the asked page only when it is a number (%j)', (asked, expected) => {
    expect(at(`#t=${TICKET}&page=${encodeURIComponent(asked)}`).page).toBe(expected);
  });

  it.each([
    [['en-GB', 'fr-FR'], '', 'en'],
    [['de-DE', 'fr-CA'], '&lang=es', 'fr'],
    [['de-DE'], '', 'en'],
    [['fr-FR'], '&lang=en', 'en'],
    [['fr-FR'], '&lang=FR"><x', 'fr'],
  ])('takes the language from a closed list (%j, %j)', (languages, lang, expected) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
    expect(at(`#t=${TICKET}${lang}`).lang).toBe(expected);
  });
});
