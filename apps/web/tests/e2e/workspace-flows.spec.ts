import { expect, test } from '@playwright/test';

test.describe('EMPIRIC Workspace Persistence & Isolation E2E', () => {
  test('supports profile settings, product comparison, and grounded assistant', async ({
    page,
  }) => {
    const uniqueEmail = `e2e-ws-${Date.now()}@example.com`;

    // 1. Signup & Dashboard
    await page.goto('/signup');
    await page.fill('#signup-name', 'Workspace Tester');
    await page.fill('#signup-email', uniqueEmail);
    await page.fill('#signup-password', 'StrongPassword123!');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/dashboard');

    // 2. Analyze two distinct sample products (Amazon + Flipkart) for comparison
    await page.goto('/analyze');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');
    await expect(page.getByText('COMPLETED').first()).toBeVisible({ timeout: 20_000 });

    await page.goto('/analyze');
    await page.fill(
      '#product-url',
      'https://www.flipkart.com/nothing-phone-2a/p/itm1234567890?pid=MOBGZ82N2Z8Q9ABC',
    );
    await expect(page.getByText('Product ID: MOBGZ82N2Z8Q9ABC')).toBeVisible({ timeout: 10_000 });
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');
    await expect(page.getByText('COMPLETED').first()).toBeVisible({ timeout: 20_000 });

    // 3. Compare page
    await page.goto('/compare');
    const checkboxes = page.locator('input[type="checkbox"]');
    await expect(checkboxes.nth(1)).toBeVisible({ timeout: 10_000 });
    await checkboxes.nth(0).check();
    await checkboxes.nth(1).check();
    await page.getByRole('button', { name: /Compare/i }).click();
    await expect(
      page.getByText(/Strongest Evidence Fit|Compatibility Warning|Truth Score:/).first(),
    ).toBeVisible({ timeout: 10_000 });

    // 4. Grounded AI Assistant (removed raw bottom Hermes cards; integrated agent memory + SSE chat)
    await page.goto('/assistant');
    await expect(
      page.getByRole('heading', { name: 'EMPIRIC Trust Intelligence Agent' }),
    ).toBeVisible();
    await expect(page.getByText('Hermes Agent Memory & Preferences')).toHaveCount(0);
    await expect(page.getByText('Past Conversation Search (session_search)')).toHaveCount(0);

    await page.locator('select option[value]:not([value=""])').first().waitFor({
      state: 'attached',
      timeout: 10_000,
    });
    await page.fill('input[placeholder*="Ask"]', 'How is the battery life?');
    await page.click('button[type="submit"]');
    await expect(
      page.getByText(/Insufficient evidence|Verified supporting records/i).first(),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Natural chat preference saving invokes the memory tool automatically
    await page.fill(
      'input[placeholder*="Ask"]',
      'Remember I prefer matte display and USB-C charging.',
    );
    await page.click('button[type="submit"]');
    await expect(
      page.getByText(/Related actions completed:.*Updated user store/i).first(),
    ).toBeVisible({
      timeout: 15_000,
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Research history' })).toBeVisible();
    await page.getByRole('button', { name: /How is the battery life/i }).click();
    await expect(page.getByText(/Sources searched: amazon, flipkart/i).first()).toBeVisible();
    await expect(page.getByText('How is the battery life?').first()).toBeVisible();

    // 5. Account Settings PATCH /users/me + Saved Assistant Memory management
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Account Settings' })).toBeVisible();
    await expect(page.getByText(/matte display and USB-C charging/i).first()).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole('button', { name: 'Remove' }).first().click();
    await expect(page.getByText('Removed memory entry.')).toBeVisible({ timeout: 10_000 });
    await page.fill('#settings-name', 'Updated Tester');
    await page.selectOption('#settings-mp', 'flipkart');
    await page.click('button:has-text("Save Profile")');
    await expect(page.getByText('Profile settings saved.')).toBeVisible({ timeout: 10_000 });
  });
});
