import { ALLOWED_MARKETPLACE_DOMAINS } from '@producttruth/scraping-contracts';
import type { UrlPolicyContext } from '@producttruth/hermes-browser';

export class OutboundRequestPolicy {
  static buildUrlPolicy(allowedFixtureOrigin?: string): UrlPolicyContext {
    return {
      isLocalBackend: false,
      allowPrivateUrls: false,
      ...(allowedFixtureOrigin ? { allowedOrigins: [allowedFixtureOrigin] } : {}),
      websiteAllowlist: Object.keys(ALLOWED_MARKETPLACE_DOMAINS),
      websiteDenylist: [],
    };
  }
}
