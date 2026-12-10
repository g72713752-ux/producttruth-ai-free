import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AuthGuard, CurrentUser } from './auth.guards';
import { AuthService } from './auth.service';

export const LocalAuthCredentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().min(1).max(120).optional(),
});

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly store: DataStoreService,
  ) {}

  @Post('signup')
  @ApiOperation({
    summary: 'Register user via Supabase Auth (production) or local-memory auth (dev/test)',
  })
  async signUp(
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema))
    body: z.infer<typeof LocalAuthCredentialsSchema>,
  ) {
    if (this.store.isSupabaseMode) {
      return this.authService.supabaseSignUp(body);
    }
    return this.authService.localSignUp(body);
  }

  @Post('login')
  @ApiOperation({
    summary: 'Authenticate user via Supabase Auth (production) or local-memory auth (dev/test)',
  })
  async login(
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema.omit({ fullName: true })))
    body: {
      email: string;
      password: string;
    },
  ) {
    if (this.store.isSupabaseMode) {
      return this.authService.supabaseLogin(body);
    }
    return this.authService.localLogin(body);
  }

  @Post('local/signup')
  @ApiOperation({ summary: 'Register local dev/test user (disabled when Supabase mode is active)' })
  localSignUp(
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema))
    body: z.infer<typeof LocalAuthCredentialsSchema>,
  ) {
    if (this.store.isSupabaseMode) {
      return {
        errorCode: 'USE_SUPABASE_AUTH',
        message: 'Supabase Auth is active; register via Supabase client or /auth/signup.',
      };
    }
    return this.authService.localSignUp(body);
  }

  @Post('local/login')
  @ApiOperation({ summary: 'Login local dev/test user (disabled when Supabase mode is active)' })
  localLogin(
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema.omit({ fullName: true })))
    body: {
      email: string;
      password: string;
    },
  ) {
    if (this.store.isSupabaseMode) {
      return {
        errorCode: 'USE_SUPABASE_AUTH',
        message: 'Supabase Auth is active; authenticate via Supabase client or /auth/login.',
      };
    }
    return this.authService.localLogin(body);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get authenticated user identity and profile' })
  async getMe(@CurrentUser() user: AuthUserContext) {
    if (this.store.isSupabaseMode && this.store.supabaseAdmin) {
      const { data: profile, error } = await this.store.supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', user.userId)
        .maybeSingle();
      if (error) {
        throw new Error(`Failed to fetch Supabase profile: ${error.message}`);
      }
      return { user, profile };
    }

    const state = this.store.readLocalState();
    const profile = state.profiles.find((p) => p.id === user.userId) ?? null;
    return { user, profile };
  }
}
