import { expect, it, vi } from 'vitest';
import { startDownload } from './start-download.ts';

it('downloads without leaving the page: no exit question, even when the link is refused', () => {
  const clicked: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this);
  });
  startDownload('/api/v1/drive/downloads/t.abc');
  expect(clicked.map((a) => [a.getAttribute('href'), a.hasAttribute('download')])).toEqual([
    ['/api/v1/drive/downloads/t.abc', true],
  ]);
  expect(document.querySelector('a')).toBeNull();
});
