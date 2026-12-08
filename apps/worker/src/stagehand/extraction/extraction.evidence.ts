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
    const cleanExtracted = params.extractedText.trim().toLowerCase().replace(/\s+/g, ' ');
    if (cleanExtracted.length < 2) {
      return { verified: false };
    }

    const probe = cleanExtracted.slice(0, Math.min(48, cleanExtracted.length));
    for (const cardText of params.sourceCardsText) {
      const cleanCard = cardText.trim().toLowerCase().replace(/\s+/g, ' ');
      if (cleanCard.includes(probe) || cleanExtracted.includes(cleanCard.slice(0, 48))) {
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
