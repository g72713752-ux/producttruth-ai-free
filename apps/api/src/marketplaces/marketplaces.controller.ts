import { BadRequestException, Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { MarketplaceResolutionError, MarketplaceResolver } from '@producttruth/scraping-contracts';
import { AuthGuard } from '../auth/auth.guards';
import { ZodValidationPipe } from '../common/zod-validation.pipe';

export const ResolveUrlSchema = z.object({
  url: z.string().trim().min(1).max(2048),
});

@ApiTags('marketplaces')
@Controller('marketplaces')
export class MarketplacesController {
  @Post('resolve')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Validate and normalize an Amazon or Flipkart product URL' })
  resolveUrl(@Body(new ZodValidationPipe(ResolveUrlSchema)) body: { url: string }) {
    try {
      return MarketplaceResolver.resolve(body.url);
    } catch (error) {
      if (error instanceof MarketplaceResolutionError) {
        throw new BadRequestException({
          errorCode: error.errorCode,
          message: error.message,
        });
      }
      throw error;
    }
  }
}
