import { APP_VERSION } from '../src/version.ts';
import { expect, test } from './fixtures.ts';

test('the start screen offers linking, sharing and viewing', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Link up/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Share only' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'View only' })).toBeInViewport({ ratio: 1 });
  // Both laptops should run the same version, so it has to be readable here.
  await expect(page.getByText(APP_VERSION)).toBeVisible();
});

test('viewing says what it is waiting for, and Home goes back', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'View only' }).click();
  await expect(page.getByText('Waiting for a Sender at 127.0.0.1:47801…')).toBeVisible();
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('button', { name: /Link up/ })).toBeVisible();
});

test('a browser says that sharing needs the desktop app', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Link up/ }).click();
  await expect(page.getByText('Sharing decks needs the desktop app')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('button', { name: /Link up/ })).toBeVisible();
});
