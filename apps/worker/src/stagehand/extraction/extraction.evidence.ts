import { computeEvidenceHash } from './extraction.fingerprint.js';

export type ExtractionMethod = 'DOM_SELECTOR' | 'STAGEHAND_EXTRACT';

export interface ReviewExtractionEvidence {
  pageUrl: string;
  pageType: string;
  productExternalId: string;
  extractionMethod: ExtractionMethod;
  extractionVersion: string;
  pageFingerprint: string;
  extractedAt: string;
  rawRecordReference: string;
  evidenceText?: string;
  evidenceHash: string;
  sourcePosition?: number;
}

export class ExtractionEvidenceVerifier {
  /**
   * Verifies that extracted review text is grounded in actual source page card text
   * rather than hallucinated or pulled from unrelated navigation chrome.
   */
  static verifyAgainstSourceText(params: { extractedText: string; sourceCardsText: string[] }): {
    verified: boolean;
    matchedSnippet?: string;
  } {
    const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
    const tokenize = (value: string) =>
      Array.from(new Set(value.match(/[\p{L}\p{N}]+/gu) ?? [])).filter((t) => t.length > 1);
    const cleanExtracted = normalize(params.extractedText);
    if (cleanExtracted.length < 2) {
      return { verified: false };
    }

    for (const cardText of params.sourceCardsText) {
      const cleanCard = normalize(cardText);
      if (cleanCard.length < 8) continue;
      if (cleanCard.includes(cleanExtracted)) {
        return { verified: true, matchedSnippet: cardText.slice(0, 280) };
      }
      if (cleanExtracted.length > 48) {
        const probe = cleanExtracted.slice(0, 48);
        if (cleanCard.includes(probe)) {
          const extractedTokens = tokenize(cleanExtracted);
          const cardTokens = new Set(tokenize(cleanCard));
          if (extractedTokens.length >= 4) {
            const hits = extractedTokens.filter((t) => cardTokens.has(t)).length;
            if (hits / extractedTokens.length >= 0.6) {
              return { verified: true, matchedSnippet: cardText.slice(0, 280) };
            }
          }
        }
      }
      if (
        cleanCard.length >= 12 &&
        cleanExtracted.includes(cleanCard) &&
        cleanCard.length / cleanExtracted.length >= 0.5
      ) {
        return { verified: true, matchedSnippet: cardText.slice(0, 280) };
      }
    }

    return { verified: false };
  }

  static buildEvidence(params: {
    pageUrl: string;
    pageType: string;
    productExternalId: string;
    extractionMethod: ExtractionMethod;
    extractionVersion: string;
    pageFingerprint: string;
    rawRecordReference: string;
    evidenceText: string;
    sourcePosition?: number;
  }): ReviewExtractionEvidence {
    return {
      pageUrl: params.pageUrl,
      pageType: params.pageType,
      productExternalId: params.productExternalId,
      extractionMethod: params.extractionMethod,
      extractionVersion: params.extractionVersion,
      pageFingerprint: params.pageFingerprint,
      extractedAt: new Date().toISOString(),
      rawRecordReference: params.rawRecordReference,
      evidenceText: params.evidenceText.slice(0, 500),
      evidenceHash: computeEvidenceHash(params.evidenceText),
      ...(params.sourcePosition !== undefined ? { sourcePosition: params.sourcePosition } : {}),
    };
  }
}
