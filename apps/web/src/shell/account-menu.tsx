import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@newgate/ui';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { Me } from '../lib/api.ts';
import type { AuthUser } from '../lib/auth.ts';
import { isLanguage, LANGUAGES } from '../lib/i18n.ts';
import { useServices } from '../lib/services.ts';
import { usePreference } from '../lib/use-preference.ts';
import { sendBeforeLeaving } from '../lib/before-leaving.ts';

export function displayName(user: AuthUser, me: Me | undefined): string {
  return me?.user.displayName ?? user.profile.name ?? user.profile.email ?? user.profile.sub;
}

/** Une ou deux initiales : premier et dernier mot du nom. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : words;
  return letters.map((word) => Array.from(word ?? '')[0]?.toUpperCase() ?? '').join('');
}

/** Menu du compte : identité, organisation, langue, page du compte, synchronisation et déconnexion. */
export function AccountMenu({ user, me }: { user: AuthUser; me: Me | undefined }) {
  const { t, i18n } = useTranslation();
  const { auth, config } = useServices();
  const navigate = useNavigate();
  const [shortcuts, setShortcuts] = usePreference('shortcuts');
  const email = me?.user.email ?? user.profile.email;
  return (
    <Menu>
      {/* Sur petit écran, seules les initiales se voient ; le nom reste celui du bouton. */}
      <MenuTrigger className="min-w-0 px-2">
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-sm font-semibold text-accent-text"
        >
          {initials(displayName(user, me))}
        </span>
        <span className="truncate max-sm:sr-only">{displayName(user, me)}</span>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>
          {/* Nom entier : il est réduit aux initiales dans le déclencheur sur petit écran. */}
          <span className="block font-medium text-text [overflow-wrap:anywhere]">
            {displayName(user, me)}
          </span>
          {email !== undefined && <span className="block [overflow-wrap:anywhere]">{email}</span>}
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
        <MenuCheckboxItem
          checked={shortcuts === 'on'}
          onCheckedChange={(on) => {
            setShortcuts(on ? 'on' : 'off');
          }}
        >
          {t('account.shortcuts')}
        </MenuCheckboxItem>
        <MenuSeparator />
        {/* Mot de passe, second facteur et appareils : page de Keycloak. Nouvel onglet, pour ne pas
            interrompre un téléversement ni perdre les jetons, gardés en mémoire (D-38). */}
        <MenuItem asChild>
          <a href={`${config.oidcIssuer}/account/`} target="_blank" rel="noopener noreferrer">
            {t('account.manage')}
          </a>
        </MenuItem>
        <MenuItem onSelect={() => void navigate({ to: '/sync' })}>{t('account.sync')}</MenuItem>
        <MenuItem onSelect={() => void sendBeforeLeaving().then(() => auth.logout())}>
          {t('account.signOut')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
