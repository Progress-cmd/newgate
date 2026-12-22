import { describe, expect, it } from 'vitest';
import { contentUrlOn } from './content-url.ts';

const ORIGIN = 'https://content.example.org';

describe('contentUrlOn (D-77, D-94)', () => {
  it('keeps an address of the content origin, fragment included', () => {
    const url = `${ORIGIN}/v/pdf.html#t=abc`;
    expect(contentUrlOn(ORIGIN, url)).toBe(url);
  });

  it.each([
    'https://evil.test/v/pdf.html',
    'http://content.example.org/v/pdf.html',
    'https://content.example.org.evil.test/v/pdf.html',
    'javascript:alert(1)',
    '/v/pdf.html',
    '',
    null,
    undefined,
  ])('refuses %s', (url) => {
    expect(contentUrlOn(ORIGIN, url)).toBeNull();
  });

  it('refuses everything without a content origin', () => {
    expect(contentUrlOn(null, `${ORIGIN}/v/pdf.html`)).toBeNull();
  });
});
