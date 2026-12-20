import { expect, test } from '@playwright/test';

test.describe('ProductTruth AI E2E Customer & Protection Flows', () => {
  test('renders landing page, protects private routes, and runs end-to-end sample analysis', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-${Date.now()}@example.com`;

    // 1. Landing page
    await page.goto('/');
    await expect(page.getByText('ProductTruth AI').first()).toBeVisible();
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
    await page.getByRole('button', { name: 'Amazon Sample (Headphones)' }).click();
    await expect(page.getByText('Product ID: B09XS7JWHH')).toBeVisible();
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');

    // Refresh browser during/after job without losing job
    await page.reload();
    await expect(page.getByRole('link', { name: 'View ProductTruth Report' })).toBeVisible({
      timeout: 30_000,
    });

    // 5. Inspect Product Report
    await page.click('text=View ProductTruth Report');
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

    // 7. Data Lab sample mode & quota display
    await page.goto('/data-lab');
    await expect(page.getByRole('heading', { name: 'ProductTruth Data Lab' })).toBeVisible();
    await expect(page.getByText('Mode 1: Sample Data')).toBeVisible();
    await expect(page.getByText('Mode 2: Free Live Quota')).toBeVisible();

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
  await page.goto('/');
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
  await page.selectOption('#analysis-mode', 'sample');
  await input.fill('https://www.amazon.in/dp/B09UNRELATED');
  await expect(
    page.getByText(/Sample Mode will not attach unrelated synthetic reviews/),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate Product Intelligence' })).toBeDisabled();
  await page.getByText('Flipkart Sample (5G Phone)').click();
  await expect(page.locator('#analysis-mode')).toHaveValue('sample');
  await expect(page.getByText('Product ID: MOBGTAGPTB3VS24W')).toBeVisible();
});
