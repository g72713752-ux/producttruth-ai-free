import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@producttruth/database-types';
import { DataStoreService } from '../common/data-store.service';
import type { AuthUserContext } from '../common/data-store.types';

interface LocalUserCredential {
  userId: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
}

interface LocalTokenPayload {
  sub: string;
  email: string;
  role: 'user' | 'admin';
  exp: number;
}

@Injectable()
export class AuthService {
  private readonly localSigningSecret: string;
  private readonly localCredentials = new Map<string, LocalUserCredential>();

  constructor(private readonly store: DataStoreService) {
    this.localSigningSecret =
      store.config.SUPABASE_JWT_SECRET ||
      store.config.CREDENTIALS_ENCRYPTION_KEY ||
      'producttruth-local-dev-ephemeral-signing-key';
  }

  private createEphemeralPublishableClient() {
    return createClient<Database>(
      this.store.config.SUPABASE_URL,
      this.store.config.SUPABASE_PUBLISHABLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
  }

  async verifyAccessToken(token: string): Promise<AuthUserContext> {
    if (!token || token.length < 16) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_TOKEN',
        message: 'Authentication token is missing or malformed.',
      });
    }

    if (this.store.isSupabaseMode) {
      const admin = this.store.supabaseAdmin;
      if (!admin) {
        throw new UnauthorizedException({
          errorCode: 'AUTH_UNAVAILABLE',
          message: 'Supabase authentication backend is unavailable.',
        });
      }

      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) {
        throw new UnauthorizedException({
          errorCode: 'AUTH_INVALID_TOKEN',
          message: 'Session expired or invalid.',
        });
      }

      const { data: roleRow } = await admin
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

  async supabaseSignUp(params: {
    email: string;
    password: string;
    fullName?: string;
  }): Promise<{ user: AuthUserContext; accessToken: string }> {
    const admin = this.store.supabaseAdmin;
    if (!admin) {
      throw new Error('Supabase Auth is unavailable.');
    }

    const normalizedEmail = params.email.trim().toLowerCase();
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: normalizedEmail,
      password: params.password,
      email_confirm: true,
      user_metadata: {
        full_name: params.fullName ?? null,
      },
    });

    if (createErr || !created.user) {
      if (createErr?.message && /already registered|already exists/i.test(createErr.message)) {
        throw new ConflictException({
          errorCode: 'AUTH_EMAIL_EXISTS',
          message: 'An account with this email already exists.',
        });
      }
      throw new UnauthorizedException({
        errorCode: 'AUTH_SIGNUP_FAILED',
        message: createErr?.message ?? 'Unable to create Supabase user.',
      });
    }

    return this.supabaseLogin({ email: normalizedEmail, password: params.password });
  }

  async supabaseLogin(params: { email: string; password: string }): Promise<{
    user: AuthUserContext;
    accessToken: string;
  }> {
    const admin = this.store.supabaseAdmin;
    if (!admin) {
      throw new Error('Supabase Auth is unavailable.');
    }

    const pubClient = this.createEphemeralPublishableClient();
    const { data, error } = await pubClient.auth.signInWithPassword({
      email: params.email.trim().toLowerCase(),
      password: params.password,
    });
    if (error || !data.user || !data.session?.access_token) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    const { data: roleRow } = await admin
      .from('user_roles')
      .select('role')
      .eq('user_id', data.user.id)
      .eq('role', 'admin')
      .maybeSingle();

    const user: AuthUserContext = {
      userId: data.user.id,
      email: data.user.email ?? params.email.trim().toLowerCase(),
      role: roleRow?.role === 'admin' ? 'admin' : 'user',
      accessToken: data.session.access_token,
    };

    return { user, accessToken: data.session.access_token };
  }

  localSignUp(params: {
    email: string;
    password: string;
    fullName?: string;
    role?: 'user' | 'admin';
  }): { user: AuthUserContext; accessToken: string } {
    if (this.store.isSupabaseMode) {
      throw new Error('Refusing localSignUp while PERSISTENCE_MODE=supabase; use Supabase Auth.');
    }

    const normalizedEmail = params.email.trim().toLowerCase();
    const existing = this.store
      .readLocalState()
      .profiles.find((p) => p.email.toLowerCase() === normalizedEmail);

    if (existing || this.localCredentials.has(normalizedEmail)) {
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

    this.localCredentials.set(normalizedEmail, {
      userId,
      email: normalizedEmail,
      passwordSalt: salt,
      passwordHash: hash,
    });

    this.store.mutateLocalState((state) => {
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
      throw new Error('Refusing localLogin while PERSISTENCE_MODE=supabase; use Supabase Auth.');
    }

    const normalizedEmail = params.email.trim().toLowerCase();
    const cred = this.localCredentials.get(normalizedEmail);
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
