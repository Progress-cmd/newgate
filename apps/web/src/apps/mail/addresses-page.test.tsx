// « Adresses et redirections » (D-105) : créer, retirer, rediriger, confirmer, arrêter.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail.addresses;
const MINE = 'alice@newgate.localhost';
const SHOP = 'achats@asso.test';

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function open(path = '/mail/addresses', change?: (mail: ReturnType<typeof fakeMail>) => void) {
  const mail = fakeMail();
  change?.(mail);
  return { mail, view: renderApp({ path, api: mail.api }), user: userEvent.setup() };
}
const withShop =
  (redirect: 'active' | 'pending' | null = null) =>
  (mail: ReturnType<typeof fakeMail>) => {
    mail.addresses.items.push({
      id: 'a1',
      address: SHOP,
      state: 'active',
      redirect:
        redirect === null
          ? null
          : { id: 'r1', destination: 'x@ailleurs.test', keepCopy: true, state: redirect },
    });
  };
const row = async (address: string) =>
  within((await screen.findByRole('heading', { level: 3, name: address })).closest('li') as never);
const press = async (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) =>
  user.click(await screen.findByRole('button', { name }));

describe('addresses', () => {
  it('lists them from the sidebar of Mail, the one of the server locked', async () => {
    const { user } = open('/mail', withShop());
    await user.click(await screen.findByRole('link', { name: t.title }));
    const mine = await row(MINE);
    expect(mine.getByText(`${t.primary} · ${t.managed}`)).toBeTruthy();
    expect(mine.queryByRole('button', { name: `Retirer ${MINE}` })).toBeNull();
    expect((await row(SHOP)).getByRole('button', { name: `Retirer ${SHOP}` })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('adds one, and says next to the field why another is refused', async () => {
    const { user, mail } = open();
    await press(user, t.add);
    const field = screen.getByRole('textbox', { name: t.name });
    await user.type(field, 'admin');
    await press(user, t.create);
    expect(await screen.findByText(fr.problems['address-unavailable'])).toBeTruthy();
    expect(document.activeElement).toBe(field);
    await user.clear(field);
    await user.type(field, 'Achats');
    await user.selectOptions(screen.getByRole('combobox', { name: t.domain }), 'asso.test');
    await press(user, t.create);
    await row(SHOP);
    expect(mail.api.createOwnAddress).toHaveBeenLastCalledWith(SHOP);
  });

  it('retires one after a question that warns about devices, then takes it back', async () => {
    const { user } = open(undefined, withShop());
    await press(user, `Retirer ${SHOP}`);
    expect(screen.getByText(t.retireText)).toBeTruthy();
    await press(user, t.retire);
    await (await row(SHOP)).findByText(t.retiredState);
    await press(user, `Reprendre ${SHOP}`);
    await waitFor(async () => {
      expect((await row(SHOP)).queryByText(t.retiredState)).toBeNull();
    });
  });

  it('offers neither creation nor forwarding where it is closed, but still lets one stop', async () => {
    const { user } = open(undefined, (mail) => {
      withShop('active')(mail);
      mail.addresses.domains = [];
    });
    expect(await screen.findByText(t.closed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.add })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rediriger/ })).toBeNull();
    await press(user, `Arrêter la redirection de ${SHOP}`);
    await press(user, t.redirect.stop);
    expect(await (await row(SHOP)).findByText(t.redirect.none)).toBeTruthy();
  });
});

describe('redirects', () => {
  it('asks for a destination, then for its code, and refuses a wrong one', async () => {
    const { user, mail } = open(undefined, withShop());
    await press(user, `Rediriger ${SHOP}`);
    await user.type(
      screen.getByRole('textbox', { name: t.redirect.destination }),
      'x@ailleurs.test',
    );
    expect(await axeViolations()).toEqual([]);
    await press(user, t.redirect.send);
    const code = await screen.findByRole('textbox', { name: t.redirect.code });
    await user.type(code, '00000000');
    await press(user, t.redirect.confirm);
    expect(await screen.findByText(fr.problems['redirect-code'])).toBeTruthy();
    expect(document.activeElement).toBe(code);
    await user.clear(code);
    await user.type(code, '1234 5678');
    await press(user, t.redirect.confirm);
    expect(await (await row(SHOP)).findByText(/Redirigée vers x@ailleurs\.test/)).toBeTruthy();
    expect(mail.addresses.items[1]?.redirect?.state).toBe('active');
  });

  it('changes the copy without a new code', async () => {
    const { user } = open(undefined, withShop('active'));
    await press(user, `Modifier la redirection de ${SHOP}`);
    await user.click(screen.getByRole('checkbox', { name: t.redirect.keepCopy }));
    await press(user, t.redirect.save);
    expect(await (await row(SHOP)).findByText(new RegExp(t.redirect.trashes))).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends a new code, or cancels a request still waiting', async () => {
    const { user, mail } = open(undefined, withShop('pending'));
    await press(user, `Saisir le code pour ${SHOP}`);
    await press(user, t.redirect.resend);
    await waitFor(() => {
      expect(mail.api.requestRedirect).toHaveBeenCalledTimes(1);
    });
    await press(user, t.redirect.later);
    await press(user, `Annuler la demande pour ${SHOP}`);
    expect(await (await row(SHOP)).findByText(t.redirect.none)).toBeTruthy();
  });

  it('goes through a new sign-in, then comes back with the form filled in, sending nothing', async () => {
    const { user, mail, view } = open(undefined, withShop());
    mail.api.requestRedirect.mockRejectedValueOnce(
      new ApiError(401, '/problems/reauthentication-required'),
    );
    await press(user, `Rediriger ${SHOP}`);
    await user.type(
      screen.getByRole('textbox', { name: t.redirect.destination }),
      'x@ailleurs.test',
    );
    await press(user, t.redirect.send);
    await press(user, t.redirect.reauthContinue);
    expect(view.auth.reauthenticate).toHaveBeenCalledTimes(1);
    view.unmount();
    const back = renderApp({ path: '/auth/callback', api: mail.api });
    const field = await screen.findByRole('textbox', { name: t.redirect.destination });
    expect((field as HTMLInputElement).value).toBe('x@ailleurs.test');
    expect(mail.api.requestRedirect).toHaveBeenCalledTimes(1);
    back.unmount();
  });

  it('shows an active one above the messages, not one still waiting', async () => {
    const { view } = open('/mail', withShop('active'));
    expect(
      await screen.findByText(`${SHOP} est redirigée vers x@ailleurs.test.`, { exact: false }),
    ).toBeTruthy();
    view.unmount();
    open('/mail', withShop('pending'));
    await screen.findByRole('list', { name: /^Messages/ });
    expect(screen.queryByText(/est redirigée/)).toBeNull();
  });
});

describe('signature of an address', () => {
  const field = (address: string) =>
    screen.findByRole('textbox', { name: t.signature.text }).then((found) => {
      expect(screen.getByRole('dialog', { name: `Signature de ${address}` })).toBeTruthy();
      return found;
    });

  it('is written with its formatting, then shown again', async () => {
    const { user, mail } = open(undefined, withShop());
    await press(user, `Signature de ${SHOP}`);
    const text = await field(SHOP);
    expect(await axeViolations()).toEqual([]);
    await press(user, fr.mail.editor.bold);
    act(() => {
      text.focus();
    });
    await user.keyboard('Les achats');
    await waitFor(() => {
      expect(text.textContent).toBe('Les achats');
    });
    await press(user, t.signature.save);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(mail.signatures.get(SHOP)).toBe('<div><strong>Les achats</strong></div>');
    expect(document.activeElement?.getAttribute('aria-label')).toBe(`Signature de ${SHOP}`);
    await press(user, `Signature de ${SHOP}`);
    expect((await field(SHOP)).querySelector('strong')?.textContent).toBe('Les achats');
  });

  it('stays open with its text when it is refused', async () => {
    const lines = Array.from({ length: 11 }, (_, i) => `<div>L${String(i)}</div>`).join('');
    const { user, mail } = open(undefined, ({ signatures }) => signatures.set(MINE, lines));
    await press(user, `Signature de ${MINE}`);
    await field(MINE);
    await press(user, t.signature.save);
    expect(await screen.findByText(fr.problems['signature-too-long'])).toBeTruthy();
    expect((await field(MINE)).textContent).toContain('L10');
    expect(mail.signatures.get(MINE)).toBe(lines);
  });

  it('is not offered for a retired address', async () => {
    open(undefined, ({ addresses }) => {
      addresses.items.push({ id: 'a2', address: SHOP, state: 'retired', redirect: null });
    });
    const retired = await row(SHOP);
    expect(retired.queryByRole('button', { name: `Signature de ${SHOP}` })).toBeNull();
  });
});
