import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { Json } from '@producttruth/database-types';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';

export const CompareProductsSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  productIds: z.array(z.string().uuid()).min(2).max(5),
});

@ApiTags('comparison')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller()
export class ComparisonController {
  constructor(private readonly store: DataStoreService) {}

  @Post('compare')
  @ApiOperation({
    summary: 'Compare two or more analyzed products with compatibility and confidence checks',
  })
  createComparison(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(CompareProductsSchema)) body: z.infer<typeof CompareProductsSchema>,
  ) {
    const uniqueIds = Array.from(new Set(body.productIds));
    if (uniqueIds.length < 2) {
      throw new BadRequestException({
        errorCode: 'COMPARISON_MIN_PRODUCTS',
        message: 'Select at least 2 distinct products to compare.',
      });
    }

    const state = this.store.readLocalState();
    const entries = uniqueIds.map((pid) => {
      const product = state.products.find((p) => p.id === pid);
      if (!product) {
        throw new NotFoundException({
          errorCode: 'PRODUCT_NOT_FOUND',
          message: `Product ${pid} not found.`,
        });
      }
      const listings = state.productListings.filter((l) => l.product_id === pid);
      const truthScore = state.truthScores
        .filter((t) => t.product_id === pid)
        .sort((a, b) => b.calculated_at.localeCompare(a.calculated_at))[0];
      const aspects = truthScore
        ? state.productAspectSummaries.filter(
            (a) => a.product_id === pid && a.analysis_job_id === truthScore.analysis_job_id,
          )
        : [];
      const weaknesses = truthScore
        ? state.productInsights.filter(
            (i) =>
              i.product_id === pid &&
              i.analysis_job_id === truthScore.analysis_job_id &&
              i.insight_type === 'WEAKNESS',
          )
        : [];

      return { product, listings, truthScore: truthScore ?? null, aspects, weaknesses };
    });

    const categories = new Set(
      entries.map((e) => (e.product.category ?? 'uncategorized').toLowerCase()),
    );
    let compatibilityStatus: 'COMPATIBLE' | 'WARNING' | 'INCOMPATIBLE' = 'COMPATIBLE';
    let compatibilityWarning: string | null = null;

    if (categories.size > 1) {
      compatibilityStatus = 'WARNING';
      compatibilityWarning = `Products span different categories (${Array.from(categories).join(', ')}). Interpret direct score comparisons cautiously.`;
    }

    // Check material confidence gap
    const confidences = entries.map((e) => Number(e.truthScore?.confidence_score ?? 0));
    const maxConf = Math.max(...confidences);
    const minConf = Math.min(...confidences);
    const confidenceGapWarning =
      maxConf - minConf >= 20
        ? `Evidence confidence differs materially (${minConf} vs ${maxConf}); do not rely solely on a small Truth Score difference.`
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
      recommendedProductId: scoredEntries[0]?.product.id ?? null,
      products: entries.map((e) => ({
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
        qualifiedReviewCount: e.truthScore?.qualified_review_count ?? 0,
        recentExperienceScore: e.truthScore?.recent_experience_score ?? null,
        evidenceQualityScore: e.truthScore?.review_evidence_quality_score ?? null,
        aspects: e.aspects,
        topComplaints: e.weaknesses.map((w) => ({
          title: w.title,
          summary: w.summary,
          reviewIds: w.review_ids,
        })),
      })),
    };

    const row = this.store.mutateLocalState((s) => {
      const created = {
        id: this.store.newId(),
        user_id: user.userId,
        title: body.title ?? entries.map((e) => e.product.name).join(' vs '),
        product_ids: uniqueIds,
        compatibility_status: compatibilityStatus,
        compatibility_warning: compatibilityWarning,
        summary: summary as unknown as Json,
        created_at: new Date().toISOString(),
      };
      s.productComparisons.push(created);
      return created;
    });

    return row;
  }

  @Get('comparisons')
  @ApiOperation({ summary: 'List saved product comparisons for the current user' })
  listComparisons(@CurrentUser() user: AuthUserContext) {
    const items = this.store
      .readLocalState()
      .productComparisons.filter((c) => c.user_id === user.userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items, total: items.length };
  }

  @Get('comparisons/:id')
  @ApiOperation({ summary: 'Get a specific product comparison' })
  getComparison(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const item = this.store.readLocalState().productComparisons.find((c) => c.id === id);
    if (!item) {
      throw new NotFoundException({
        errorCode: 'COMPARISON_NOT_FOUND',
        message: 'Comparison not found.',
      });
    }
    if (item.user_id !== user.userId && user.role !== 'admin') {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    return item;
  }

  @Delete('comparisons/:id')
  @ApiOperation({ summary: 'Delete a saved product comparison' })
  deleteComparison(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const item = this.store.readLocalState().productComparisons.find((c) => c.id === id);
    if (!item) {
      throw new NotFoundException({
        errorCode: 'COMPARISON_NOT_FOUND',
        message: 'Comparison not found.',
      });
    }
    if (item.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    this.store.mutateLocalState((s) => {
      s.productComparisons = s.productComparisons.filter((c) => c.id !== id);
    });
    return { deleted: true };
  }
}
