import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

/** Titre du document : « <page> · <produit> » (RGAA 8.6). */
export function useDocumentTitle(page: string): void {
  const { t } = useTranslation();
  const product = t('product.name');
  useEffect(() => {
    document.title = `${page} · ${product}`;
  }, [page, product]);
}
