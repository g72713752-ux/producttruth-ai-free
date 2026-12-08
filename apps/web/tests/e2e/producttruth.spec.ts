import { expect, test } from '@playwright/test';

test.describe('ProductTruth AI E2E Customer & Protection Flows', () => {
  test('renders landing page, protects private routes, and runs end-to-end sample analysis', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-${Date.now()}@example.com`;

    // 1. Landing page
    await page.goto('/');
    await expect(page.getByText('ProductTruth AI').first()).toBeVisible();
    await expect(page.getByText('EXPLICITLY LABELED SAMPLE DEMONSTRATION')).toBeVisible();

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
