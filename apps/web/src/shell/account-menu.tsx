import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { Me } from '../lib/api.ts';
import type { AuthUser } from '../lib/auth.ts';
import { isLanguage, LANGUAGES } from '../lib/i18n.ts';
import { useServices } from '../lib/services.ts';

export function displayName(user: AuthUser, me: Me | undefined): string {
  return me?.user.displayName ?? user.profile.name ?? user.profile.email ?? user.profile.sub;
}

/** Menu du compte : identité, organisation, langue et déconnexion. */
export function AccountMenu({ user, me }: { user: AuthUser; me: Me | undefined }) {
  const { t, i18n } = useTranslation();
  const { auth } = useServices();
  const email = me?.user.email ?? user.profile.email;
  return (
    <Menu>
      <MenuTrigger>{displayName(user, me)}</MenuTrigger>
      <MenuContent>
        <MenuLabel>
          {email !== undefined && <span className="block">{email}</span>}
          {me !== undefined && (
            <span className="block font-medium text-text">{me.tenant.name}</span>
          )}
        </MenuLabel>
        <MenuSeparator />
        <MenuRadioGroup
          aria-label={t('account.language')}
          value={i18n.language}
          onValueChange={(language) => {
            if (isLanguage(language)) void i18n.changeLanguage(language);
          }}
        >
          {LANGUAGES.map((language) => (
            <MenuRadioItem key={language} value={language} lang={language}>
              {t(`account.languages.${language}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onSelect={() => void auth.logout()}>{t('account.signOut')}</MenuItem>
      </MenuContent>
    </Menu>
  );
}
