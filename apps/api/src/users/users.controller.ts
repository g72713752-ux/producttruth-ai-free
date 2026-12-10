import { Body, Controller, Delete, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';

export const UpdateProfileSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  defaultMarketplace: z.enum(['amazon', 'flipkart']).optional(),
});

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly store: DataStoreService) {}

  @Patch('me')
  @ApiOperation({ summary: 'Update authenticated user profile' })
  async updateProfile(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateProfileSchema)) body: z.infer<typeof UpdateProfileSchema>,
  ) {
    const profile = await this.store.repositories.users.updateProfile(user.userId, body);
    return { profile };
  }

  @Delete('me')
  @ApiOperation({ summary: 'Delete authenticated user account and private data' })
  async deleteMe(@CurrentUser() user: AuthUserContext) {
    await this.store.repositories.users.deleteAccount(user.userId);
    return { deleted: true };
  }
}
