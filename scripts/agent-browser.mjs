import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await b.newPage();
page.setDefaultTimeout(8000);
page.on('pageerror', (e) => console.log('Error:', e.message));
page.on('response', (r) => {
  if (r.status() >= 400) console.log(r.status(), r.url());
});
try {
  await page.goto(process.env.BASE_URL || 'http://localhost:3000/');
  await page.waitForSelector('textarea');
  await page.waitForTimeout(450);
  for (const [width, height] of [
    [1440, 900],
    [820, 1100],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    await page.screenshot({ path: `/tmp/agent-${width}.png` });
  }
  await page.getByTitle('Open sidebar').click();
  await page.getByTitle('Collapse sidebar').click();
  await page.getByTitle('Toggle theme').click();
  await page.locator('html.dark').waitFor();
  await page.getByTitle('Toggle theme').click();
  await page.getByText('Research a product', { exact: true }).click();
  await page.locator('textarea').press('Enter');
  await page.locator('.records').waitFor();
  await page.locator('.cite').first().click();
  await page.locator('.records details[open]').waitFor();
  await page.reload();
  await page.locator('.records').waitFor();
  await page.setViewportSize({ width: 1300, height: 850 });
  await page.locator('textarea').fill('What are its weaknesses?');
  await page.locator('textarea').press('Enter');
  await page.locator('.records').nth(1).waitFor();
  await page.getByTitle('Regenerate').last().click();
  await page.locator('.records').nth(2).waitFor();
  await page.getByRole('button', { name: 'New conversation' }).click();
  await page.locator('textarea').fill('Remember I prefer short answers');
  await page.locator('textarea').press('Enter');
  await page.getByText(/Saved to your personal/).waitFor();
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.locator('.note').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New conversation' }).click();
  await page.locator('textarea').fill('What do you remember about me?');
  await page.locator('textarea').press('Enter');
  await page
    .locator('pre')
    .getByText(/short answers/)
    .waitFor();
  console.log('Browser tests passed');
} catch (e) {
  console.log((await page.locator('body').innerText()).slice(-600));
  throw e;
} finally {
  await b.close();
}
