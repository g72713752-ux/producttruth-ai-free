import { describe, expect, it } from 'vitest';
import { MarketplaceResolutionError, MarketplaceResolver } from './index.js';

describe('MarketplaceResolver', () => {
  it('resolves Amazon India URLs and strips tracking parameters while keeping variant hints', () => {
    const resolved = MarketplaceResolver.resolve(
      'https://www.amazon.in/Sony-WH-1000XM5-Wireless-Cancelling-Headphones/dp/B09XS7JWHH/?th=1&psc=1&utm_source=test&ref_=nav_ya_signin',
    );
    expect(resolved.marketplace).toBe('amazon');
    expect(resolved.countryCode).toBe('IN');
    expect(resolved.currency).toBe('INR');
    expect(resolved.externalProductId).toBe('B09XS7JWHH');
    expect(resolved.canonicalUrl).toBe('https://www.amazon.in/dp/B09XS7JWHH?th=1&psc=1');
  });

  it('resolves Amazon US /gp/product URLs', () => {
    const resolved = MarketplaceResolver.resolve(
      'https://amazon.com/gp/product/b09xs7jwhh?qid=12345',
    );
    expect(resolved.marketplace).toBe('amazon');
    expect(resolved.countryCode).toBe('US');
    expect(resolved.currency).toBe('USD');
    expect(resolved.externalProductId).toBe('B09XS7JWHH');
    expect(resolved.canonicalUrl).toBe('https://www.amazon.com/dp/B09XS7JWHH');
  });

  it('resolves Flipkart product URLs with pid and item token', () => {
    const resolved = MarketplaceResolver.resolve(
      'https://www.flipkart.com/apple-iphone-15-black-128-gb/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W&lid=LSTMOBGTAGPTB3VS24WVZNSC6&marketplace=FLIPKART&otracker=search',
    );
    expect(resolved.marketplace).toBe('flipkart');
    expect(resolved.countryCode).toBe('IN');
    expect(resolved.externalProductId).toBe('MOBGTAGPTB3VS24W');
    expect(resolved.canonicalUrl).toContain('pid=MOBGTAGPTB3VS24W');
    expect(resolved.canonicalUrl).toContain('lid=LSTMOBGTAGPTB3VS24WVZNSC6');
    expect(resolved.canonicalUrl).not.toContain('otracker');
  });

  it('blocks SSRF attempts targeting localhost, internal IPs, and non-HTTP schemes', () => {
    const unsafeInputs = [
      'http://localhost:4000/dp/B09XS7JWHH',
      'http://127.0.0.1/dp/B09XS7JWHH',
      'http://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'https://user:pass@www.amazon.in/dp/B09XS7JWHH',
      'https://www.amazon.in:8443/dp/B09XS7JWHH',
    ];

    for (const input of unsafeInputs) {
      expect(() => MarketplaceResolver.resolve(input)).toThrow(MarketplaceResolutionError);
    }
  });

  it('rejects unsupported hosts and search pages', () => {
    expect(() => MarketplaceResolver.resolve('https://www.ebay.com/itm/123456')).toThrow(
      /Unsupported marketplace host/,
    );
    expect(() => MarketplaceResolver.resolve('https://www.amazon.in/s?k=headphones')).toThrow(
      /search or category pages/,
    );
    expect(() => MarketplaceResolver.resolve('https://www.flipkart.com/search?q=phone')).toThrow(
      /search or home pages/,
    );
  });
});
