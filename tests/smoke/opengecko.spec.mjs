import { test, expect } from '@playwright/test';

// Runs against the hardened container (strict CSP: default-src 'self'), so these also catch
// inline scripts/styles or blob: workers sneaking into the web edition.
let errors = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('trainer is the start page and shows the table', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.trainer .poker-table')).toBeVisible();
  await expect(page.locator('.poker-table .s-hero')).toHaveCount(1);
});

test('postflop drill solves a random river and deals a hand', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Postflop drills' }).click();
  await page.getByRole('button', { name: /Random river/ }).click();
  await expect(page.locator('.trainer .poker-table .tcard')).toHaveCount(7, { timeout: 60_000 });
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.verdict')).toBeVisible();
  await expect(page.locator('.explain li').first()).toContainText('You hold', { timeout: 30_000 });
  await expect(page.locator('.stats')).toContainText('Rating');

  // Full hand: keep acting until the hand ends
  await page.getByLabel('Play full hands').check();
  for (let i = 0; i < 12 && !(await page.getByText('Hand complete').count()); i++) {
    await page.locator('.drill .act').last().click();
    await page.locator('.q-result button.primary').click();
  }
  await expect(page.getByText('Hand complete')).toBeVisible();
});

test('ranges tab shows a 13x13 chart', async ({ page }) => {
  await page.goto('/#ranges');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.preflop .grid13 .cell')).toHaveCount(169);
  await page.getByRole('button', { name: 'BTN open', exact: true }).click();
  await expect(page.locator('.preflop h2')).toContainText('BTN open');
});

test('solver solves the river example and browses the tree', async ({ page }) => {
  await page.goto('/#solver');
  await page.getByRole('button', { name: 'Solve', exact: true }).click();
  await expect(page.locator('.solve-status')).toContainText('Done', { timeout: 60_000 });
  await expect(page.locator('.browser .actions .act')).not.toHaveCount(0);
  await page.locator('.browser .actions .act').first().click();
  await expect(page.locator('.crumbs .crumb')).toHaveCount(2);
});

test('equity calculator computes an exact flop result', async ({ page }) => {
  await page.goto('/#equity');
  await page.locator('.equity .cards-input').first().fill('Ah7d2c');
  await page.getByRole('button', { name: 'Calculate' }).click();
  await expect(page.locator('.eq-row')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.eq-results')).toContainText('Exact enumeration');
});

test('preflop drill grades an answer', async ({ page }) => {
  await page.goto('/#trainer');
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.verdict')).toBeVisible();
  await expect(page.locator('.stats')).toContainText('Hands');
});
