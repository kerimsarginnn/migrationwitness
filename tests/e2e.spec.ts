import { test, expect } from '@playwright/test';

test('critical example: case-insensitive unique index breaks on generated data', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Find the data that breaks/i })).toBeVisible();
  await page.getByRole('button', { name: /Run analysis/ }).click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText('SQLSTATE 23505', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Ali@Example.com', exact: true })).toBeVisible();
  await expect(page.getByText(/could not create unique index/)).toBeVisible();
  await page.screenshot({ path: 'test-results/critical-example.png', fullPage: false });
});

test('SET NOT NULL example and harmless control example', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('option', { name: /SET NOT NULL/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).click();
  await expect(page.getByText('BREAKS — VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText('SQLSTATE 23502', { exact: true }).first()).toBeVisible();

  await page.getByRole('option', { name: /Harmless index/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).click();
  await expect(page.getByText('NO BREAK FOUND', { exact: true })).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: 'test-results/no-counterexample.png', fullPage: false });
});

test('invalid schema is reported gracefully', async ({ page }) => {
  await page.goto('/');
  const editor = page.getByLabel(/Existing schema SQL editor/);
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('CREATE TABLEx broken (id int);');
  await page.getByRole('button', { name: /Run analysis/ }).click();
  await expect(page.getByText('NOT VERIFIED')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText(/syntax error/)).toBeVisible();
});

test('cancel interrupts a running analysis', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('option', { name: /Harmless index/ }).click();
  await page.getByRole('button', { name: /Run analysis/ }).click();
  await page.getByRole('button', { name: /Cancel analysis/ }).click();
  await expect(page.getByText('NOT VERIFIED')).toBeVisible({ timeout: 30_000 });
});
