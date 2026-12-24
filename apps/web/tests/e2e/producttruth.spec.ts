import { expect, test } from '@playwright/test';

test.describe('EMPIRIC Customer & Protection Flows', () => {
  test('renders Trust Agent homepage, landing overview, protects private routes, and runs end-to-end sample analysis', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-${Date.now()}@example.com`;

    // 1. Trust Agent homepage + About overview
    await page.goto('/');
    await expect(page.getByText('EMPIRIC').first()).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'What would you like to research?' }),
    ).toBeVisible();
    await page.goto('/overview');
    await expect(page.getByText('22 sample reviews')).toBeVisible();

    // 2. Protected route gates unauthenticated users
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();

    // 3. Signup
    await page.goto('/signup');
    await page.fill('#signup-name', 'E2E Analyst');
    await page.fill('#signup-email', uniqueEmail);
    await page.fill('#signup-password', 'StrongPassword123!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');
    await expect(page.getByRole('heading', { name: 'Intelligence Dashboard' })).toBeVisible();

    // 4. Analyze sample Amazon product
    await page.goto('/analyze');
    await expect(page.getByText('Product ID: B09XS7JWHH')).toBeVisible();
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');

    // Refresh browser during/after job without losing job
    await page.reload();
    await expect(page.getByText('COMPLETED').first()).toBeVisible({ timeout: 15_000 });

    // 5. Inspect Product Report
    await page.click('text=View EMPIRIC Report');
    await page.waitForURL('**/products/**');
    await expect(page.getByText('Deterministic Truth Score')).toBeVisible();
    await expect(page.getByText('Evidence Confidence')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Aspect Satisfaction Breakdown' }),
    ).toBeVisible();

    // 6. Review Explorer search & filter
    await page.goto(`${page.url()}/reviews`);
    await expect(page.getByRole('heading', { name: 'Review Evidence Explorer' })).toBeVisible();
    await expect(page.getByText(/Marketplace Field:/).first()).toBeVisible();

    // 7. User-facing Data Lab has been removed
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: /Data Lab/i })).toHaveCount(0);
    await page.goto('/data-lab');
    await expect(page.getByRole('heading', { name: 'EMPIRIC Data Lab' })).toHaveCount(0);

    // 8. Admin route protection for regular user
    await page.goto('/admin/overview');
    await expect(
      page.getByRole('heading', { name: 'Administrator Access Required' }),
    ).toBeVisible();

    // 9. Mobile responsiveness check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Intelligence Dashboard' })).toBeVisible();

    // 10. Logout and Login
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('button:has-text("Logout")');
    await page.waitForURL('**/login');
    await page.fill('#login-email', uniqueEmail);
    await page.fill('#login-password', 'StrongPassword123!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');
  });
});

test('mobile samples, invalid input and URL handoff through signup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/overview');
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  await page.getByRole('button', { name: 'Next sample' }).click();
  await page.getByRole('button', { name: 'View full report' }).click();
  await expect(page.getByRole('dialog')).toContainText('Nothing Phone');
  await page.keyboard.press('Escape');
  const input = page.getByLabel('Product URL');
  await input.fill('not-a-product');
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Paste a full Amazon' })).toBeVisible();
  const url = 'https://www.amazon.in/dp/B09XS7JWHH';
  await input.fill(url);
  await page.getByRole('button', { name: 'Analyze', exact: true }).click();
  await page.getByRole('link', { name: 'Create account' }).click();
  await page.fill('#signup-email', `mobile-${Date.now()}@example.com`);
  await page.fill('#signup-password', 'StrongPassword123!');
  await page.click('button[type="submit"]');
  await expect(page.locator('#product-url')).toHaveValue(url);
  await expect(page.locator('#analysis-mode')).toHaveValue('standard');
  await page.getByText('Flipkart Sample (5G Phone)').click();
  await expect(page.locator('#analysis-mode')).toHaveValue('sample');
  await expect(page.getByText('Product ID: MOBGTAGPTB3VS24W')).toBeVisible();
});
