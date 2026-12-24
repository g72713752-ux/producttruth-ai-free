import { randomInt } from 'node:crypto';

export type SearchMarketplace = 'amazon' | 'flipkart';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface ProductSearchResult {
  marketplace: SearchMarketplace;
  productId: string;
  title: string;
  url: string;
  source: 'browser' | 'http';
}

export const RANDOM_PRODUCT_QUERIES = [
  'smart watch',
  'wireless headphones',
  'bluetooth speaker',
  'power bank',
  'running shoes',
  'air fryer',
  'electric kettle',
  'laptop backpack',
  'coffee maker',
  'trimmer',
] as const;

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function humanizeSlug(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  const pIdx = parts.findIndex((part) => part.toLowerCase() === 'p');
  const slug = (pIdx > 0 ? parts[pIdx - 1] : parts.find((part) => !/^p$/i.test(part))) ?? '';
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

export function looksLikeProductRequest(query: string): boolean {
  return /\b(?:product|products|item|buy|shop|shopping|price|amazon|flipkart|headphones?|earbuds?|watch|smartwatch|phone|smartphone|laptop|speaker|power\s*bank|shoes?|kettle|trimmer|fryer|camera|tv|tablet|monitor|keyboard|mouse|charger|cable|backpack)\b/i.test(
    query,
  );
}

export function looksLikeRandomProductRequest(query: string): boolean {
  return /\b(?:random|any|surprise|browse|from\s+(?:the\s+)?browser|open\s+web|from\s+(?:the\s+)?web|online)\b/i.test(
    query,
  );
}

export function resolveSearchMarketplace(
  query: string,
  requested: 'auto' | SearchMarketplace = 'auto',
): SearchMarketplace {
  if (requested === 'amazon' || requested === 'flipkart') return requested;
  const mentionsAmazon = /\bamazon(?:\.(?:in|com|co\.uk))?\b/i.test(query);
  const mentionsFlipkart = /\bflipkart\b/i.test(query);
  if (mentionsAmazon && !mentionsFlipkart) return 'amazon';
  if (mentionsFlipkart && !mentionsAmazon) return 'flipkart';
  // Flipkart is the default public discovery source because its search page is
  // directly readable and its public reviews work without authentication.
  return 'flipkart';
}

export function normalizeProductSearchQuery(
  rawQuery: string,
  requestedMarketplace: 'auto' | SearchMarketplace = 'auto',
): { query: string; marketplace: SearchMarketplace; wasRandom: boolean } {
  const marketplace = resolveSearchMarketplace(rawQuery, requestedMarketplace);
  const wasRandom = looksLikeRandomProductRequest(rawQuery);
  const cleaned = rawQuery
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(
      /\b(?:please|can|could|you|me|find|search|browse|open|show|get|pick|choose|select|a|an|the|random|any|some|surprise|product|products|item|items|from|on|in|to|of|and|then|continue|browser|web|open\s+web|online|internet|store|marketplace|website|site|link|url)\b/gi,
      ' ',
    )
    .replace(/\b(?:amazon(?:\.(?:in|com|co\.uk))?|flipkart)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length >= 3 && !/^(?:it|that|this|one|something)$/i.test(cleaned)) {
    return { query: cleaned.slice(0, 120), marketplace, wasRandom };
  }
  const category = RANDOM_PRODUCT_QUERIES[randomInt(0, RANDOM_PRODUCT_QUERIES.length)]!;
  return { query: category, marketplace, wasRandom: true };
}

export function parseFlipkartSearchHtml(html: string, limit: number): ProductSearchResult[] {
  const results: ProductSearchResult[] = [];
  const seen = new Set<string>();
  const linkPattern = /href="([^"]*\/p\/itm[a-z0-9]+[^"]*)"/gi;
  let match: RegExpExecArray | null;
  while ((match = linkPattern.exec(html))) {
    const href = decodeHtmlEntities(match[1] ?? '');
    if (!href) continue;
    let parsed: URL;
    try {
      parsed = new URL(href, 'https://www.flipkart.com');
    } catch {
      continue;
    }
    if (!/(^|\.)flipkart\.com$/i.test(parsed.hostname)) continue;
    const itemToken = parsed.pathname.match(/\/p\/(itm[a-z0-9]+)/i)?.[1];
    const productId = parsed.searchParams.get('pid')?.trim();
    if (!itemToken || !productId) continue;
    const key = `${itemToken.toLowerCase()}:${productId.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const title = humanizeSlug(parsed.pathname) || `Flipkart product ${productId}`;
    results.push({
      marketplace: 'flipkart',
      productId,
      title: title.slice(0, 180),
      url: `https://www.flipkart.com${parsed.pathname}?pid=${encodeURIComponent(productId)}`,
      source: 'http',
    });
    if (results.length >= limit) break;
  }
  return results;
}

export function parseAmazonSearchHtml(html: string, limit: number): ProductSearchResult[] {
  const results: ProductSearchResult[] = [];
  const seen = new Set<string>();
  const pattern = /data-asin="([A-Z0-9]{10})"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const asin = (match[1] ?? '').toUpperCase();
    if (!asin || seen.has(asin)) continue;
    seen.add(asin);
    results.push({
      marketplace: 'amazon',
      productId: asin,
      title: `Amazon product ${asin}`,
      url: `https://www.amazon.in/dp/${asin}`,
      source: 'http',
    });
    if (results.length >= limit) break;
  }
  return results;
}

export function browserProductExtractionScript(
  marketplace: SearchMarketplace,
  limit: number,
): string {
  const max = Math.max(1, Math.min(20, Math.round(limit)));
  if (marketplace === 'flipkart') {
    return `(() => new Promise((resolve) => {
      const finish = () => {
        try {
          const seen = new Set();
          const out = [];
          for (const a of Array.from(document.querySelectorAll('a[href*="/p/itm"]'))) {
            try {
              const u = new URL(a.href, location.href);
              const m = u.pathname.match(/\\/p\\/(itm[a-z0-9]+)/i);
              const pid = u.searchParams.get('pid');
              if (!m || !pid) continue;
              const key = (m[1] + ':' + pid).toLowerCase();
              if (seen.has(key)) continue;
              seen.add(key);
              const rawTitle = (a.getAttribute('title') || a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim();
              const parts = u.pathname.split('/').filter(Boolean);
              const pIdx = parts.findIndex((part) => /^p$/i.test(part));
              const slug = (pIdx > 0 ? parts[pIdx - 1] : (parts.find((part) => !/^p$/i.test(part)) || ''))
                .replace(/[-_]+/g, ' ')
                .replace(/\\b\\w/g, (c) => c.toUpperCase());
              const title = rawTitle && rawTitle.length > 3 && !/image|wishlist|compare/i.test(rawTitle)
                ? rawTitle.slice(0, 180)
                : slug.slice(0, 180);
              out.push({
                productId: pid,
                title: title || ('Flipkart product ' + pid),
                url: 'https://www.flipkart.com' + u.pathname + '?pid=' + encodeURIComponent(pid),
              });
              if (out.length >= ${max}) break;
            } catch {}
          }
          resolve(JSON.stringify(out));
        } catch { resolve('[]'); }
      };
      if (document.readyState === 'complete') setTimeout(finish, 1200);
      else window.addEventListener('load', () => setTimeout(finish, 1200), { once: true });
    }))()`;
  }
  return `(() => new Promise((resolve) => {
    const finish = () => {
      try {
        const seen = new Set();
        const out = [];
        for (const el of Array.from(document.querySelectorAll('[data-asin]'))) {
          const asin = (el.getAttribute('data-asin') || '').trim().toUpperCase();
          if (!/^[A-Z0-9]{10}$/.test(asin) || seen.has(asin)) continue;
          const h2 = el.querySelector('h2');
          const img = el.querySelector('img');
          const title = ((h2 && h2.innerText) || (img && img.getAttribute('alt')) || '')
            .replace(/\\s+/g, ' ')
            .trim();
          if (!title || title.length < 3) continue;
          seen.add(asin);
          out.push({
            productId: asin,
            title: title.slice(0, 180),
            url: 'https://www.amazon.in/dp/' + asin,
          });
          if (out.length >= ${max}) break;
        }
        resolve(JSON.stringify(out));
      } catch { resolve('[]'); }
    };
    if (document.readyState === 'complete') setTimeout(finish, 1500);
    else window.addEventListener('load', () => setTimeout(finish, 1500), { once: true });
  }))()`;
}

export function parseBrowserProductResults(
  output: string,
  marketplace: SearchMarketplace,
  limit: number,
): ProductSearchResult[] {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { results?: unknown[] }).results)
          ? (parsed as { results: unknown[] }).results
          : [];
      const results: ProductSearchResult[] = [];
      const seen = new Set<string>();
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
        if (!productId || !rawUrl) continue;
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          continue;
        }
        if (!/(^|\.)(flipkart\.com|amazon\.(?:in|com|co\.uk))$/i.test(parsedUrl.hostname)) {
          continue;
        }
        const urlMarketplace: SearchMarketplace = /flipkart\.com$/i.test(parsedUrl.hostname)
          ? 'flipkart'
          : 'amazon';
        if (urlMarketplace !== marketplace) continue;
        const key = productId.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          marketplace,
          productId,
          title: (title || `${marketplace} product ${productId}`).slice(0, 180),
          url: parsedUrl.toString(),
          source: 'browser',
        });
        if (results.length >= limit) break;
      }
      if (results.length > 0) return results;
    } catch {
      // Try the previous output line.
    }
  }
  return [];
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9',
      },
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function searchProductsDirect(params: {
  marketplace: SearchMarketplace;
  query: string;
  limit: number;
  fetchImpl?: typeof fetch;
}): Promise<ProductSearchResult[]> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const limit = Math.max(1, Math.min(20, params.limit));
  if (params.marketplace === 'flipkart') {
    const url = `https://www.flipkart.com/search?q=${encodeURIComponent(params.query)}`;
    const res = await fetchWithTimeout(fetchImpl, url, 10_000);
    if (!res?.ok) return [];
    const html = await res.text();
    return parseFlipkartSearchHtml(html, limit);
  }
  const url = `https://www.amazon.in/s?k=${encodeURIComponent(params.query)}`;
  const res = await fetchWithTimeout(fetchImpl, url, 10_000);
  if (!res?.ok) return [];
  const html = await res.text();
  return parseAmazonSearchHtml(html, limit);
}

export async function searchFreeWeb(params: {
  query: string;
  limit: number;
  fetchImpl?: typeof fetch;
}): Promise<WebSearchResult[]> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const limit = Math.max(1, Math.min(10, params.limit));
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();

  const add = (item: WebSearchResult): void => {
    const url = item.url.trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    results.push({
      title: item.title.replace(/\s+/g, ' ').trim().slice(0, 200),
      url,
      snippet: item.snippet.replace(/\s+/g, ' ').trim().slice(0, 500),
      source: item.source,
    });
  };

  // 1. Wikipedia Core search API: free, no API key, no credit card.
  try {
    const wikiRes = await fetchWithTimeout(
      fetchImpl,
      `https://api.wikimedia.org/core/v1/wikipedia/en/search/page?q=${encodeURIComponent(
        params.query,
      )}&limit=${limit}`,
      8_000,
    );
    if (wikiRes?.ok) {
      const wikiJson = (await wikiRes.json()) as {
        pages?: Array<{ key?: string; title?: string; description?: string; excerpt?: string }>;
      };
      for (const page of wikiJson.pages ?? []) {
        if (!page.title) continue;
        add({
          title: page.title,
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.key ?? page.title.replace(/\s+/g, '_'))}`,
          snippet: page.description || stripHtml(page.excerpt ?? ''),
          source: 'wikipedia',
        });
        if (results.length >= limit) break;
      }
    }
  } catch {
    // Continue to the next free provider.
  }

  // 2. DuckDuckGo Instant Answer API: free, no key, no credit card.
  if (results.length < limit) {
    try {
      const ddgRes = await fetchWithTimeout(
        fetchImpl,
        `https://api.duckduckgo.com/?q=${encodeURIComponent(
          params.query,
        )}&format=json&no_html=1&skip_disambig=1`,
        8_000,
      );
      if (ddgRes?.ok) {
        const ddg = (await ddgRes.json()) as {
          Heading?: string;
          AbstractText?: string;
          AbstractURL?: string;
          Results?: Array<{ Text?: string; FirstURL?: string }>;
          RelatedTopics?: Array<
            | { Text?: string; FirstURL?: string }
            | { Topics?: Array<{ Text?: string; FirstURL?: string }> }
          >;
        };
        if (ddg.AbstractURL && ddg.Heading && ddg.AbstractText) {
          add({
            title: ddg.Heading,
            url: ddg.AbstractURL,
            snippet: ddg.AbstractText,
            source: 'duckduckgo',
          });
        }
        const topics: Array<{ Text?: string; FirstURL?: string }> = [
          ...(ddg.Results ?? []),
          ...(ddg.RelatedTopics ?? []).flatMap((entry) =>
            'Topics' in entry && Array.isArray(entry.Topics)
              ? entry.Topics
              : [entry as { Text?: string; FirstURL?: string }],
          ),
        ];
        for (const topic of topics) {
          if (results.length >= limit) break;
          if (!topic.FirstURL || !topic.Text) continue;
          const splitAt = topic.Text.indexOf(' - ');
          add({
            title: splitAt > 0 ? topic.Text.slice(0, splitAt) : topic.Text.slice(0, 120),
            url: topic.FirstURL,
            snippet: splitAt > 0 ? topic.Text.slice(splitAt + 3) : topic.Text,
            source: 'duckduckgo',
          });
        }
      }
    } catch {
      // Return partial results if any.
    }
  }

  return results.slice(0, limit);
}
