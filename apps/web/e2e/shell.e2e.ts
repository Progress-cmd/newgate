import {
  ALICE,
  APP,
  AUTH_HOST,
  BOB,
  expect,
  expectInViewport,
  expectUsableScreen,
  login,
  openApp,
  recordNavigations,
  tabTo,
  test,
} from './fixtures.ts';

test('landing is public, accessible and links to the source', async ({ page }) => {
  const response = await page.goto('/');
  const csp = response?.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe-inline');
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Code source' })).toHaveAttribute('href', '/source');
  await expect(page).toHaveTitle('Bienvenue · NewGate');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expectUsableScreen(page);
});

test('alice signs in and sees her shell', async ({ page }) => {
  await login(page, ALICE);
  await expect(page.getByText('Organisation : Acme')).toBeVisible();
  await expect(page).toHaveTitle('Accueil · NewGate');
  await expectUsableScreen(page);

  const apps = page.getByRole('navigation', { name: 'Applications' });
  await expectInViewport(apps.getByRole('link', { name: 'Fichiers' }));

  await page.getByRole('button', { name: ALICE.name }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText(ALICE.username)).toBeVisible();
  await expect(menu.getByText(ALICE.tenant, { exact: true })).toBeVisible();
  await expectUsableScreen(page);
});

test('the apps stay one click away, and the sidebar opens with the keyboard', async ({ page }) => {
  await login(page, ALICE);
  for (const name of ['Agenda', 'Contacts', 'Fichiers']) {
    await openApp(page, name);
    await expect(
      page.getByRole('heading', { level: 1, name: name === 'Fichiers' ? 'Mes fichiers' : name }),
    ).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Applications' }).getByRole('link', { name }),
    ).toHaveAttribute('aria-current', 'page');
    await expectUsableScreen(page);
  }

  const width = page.viewportSize()?.width ?? 1280;
  // Fenêtre basse, comme un zoom à 400 % : le contenu reste entier et rien ne le couvre.
  await page.setViewportSize({ width: 320, height: 256 });
  await expectUsableScreen(page);
  await page.setViewportSize({ width: 1280, height: 450 });
  await expectUsableScreen(page);
  await page.setViewportSize({ width: Math.min(width, 800), height: 700 });

  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  await menu.focus();
  await page.keyboard.press('Enter');
  const trash = page.getByRole('link', { name: 'Corbeille' });
  await expectInViewport(trash);
  await expectUsableScreen(page);
  await page.keyboard.press('Escape');
  await expect(trash).toBeHidden();
  await expect(menu).toBeFocused();
});

test('the account menu opens the account page without another sign-in', async ({ page }) => {
  await login(page, ALICE);
  await page.getByRole('button', { name: ALICE.name }).click();
  const opened = page.waitForEvent('popup');
  await page.getByRole('menuitem', { name: 'Gérer mon compte' }).click();
  const account = await opened;
  // Champ de la fiche du compte : la page de connexion n'a pas d'adresse e-mail à modifier.
  await expect(account.locator('#email')).toHaveValue(ALICE.username);
  expect(new URL(account.url()).pathname).toMatch(/^\/realms\/newgate\/account\//);
  await account.close();
  await expect(page.getByRole('button', { name: ALICE.name })).toBeVisible();
});

test('tokens stay out of storage and URL', async ({ page }) => {
  const tokens: string[] = [];
  page.on('response', async (response) => {
    if (!response.url().endsWith('/protocol/openid-connect/token')) return;
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    for (const key of ['access_token', 'refresh_token', 'id_token']) {
      if (typeof body[key] === 'string') tokens.push(body[key]);
    }
  });
  await login(page, ALICE);
  expect(tokens.length).toBeGreaterThanOrEqual(2);
  expect(page.url()).toBe(`${APP}/`);

  const stored = await page.evaluate(() =>
    [localStorage, sessionStorage].flatMap((storage) =>
      Object.keys(storage).map((key) => `${key}=${storage.getItem(key) ?? ''}`),
    ),
  );
  for (const token of tokens) {
    for (const entry of stored) expect(entry).not.toContain(token);
  }
  const cookies = await page.context().cookies(APP);
  for (const token of tokens) {
    for (const cookie of cookies) expect(cookie.value).not.toContain(token);
  }
});

test('reload restores the session silently', async ({ page }) => {
  await login(page, ALICE);
  const navigations = recordNavigations(page);
  await page.reload();
  await expect(
    page.getByRole('heading', { level: 1, name: `Bienvenue, ${ALICE.name}` }),
  ).toBeVisible();
  expect(navigations.filter((url) => new URL(url).hostname === AUTH_HOST)).toEqual([]);
});

test('bob sees globex, not acme', async ({ page }) => {
  await login(page, BOB);
  await expect(page.getByText('Organisation : Globex')).toBeVisible();
  await expect(page.getByText('Acme')).toHaveCount(0);
});

test('language switch to English updates texts and html lang', async ({ page }) => {
  await login(page, ALICE);
  await page.getByRole('button', { name: ALICE.name }).click();
  await page.getByRole('menuitemradio', { name: 'English' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: `Welcome, ${ALICE.name}` }),
  ).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('link', { name: 'Source code' })).toBeVisible();
  await expect(page).toHaveTitle('Home · NewGate');

  // La préférence survit au rechargement.
  await page.reload();
  await expect(
    page.getByRole('heading', { level: 1, name: `Welcome, ${ALICE.name}` }),
  ).toBeVisible();
});

test('keyboard only: sign in, open the account menu, sign out', async ({ page }) => {
  await page.goto('/');
  const signIn = page.getByRole('button', { name: 'Se connecter' });
  await expect(signIn).toBeVisible();
  await tabTo(page, signIn);
  await page.keyboard.press('Enter');

  await page.waitForURL((url) => url.hostname === AUTH_HOST);
  await page.locator('#username').focus();
  await page.keyboard.type(ALICE.username);
  await page.keyboard.press('Enter');
  await page.locator('#password').focus();
  await page.keyboard.type(ALICE.password);
  await page.keyboard.press('Enter');
  await page.waitForURL(`${APP}/`);

  const account = page.getByRole('button', { name: ALICE.name });
  await expect(account).toBeVisible();
  await tabTo(page, account);
  await page.keyboard.press('Enter');
  const signOut = page.getByRole('menuitem', { name: 'Se déconnecter' });
  await expect(signOut).toBeVisible();
  // Le menu déplace le focus un instant après la touche : une pression, puis on regarde.
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    await expect(signOut).toBeFocused({ timeout: 300 });
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Enter');

  await page.waitForURL(`${APP}/`);
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
  // Session Keycloak terminée : un rechargement ne reconnecte pas.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
});

test('callback with error=access_denied shows an alert without loop', async ({ page }) => {
  const navigations = recordNavigations(page);
  await page.goto('/auth/callback?error=access_denied');
  await expect(page.getByRole('alert')).toHaveText('La connexion a été refusée.');
  await expect(page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).search).toBe('');
  expect(navigations.filter((url) => new URL(url).hostname === AUTH_HOST)).toEqual([]);
});

test('source page is reachable without signing in', async ({ page }) => {
  await page.goto('/source');
  await expect(page.getByRole('heading', { level: 1, name: 'Code source' })).toBeVisible();
  await expect(page.getByText(/AGPL-3\.0/).first()).toBeVisible();
  await expect(page).toHaveTitle('Code source · NewGate');
  await expectUsableScreen(page);
});
