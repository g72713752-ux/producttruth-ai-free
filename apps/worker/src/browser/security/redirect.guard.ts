import { UrlGuard, type UrlValidationOptions } from './url.guard.js';

export class RedirectGuard {
  static validateLandedUrl(
    initialUrl: string,
    landedUrl: string,
    options: UrlValidationOptions = {},
  ): { allowed: boolean; finalUrl: URL; crossHost: boolean } {
    const startParsed = UrlGuard.validateNavigationTarget(initialUrl, options);
    const finalParsed = UrlGuard.validateNavigationTarget(landedUrl, options);
    return {
      allowed: true,
      finalUrl: finalParsed,
      crossHost: startParsed.hostname !== finalParsed.hostname,
    };
  }
}
