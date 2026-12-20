import { Body, Controller, Delete, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard, CurrentUser } from '../auth/auth.guards';
import { AgentRuntimeService } from '../agent-runtime/agent-runtime.service';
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
  constructor(
    private readonly store: DataStoreService,
    private readonly agent: AgentRuntimeService,
  ) {}

  @Patch('me')
  @ApiOperation({ summary: 'Update authenticated user profile' })
  async updateProfile(
    @CurrentUser() user: AuthUserContext,
    @Body(new ZodValidationPipe(UpdateProfileSchema)) body: z.infer<typeof UpdateProfileSchema>,
  ) {
    const now = new Date().toISOString();
    if (this.store.supabaseAdmin) {
      const { data } = await this.store.supabaseAdmin
        .from('profiles')
        .update({
          ...(body.fullName !== undefined ? { full_name: body.fullName } : {}),
          ...(body.defaultMarketplace !== undefined
            ? { default_marketplace: body.defaultMarketplace }
            : {}),
          updated_at: now,
        })
        .eq('id', user.userId)
        .select()
        .single();
      return { profile: data };
    }

    const updated = this.store.mutateLocalState((state) => {
      const profile = state.profiles.find((p) => p.id === user.userId);
      if (!profile) return null;
      if (body.fullName !== undefined) profile.full_name = body.fullName;
      if (body.defaultMarketplace !== undefined) {
        profile.default_marketplace = body.defaultMarketplace;
      }
      profile.updated_at = now;
      return profile;
    });

    return { profile: updated };
  }

  @Delete('me')
  @ApiOperation({ summary: 'Delete authenticated user account and private data' })
  async deleteMe(@CurrentUser() user: AuthUserContext) {
    if (this.store.supabaseAdmin) {
      const { error } = await this.store.supabaseAdmin.auth.admin.deleteUser(user.userId);
      if (error) throw error;
      this.agent.clearUserMemory(user.userId);
      return { deleted: true };
    }

    this.store.mutateLocalState((state) => {
      state.localCredentials = state.localCredentials?.filter((c) => c.userId !== user.userId);
      state.profiles = state.profiles.filter((p) => p.id !== user.userId);
      state.userRoles = state.userRoles.filter((r) => r.user_id !== user.userId);
      state.savedProducts = state.savedProducts.filter((s) => s.user_id !== user.userId);
      state.productComparisons = state.productComparisons.filter((c) => c.user_id !== user.userId);
      state.apiCredentials = state.apiCredentials.filter((k) => k.user_id !== user.userId);
      const userConvIds = new Set(
        state.assistantConversations.filter((c) => c.user_id === user.userId).map((c) => c.id),
      );
      state.assistantConversations = state.assistantConversations.filter(
        (c) => c.user_id !== user.userId,
      );
      state.assistantMessages = state.assistantMessages.filter(
        (m) => !userConvIds.has(m.conversation_id),
      );
      state.analysisJobs = state.analysisJobs.filter((j) => j.user_id !== user.userId);
    });

    this.agent.clearUserMemory(user.userId);
    return { deleted: true };
  }
}
