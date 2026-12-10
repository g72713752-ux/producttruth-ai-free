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
  async createComparison(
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

    return this.store.repositories.comparison.createComparison({
      user_id: user.userId,
      title: body.title ?? entries.map((e) => e.product.name).join(' vs '),
      product_ids: uniqueIds,
      compatibility_status: compatibilityStatus,
      compatibility_warning: compatibilityWarning,
      summary: summary as unknown as Json,
    });
  }

  @Get('comparisons')
  @ApiOperation({ summary: 'List saved product comparisons for the current user' })
  async listComparisons(@CurrentUser() user: AuthUserContext) {
    const items = await this.store.repositories.comparison.listComparisonsForUser(user.userId);
    return { items, total: items.length };
  }

  @Get('comparisons/:id')
  @ApiOperation({ summary: 'Get a specific product comparison' })
  async getComparison(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const item = await this.store.repositories.comparison.getComparisonById(id);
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
  async deleteComparison(@CurrentUser() user: AuthUserContext, @Param('id') id: string) {
    const item = await this.store.repositories.comparison.getComparisonById(id);
    if (!item) {
      throw new NotFoundException({
        errorCode: 'COMPARISON_NOT_FOUND',
        message: 'Comparison not found.',
      });
    }
    if (item.user_id !== user.userId) {
      throw new ForbiddenException({ errorCode: 'FORBIDDEN', message: 'Access denied.' });
    }
    await this.store.repositories.comparison.deleteComparison(id);
    return { deleted: true };
  }
}
