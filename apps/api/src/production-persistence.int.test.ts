import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { SupabasePersistenceRepository } from './common/supabase-persistence.repository';

function snapshotEnv(): Record<string, string | undefined> {
  return { ...process.env };
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in snap)) delete process.env[key];
  }
  for (const [key, val] of Object.entries(snap)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
}

describe('Phase 1 Production Persistence & No-Local-Fallback Verification', () => {
  const originalEnv = snapshotEnv();

  afterEach(() => {
    restoreEnv(originalEnv);
  });

  it('binds SupabasePersistenceRepository to all domain repositories and blocks local-state calls when PERSISTENCE_MODE=supabase', () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'supabase';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key';
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key';

    const store = new DataStoreService();
    expect(store.isSupabaseMode).toBe(true);
    expect(store.supabaseRepo).toBeInstanceOf(SupabasePersistenceRepository);
    expect(store.repositories.products).toBeDefined();
    expect(store.repositories.comparison).toBeDefined();
    expect(store.repositories.assistant).toBeDefined();
    expect(store.repositories.dataLab).toBeDefined();
    expect(store.repositories.admin).toBeDefined();
    expect(store.repositories.users).toBeDefined();
    expect(store.repositories.budgetQuota).toBeDefined();

    // Verify zero silent fallback to local-memory
    expect(() => store.readLocalState()).toThrow(/refusing|silent fallback/i);
    expect(() => store.mutateLocalState((s) => s)).toThrow(/refusing|silent fallback/i);
    expect(() => store.resetForTests()).toThrow(/refusing/i);

    const authService = new AuthService(store);
    expect(() =>
      authService.localSignUp({ email: 'local@example.com', password: 'Password123!' }),
    ).toThrow(/Refusing localSignUp/i);
    expect(() =>
      authService.localLogin({ email: 'local@example.com', password: 'Password123!' }),
    ).toThrow(/Refusing localLogin/i);
  });
});
