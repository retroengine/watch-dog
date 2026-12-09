import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MOCK_URL } from './config';
import { poll, sendToBot, setSite, telegramMessages, useFastPlan, verificationLink } from './services';

/**
 * A full outage through the real system (section M9 step 11): sign up, verify by email, link Telegram, add
 * a monitor with "Test now", take the site down, watch the status change without reloading, get the
 * Telegram alert, bring it back and see it recover. Real browser, API, worker, Postgres and sockets; the
 * only fakes are the target site and Telegram, both served by the mock target.
 */
test('an outage is detected, shown live and alerted on Telegram, then recovers', async ({ page }) => {
  const email = `e2e-${randomUUID().slice(0, 8)}@e2e.example`;
  const chatId = 4242;
  const site = `shop-${randomUUID().slice(0, 6)}`;
  const monitorName = `Shop ${site}`;
  await setSite(site, 'up');

  await test.step('sign up and verify through the email', async () => {
    await page.goto('/sign-up');
    await page.getByLabel('Name').fill('E2E Tester');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('correct-horse-battery-staple');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

    await page.goto(await verificationLink(email));
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText('Watch your first site')).toBeVisible();
    await useFastPlan(email);
    await page.reload(); // set-up only: picks up the faster plan
  });

  await test.step('link a Telegram chat', async () => {
    await page.getByRole('link', { name: 'Alert channels' }).click();
    await page.getByRole('button', { name: 'Add channel' }).click();
    await page.getByRole('radio', { name: 'Telegram' }).click();
    await page.getByRole('button', { name: 'Get a Telegram link' }).click();
    const code = (await page.locator('code', { hasText: '/start' }).innerText()).replace('/start', '').trim();
    await sendToBot(chatId, `/start ${code}`);
    await expect(page.getByText('Telegram is connected')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('add a monitor, test it, save it', async () => {
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.getByRole('link', { name: 'Add your first monitor' }).click();
    await page.getByLabel('Name').fill(monitorName);
    await page.getByLabel('Address to check').fill(`${MOCK_URL}/site/${site}`);
    await page.getByLabel('Check every').selectOption({ label: '30 seconds' });

    await page.locator('summary', { hasText: 'Tolerance and timing' }).click();
    await page.getByLabel('Alert me after this many failed checks in a row').fill('1');
    await page.getByLabel('Call it recovered after this many good checks in a row').fill('1');
    await expect(page.getByText(/You'll know within about \d+ seconds/)).toBeVisible();

    await page.locator('summary', { hasText: 'Alerts' }).click();
    await page.getByRole('checkbox', { name: /Telegram/ }).check();

    await page.getByRole('button', { name: 'Test now' }).click();
    const result = page.getByRole('region', { name: 'Test result' });
    await expect(result.getByText('Passed', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(result.getByText('HTTP 200', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Save monitor' }).click();
    await expect(page.getByRole('heading', { name: monitorName })).toBeVisible();
  });

  const header = page.locator('header').filter({ has: page.getByRole('heading', { name: monitorName }) });
  await expect(header.getByText('Up', { exact: true })).toBeVisible({ timeout: 60_000 });

  // From here on the page is never reloaded: every change must arrive over the live connection.
  let navigations = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });

  await test.step('the site goes down: the page shows Down and Telegram gets the alert', async () => {
    await setSite(site, 'down');
    await expect(header.getByText('Down', { exact: true })).toBeVisible({ timeout: 90_000 });
    const alert = await poll(
      async () => (await telegramMessages(chatId)).find((t) => t.includes('DOWN') && t.includes(monitorName)),
      'the Telegram down alert',
    );
    expect(alert).toBeTruthy();
  });

  await test.step('the site comes back: the page shows Up and Telegram gets the recovery', async () => {
    await setSite(site, 'up');
    await expect(header.getByText('Up', { exact: true })).toBeVisible({ timeout: 90_000 });
    await poll(
      async () => (await telegramMessages(chatId)).find((t) => t.includes('RECOVERED') && t.includes(monitorName)),
      'the Telegram recovery alert',
    );
    await expect(page.getByText(/Lasted/).first()).toBeVisible();
  });

  expect(navigations).toBe(0);
});
