import type { ExtractedReviewCandidate } from '../../extraction/extraction.validator.js';
import type { BrowserExtractionContext } from '../adapter.interface.js';
import type { FlipkartDomReviewCard } from './flipkart.schemas.js';
import { FLIPKART_SELECTORS } from './flipkart.selectors.js';

function parseFlipkartRating(text?: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(/(\d+(?:\.\d+)?)/);
  if (!match?.[1]) return undefined;
  const num = Number.parseFloat(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

function parseFlipkartHelpfulVotes(text?: string): number | undefined {
  if (!text) return undefined;
  const match = text.replace(/,/g, '').match(/(\d+)/);
  if (!match?.[1]) return undefined;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) ? num : undefined;
}

function parseFlipkartDate(text?: string): string | undefined {
  if (!text) return undefined;
  const parsed = Date.parse(text.trim());
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  return undefined;
}

export class FlipkartReviewExtractor {
  static async extractDom(context: BrowserExtractionContext): Promise<{
    candidates: ExtractedReviewCandidate[];
    rawCardTexts: string[];
    pageTitle: string;
  }> {
    const raw = await context.page.evaluate((selectors) => {
      const cards = Array.from(document.querySelectorAll(selectors.reviewCard));
      const extracted: FlipkartDomReviewCard[] = [];

      for (const card of cards) {
        const reviewId = card.getAttribute('data-review-id')?.trim() || undefined;
        const titleText = (card.querySelector(selectors.reviewTitle)?.textContent ?? '').trim();
        const bodyText = (card.querySelector(selectors.reviewBody)?.textContent ?? '')
          .replace(/READ MORE$/i, '')
          .trim();
        const ratingText = (card.querySelector(selectors.reviewRating)?.textContent ?? '').trim();
        const dateText = (card.querySelector(selectors.reviewDate)?.textContent ?? '').trim();
        const certifiedText = (
          card.querySelector(selectors.verifiedPurchase)?.textContent ?? ''
        ).trim();
        const helpfulText = (card.querySelector(selectors.helpfulVotes)?.textContent ?? '').trim();
        const cardText = (card.textContent ?? '').trim();

        if (!bodyText && !titleText) continue;

        extracted.push({
          reviewId,
          title: titleText || undefined,
          text: bodyText || titleText,
          ratingText: ratingText || undefined,
          dateText: dateText || undefined,
          certifiedText: certifiedText || undefined,
          helpfulText: helpfulText || undefined,
          sourceCardText: cardText.slice(0, 600),
        });
      }

      return {
        pageTitle: document.title ?? '',
        cards: extracted,
      };
    }, FLIPKART_SELECTORS);

    const candidates: ExtractedReviewCandidate[] = raw.cards.map((card) => ({
      reviewId: card.reviewId,
      rating: parseFlipkartRating(card.ratingText),
      ratingScale: 5,
      title: card.title,
      text: card.text,
      reviewDate: parseFlipkartDate(card.dateText),
      verifiedPurchase: card.certifiedText
        ? /certified buyer/i.test(card.certifiedText)
        : undefined,
      helpfulVotes: parseFlipkartHelpfulVotes(card.helpfulText),
      sourceCardText: card.sourceCardText,
    }));

    return {
      candidates,
      rawCardTexts: raw.cards.map((c) => c.sourceCardText),
      pageTitle: raw.pageTitle,
    };
  }
}
