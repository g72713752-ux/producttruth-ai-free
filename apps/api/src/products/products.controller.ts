import { catalog, supportingRecords } from '../agent-runtime/research-workflow';
import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';

@ApiTags('products')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('products')
export class ProductsController {
  constructor(private readonly store: DataStoreService) {}

  private async check(user: AuthUserContext, id: string) {
    if (!(await catalog(this.store, user.userId)).some((p) => p.id === id))
      throw new NotFoundException('Product unavailable.');
  }
  @Get()
  @ApiOperation({ summary: 'List analyzed products with latest Truth Scores' })
  async listProducts(@CurrentUser() user: AuthUserContext) {
    const products = await catalog(this.store, user.userId);
    return { items: products, total: products.length };
  }

  @Get('saved')
  @ApiOperation({ summary: 'List products saved by the authenticated user' })
  async listSaved(@CurrentUser() user: AuthUserContext) {
    const saved = await this.store.repositories.products.listSavedProducts(user.userId);
    return { items: saved, total: saved.length };
  }

  @Post(':id/save')
  @ApiOperation({ summary: 'Save a product for quick access' })
  async saveProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.check(user, productId);
    const saved = await this.store.repositories.products.saveProduct(user.userId, productId);
    if (!saved) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return saved;
  }

  @Delete(':id/save')
  @ApiOperation({ summary: 'Remove a product from saved list' })
  async unsaveProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.store.repositories.products.unsaveProduct(user.userId, productId);
    return { removed: true };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get product metadata and marketplace listings' })
  async getProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.check(user, productId);
    const found = await this.store.repositories.products.getProductWithListings(productId);
    if (!found) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return found;
  }

  @Get(':id/report')
  @ApiOperation({ summary: 'Get persisted EMPIRIC report with evidence references' })
  async getProductReport(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.check(user, productId);
    const report = await this.store.repositories.products.getProductReport(productId);
    if (!report) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return {
      ...report,
      supportingEvidence: await supportingRecords(this.store, user.userId, [productId]),
    };
  }

  @Get(':id/reviews')
  @ApiOperation({ summary: 'Search and filter persisted reviews with model vs source attribution' })
  async getProductReviews(
    @CurrentUser() user: AuthUserContext,
    @Param('id') productId: string,
    @Query('search') search?: string,
    @Query('rating') rating?: string,
    @Query('sentiment') sentiment?: string,
    @Query('aspect') aspect?: string,
    @Query('quality') quality?: string,
    @Query('verifiedOnly') verifiedOnly?: string,
    @Query('sort') sort = 'date_desc',
    @Query('page') pageRaw = '1',
    @Query('pageSize') pageSizeRaw = '20',
  ) {
    await this.check(user, productId);
    const page = await this.store.repositories.products.getProductReviews(productId, {
      search,
      rating,
      sentiment,
      aspect,
      quality,
      verifiedOnly,
      sort,
      page: Math.max(1, Number.parseInt(pageRaw, 10) || 1),
      pageSize: Math.min(100, Math.max(1, Number.parseInt(pageSizeRaw, 10) || 20)),
    });
    if (!page) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return page;
  }

  @Get(':id/aspects')
  @ApiOperation({ summary: 'Get aspect-level satisfaction breakdown for a product' })
  async getProductAspects(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.check(user, productId);
    const aspects = await this.store.repositories.products.getProductAspects(productId);
    return { items: aspects };
  }

  @Get(':id/score-history')
  @ApiOperation({ summary: 'Get persisted Truth Score snapshots over time' })
  async getScoreHistory(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
    await this.check(user, productId);
    const snapshots = await this.store.repositories.products.getScoreHistory(productId);
    return { items: snapshots };
  }
}
