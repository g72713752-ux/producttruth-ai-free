import { describe, expect, it, vi } from 'vitest';
import {
  browserProductExtractionScript,
  normalizeProductSearchQuery,
  parseBrowserProductResults,
  parseFlipkartSearchHtml,
  RANDOM_PRODUCT_QUERIES,
  searchFreeWeb,
  searchProductsDirect,
} from './web-search.js';

describe('free web and marketplace search helpers', () => {
  it('parses Flipkart search HTML into deduplicated supported product URLs', () => {
    const html = `
      <a href="/triggr-trinity-wireless-headphones/p/itmf187255153195?pid=ACCHE5CSYGVG5H97&amp;lid=x">Headphones</a>
      <a href="/triggr-trinity-wireless-headphones/p/itmf187255153195?pid=ACCHE5CSYGVG5H97">Duplicate</a>
      <a href="/boat-rockerz-smart-watch/p/itm88ce4582fea29?pid=ACCHMXYVGDQQTYBZ">Watch</a>
      <a href="/not-a-product?pid=BAD">Ignored</a>
    `;
    const results = parseFlipkartSearchHtml(html, 5);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      marketplace: 'flipkart',
      productId: 'ACCHE5CSYGVG5H97',
      source: 'http',
    });
    expect(results[0]?.url).toContain('/p/itmf187255153195?pid=ACCHE5CSYGVG5H97');
    expect(results[0]?.title).toMatch(/Trigg/i);
  });

  it('parses browser search output JSON and filters invalid or wrong-marketplace URLs', () => {
    const output = [
      'Navigated to https://www.flipkart.com/search?q=watch',
      'Page load state satisfied',
      JSON.stringify([
        {
          productId: 'PID123',
          title: 'Demo Smart Watch',
          url: 'https://www.flipkart.com/demo-smart-watch/p/itm123?pid=PID123',
        },
        { productId: 'BAD', title: 'Wrong site', url: 'https://example.com/item' },
        {
          productId: 'AMZ1',
          title: 'Amazon item',
          url: 'https://www.amazon.in/dp/B09XS7JWHH',
        },
      ]),
    ].join('\n');
    const results = parseBrowserProductResults(output, 'flipkart', 5);
    expect(results).toEqual([
      {
        marketplace: 'flipkart',
        productId: 'PID123',
        title: 'Demo Smart Watch',
        url: 'https://www.flipkart.com/demo-smart-watch/p/itm123?pid=PID123',
        source: 'browser',
      },
    ]);
  });

  it('normalizes random product requests and marketplace hints', () => {
    const random = normalizeProductSearchQuery('Find a random product from browser and continue');
    expect(random.wasRandom).toBe(true);
    expect(random.marketplace).toBe('flipkart');
    expect(RANDOM_PRODUCT_QUERIES).toContain(
      random.query as (typeof RANDOM_PRODUCT_QUERIES)[number],
    );

    const amazon = normalizeProductSearchQuery('Find wireless headphones on Amazon', 'auto');
    expect(amazon).toMatchObject({
      marketplace: 'amazon',
      query: 'wireless headphones',
      wasRandom: false,
    });

    const flipkart = normalizeProductSearchQuery('smart watch', 'flipkart');
    expect(flipkart.marketplace).toBe('flipkart');
    expect(flipkart.query).toBe('smart watch');
  });

  it('searches free public web sources without API keys', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('api.wikimedia.org')) {
        return new Response(
          JSON.stringify({
            pages: [
              {
                key: 'Wireless_headphones',
                title: 'Wireless headphones',
                description: 'Headphones without wires',
                excerpt: 'Wireless headphones use radio or infrared signals.',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.duckduckgo.com')) {
        return new Response(
          JSON.stringify({
            Heading: 'Headphones',
            AbstractText: 'Headphones are audio devices.',
            AbstractURL: 'https://en.wikipedia.org/wiki/Headphones',
            Results: [
              { Text: 'Bluetooth - A wireless technology', FirstURL: 'https://example.org/bt' },
            ],
            RelatedTopics: [],
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });
    const results = await searchFreeWeb({
      query: 'wireless headphones',
      limit: 5,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(results.map((r) => r.source)).toEqual(['wikipedia', 'duckduckgo', 'duckduckgo']);
    expect(results[0]?.url).toContain('en.wikipedia.org/wiki/Wireless_headphones');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('supports direct Flipkart HTTP product search fallback and browser extraction scripts', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('<a href="/demo-watch/p/itm123456789?pid=PID1234567890">Watch</a>', {
          status: 200,
        }),
    );
    const results = await searchProductsDirect({
      marketplace: 'flipkart',
      query: 'smart watch',
      limit: 3,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.url).toBe(
      'https://www.flipkart.com/demo-watch/p/itm123456789?pid=PID1234567890',
    );
    expect(browserProductExtractionScript('flipkart', 4)).toContain('/p/itm');
    expect(browserProductExtractionScript('amazon', 4)).toContain('[data-asin]');
  });
});
