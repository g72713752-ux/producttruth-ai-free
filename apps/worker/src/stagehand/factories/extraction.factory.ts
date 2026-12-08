import type { Marketplace } from '@producttruth/shared-contracts';
import type { MarketplaceBrowserAdapter } from '../marketplaces/adapter.interface.js';
import { AmazonBrowserAdapter } from '../marketplaces/amazon/amazon.adapter.js';
import { FlipkartBrowserAdapter } from '../marketplaces/flipkart/flipkart.adapter.js';

export class ExtractionFactory {
  static createAdapter(marketplace: Marketplace): MarketplaceBrowserAdapter {
    if (marketplace === 'amazon') {
      return new AmazonBrowserAdapter();
    }
    if (marketplace === 'flipkart') {
      return new FlipkartBrowserAdapter();
    }
    throw new Error(`No Stagehand browser adapter available for marketplace: ${marketplace}`);
  }
}
