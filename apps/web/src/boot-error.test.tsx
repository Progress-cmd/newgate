import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BootError } from './boot-error.tsx';
import { createI18n } from './lib/i18n.ts';

describe('BootError', () => {
  it('announces, in the chosen language, that the configuration is missing', () => {
    const i18n = createI18n({ language: 'fr', storage: globalThis.sessionStorage });
    render(<BootError i18n={i18n} />);
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('boot.configError'));
    expect(i18n.t('boot.configError')).not.toBe('boot.configError');
  });

  it('has the same key in English', () => {
    const i18n = createI18n({ language: 'en', storage: globalThis.sessionStorage });
    expect(i18n.t('boot.configError')).not.toBe('boot.configError');
  });
});
