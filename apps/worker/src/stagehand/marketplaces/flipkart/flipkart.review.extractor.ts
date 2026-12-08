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
  const match = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([kKmM])?/);
  if (!match?.[1]) return undefined;
  let num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return undefined;
  const suffix = match[2]?.toLowerCase();
  if (suffix === 'k') num *= 1000;
  else if (suffix === 'm') num *= 1_000_000;
  return Math.round(num);
}

function parseFlipkartDate(text?: string): string | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(/^[·\s]+/, '').trim();
  const parsed = Date.parse(cleaned);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  const monthYear = Date.parse(`1 ${cleaned}`);
  return Number.isNaN(monthYear) ? undefined : new Date(monthYear).toISOString();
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

      // Live Flipkart React structural fallback when atomic CSS classes replace legacy selectors
      if (extracted.length === 0) {
        const badgeNodes = Array.from(document.querySelectorAll('*')).filter(
          (el) =>
            el.childElementCount === 0 &&
            /^(Verified Purchase|Certified Buyer)$/i.test((el.textContent ?? '').trim()),
        );
        const seenContainers = new Set<Element>();

        for (let idx = 0; idx < badgeNodes.length; idx++) {
          let cur: Element | null = badgeNodes[idx] ?? null;
          let cardEl: Element | null = null;
          for (let depth = 0; depth < 8 && cur; depth++) {
            const lines = ((cur as HTMLElement).innerText ?? '')
              .split(/\n+/)
              .map((l) => l.trim())
              .filter(Boolean);
            const hasRating = lines.some((l) => /^[1-5](?:\.\d)?$/.test(l));
            const hasStructuredReview =
              hasRating ||
              lines.some((l) => l.startsWith('Review for:') || /^Helpful for \d+/i.test(l));
            if (hasStructuredReview && lines.length >= 4 && lines.length <= 22) {
              cardEl = cur;
              if (hasRating) break;
            }
            cur = cur.parentElement;
          }

          if (!cardEl || seenContainers.has(cardEl)) continue;
          seenContainers.add(cardEl);

          const lines = ((cardEl as HTMLElement).innerText ?? '')
            .split(/\n+/)
            .map((l) => l.trim())
            .filter((l) => l && l !== '•' && l !== 'READ MORE');

          const ratingLine = lines.find((l) => /^[1-5](?:\.\d)?$/.test(l));
          const helpfulLine = lines.find((l) => /^Helpful for \d+/i.test(l));
          const dateLine = lines.find((l) => /^·?\s*[A-Z][a-z]{2},?\s+\d{4}$/.test(l));
          const certifiedLine = lines.find((l) => /^(Verified Purchase|Certified Buyer)$/i.test(l));

          const ratingIdx = ratingLine ? lines.indexOf(ratingLine) : -1;
          const titleLine =
            ratingIdx >= 0 &&
            lines[ratingIdx + 1] &&
            !lines[ratingIdx + 1]!.startsWith('Review for:')
              ? lines[ratingIdx + 1]
              : undefined;

          const bodyLines = lines.filter(
            (l) =>
              l !== ratingLine &&
              l !== titleLine &&
              l !== helpfulLine &&
              l !== dateLine &&
              l !== certifiedLine &&
              !l.startsWith('Review for:') &&
              !/^,\s*/.test(l) &&
              !/^\d+$/.test(l),
          );
          // Exclude trailing author name (typically just before location or Helpful line)
          const bodyText =
            bodyLines.length > 1
              ? bodyLines.slice(0, -1).join(' ')
              : (bodyLines[0] ?? titleLine ?? '');

          if (!bodyText && !titleLine) continue;

          extracted.push({
            reviewId: `fk-live-${idx + 1}`,
            title: titleLine,
            text: bodyText || titleLine || '',
            ratingText: ratingLine,
            dateText: dateLine,
            certifiedText: certifiedLine,
            helpfulText: helpfulLine,
            sourceCardText: lines.join(' ').slice(0, 600),
          });
        }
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
        ? /verified purchase|certified buyer/i.test(card.certifiedText)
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
