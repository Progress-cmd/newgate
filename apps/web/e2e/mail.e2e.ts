// Parcours de l'appli Mail (phase 2.2), sur ordinateur et mobile : Alice écrit à Bob (autre
// organisation) avec une pièce jointe, Bob répond, Alice lit ; messages hostiles sans effet.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connect } from 'node:tls';
import type { Page } from '@playwright/test';
import { ALICE, APP, BOB, expect, expectUsableScreen, login, openApp, test } from './fixtures.ts';

const CORPUS = join(import.meta.dirname, '../../../tools/compat/mail/xss');
/** CA de dev, exportée par `pnpm dev:infra`, et nom porté par le certificat de Stalwart. */
const CA_FILE = join(import.meta.dirname, '../../../infra/compose/.local/caddy-root.crt');
const MAIL_HOST = 'dav.newgate.localhost';
const FRAME = 'iframe[title="Contenu du message"]';

/** Crée un mot de passe d'application « Mail » par la page Synchronisation. */
async function createMailPassword(page: Page, label: string): Promise<string> {
  await page.goto('/sync');
  await page.getByRole('radio', { name: 'Mail' }).check();
  await page.getByLabel("Nom de l'appareil").fill(label);
  await page.getByRole('button', { name: 'Créer un mot de passe' }).click();
  const secret = page
    .getByRole('region', { name: `Mot de passe pour « ${label} »` })
    .locator('code');
  await expect(secret).toHaveText(/\S{8,}/);
  return (await secret.textContent()) ?? '';
}

async function revokePassword(page: Page, label: string): Promise<void> {
  await page.goto('/sync');
  await page.getByRole('button', { name: `Révoquer ${label}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Révoquer' }).click();
  await expect(page.getByRole('button', { name: `Révoquer ${label}` })).toHaveCount(0);
}

/**
 * Dépose des messages par IMAP, tels quels : en développement, le port SMTP d'entrée exige une
 * authentification, et l'en-tête de contrôle d'un vrai relais entrant est donc écrit ici.
 */
async function append(
  user: string,
  password: string,
  messages: { subject: string; html: string }[],
): Promise<void> {
  const ca = await readFile(CA_FILE);
  const socket = connect({ host: '127.0.0.1', port: 993, servername: MAIL_HOST, ca });
  socket.setEncoding('utf8');
  const replies = socket[Symbol.asyncIterator]() as AsyncIterator<string>;
  let buffer = '';
  const expectReply = async (wanted: RegExp) => {
    while (!wanted.test(buffer)) {
      if (/^a\d* (NO|BAD)/m.test(buffer)) throw new Error(`IMAP refusé : ${buffer}`);
      const next: IteratorResult<string, unknown> = await replies.next();
      if (next.done === true) throw new Error(`IMAP fermé après : ${buffer}`);
      buffer += next.value;
    }
    buffer = '';
  };
  try {
    await expectReply(/^\* OK.*\r\n/m);
    socket.write(`a0 LOGIN "${user}" "${password}"\r\n`);
    await expectReply(/^a0 OK.*\r\n/m);
    for (const [n, { subject, html }] of messages.entries()) {
      const raw = [
        'Authentication-Results: mx.newgate.localhost;',
        '\tdmarc=fail header.from=autre.test policy.dmarc=none',
        'From: Mallory <x@autre.test>',
        `To: <${user}>`,
        `Subject: ${subject}`,
        `Message-ID: <${randomUUID()}@autre.test>`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(html).toString('base64').replace(/.{76}/g, '$&\r\n'),
        '',
      ].join('\r\n');
      const tag = `a${String(n + 1)}`;
      socket.write(`${tag} APPEND INBOX {${String(Buffer.byteLength(raw))}}\r\n`);
      await expectReply(/^\+.*\r\n/m);
      socket.write(`${raw}\r\n`);
      await expectReply(new RegExp(`^${tag} OK.*\\r\\n`, 'm'));
    }
  } finally {
    socket.destroy();
  }
}

/** Ouvre le message de ce sujet, arrivé dans la boîte de réception ou les Indésirables. */
async function openMessage(page: Page, subject: string): Promise<void> {
  const link = page.getByRole('link', { name: subject });
  for (const folder of ['Boîte de réception', 'Indésirables', 'Boîte de réception']) {
    await page.goto('/mail');
    await expect(page.getByRole('link', { name: 'Nouveau message' })).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Dossiers' });
    if (await toggle.isVisible()) await toggle.click();
    await page
      .getByRole('navigation', { name: 'Dossiers' })
      .getByRole('link', { name: new RegExp(`^${folder}`) })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: folder })).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);
    if (await link.first().isVisible()) break;
  }
  await link.first().click();
  await expect(page.getByRole('heading', { level: 1, name: subject })).toBeVisible();
}

test('alice writes to bob with a file, bob replies, alice reads the answer', async ({
  page,
  browser,
  browserName,
}, info) => {
  const subject = `Réunion d’été ${info.project.name} ${String(Date.now())}`;
  const file = Buffer.from(`contenu ${subject}`);
  await login(page, ALICE);
  await openApp(page, 'Mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await expectUsableScreen(page);
  // Fenêtre basse, comme un zoom à 400 % : le bouton « Nouveau message » rejoint la page.
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 320, height: 256 });
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await expectUsableScreen(page);
  await page.setViewportSize(size);

  await page.getByRole('link', { name: 'Nouveau message' }).click();
  await page.getByLabel('À', { exact: true }).fill('Bob <bob@newgate.localhost>');
  await page.getByLabel('Objet').fill(subject);
  await page.getByLabel('Message', { exact: true }).fill('Bonjour Bob,\nvoici le plan.');
  await page
    .getByLabel('Joindre des fichiers')
    .setInputFiles({ name: 'plan été.txt', mimeType: 'text/plain', buffer: file });
  await expect(page.getByRole('list', { name: 'Pièces jointes' })).toContainText('plan été.txt');
  await expect(page.getByRole('main').getByText('Brouillon enregistré')).toBeVisible();
  await expectUsableScreen(page);
  // L'adresse de la page suit le brouillon : un rechargement le retrouve.
  await page.reload();
  await expect(page.getByLabel('Objet')).toHaveValue(subject);
  await expect(page.getByRole('list', { name: 'Pièces jointes' })).toContainText('plan été.txt');
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();

  const bobContext = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'fr-FR' });
  const bob = await bobContext.newPage();
  await login(bob, BOB);
  await openMessage(bob, subject);
  await expect(bob.getByText('<alice@newgate.localhost>')).toBeVisible();
  await expect(bob.getByText('voici le plan.')).toBeVisible();
  const downloading = bob.waitForEvent('download');
  await bob.getByRole('button', { name: 'Télécharger plan été.txt' }).click();
  const download = await downloading;
  expect(new URL(download.url()).hostname).toBe('content.newgate.localhost');
  // Le WebKit de Playwright remplace toujours les espaces par « _ », quel que soit l'en-tête.
  expect(download.suggestedFilename()).toBe(
    browserName === 'webkit' ? 'plan_été.txt' : 'plan été.txt',
  );
  expect(await readFile(await download.path())).toEqual(file);

  await bob.getByRole('link', { name: 'Répondre', exact: true }).click();
  const text = bob.getByLabel('Message', { exact: true });
  await expect(text).toHaveValue(/Alice Acme a écrit :\n> Bonjour Bob,/);
  await text.pressSequentially('Bien reçu.');
  await bob.getByRole('button', { name: 'Envoyer' }).click();
  await expect(bob.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await bobContext.close();

  await openMessage(page, `Re: ${subject}`);
  await expect(page.getByText('Bien reçu.')).toBeVisible();
  await expectUsableScreen(page);
  const url = page.url();
  await page.getByRole('button', { name: 'Supprimer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Boîte de réception' })).toBeVisible();
  await expect(page.getByRole('link', { name: `Re: ${subject}` })).toHaveCount(0);
  expect(url).toContain(`${APP}/mail/`);
});

test('hostile messages run nothing, contact nobody and cannot reach the app', async ({
  page,
}, info) => {
  const files = ['dompurify.json', 'newgate.json'].map((name) =>
    readFile(join(CORPUS, name), 'utf8'),
  );
  const vectors = (await Promise.all(files)).flatMap((raw) => JSON.parse(raw) as string[]);
  const marker = `Corpus ${info.project.name} ${String(Date.now())}`;
  // Quatre messages : un vecteur non refermé n'avale pas tous les suivants.
  const groups = [0, 1, 2, 3].map((n) => vectors.filter((_, i) => i % 4 === n));
  const strangers: string[] = [];
  let dialogs = 0;
  page.on('request', (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (protocol === 'data:' || protocol === 'blob:') return;
    if (!/(^|\.)newgate\.localhost$/.test(hostname)) strangers.push(request.url());
  });
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  await login(page, ALICE);
  const password = await createMailPassword(page, marker);
  try {
    await append(
      'alice@newgate.localhost',
      password,
      groups.map((group, n) => ({
        subject: `${marker} n${String(n)}`,
        html: `<p>Début ${String(n)}</p>${group.map((v) => `<div>${v}</div>`).join('\n')}`,
      })),
    );
  } finally {
    await revokePassword(page, marker);
  }
  for (const n of groups.keys()) {
    await openMessage(page, `${marker} n${String(n)}`);
    // Adresse réelle et avertissement : le contrôle DMARC a échoué.
    await expect(page.getByRole('alert')).toContainText('x@autre.test');
    const frame = page.locator(FRAME);
    await expect(frame).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
    await expect(page.frameLocator(FRAME).getByText(`Début ${String(n)}`)).toBeVisible();
    await page.waitForLoadState('networkidle');
    const content = page.frameLocator(FRAME).locator(':root');
    expect(await content.evaluate(() => globalThis.origin)).toBe('null');
    await expect(content.locator('script,iframe,object,embed,form,link,svg,math,base')).toHaveCount(
      0,
    );
    if (n === 0) await expectUsableScreen(page);
    await page.getByRole('button', { name: /^Supprimer/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: /Boîte|Indésirables/ })).toBeVisible();
  }
  expect(strangers).toEqual([]);
  expect(dialogs).toBe(0);
});
