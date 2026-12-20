import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureServerHandle {
  origin: string;
  close: () => Promise<void>;
}

function renderAmazonProductHtml(origin: string, asin: string): string {
  return `<!doctype html>
<html lang="en">
<head><title>Amazon Sample Product ${asin}</title></head>
<body>
  <h1 id="productTitle">Sample Wireless ANC Headphones (${asin})</h1>
  <a id="bylineInfo">Visit the AudioSample Store</a>
  <span data-hook="rating-out-of-text">4.3 out of 5 stars</span>
  <span id="acrCustomerReviewText">22 global ratings</span>
  <a data-hook="see-all-reviews-link-foot" href="${origin}/amazon/product-reviews/${asin}?page=1">See all reviews</a>
</body>
</html>`;
}

function renderAmazonReviewsPageHtml(origin: string, asin: string, page: number): string {
  const page1Cards = `
    <div id="customer_review-AMZ-FIX-1" data-hook="review">
      <i data-hook="review-star-rating">5.0 out of 5 stars</i>
      <a data-hook="review-title">Outstanding ANC and 30-hour battery life</a>
      <span data-hook="review-date">Reviewed in India on 24 November 2026</span>
      <span data-hook="avp-badge">Verified Purchase</span>
      <span data-hook="format-strip">Colour: Black</span>
      <span data-hook="review-body">Active noise cancellation blocks metro noise completely and battery lasts 30 hours on a charge.</span>
      <span data-hook="helpful-vote-statement">42 people found this helpful</span>
    </div>
    <div id="customer_review-AMZ-FIX-2" data-hook="review">
      <i data-hook="review-star-rating">2.0 out of 5 stars</i>
      <a data-hook="review-title">Hinge feels fragile outdoors</a>
      <span data-hook="review-date">Reviewed in India on 18 November 2026</span>
      <span data-hook="avp-badge">Verified Purchase</span>
      <span data-hook="review-body">Plastic hinge creaks after three weeks and call microphone struggles in wind.</span>
      <span data-hook="helpful-vote-statement">One person found this helpful</span>
    </div>`;

  const page2Cards = `
    <div id="customer_review-AMZ-FIX-3" data-hook="review">
      <i data-hook="review-star-rating">4.0 out of 5 stars</i>
      <a data-hook="review-title">Reliable multipoint Bluetooth</a>
      <span data-hook="review-date">Reviewed in India on 12 November 2026</span>
      <span data-hook="review-body">Switches smoothly between laptop and phone with crisp vocals.</span>
    </div>`;

  const nextLink =
    page === 1
      ? `<ul class="a-pagination"><li class="a-last"><a href="${origin}/amazon/product-reviews/${asin}?page=2">Next page</a></li></ul>`
      : '';

  return `<!doctype html>
<html lang="en">
<head><title>Amazon Customer Reviews: ${asin} Page ${page}</title></head>
<body>
  <h1 id="productTitle">Sample Wireless ANC Headphones (${asin})</h1>
  ${page === 1 ? page1Cards : page2Cards}
  ${nextLink}
</body>
</html>`;
}

function renderFlipkartProductHtml(origin: string, pid: string): string {
  return `<!doctype html>
<html lang="en">
<head><title>Flipkart Sample 5G Phone (${pid})</title></head>
<body>
  <h1 class="VU-ZEz">Sample 5G Smartphone 128GB (${pid})</h1>
  <span class="mEh187">PhoneSample</span>
  <div class="XQDdHH">4.4</div>
  <span class="Wphh3N">21 Ratings &amp; Reviews</span>
  <a data-testid="fk-all-reviews-link" href="${origin}/flipkart/product-reviews/itm6ac6485515ae4?pid=${pid}&page=1">All Reviews</a>
</body>
</html>`;
}

function renderFlipkartReviewsHtml(origin: string, pid: string, page: number): string {
  const page1Cards = `
    <div class="col EPCmJX" data-review-id="FK-FIX-1">
      <div class="XQDdHH">5</div>
      <p class="z9E0IG">Bright AMOLED display and smooth 120Hz</p>
      <div class="ZmyHeo">Display visibility in sunlight is strong and battery lasts a full day.</div>
      <p class="MztJPv">Certified Buyer</p>
      <p class="_2NsDsF">Nov 26, 2026</p>
      <span class="tl9Z09">31</span>
    </div>
    <div class="col EPCmJX" data-review-id="FK-FIX-2">
      <div class="XQDdHH">2</div>
      <p class="z9E0IG">Gets warm during 5G hotspot</p>
      <div class="ZmyHeo">Phone heats up near the camera module after 25 minutes of gaming.</div>
      <p class="MztJPv">Certified Buyer</p>
      <p class="_2NsDsF">Nov 19, 2026</p>
    </div>`;

  const page2Cards = `
    <div class="col EPCmJX" data-review-id="FK-FIX-3">
      <div class="XQDdHH">4</div>
      <p class="z9E0IG">Clean software and daylight camera</p>
      <div class="ZmyHeo">Daylight camera photos have accurate colors and zero bloatware.</div>
      <p class="_2NsDsF">Nov 10, 2026</p>
    </div>`;

  const nextLink =
    page === 1
      ? `<a class="_9QVEpD" rel="next" href="${origin}/flipkart/product-reviews/itm6ac6485515ae4?pid=${pid}&page=2">Next</a>`
      : '';

  return `<!doctype html>
<html lang="en">
<head><title>Flipkart Reviews ${pid} Page ${page}</title></head>
<body>
  <h1 class="VU-ZEz">Sample 5G Smartphone 128GB (${pid})</h1>
  ${page === 1 ? page1Cards : page2Cards}
  ${nextLink}
</body>
</html>`;
}

export async function startFixtureHtmlServer(): Promise<FixtureServerHandle> {
  let origin = '';
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', origin || 'http://127.0.0.1');
    const path = reqUrl.pathname;

    if (path.includes('/blocked-captcha')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<html><head><title>Robot Check</title></head><body>Enter the characters you see below to verify you are human.</body></html>',
      );
      return;
    }

    if (path.includes('/blocked-consent')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<html><head><title>Cookie Preferences</title></head><body>Manage cookie preferences and accept cookies to continue.</body></html>',
      );
      return;
    }

    if (path.includes('/empty')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<html><head><title>Empty Reviews</title></head><body><h1 id="productTitle" class="VU-ZEz">Empty Product</h1><div data-hook="no-reviews-section" data-testid="fk-no-reviews" class="no-reviews-found">No customer reviews yet.</div></body></html>',
      );
      return;
    }

    if (path.includes('/changed-selectors')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><head><title>Changed Layout</title></head><body>
        <article class="new-feedback-item">
          <div class="stars">5 out of 5 stars</div>
          <h3>Great new layout sound</h3>
          <p>Battery endurance and sound clarity remain impressive on this unit.</p>
        </article>
      </body></html>`);
      return;
    }

    if (path.startsWith('/amazon/product-reviews/')) {
      const asin = path.split('/').pop() ?? 'B09XS7JWHH';
      const page = Number.parseInt(reqUrl.searchParams.get('page') ?? '1', 10);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderAmazonReviewsPageHtml(origin, asin, page));
      return;
    }

    if (path.startsWith('/amazon/dp/')) {
      const asin = path.split('/').pop() ?? 'B09XS7JWHH';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderAmazonProductHtml(origin, asin));
      return;
    }

    if (path.startsWith('/flipkart/product-reviews/')) {
      const pid = reqUrl.searchParams.get('pid') ?? 'MOBGTAGPTB3VS24W';
      const page = Number.parseInt(reqUrl.searchParams.get('page') ?? '1', 10);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderFlipkartReviewsHtml(origin, pid, page));
      return;
    }

    if (path.startsWith('/flipkart/')) {
      const pid = reqUrl.searchParams.get('pid') ?? 'MOBGTAGPTB3VS24W';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(renderFlipkartProductHtml(origin, pid));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Page Not Found</title></head><body>Not found</body></html>');
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${addr.port}`;

  return {
    origin,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}
