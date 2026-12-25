import type { Marketplace } from '@producttruth/shared-contracts';

export type EvidenceSourceId = Marketplace | 'reddit' | 'linkedin';

/** Maximum qualified review records returned in one grounding/evidence payload. */
export const MAX_EVIDENCE_REVIEWS = 200;

export type EvidenceQualityClassification =
  'QUALIFIED' | 'LOW_INFORMATION' | 'DUPLICATE' | 'INVALID' | 'SUSPICIOUS_PATTERN' | 'UNCERTAIN';

export interface EvidenceReviewRecord {
  reviewId: string;
  originalId?: string | null;
  collectedAt?: string | null;
  sourceId: Marketplace;
  productId: string;
  productName: string;
  rating: number | null;
  reviewDate: string | null;
  snippet: string;
  overlap: number;
  isSample: boolean;
  verifiedPurchase: boolean | null;
  sourceUrl: string | null;
  qualityClassification?: EvidenceQualityClassification | null;
  qualityScore?: number | null;
}

export interface EvidenceCoverage {
  productId: string;
  productName: string;
  collected: number;
  stored: number;
  qualified: number;
  rejected: number;
  evidenceSampleSize: number;
  evidenceSelection: 'all_qualified' | 'substantive_qualified_sample';
}

export interface EvidenceConnector {
  readonly sourceId: Marketplace;
  retrieve(params: { productIds: string[]; keywords: string[] }): Promise<EvidenceReviewRecord[]>;
}

export interface SourceAuthorizationGrant {
  readonly ownerId: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date;
}

export interface AuthorizedConnector<T extends 'reddit' | 'linkedin'> {
  readonly id: T;
  readonly authorization: 'required';
  search(
    grant: SourceAuthorizationGrant,
    topic: string,
    signal: AbortSignal,
  ): Promise<{ id: string; url: string; published: string; text: string }[]>;
}

export interface DiscussionConnector extends AuthorizedConnector<'reddit'> {
  community: string;
}

export interface ProfessionalConnector extends AuthorizedConnector<'linkedin'> {
  organization: string;
}

export interface EvidenceSourceAvailability {
  id: EvidenceSourceId;
  label: string;
  status: 'available' | 'planned';
  implemented: boolean;
  reviewsAvailable: number;
}
