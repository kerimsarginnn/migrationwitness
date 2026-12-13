import { test, expect } from '@playwright/test';

test('critical example: case-insensitive unique index breaks on generated data', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Find the data that breaks/i })).toBeVisible();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText('SQLSTATE 23505', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Ali@Example.com', exact: true })).toBeVisible();
  await expect(page.getByText(/could not create unique index/).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/critical-example.png', fullPage: false });
});

test('SET NOT NULL example and harmless control example', async ({ page }) => {
  await page.goto('/');
  await page.locator('.example-library-summary').click();
  await page.getByRole('option', { name: /SET NOT NULL/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText('SQLSTATE 23502', { exact: true }).first()).toBeVisible();

  await page.getByRole('option', { name: /Harmless index/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('NO BREAK FOUND', { exact: true })).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: 'test-results/no-counterexample.png', fullPage: false });
});

test('invalid schema is reported gracefully', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByLabel(/Existing schema SQL editor/);
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('CREATE TABLEx broken (id int);');
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('NOT VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText(/syntax error/)).toBeVisible();
});

test('cancel interrupts a running analysis', async ({ page }) => {
  await page.goto('/');
  await page.locator('.example-library-summary').click();
  await page.getByRole('option', { name: /Harmless index/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await page.getByRole('button', { name: /Cancel analysis/ }).click();
  await expect(page.getByText('NOT VERIFIED')).toBeVisible({ timeout: 30_000 });
  // Recovery: the terminated worker is replaced; a new run works.
  await page.getByRole('option', { name: /Case-insensitive email/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
});

test('editing after a result marks it stale with the run snapshot intact', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  const editor = page.getByLabel(/Proposed migration SQL editor/);
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type('\n-- harmless comment');
  await expect(page.getByText(/Stale result/)).toBeVisible();
  await expect(page.getByText(/run on:/)).toBeVisible();
});

test('switching examples during a run cannot overwrite the new inputs', async ({ page }) => {
  await page.goto('/');
  await page.locator('.example-library-summary').click();
  await page.getByRole('option', { name: /Harmless index/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await page.getByRole('option', { name: /SET NOT NULL/ }).click();
  // The harmless-index run finishes in the background; its result must be
  // marked stale against the SET NOT NULL inputs now in the editors.
  await expect(page.getByText(/Stale result/)).toBeVisible({ timeout: 120_000 });
});

test('reproduction SQL can be downloaded and copied', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .sql' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).toBeTruthy();
  const fs = await import('node:fs');
  const content = fs.readFileSync(path!, 'utf8');
  expect(content).toContain('CREATE UNIQUE INDEX users_email_lower_idx');
  expect(content).toContain('Ali@Example.com');
});

test('no SQL leaves the browser during analysis (same-origin requests only)', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  await page.goto('/');
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  const external = urls.filter((u) => !u.startsWith('http://127.0.0.1:4173'));
  expect(external).toEqual([]);
});

test('pathological migration SQL is stopped by the main-thread watchdog', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByLabel(/Proposed migration SQL editor/);
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('SELECT pg_sleep(300);');
  await page.getByText('Search settings', { exact: true }).click();
  await page.getByLabel('Overall analysis deadline').selectOption('60000');
  await page.getByRole('button', { name: /Run analysis/ }).first().click();
  // Engine deadline (60s) + watchdog grace (20s): the worker is terminated
  // from the main thread even though PostgreSQL execution is blocked.
  await expect(page.getByText('Analysis timed out', { exact: true })).toBeVisible({ timeout: 150_000 });
});
