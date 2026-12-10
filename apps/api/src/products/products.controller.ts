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

  @Get()
  @ApiOperation({ summary: 'List analyzed products with latest Truth Scores' })
  async listProducts(@CurrentUser() user: AuthUserContext) {
    const items = await this.store.repositories.products.listProducts(user.userId);
    return { items, total: items.length };
  }

  @Get('saved')
  @ApiOperation({ summary: 'List products saved by the authenticated user' })
  async listSaved(@CurrentUser() user: AuthUserContext) {
    const items = await this.store.repositories.products.listSavedProducts(user.userId);
    return { items, total: items.length };
  }

  @Post(':id/save')
  @ApiOperation({ summary: 'Save a product for quick access' })
  async saveProduct(@CurrentUser() user: AuthUserContext, @Param('id') productId: string) {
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
  async getProduct(@Param('id') productId: string) {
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
  @ApiOperation({ summary: 'Get persisted ProductTruth report with evidence references' })
  async getProductReport(@Param('id') productId: string) {
    const report = await this.store.repositories.products.getProductReport(productId);
    if (!report) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return report;
  }

  @Get(':id/reviews')
  @ApiOperation({ summary: 'Search and filter persisted reviews with model vs source attribution' })
  async getProductReviews(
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
    const page = Math.max(1, Number.parseInt(pageRaw, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(pageSizeRaw, 10) || 20));

    const result = await this.store.repositories.products.getProductReviews(productId, {
      search,
      rating,
      sentiment,
      aspect,
      quality,
      verifiedOnly,
      sort,
      page,
      pageSize,
    });
    if (!result) {
      throw new NotFoundException({
        errorCode: 'PRODUCT_NOT_FOUND',
        message: 'Product not found.',
      });
    }
    return result;
  }

  @Get(':id/aspects')
  @ApiOperation({ summary: 'Get aspect-level satisfaction breakdown for a product' })
  async getProductAspects(@Param('id') productId: string) {
    const items = await this.store.repositories.products.getProductAspects(productId);
    return { items };
  }

  @Get(':id/score-history')
  @ApiOperation({ summary: 'Get persisted Truth Score snapshots over time' })
  async getScoreHistory(@Param('id') productId: string) {
    const items = await this.store.repositories.products.getScoreHistory(productId);
    return { items };
  }
}
