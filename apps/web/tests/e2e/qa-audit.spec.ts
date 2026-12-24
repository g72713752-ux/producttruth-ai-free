import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const stamp = Date.now();
const mainUser = {
  name: 'QA Regression User',
  email: `qa.regression.${stamp}@example.com`,
  password: 'QaPass123!',
};

test.describe.configure({ mode: 'serial' });
test.use({
  viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'],
  acceptDownloads: true,
});

async function signup(page: Page, user: { name: string; email: string; password: string }) {
  await page.goto('/signup');
  await page.fill('#signup-name', user.name);
  await page.fill('#signup-email', user.email);
  await page.fill('#signup-password', user.password);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard');
}

async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard');
}

async function sendAssistant(page: Page, text: string) {
  await page.locator('textarea[aria-label="Message EMPIRIC"]').fill(text);
  await page.click('button[title="Send message"]');
}

async function waitAssistantDone(page: Page) {
  await expect(page.locator('button[title="Send message"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('button[title="Stop generation"]')).toHaveCount(0);
  await expect(page.locator('.spinner')).toHaveCount(0);
}

async function noHorizontalOverflow(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, `horizontal overflow: ${scrollWidth} > ${innerWidth}`).toBeLessThanOrEqual(
    innerWidth + 1,
  );
}

test.describe('EMPIRIC full E2E regression', () => {
  test('public, auth, Trust Agent, analyze, report, compare, settings, and mobile flows', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // ---------- Public landing / overview ----------
    await test.step('Landing overview, carousel, modal, FAQ, theme, validation', async () => {
      await page.goto('/overview');
      await expect(page.getByText('Trust what the evidence says.')).toBeVisible();
      await expect(page.getByText('22 sample reviews')).toBeVisible();
      await noHorizontalOverflow(page);

      await page.getByRole('button', { name: 'Next sample' }).click();
      await expect(page.locator('.example .product h3')).toContainText('Nothing Phone');
      await page.getByRole('button', { name: 'Previous sample' }).click();
      await expect(page.locator('.example .product h3')).toContainText('Sony WH-1000XM5');

      await page.getByRole('button', { name: 'View full report' }).click();
      await expect(page.locator('dialog[open]')).toContainText('Sony WH-1000XM5');
      await page.getByRole('button', { name: 'Close report' }).click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      await page.getByRole('button', { name: 'View full report' }).click();
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      const faq = page.locator('#faq details').first();
      await faq.locator('summary').click();
      await expect(faq).toHaveJSProperty('open', true);
      await faq.locator('summary').click();
      await expect(faq).toHaveJSProperty('open', false);

      await page.locator('.actions button[aria-label="Toggle theme"]').click();
      await expect(page.locator('html')).toHaveClass(/dark/);
      await page.locator('.actions button[aria-label="Toggle theme"]').click();
      await expect(page.locator('html')).not.toHaveClass(/dark/);

      await page.getByLabel('Product URL').fill('not-a-product');
      await page.getByRole('button', { name: 'Analyze', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('Paste a full Amazon');
      await page
        .getByLabel('Product URL')
        .fill('https://www.amazon.in/dp/<script>alert(1)</script>');
      await page.getByRole('button', { name: 'Analyze', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('Paste a full Amazon');
    });

    // ---------- Auth validation + handoff ----------
    await test.step('Auth validation, recovery error, URL handoff, signup/login/session', async () => {
      await page.goto('/signup');
      await page.click('button[type="submit"]');
      expect(page.url()).toContain('/signup');
      expect(await page.locator('input:invalid').count()).toBeGreaterThanOrEqual(2);

      await page.fill('#signup-name', 'QA');
      await page.fill('#signup-email', 'bad-email');
      await page.fill('#signup-password', 'short');
      await page.click('button[type="submit"]');
      expect(page.url()).toContain('/signup');

      await page.goto('/forgot-password');
      await page.fill('input[type="email"]', `nobody.${stamp}@example.com`);
      await page.click('button[type="submit"]');
      await expect(
        page.locator('.auth-screen [role="alert"], .auth-screen p.text-red-600'),
      ).toContainText(/recovery|unavailable/i);
      await page.getByRole('link', { name: 'Back to Sign In' }).click();
      await expect(page).toHaveURL(/\/login$/);

      await page.goto('/overview');
      await page.getByLabel('Product URL').fill('https://www.amazon.in/dp/B09XS7JWHH');
      await page.getByRole('button', { name: 'Analyze', exact: true }).click();
      await expect(page).toHaveURL(/\/login\?continue=analyze$/);
      await page.getByRole('link', { name: 'Create account' }).click();
      await page.fill('#signup-name', mainUser.name);
      await page.fill('#signup-email', mainUser.email);
      await page.fill('#signup-password', mainUser.password);
      await page.click('button[type="submit"]');
      await expect(page).toHaveURL(/\/analyze\?url=/);
      await expect(page.locator('#product-url')).toHaveValue('https://www.amazon.in/dp/B09XS7JWHH');
      await expect(page.locator('#analysis-mode')).toHaveValue('standard');

      await page.goto('/dashboard');
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Intelligence Dashboard' })).toBeVisible();
      await page.getByRole('button', { name: 'Logout' }).click();
      await expect(page).toHaveURL(/\/login$/);
      await page.goto('/dashboard');
      await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();

      await page.goto('/login');
      await page.fill('#login-email', mainUser.email);
      await page.fill('#login-password', 'WrongPassword999!');
      await page.click('button[type="submit"]');
      await expect(page.locator('.auth-screen [role="alert"]')).toContainText(
        /invalid|incorrect|password/i,
      );
      await page.fill('#login-password', mainUser.password);
      await page.click('button[type="submit"]');
      await expect(page).toHaveURL(/\/dashboard$/);

      await page.goto('/signup');
      await page.fill('#signup-name', 'Duplicate');
      await page.fill('#signup-email', mainUser.email);
      await page.fill('#signup-password', mainUser.password);
      await page.click('button[type="submit"]');
      await expect(page.locator('.auth-screen [role="alert"]')).toContainText(/exists|already/i);
    });

    // ---------- Analyze + product report ----------
    let productPath = '';
    let secondProductPath = '';
    await test.step('Analyze sample Amazon product and verify report/reviews/insights', async () => {
      await page.goto('/analyze');
      await page.getByText('Product ID: B09XS7JWHH').waitFor({ timeout: 15_000 });
      await page.getByText('Flipkart Sample (5G Phone)').click();
      await page.getByText('Product ID: MOBGTAGPTB3VS24W').waitFor({ timeout: 15_000 });
      await expect(page.locator('#analysis-mode')).toHaveValue('sample');
      await page.getByText('Amazon Sample (Headphones)').click();
      await page.getByText('Product ID: B09XS7JWHH').waitFor({ timeout: 15_000 });

      await page.fill('#product-url', 'not-a-url');
      await page.waitForTimeout(700);
      await expect(page.getByRole('button', { name: /Start EMPIRIC Analysis/i })).toBeDisabled();
      await page.getByText('Amazon Sample (Headphones)').click();
      await page.getByText('Product ID: B09XS7JWHH').waitFor({ timeout: 15_000 });

      await page.locator('#analysis-mode').selectOption('standard');
      await page.locator('#analysis-mode').selectOption('sample');
      await page.locator('#review-limit').selectOption('50');
      await page.locator('#review-limit').selectOption('22');

      await page.getByRole('button', { name: /Start EMPIRIC Analysis/i }).click();
      await page.waitForURL(/\/analysis\//);
      await page.getByRole('link', { name: 'View EMPIRIC Report' }).waitFor({ timeout: 180_000 });
      await expect(page.getByText('COMPLETED').first()).toBeVisible();
      await page.getByRole('link', { name: 'View EMPIRIC Report' }).click();
      await page.waitForURL(/\/products\//);
      productPath = new URL(page.url()).pathname;

      await expect(page.getByText('Deterministic Truth Score')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Evidence Confidence')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Aspect Satisfaction Breakdown' }),
      ).toBeVisible();

      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('Product saved to your dashboard.')).toBeVisible();

      await page.getByRole('link', { name: 'Review Explorer' }).first().click();
      await page.waitForURL(/\/reviews$/);
      await expect(page.getByRole('heading', { name: 'Review Evidence Explorer' })).toBeVisible();
      const search = page.locator('input[placeholder="Search review text..."]');
      await search.fill('battery');
      await page.waitForTimeout(500);
      await search.fill('');
      const selects = page.locator('select');
      await selects.nth(0).selectOption('NEGATIVE');
      await selects.nth(0).selectOption('');
      await selects.nth(1).selectOption('5');
      await selects.nth(1).selectOption('');
      await selects.nth(2).selectOption('rating_desc');
      await page.getByLabel('Verified purchase flag').check();
      await page.getByLabel('Verified purchase flag').uncheck();
      const next = page.getByRole('button', { name: 'Next' });
      if (await next.isEnabled()) {
        await next.click();
        await page.getByRole('button', { name: 'Previous' }).click();
      }
      await expect(page.getByText(/Page \d+ of \d+/)).toBeVisible();
      await page.getByRole('link', { name: 'Back to Report' }).click();
      await page.waitForURL(/\/products\/[^/]+$/);

      await page.getByRole('link', { name: 'Deep Insights' }).click();
      await page.waitForURL(/\/insights$/);
      await expect(page.getByRole('heading', { name: /Aspect Metrics/ })).toBeVisible();
      await page.getByRole('link', { name: 'Back to Report' }).click();
      await page.waitForURL(/\/products\/[^/]+$/);

      await page
        .locator('input[placeholder*="What do buyers complain"]')
        .fill('What do buyers complain about most?');
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      await expect(page.getByText('Verified Source Citations')).toBeVisible({ timeout: 45_000 });
    });

    await test.step('Second sample analysis, dashboard, and compare', async () => {
      await page.goto('/analyze');
      await page.getByText('Flipkart Sample (5G Phone)').click();
      await page.getByText('Product ID: MOBGTAGPTB3VS24W').waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /Start EMPIRIC Analysis/i }).click();
      await page.waitForURL(/\/analysis\//);
      await page.getByRole('link', { name: 'View EMPIRIC Report' }).waitFor({ timeout: 180_000 });
      await page.getByRole('link', { name: 'View EMPIRIC Report' }).click();
      await page.waitForURL(/\/products\//);
      secondProductPath = new URL(page.url()).pathname;
      expect(secondProductPath).not.toBe(productPath);

      await page.goto('/dashboard');
      await expect(page.getByText('Sample Wireless Noise Cancelling Headphones')).toBeVisible({
        timeout: 15_000,
      });
      await page.locator('a[href^="/products/"]').first().click();
      await page.waitForURL(/\/products\//);
      await page.goBack();
      await page.locator('a[href^="/analysis/"]').first().click();
      await page.waitForURL(/\/analysis\//);
      await expect(page.getByText('Pipeline Progress')).toBeVisible();

      await page.goto('/dashboard');
      await page.fill('input[aria-label="Search reports"]', 'zzzz-no-match');
      await expect(page.getByText('No matching reports.')).toBeVisible();
      await page.getByRole('button', { name: 'Clear filters' }).click();
      await page.getByLabel('Saved only').check();
      await expect(page.getByText('Sample Wireless Noise Cancelling Headphones')).toBeVisible();
      await page.getByLabel('Saved only').uncheck();

      await page.goto('/compare');
      const compareBtn = page.getByRole('button', { name: /Compare Selected Products/i });
      await expect(compareBtn).toBeDisabled();
      const boxes = page.locator('input[type="checkbox"]');
      await boxes.nth(0).check();
      await expect(compareBtn).toBeDisabled();
      await boxes.nth(1).check();
      await expect(compareBtn).toBeEnabled();
      await compareBtn.click();
      await expect(
        page.getByText(/Strongest Evidence Fit|Compatibility Warning|Truth Score:/).first(),
      ).toBeVisible({ timeout: 20_000 });
    });

    // ---------- Trust Agent user flows ----------
    await test.step('Trust Agent: greeting, research, citations, follow-ups, exports, memory, files, conversations', async () => {
      await page.goto('/assistant');
      await expect(page.locator('body')).not.toContainText('Data Lab');

      await page.locator('.sourceTop').click();
      await expect(page.getByText(/stored reviews/).first()).toBeVisible();
      await expect(page.locator('.modal select')).toBeVisible();
      await page.locator('.modal .new').click();

      await page.getByRole('button', { name: 'New conversation' }).click();
      await sendAssistant(page, 'yo');
      await expect(page.locator('.response article').last()).not.toBeEmpty({ timeout: 30_000 });
      await expect(page.locator('.activity')).toHaveCount(0);

      await page.getByRole('button', { name: 'New conversation' }).click();
      await sendAssistant(page, 'help');
      await expect(page.locator('.response article').last()).not.toBeEmpty({ timeout: 30_000 });
      await expect(page.locator('.activity')).toHaveCount(0);

      await page.getByRole('button', { name: 'New conversation' }).click();
      await page.getByRole('button', { name: /Research a product/ }).click();
      await page.click('button[title="Send message"]');
      await page.locator('.records').first().waitFor({ timeout: 30_000 });
      await waitAssistantDone(page);
      await expect(page.locator('.activity').last()).toBeVisible();
      await page.locator('.activity summary').last().click();
      await page.locator('.cite').first().click();
      await expect(page.locator('.records details[open]').first()).toBeVisible();
      await page.getByRole('button', { name: 'What are its weaknesses?' }).click();
      await expect(page.locator('.response')).toHaveCount(2, { timeout: 30_000 });
      await waitAssistantDone(page);

      const lastResponse = page.locator('.response').last();
      await lastResponse.locator('button[title="Helpful"]').click();
      await lastResponse.locator('button[title="Copy response"]').click();
      await lastResponse.locator('button[title="Regenerate"]').click();
      await expect(page.locator('.response')).toHaveCount(3, { timeout: 30_000 });
      await waitAssistantDone(page);
      const downloadPromise = page.waitForEvent('download');
      await page.locator('.response').last().locator('button[title="Export response"]').click();
      expect((await downloadPromise).suggestedFilename()).toContain('EMPIRIC-research');
      const conversationDownload = page.waitForEvent('download');
      await page.locator('button[title="Export conversation"]').click();
      expect((await conversationDownload).suggestedFilename()).toContain('EMPIRIC-research');

      const txt = path.join(os.tmpdir(), `empiric-qa-${stamp}.txt`);
      fs.writeFileSync(txt, 'EMPIRIC QA document\nBattery life is strong.\nDisplay is bright.\n');
      await page.getByRole('button', { name: 'New conversation' }).click();
      await page.locator('input[type="file"]').setInputFiles(txt);
      await expect(page.locator('.file')).toContainText('empiric-qa');
      await page.locator('.file button[title="Remove file"]').click();
      await expect(page.locator('.file')).toHaveCount(0);
      await page.locator('input[type="file"]').setInputFiles(txt);
      await sendAssistant(page, 'Summarize this file');
      await expect(
        page.locator('.response article').filter({ hasText: 'User document' }),
      ).toBeVisible({ timeout: 20_000 });
      await waitAssistantDone(page);

      await page.getByRole('button', { name: 'Memory', exact: true }).click();
      page.once('dialog', (dialog) => dialog.accept('I prefer concise answers'));
      await page.locator('.modal .option', { hasText: 'Add preference' }).click();
      await expect(page.locator('.note').first()).toContainText('I prefer concise answers');
      page.once('dialog', (dialog) => dialog.accept());
      await page.locator('.note button[title="Remove"]').first().click();
      await expect(page.locator('.note')).toHaveCount(0);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(page.locator('.modal .optionlist a', { hasText: 'Dashboard' })).toBeVisible();
      await page.keyboard.press('Escape');

      // Conversation rename / search / pin / archive / restore / delete cancel
      await page.locator('.chatrow').first().waitFor({ timeout: 10_000 });
      const row = page.locator('.chatrow').first();
      await row.locator('button[title="Conversation menu"]').click();
      page.once('dialog', (dialog) => dialog.accept('QA Renamed Chat'));
      await page.locator('.pop button', { hasText: 'Rename' }).click();
      await page.getByRole('button', { name: /Search chats/i }).click();
      await page.locator('.modal .searchBox').fill('QA Renamed');
      await expect(page.locator('.modal .chatrow').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await row.locator('button[title="Conversation menu"]').click();
      await page.locator('.pop button', { hasText: /Pin/i }).first().click();
      await row.locator('button[title="Conversation menu"]').click();
      await page.locator('.pop button', { hasText: 'Archive' }).click();
      await page.waitForTimeout(400);
      await page.locator('button[title="Archived chats"]').click();
      await expect(page.locator('.modal .chatrow').first()).toBeVisible();
      await page.locator('.modal .chatrow button[title="Conversation menu"]').first().click();
      await page.locator('.modal .pop button', { hasText: 'Restore' }).click();
      await page.keyboard.press('Escape');
      await page.locator('.chatrow').first().locator('button[title="Conversation menu"]').click();
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.locator('.pop button', { hasText: 'Delete' }).click();
      await expect(page.locator('.chatrow').first()).toBeVisible();

      await page.keyboard.press('Control+k');
      await expect(page.locator('.modal header')).toContainText('Search conversations');
      await page.locator('.modal .searchBox').fill('<script>alert(1)</script> 🔍');
      await page.keyboard.press('Escape');

      await page.locator('textarea[aria-label="Message EMPIRIC"]').fill('a'.repeat(1200));
      expect(
        (await page.locator('textarea[aria-label="Message EMPIRIC"]').inputValue()).length,
      ).toBeLessThanOrEqual(1000);
    });

    await test.step('Settings save/theme/delete cancel, admin gate, Data Lab removed', async () => {
      await page.goto('/settings');
      await page.fill('#settings-name', 'QA Updated Name');
      await page.selectOption('#settings-mp', 'flipkart');
      await page.getByRole('button', { name: 'Save Profile' }).click();
      await expect(page.getByText('Profile settings saved.')).toBeVisible();
      await page.reload();
      await expect(page.locator('#settings-name')).toHaveValue('QA Updated Name');
      await expect(page.locator('#settings-mp')).toHaveValue('flipkart');

      await page.getByRole('button', { name: /Switch to (Dark|Light) Mode/ }).click();
      await page.getByRole('button', { name: /Switch to (Dark|Light) Mode/ }).click();

      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('button', { name: 'Delete My Account' }).click();
      await expect(page).toHaveURL(/\/settings$/);

      await page.goto('/admin/overview');
      await expect(
        page.getByRole('heading', { name: 'Administrator Access Required' }),
      ).toBeVisible();
      await page.getByRole('link', { name: 'Return to Dashboard' }).click();
      await expect(page).toHaveURL(/\/dashboard$/);

      const dataLab = await page.goto('/data-lab');
      expect(dataLab?.status()).toBe(404);
      await page.goto('/dashboard');
      await expect(page.getByRole('link', { name: /Data Lab/i })).toHaveCount(0);
    });

    await test.step('Mobile responsiveness and drawers', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      try {
        for (const route of [
          '/overview',
          '/login',
          '/signup',
          '/forgot-password',
          '/dashboard',
          '/analyze',
          '/assistant',
          '/compare',
          '/settings',
          productPath,
          `${productPath}/reviews`,
          `${productPath}/insights`,
        ]) {
          await page.goto(route);
          await noHorizontalOverflow(page);
        }
        await page.goto('/overview');
        await page.getByRole('button', { name: 'Toggle navigation' }).click();
        await expect(page.getByRole('link', { name: 'How it works' })).toBeVisible();
        await page.getByRole('button', { name: 'Toggle navigation' }).click();

        await page.goto('/dashboard');
        await page.getByRole('button', { name: 'Toggle navigation' }).click();
        await expect(page.getByRole('link', { name: 'Trust Agent' })).toBeVisible();

        await page.goto('/assistant');
        await page.getByTitle('Open sidebar').click();
        await expect(page.locator('.emp.switch aside')).toBeVisible();
        await page.locator('.shade').click({ position: { x: 350, y: 400 } });
      } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    });

    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('Admin console flows (requires QA_ADMIN_EMAIL / QA_ADMIN_PASSWORD)', async ({ page }) => {
    const adminEmail = process.env.QA_ADMIN_EMAIL;
    const adminPassword = process.env.QA_ADMIN_PASSWORD;
    test.skip(!adminEmail || !adminPassword, 'Set QA_ADMIN_EMAIL and QA_ADMIN_PASSWORD to run.');

    await login(page, adminEmail!, adminPassword!);
    await page.goto('/admin/overview');
    await expect(page.getByRole('heading', { name: 'EMPIRIC Admin Console' })).toBeVisible();
    await expect(page.getByText('Global Scraping Kill Switch')).toBeVisible();

    await page.getByPlaceholder('Reason for kill switch...').fill('QA regression check');
    await page.getByRole('button', { name: 'Activate Kill Switch' }).click();
    await expect(page.getByText('Global scraping kill switch activated.')).toBeVisible();
    await page.getByRole('button', { name: 'Resume Scraping' }).click();
    await expect(page.getByText('Global scraping resumed.')).toBeVisible();

    const tabs: Array<[string, string]> = [
      ['Users', 'Registered Users'],
      ['Jobs', 'Job Queue Metadata'],
      ['Scraping', 'Global Scraping Kill Switch'],
      ['Providers', 'Configured Providers'],
      ['Quotas', 'Configure Free-Tier Scraping Quotas'],
      ['Usage', 'Users / Jobs'],
      ['Datasets', 'Configured Providers'],
      ['Audit Logs', 'Administrative Audit Logs'],
      ['System Health', 'System & Stagehand Browser Health'],
    ];
    for (const [tab, expected] of tabs) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(page.getByText(expected).first()).toBeVisible();
    }

    await page.getByRole('button', { name: 'Quotas', exact: true }).click();
    await page.getByRole('button', { name: 'Update Quotas' }).click();
    await expect(page.getByText('Free-tier quotas updated.')).toBeVisible();

    await page.getByRole('button', { name: 'Logout' }).click();
    await page.waitForURL(/\/login$/);
    await page.goto('/admin/overview');
    await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  });

  // Known defects are tracked explicitly so CI stays useful until they are fixed.
  test.fixme('Known defect: landing sample images and Inter font assets should load', async ({
    page,
  }) => {
    const failed404: string[] = [];
    page.on('response', (response) => {
      if (response.status() === 404) failed404.push(response.url());
    });
    await page.goto('/overview');
    await page.getByRole('button', { name: 'Next sample' }).click();
    await expect(page.locator('.example .product-photo')).toHaveJSProperty('naturalWidth', 150);
    expect(failed404.filter((url) => /headphones\.jpg|phone\.jpg|woff2/.test(url))).toEqual([]);
  });

  test('standard live mode starts without a configuration mismatch', async ({ page }) => {
    test.setTimeout(90_000);
    await signup(page, {
      name: 'Live Mode QA',
      email: `qa.live.${stamp}@example.com`,
      password: mainUser.password,
    });
    await page.goto('/analyze');
    await expect(page.getByText('Product ID: B09XS7JWHH')).toBeVisible({ timeout: 15_000 });
    await page.locator('#analysis-mode').selectOption('standard');
    const start = page.getByRole('button', { name: /Start EMPIRIC Analysis/i });
    test.skip(await start.isDisabled(), 'Live browser collection is disabled in this environment');
    await start.click();
    await page.waitForURL(/\/analysis\//);
    await expect(page.locator('body')).not.toContainText('Live browser collection requires');
    const cancel = page.getByRole('button', { name: 'Cancel Job' });
    if (await cancel.isVisible().catch(() => false)) {
      await cancel.click();
    }
    await expect(page.getByText(/COMPLETED|PARTIAL|FAILED|CANCELLED/).first()).toBeVisible({
      timeout: 30_000,
    });
  });
});
