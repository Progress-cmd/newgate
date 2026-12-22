// CSP des pages de visionneuse (D-95), au caractère près.
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_APP_ORIGIN,
  RUNTIME_VIEWER_CONTENT_ORIGIN,
  viewerContentSecurityPolicy,
} from './viewer-csp.ts';

const expected = (content: string, app: string) =>
  `default-src 'none'; script-src ${content}/v/; worker-src ${content}/v/; ` +
  `connect-src ${content}/d ${content}/v/; img-src ${content}/v/ blob: data:; ` +
  `style-src ${content}/v/; font-src ${content}/v/; frame-ancestors ${app}; ` +
  `base-uri 'none'; form-action 'none'; object-src 'none'; ` +
  `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`;

describe('viewerContentSecurityPolicy', () => {
  it('names the origins, and carries the sandbox directive', () => {
    expect(
      viewerContentSecurityPolicy({
        appOrigin: 'https://app.example.org',
        contentOrigin: 'https://content.example.org:8443',
      }),
    ).toBe(expected('https://content.example.org:8443', 'https://app.example.org'));
  });

  it('keeps tokens for the image, replaced when it starts (D-50)', () => {
    expect(RUNTIME_APP_ORIGIN).toBe('__NEWGATE_APP_ORIGIN__');
    expect(RUNTIME_VIEWER_CONTENT_ORIGIN).toBe('__NEWGATE_CONTENT_ORIGIN__');
    expect(viewerContentSecurityPolicy({ mode: 'runtime' })).toBe(
      expected('__NEWGATE_CONTENT_ORIGIN__', '__NEWGATE_APP_ORIGIN__'),
    );
  });

  it.each([
    'http://app.example.org',
    'https://app.example.org/path',
    'https://*.example.org',
    'https://app.example.org; script-src *',
    "'self'",
    '',
  ])('refuses %j as an origin', (value) => {
    const good = 'https://content.example.org';
    expect(() => viewerContentSecurityPolicy({ appOrigin: value, contentOrigin: good })).toThrow();
    expect(() => viewerContentSecurityPolicy({ appOrigin: good, contentOrigin: value })).toThrow();
  });
});
