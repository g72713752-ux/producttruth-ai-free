import type { ExtractedReviewCandidate } from '../../extraction/extraction.validator.js';
import type { BrowserExtractionContext } from '../adapter.interface.js';
import type { AmazonDomReviewCard } from './amazon.schemas.js';
import { AMAZON_SELECTORS } from './amazon.selectors.js';

function parseAmazonRating(text?: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(/(\d+(?:\.\d+)?)\s*(?:out of\s*5|stars?|\/5)?/i);
  if (!match?.[1]) return undefined;
  const num = Number.parseFloat(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

function parseAmazonHelpfulVotes(text?: string): number | undefined {
  if (!text) return undefined;
  if (/one person/i.test(text)) return 1;
  const match = text.replace(/,/g, '').match(/(\d+)\s*people?/i);
  if (!match?.[1]) return undefined;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) ? num : undefined;
}

function cleanAmazonReviewDate(text?: string): string | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(/^Reviewed in .+ on /i, '').trim();
  const parsed = Date.parse(cleaned);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

export class AmazonReviewExtractor {
  static async extractDom(context: BrowserExtractionContext): Promise<{
    candidates: ExtractedReviewCandidate[];
    rawCardTexts: string[];
    pageTitle: string;
  }> {
    const raw = await context.page.evaluate((selectors) => {
      const allCards = Array.from(document.querySelectorAll(selectors.reviewCard));
      const nonCarouselCards = allCards.filter((c) => !c.id.startsWith('carouselModal_'));
      const cards = nonCarouselCards.length > 0 ? nonCarouselCards : allCards;
      const extracted: AmazonDomReviewCard[] = [];

      const cleanTeaserCopy = (rawText: string): string =>
        rawText
          .replace(/Brief content visible, double tap to read full content\./gi, '')
          .replace(/Full content visible, double tap to read brief content\./gi, '')
          .trim();

      for (const card of cards) {
        const idAttr = card.getAttribute('id') ?? '';
        const reviewId = idAttr.replace(/^customer_review-/, '').trim() || undefined;
        const titleText = (card.querySelector(selectors.reviewTitle)?.textContent ?? '').trim();
        const bodyRaw = (card.querySelector(selectors.reviewBody)?.textContent ?? '').trim();
        const bodyText = cleanTeaserCopy(bodyRaw);
        const ratingText = (card.querySelector(selectors.reviewRating)?.textContent ?? '').trim();
        const dateText = (card.querySelector(selectors.reviewDate)?.textContent ?? '').trim();
        const verifiedText = (
          card.querySelector(selectors.verifiedPurchase)?.textContent ?? ''
        ).trim();
        const helpfulText = (card.querySelector(selectors.helpfulVotes)?.textContent ?? '').trim();
        const variantText = (card.querySelector(selectors.variant)?.textContent ?? '').trim();
        const cardText = cleanTeaserCopy((card.textContent ?? '').trim());

        if (!bodyText && !titleText) continue;

        extracted.push({
          reviewId,
          title: titleText || undefined,
          text: bodyText || titleText,
          ratingText: ratingText || undefined,
          dateText: dateText || undefined,
          verifiedText: verifiedText || undefined,
          helpfulText: helpfulText || undefined,
          variantText: variantText || undefined,
          sourceCardText:
            cardText.length <= 2000
              ? cardText
              : helpfulText
                ? `${cardText.slice(0, 1850)} ... ${helpfulText}`
                : cardText.slice(0, 2000),
        });
      }

      return {
        pageTitle: document.title ?? '',
        cards: extracted,
      };
    }, AMAZON_SELECTORS);

    const candidates: ExtractedReviewCandidate[] = raw.cards.map((card) => ({
      reviewId: card.reviewId,
      rating: parseAmazonRating(card.ratingText),
      ratingScale: 5,
      title: card.title,
      text: card.text,
      reviewDate: cleanAmazonReviewDate(card.dateText),
      verifiedPurchase: card.verifiedText
        ? /verified purchase/i.test(card.verifiedText)
        : undefined,
      helpfulVotes: parseAmazonHelpfulVotes(card.helpfulText),
      variant: card.variantText,
      sourceCardText: card.sourceCardText,
    }));

    return {
      candidates,
      rawCardTexts: raw.cards.map((c) => c.sourceCardText),
      pageTitle: raw.pageTitle,
    };
  }
}
