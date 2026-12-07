import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { createI18n } from './lib/i18n.ts';

const i18n = createI18n();

function Boot() {
  const { t } = useTranslation();
  return <p>{t('app.loading')}</p>;
}

const container = document.getElementById('root');
if (container === null) throw new Error('élément #root absent de index.html');

createRoot(container).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <Boot />
    </I18nextProvider>
  </StrictMode>,
);
