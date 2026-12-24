import { createClient } from '@supabase/supabase-js';
import type { Request, Response } from 'express';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  CSRF_COOKIE,
  clearSessionCookies,
  isValidCsrfToken,
  parseCookies,
  setCsrfCookie,
  setSessionCookies,
} from './auth-cookies';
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

  private provider() {
    const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = this.store.config;
    return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  @Post('recover')
  async recover(
    @Body(new ZodValidationPipe(z.object({ email: z.string().email() }))) body: { email: string },
  ) {
    if (!this.store.isSupabaseMode)
      throw new BadRequestException(
        'Email recovery is unavailable for local accounts. Contact your administrator.',
      );
    const origin = this.store.config.API_CORS_ORIGINS.split(',')[0]?.trim();
    if (!origin || !/^https?:\/\//.test(origin))
      throw new BadRequestException('Missing recovery redirect origin.');
    const { error } = await this.provider().auth.resetPasswordForEmail(body.email, {
      redirectTo: new URL('/forgot-password', origin).href,
    });
    if (error)
      throw new BadRequestException('Could not send recovery email. Please try again later.');
    return { sent: true };
  }

  @Post('reset-password')
  async resetPassword(
    @Body(
      new ZodValidationPipe(
        z.object({
          access_token: z.string().min(16),
          refresh_token: z.string().min(1),
          password: z.string().min(8).max(128),
        }),
      ),
    )
    body: {
      access_token: string;
      refresh_token: string;
      password: string;
    },
  ) {
    if (!this.store.isSupabaseMode)
      throw new BadRequestException('Email recovery is not configured.');
    const provider = this.provider();
    const session = await provider.auth.setSession({
      access_token: body.access_token,
      refresh_token: body.refresh_token,
    });
    if (session.error || !session.data.user)
      throw new BadRequestException('Recovery link expired. Request a new link.');
    const { error } = await provider.auth.updateUser({ password: body.password });
    if (error) throw new BadRequestException(error.message);
    await provider.auth.signOut({ scope: 'local' });
    return { updated: true };
  }

  @Get('csrf')
  @ApiOperation({ summary: 'Issue or return the CSRF double-submit token cookie' })
  csrf(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const existing = parseCookies(req.headers.cookie)[CSRF_COOKIE];
    const csrfToken = isValidCsrfToken(existing)
      ? existing
      : setCsrfCookie(req, res, this.store.config);
    if (isValidCsrfToken(existing)) {
      setCsrfCookie(req, res, this.store.config, existing);
    }
    return { csrfToken };
  }

  @Post('logout')
  @ApiOperation({ summary: 'Clear the session cookie and end the browser session' })
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    clearSessionCookies(req, res, this.store.config);
    return { success: true };
  }

  @Post('guest')
  guest(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (this.store.isSupabaseMode)
      throw new BadRequestException('Please sign in to start research.');
    const result = this.authService.localSignUp({
      email: `${crypto.randomUUID()}@guest.invalid`,
      password: crypto.randomUUID(),
      fullName: 'Guest',
    });
    res.setHeader('Cache-Control', 'no-store');
    setSessionCookies(req, res, this.store.config, result.accessToken);
    return result;
  }
  @Post('local/signup')
  async localSignUp(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema))
    body: z.infer<typeof LocalAuthCredentialsSchema>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (this.store.isSupabaseMode) {
      const { data, error } = await this.provider().auth.signUp({
        email: body.email,
        password: body.password,
        options: { data: { full_name: body.fullName } },
      });
      if (error) throw new BadRequestException(error.message);
      if (!data.session) return { confirmationRequired: true };
      const accessToken = data.session.access_token;
      const result = { accessToken, user: await this.authService.verifyAccessToken(accessToken) };
      setSessionCookies(req, res, this.store.config, accessToken);
      return result;
    }
    const result = this.authService.localSignUp(body);
    setSessionCookies(req, res, this.store.config, result.accessToken);
    return result;
  }

  @Post('local/login')
  async localLogin(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodValidationPipe(LocalAuthCredentialsSchema.omit({ fullName: true })))
    body: {
      email: string;
      password: string;
    },
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (this.store.isSupabaseMode) {
      const { data, error } = await this.provider().auth.signInWithPassword(body);
      if (error || !data.session)
        throw new BadRequestException(
          'Check your email and password and confirm your email before signing in.',
        );
      const accessToken = data.session.access_token;
      const result = { accessToken, user: await this.authService.verifyAccessToken(accessToken) };
      setSessionCookies(req, res, this.store.config, accessToken);
      return result;
    }
    const result = this.authService.localLogin(body);
    setSessionCookies(req, res, this.store.config, result.accessToken);
    return result;
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get authenticated user identity and profile' })
  async getMe(@CurrentUser() user: AuthUserContext) {
    if (this.store.supabaseAdmin) {
      const { data: profile } = await this.store.supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', user.userId)
        .maybeSingle();
      return { user, profile };
    }

    const state = this.store.readLocalState();
    const profile = state.profiles.find((p) => p.id === user.userId) ?? null;
    return { user, profile };
  }
}
