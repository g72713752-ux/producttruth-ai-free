import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';
import { getOrCreateLocalAuthSecret } from './local-auth-secret';

interface LocalTokenPayload {
  sub: string;
  email: string;
  role: 'user' | 'admin';
  exp: number;
}

@Injectable()
export class AuthService {
  private readonly localSigningSecret: string;

  constructor(private readonly store: DataStoreService) {
    const configuredSecret =
      store.config.LOCAL_AUTH_SIGNING_SECRET ||
      store.config.SUPABASE_JWT_SECRET ||
      store.config.CREDENTIALS_ENCRYPTION_KEY;
    this.localSigningSecret =
      configuredSecret ||
      (store.config.NODE_ENV !== 'test' && !store.isSupabaseMode
        ? getOrCreateLocalAuthSecret(
            resolve(process.cwd(), '.local-data', 'local-auth-signing-secret'),
          )
        : randomBytes(32).toString('base64url'));
  }

  async verifyAccessToken(token: string): Promise<AuthUserContext> {
    if (!token || token.length < 16) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_TOKEN',
        message: 'Authentication token is missing or malformed.',
      });
    }

    if (this.store.supabaseAdmin) {
      const { data, error } = await this.store.supabaseAdmin.auth.getUser(token);
      if (error || !data.user) {
        throw new UnauthorizedException({
          errorCode: 'AUTH_INVALID_TOKEN',
          message: 'Session expired or invalid.',
        });
      }

      const { data: roleRow } = await this.store.supabaseAdmin
        .from('user_roles')
        .select('role')
        .eq('user_id', data.user.id)
        .eq('role', 'admin')
        .maybeSingle();

      return {
        userId: data.user.id,
        email: data.user.email ?? '',
        role: roleRow?.role === 'admin' ? 'admin' : 'user',
        accessToken: token,
      };
    }

    // Local signed token verification (for local-memory dev & integration/E2E tests)
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_TOKEN',
        message: 'Invalid local session token format.',
      });
    }

    const [encodedPayload, signature] = parts as [string, string];
    const expectedSig = createHmac('sha256', this.localSigningSecret)
      .update(encodedPayload)
      .digest('base64url');

    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_SIGNATURE',
        message: 'Token signature verification failed.',
      });
    }

    let payload: LocalTokenPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as LocalTokenPayload;
    } catch {
      throw new UnauthorizedException({
        errorCode: 'AUTH_MALFORMED_PAYLOAD',
        message: 'Malformed token payload.',
      });
    }

    if (Date.now() > payload.exp) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_TOKEN_EXPIRED',
        message: 'Session token has expired.',
      });
    }

    const state = this.store.readLocalState();
    const profileExists = state.profiles.some((p) => p.id === payload.sub);
    if (!profileExists) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_USER_NOT_FOUND',
        message: 'User account no longer exists.',
      });
    }

    const isAdmin = state.userRoles.some((r) => r.user_id === payload.sub && r.role === 'admin');
    return {
      userId: payload.sub,
      email: payload.email,
      role: isAdmin ? 'admin' : 'user',
      accessToken: token,
    };
  }

  localSignUp(params: {
    email: string;
    password: string;
    fullName?: string;
    role?: 'user' | 'admin';
  }): { user: AuthUserContext; accessToken: string } {
    if (this.store.isSupabaseMode) {
      throw new Error('Refusing localSignUp when PERSISTENCE_MODE=supabase.');
    }
    const normalizedEmail = params.email.trim().toLowerCase();
    const existing = this.store
      .readLocalState()
      .profiles.find((p) => p.email.toLowerCase() === normalizedEmail);

    if (existing) {
      throw new ConflictException({
        errorCode: 'AUTH_EMAIL_EXISTS',
        message: 'An account with this email already exists.',
      });
    }

    const userId = this.store.newId();
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(params.password, salt, 64).toString('hex');
    const now = new Date().toISOString();
    const role: 'user' | 'admin' = params.role ?? 'user';

    this.store.mutateLocalState((state) => {
      (state.localCredentials ??= []).push({
        userId,
        email: normalizedEmail,
        passwordSalt: salt,
        passwordHash: hash,
      });
      state.profiles.push({
        id: userId,
        email: normalizedEmail,
        full_name: params.fullName ?? null,
        avatar_url: null,
        default_marketplace: 'amazon',
        created_at: now,
        updated_at: now,
      });
      state.userRoles.push({
        id: this.store.newId(),
        user_id: userId,
        role,
        assigned_by: null,
        created_at: now,
      });
    });

    const user: AuthUserContext = { userId, email: normalizedEmail, role };
    const accessToken = this.issueLocalToken(user);
    return { user, accessToken };
  }

  localLogin(params: { email: string; password: string }): {
    user: AuthUserContext;
    accessToken: string;
  } {
    if (this.store.isSupabaseMode) {
      throw new Error('Refusing localLogin when PERSISTENCE_MODE=supabase.');
    }
    const normalizedEmail = params.email.trim().toLowerCase();
    const cred = this.store
      .readLocalState()
      .localCredentials?.find((c) => c.email === normalizedEmail);
    if (!cred) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    const derived = scryptSync(params.password, cred.passwordSalt, 64);
    const stored = Buffer.from(cred.passwordHash, 'hex');
    if (derived.length !== stored.length || !timingSafeEqual(derived, stored)) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    const state = this.store.readLocalState();
    const isAdmin = state.userRoles.some((r) => r.user_id === cred.userId && r.role === 'admin');
    const user: AuthUserContext = {
      userId: cred.userId,
      email: cred.email,
      role: isAdmin ? 'admin' : 'user',
    };
    return { user, accessToken: this.issueLocalToken(user) };
  }

  issueLocalToken(user: AuthUserContext, ttlMs = 3600 * 1000): string {
    const payload: LocalTokenPayload = {
      sub: user.userId,
      email: user.email,
      role: user.role,
      exp: Date.now() + ttlMs,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = createHmac('sha256', this.localSigningSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${signature}`;
  }
}
