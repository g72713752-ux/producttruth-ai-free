import { describe, expect, it } from 'vitest';
import {
  AmazonBrowserAdapter,
  BrowserMetricsCollector,
  BrowserResourceManager,
  ExtractionValidator,
  FlipkartBrowserAdapter,
  PageAccessDetector,
  RedirectGuard,
  UrlGuard,
} from '../index.js';

describe('Hermes browser security, validation, and resource unit checks', () => {
  it('blocks private IPs, localhost, file://, and non-allowlisted domains in UrlGuard', () => {
    expect(() => UrlGuard.validateNavigationTarget('http://127.0.0.1:8080/secret')).toThrow();
    expect(() =>
      UrlGuard.validateNavigationTarget('http://169.254.169.254/latest/meta-data/'),
    ).toThrow();
    expect(() => UrlGuard.validateNavigationTarget('file:///etc/passwd')).toThrow();
    expect(() =>
      UrlGuard.validateNavigationTarget('https://evil.example.com/dp/B09XS7JWHH'),
    ).toThrow();
    expect(() =>
      UrlGuard.validateNavigationTarget('https://user:pass@www.amazon.in/dp/B09XS7JWHH'),
    ).toThrow();

    const okAmazon = UrlGuard.validateNavigationTarget('https://www.amazon.in/dp/B09XS7JWHH');
    expect(okAmazon.hostname).toBe('www.amazon.in');

    const okFixture = UrlGuard.validateNavigationTarget(
      'http://127.0.0.1:41234/amazon/dp/B09XS7JWHH',
      {
        allowedFixtureOrigin: 'http://127.0.0.1:41234',
      },
    );
    expect(okFixture.origin).toBe('http://127.0.0.1:41234');
  });

  it('rejects redirects landing on disallowed external domains', () => {
    expect(() =>
      RedirectGuard.validateLandedUrl(
        'https://www.amazon.in/dp/B09XS7JWHH',
        'https://phishing.example.net/login',
      ),
    ).toThrow();

    const safeRedirect = RedirectGuard.validateLandedUrl(
      'https://amazon.in/dp/B09XS7JWHH',
      'https://www.amazon.in/product-reviews/B09XS7JWHH',
    );
    expect(safeRedirect.allowed).toBe(true);
    expect(safeRedirect.crossHost).toBe(true);
  });

  it('classifies CAPTCHA, rate limit, login wall, consent gate, empty, and review pages accurately', () => {
    expect(
      PageAccessDetector.classify({
        url: 'https://www.amazon.in/errors/validateCaptcha',
        title: 'Robot Check',
        bodyText: 'Enter the characters you see below',
      }),
    ).toMatchObject({ pageType: 'CAPTCHA', blocked: true });

    expect(
      PageAccessDetector.classify({
        url: 'https://www.flipkart.com/account/login',
        title: 'Login',
        bodyText: 'Sign in to continue',
      }),
    ).toMatchObject({ pageType: 'LOGIN_REQUIRED', blocked: true });

    expect(
      PageAccessDetector.classify({
        url: 'https://www.amazon.in/cookie',
        title: 'Cookie Preferences',
        bodyText: 'Manage cookie preferences and accept cookies to continue.',
      }),
    ).toMatchObject({ pageType: 'CONSENT_REQUIRED', blocked: true });

    expect(
      PageAccessDetector.classify({
        url: 'https://www.amazon.in/product-reviews/B09XS7JWHH',
        title: 'Reviews',
        bodyText: 'Too many requests',
        httpStatus: 429,
      }),
    ).toMatchObject({ pageType: 'RATE_LIMITED', blocked: true });

    expect(
      PageAccessDetector.classify({
        url: 'https://www.amazon.in/product-reviews/B09XS7JWHH',
        title: 'Amazon Customer Reviews',
        bodyText: 'Showing 1-10 of 22 reviews',
        hasReviewCards: true,
      }),
    ).toMatchObject({ pageType: 'REVIEW_PAGE', blocked: false });

    expect(
      PageAccessDetector.classify({
        url: 'https://www.flipkart.com/product/product-reviews/itme27cc3a6437c4?pid=ACCHTDGBQBGYHGMY',
        title: 'Flipkart',
        bodyText: 'Just a quick repair needed Hang on, we are doing everything we can to fix this!',
      }),
    ).toMatchObject({ pageType: 'ERROR_PAGE', blocked: false });
  });

  it('validates extracted review candidates and rejects out-of-bounds ratings', () => {
    const validated = ExtractionValidator.validateReviewCandidates([
      {
        reviewId: 'R1',
        rating: 5,
        ratingScale: 5,
        text: 'Works reliably with strong noise cancellation.',
      },
      {
        reviewId: 'R2',
        rating: 8,
        ratingScale: 5,
        text: 'Invalid rating exceeding scale.',
      },
      {
        reviewId: 'R3',
        text: '',
      },
    ]);

    expect(validated.valid).toHaveLength(1);
    expect(validated.valid[0]?.reviewId).toBe('R1');
    expect(validated.invalidReasons).toHaveLength(2);
  });

  it('tracks browser resource concurrency slots and metrics accumulators cleanly', () => {
    const manager = new BrowserResourceManager({
      maxActiveBrowsers: 2,
      maxPagesPerJob: 5,
      maxJobDurationMs: 60000,
    });

    expect(manager.acquireSlot()).toBe(true);
    expect(manager.acquireSlot()).toBe(true);
    expect(manager.acquireSlot()).toBe(false);
    expect(manager.activeCount).toBe(2);

    manager.releaseSlot();
    expect(manager.activeCount).toBe(1);

    const metrics = new BrowserMetricsCollector();
    metrics.record({ navigationMs: 120, extractMs: 45, pagesProcessed: 1, reviewsExtracted: 4 });
    metrics.record({ navigationMs: 80, extractMs: 30, pagesProcessed: 1, reviewsValidated: 4 });
    expect(metrics.snapshot()).toMatchObject({
      navigationMs: 200,
      extractMs: 75,
      pagesProcessed: 2,
      reviewsExtracted: 4,
      reviewsValidated: 4,
    });
  });

  it('resolves Amazon and Flipkart product identities via marketplace browser adapters', async () => {
    const amazon = new AmazonBrowserAdapter();
    const amazonResolved = await amazon.resolveProductIdentity(
      new URL('https://www.amazon.in/dp/B09XS7JWHH?th=1'),
    );
    expect(amazonResolved.marketplace).toBe('amazon');
    expect(amazonResolved.externalProductId).toBe('B09XS7JWHH');

    const flipkart = new FlipkartBrowserAdapter();
    const flipkartResolved = await flipkart.resolveProductIdentity(
      new URL('https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W'),
    );
    expect(flipkartResolved.marketplace).toBe('flipkart');
    expect(flipkartResolved.externalProductId).toBe('MOBGTAGPTB3VS24W');
  });
});
