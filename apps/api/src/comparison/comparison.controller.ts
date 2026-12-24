import {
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
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import { ComparisonWorkflowService } from './comparison-workflow.service';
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
  constructor(
    private readonly store: DataStoreService,
    private readonly comparisonWorkflow: ComparisonWorkflowService,
  ) {}

  @Post('compare')
  @ApiOperation({
    summary: 'Compare two or more analyzed products with compatibility and confidence checks',
  })
  async createComparison(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(CompareProductsSchema)) body: z.infer<typeof CompareProductsSchema>,
  ) {
    return this.comparisonWorkflow.createComparison(user.userId, body);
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
