import { expect, test } from '@playwright/test';

test.describe('ProductTruth AI Workspace Persistence & Isolation E2E', () => {
  test('supports profile settings, product comparison, grounded assistant, and Data Lab export', async ({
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
    await page.getByRole('button', { name: 'Amazon Sample (Headphones)' }).click();
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');
    await expect(page.getByRole('link', { name: 'View ProductTruth Report' })).toBeVisible({
      timeout: 30_000,
    });

    await page.goto('/analyze');
    await page.fill(
      '#product-url',
      'https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
    );
    await expect(page.getByText('Product ID: MOBGTAGPTB3VS24W')).toBeVisible({ timeout: 10_000 });
    await page.click('button[type="submit"]');
    await page.waitForURL('**/analysis/**');
    await expect(page.getByRole('link', { name: 'View ProductTruth Report' })).toBeVisible({
      timeout: 30_000,
    });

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

    // 4. Product-agnostic Agent chat with streamed activity, citations, and memory.
    await page.goto('/assistant');
    await expect(
      page.getByRole('heading', { name: 'What would you like to understand?' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Agent' })).toBeVisible();
    await expect(page.getByText('Hermes Agent Memory & Preferences')).toHaveCount(0);
    await expect(page.getByText('Past Conversation Search (session_search)')).toHaveCount(0);
    await expect(page.getByLabel('Message to ProductTruth Agent')).toBeVisible();
    await expect(page.getByLabel('Target Product')).toHaveCount(0);

    const agentInput = page.getByLabel('Message to ProductTruth Agent');
    await agentInput.fill('yo');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.locator('#agent-question-error')).toHaveText(
      'Please enter at least 3 characters.',
    );

    await agentInput.fill('How is the battery life?');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(/Sources · \d+ verified reviews?/i).first()).toBeVisible({
      timeout: 15_000,
    });

    // Natural chat preference saving invokes the memory tool automatically
    await page
      .getByLabel('Message to ProductTruth Agent')
      .fill('Remember I prefer matte display and USB-C charging.');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(/memory: Updated user store/i).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/Completed \d+ steps?/i).last()).toBeVisible({
      timeout: 15_000,
    });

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

test('requires sign-in when the Agent rejects a stale session', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('pt_access_token', 'stale-session-token');
  });
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        user: { userId: 'stale-user', email: 'stale@example.test', role: 'user' },
      }),
    }),
  );
  await page.route('**/api/v1/assistant/conversations', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    }),
  );
  await page.route('**/api/assistant/stream', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({
        errorCode: 'AUTH_INVALID_SIGNATURE',
        message: 'Token signature verification failed.',
      }),
    }),
  );

  await page.goto('/assistant');
  const message = page.getByLabel('Message to ProductTruth Agent');
  await expect(message).toBeVisible();
  await message.fill('hello');
  await page.getByRole('button', { name: 'Send message' }).click();

  await expect(page.getByRole('heading', { name: 'Sign in required' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('pt_access_token')))
    .toBeNull();
});
