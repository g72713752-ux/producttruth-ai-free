import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Json } from '@producttruth/database-types';
import { supportingRecords } from '../agent-runtime/research-workflow';
import { DataStoreService } from '../common/data-store.service';

@Injectable()
export class ComparisonWorkflowService {
  constructor(private readonly store: DataStoreService) {}

  async createComparison(userId: string, body: { title?: string; productIds: string[] }) {
    const uniqueIds = Array.from(new Set(body.productIds));
    if (uniqueIds.length < 2) {
      throw new BadRequestException({
        errorCode: 'COMPARISON_MIN_PRODUCTS',
        message: 'Select at least 2 distinct products to compare.',
      });
    }

    const supportingEvidence = await supportingRecords(this.store, userId, uniqueIds);
    const loaded = await this.store.repositories.comparison.loadProductsForComparison(uniqueIds);
    if (loaded.missingProductId !== null) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: `Product ${loaded.missingProductId} not found.`,
      });
    }
    const entries = loaded.entries;

    const categories = new Set(
      entries.map((e) => (e.product.category ?? 'uncategorized').toLowerCase()),
    );
    let compatibilityStatus: 'COMPATIBLE' | 'WARNING' | 'INCOMPATIBLE' = 'COMPATIBLE';
    let compatibilityWarning: string | null = null;

    if (categories.size > 1) {
      compatibilityStatus = 'WARNING';
      compatibilityWarning = `Products span different categories (${Array.from(categories).join(', ')}). Interpret direct score comparisons cautiously.`;
    }

    const confidences = entries.map((e) => Number(e.truthScore?.confidence_score ?? 0));
    const maxConf = Math.max(...confidences);
    const minConf = Math.min(...confidences);
    const confidenceGapWarning =
      maxConf - minConf >= 20
        ? `Evidence confidence differs materially (${minConf} vs ${maxConf}); do not rely solely on a small Truth Score difference.`
        : null;
    const thinEntries = entries.filter(
      (entry) => Number(entry.truthScore?.qualified_review_count ?? 0) < 100,
    );
    const evidenceDepthWarning =
      thinEntries.length > 0
        ? `Thin review evidence for ${thinEntries
            .map(
              (entry) =>
                `${entry.product.name} (${Number(entry.truthScore?.qualified_review_count ?? 0)} qualified reviews)`,
            )
            .join(
              ', ',
            )}. Prefer products with deeper review pools or treat the comparison as preliminary.`
        : null;

    const scoredEntries = entries
      .filter((e) => e.truthScore?.truth_score !== null && e.truthScore?.truth_score !== undefined)
      .sort((a, b) => {
        const scoreDiff =
          Number(b.truthScore?.truth_score ?? 0) - Number(a.truthScore?.truth_score ?? 0);
        const confDiff =
          Number(b.truthScore?.confidence_score ?? 0) - Number(a.truthScore?.confidence_score ?? 0);
        if (Math.abs(scoreDiff) < 5 && Math.abs(confDiff) >= 15) {
          return confDiff;
        }
        return scoreDiff;
      });

    const summary = {
      confidenceGapWarning,
      evidenceDepthWarning,
      recommendedProductId: scoredEntries[0]?.product.id ?? null,
      products: entries.map((e) => {
        const qualified = Number(e.truthScore?.qualified_review_count ?? 0);
        return {
          productId: e.product.id,
          name: e.product.name,
          category: e.product.category,
          marketplaces: e.listings.map((l) => ({
            marketplace: l.marketplace,
            countryCode: l.country_code,
            externalProductId: l.external_product_id,
            canonicalUrl: l.canonical_url,
          })),
          truthScore: e.truthScore?.truth_score ?? null,
          confidenceScore: e.truthScore?.confidence_score ?? 0,
          eligibility: e.truthScore?.eligibility ?? 'INELIGIBLE',
          qualifiedReviewCount: qualified,
          reviewPoolDepth:
            qualified >= 200
              ? 'deep'
              : qualified >= 100
                ? 'moderate'
                : qualified >= 50
                  ? 'limited'
                  : 'thin',
          recentExperienceScore: e.truthScore?.recent_experience_score ?? null,
          evidenceQualityScore: e.truthScore?.review_evidence_quality_score ?? null,
          aspects: e.aspects,
          strengths: e.strengths.map((s) => ({
            title: s.title,
            summary: s.summary,
            reviewIds: s.review_ids,
          })),
          topComplaints: e.weaknesses.map((w) => ({
            title: w.title,
            summary: w.summary,
            reviewIds: w.review_ids,
          })),
        };
      }),
    };

    const row = await this.store.repositories.comparison.createComparison({
      user_id: userId,
      title: body.title ?? entries.map((e) => e.product.name).join(' vs '),
      product_ids: uniqueIds,
      compatibility_status: compatibilityStatus,
      compatibility_warning: compatibilityWarning,
      summary: summary as unknown as Json,
    });

    return { ...row, supportingEvidence };
  }
}
