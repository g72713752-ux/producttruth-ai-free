import type { BrowserContext, DomainPolicy } from '@browserbasehq/stagehand';
import { ALLOWED_MARKETPLACE_DOMAINS } from '@producttruth/scraping-contracts';

const MARKETPLACE_ASSET_DOMAINS = [
  '*.flixcart.com',
  '*.media-amazon.com',
  '*.ssl-images-amazon.com',
];

export class OutboundRequestPolicy {
  static buildDomainPolicy(allowedFixtureHost?: string): DomainPolicy {
    const allowedDomains = [
      ...Object.keys(ALLOWED_MARKETPLACE_DOMAINS),
      ...MARKETPLACE_ASSET_DOMAINS,
    ];
    if (allowedFixtureHost) {
      // Stagehand DomainPolicy rejects port numbers in allowedDomains
      const hostnameOnly = allowedFixtureHost.replace(/:\d+$/, '');
      allowedDomains.push(hostnameOnly);
    }
    return {
      allowedDomains,
      blockedDomains: ['169.254.169.254', 'metadata.google.internal'],
    };
  }

  static async applyToContext(context: BrowserContext, allowedFixtureHost?: string): Promise<void> {
    const policy = this.buildDomainPolicy(allowedFixtureHost);
    await context.setDomainPolicy(policy);
  }
}
