import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
test('mobile Data Lab keeps the selected dataset and exports the complete file', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/signup');
  await page.fill('#signup-email', `export-${Date.now()}@example.com`);
  await page.fill('#signup-password', 'StrongPassword123!');
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/dashboard');
  await page.goto('/data-lab');
  await page.getByRole('link', { name: 'Inspect Records' }).nth(1).click();
  await expect(page.getByText(/Exports include all 21 records/)).toBeVisible();
  await expect(page.locator('select option:checked')).toContainText('Flipkart');
  for (const format of ['JSON', 'CSV']) {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: `Export ${format}` }).click();
    const file = await waiting;
    expect(file.suggestedFilename()).toContain('flipkart');
    const text = await readFile(await file.path(), 'utf8');
    if (format === 'JSON') expect(JSON.parse(text).records).toHaveLength(21);
    else expect(text.trim().split('\n').length).toBeGreaterThanOrEqual(22);
  }
});
