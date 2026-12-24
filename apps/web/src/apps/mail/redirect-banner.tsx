import { Icon } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useOwnAddresses } from './queries.ts';

/** Une redirection active se voit à chaque ouverture de Mail : posée par un autre, elle ne reste pas cachée. */
export function RedirectBanner() {
  const { t } = useTranslation();
  const active = (useOwnAddresses().data?.items ?? []).flatMap(({ address, redirect }) =>
    redirect?.state === 'active' ? [{ address, destination: redirect.destination }] : [],
  );
  const [first] = active;
  if (first === undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-surface px-4 py-2">
      <Icon name="forward" size={18} />
      <p className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
        {t('mail.addresses.redirect.banner', first)}{' '}
        {active.length > 1 && t('mail.addresses.redirect.bannerMore', { count: active.length - 1 })}
      </p>
      <Link
        to="/mail/addresses"
        className="flex min-h-11 items-center font-medium text-accent underline"
      >
        {t('mail.addresses.redirect.manage')}
      </Link>
    </div>
  );
}
