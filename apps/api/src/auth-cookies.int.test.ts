import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from './app.module';
import { DataStoreService } from './common/data-store.service';
import { GlobalHttpExceptionFilter } from './common/http-exception.filter';

describe('Cookie session auth & CSRF protection', () => {
  let app: INestApplication;
  let store: DataStoreService;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.PERSISTENCE_MODE = 'local-memory';
    process.env.QUEUE_MODE = 'in-memory';
    process.env.SCRAPING_PROVIDER = 'fixture';
    process.env.STAGEHAND_ENABLED = 'true';
    process.env.STAGEHAND_BROWSER_PROVIDER = 'local';
    process.env.AI_PROVIDER = 'mock';
    process.env.API_CORS_ORIGINS = 'http://localhost:3000';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
    store = app.get(DataStoreService);
  });

  beforeEach(() => {
    store.resetForTests();
  });

  afterAll(async () => {
    await app.close();
  });

  it('sets an httpOnly session cookie, authenticates via cookie, enforces CSRF, and clears on logout', async () => {
    const agent = request.agent(app.getHttpServer());
    const signup = await agent
      .post('/api/v1/auth/local/signup')
      .send({ email: 'cookie@example.com', password: 'Password123!' })
      .expect(201);

    const rawSetCookie = signup.headers['set-cookie'];
    const setCookies = Array.isArray(rawSetCookie)
      ? rawSetCookie.join('\n')
      : String(rawSetCookie ?? '');
    expect(setCookies).toContain('pt_session=');
    expect(setCookies).toMatch(/pt_session=[^;]+;.*HttpOnly/i);
    expect(setCookies).toMatch(/pt_session=[^;]+;.*SameSite=Lax/i);
    expect(setCookies).toContain('pt_csrf=');
    expect(setCookies).toContain('pt_session_hint=1');

    // Cookie-only authentication (no Authorization header)
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.user.email).toBe('cookie@example.com');

    // State-changing cookie request without CSRF header is rejected
    const blocked = await agent
      .post('/api/v1/marketplaces/resolve')
      .send({ url: 'https://www.amazon.in/dp/B09XS7JWHH' })
      .expect(403);
    expect(blocked.body.errorCode).toBe('CSRF_INVALID');

    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrfToken = csrfRes.body.csrfToken as string;
    expect(csrfToken.length).toBeGreaterThanOrEqual(20);

    // Wrong CSRF token is rejected
    const wrong = await agent
      .post('/api/v1/marketplaces/resolve')
      .set('x-csrf-token', 'wrong-token-0123456789abcdef')
      .send({ url: 'https://www.amazon.in/dp/B09XS7JWHH' })
      .expect(403);
    expect(wrong.body.errorCode).toBe('CSRF_INVALID');

    // Matching double-submit token succeeds
    await agent
      .post('/api/v1/marketplaces/resolve')
      .set('x-csrf-token', csrfToken)
      .send({ url: 'https://www.amazon.in/dp/B09XS7JWHH' })
      .expect(201);

    // Cross-origin state-changing request is rejected
    const badOrigin = await agent
      .post('/api/v1/marketplaces/resolve')
      .set('Origin', 'https://evil.example')
      .set('x-csrf-token', csrfToken)
      .send({ url: 'https://www.amazon.in/dp/B09XS7JWHH' })
      .expect(403);
    expect(badOrigin.body.errorCode).toBe('CSRF_ORIGIN_INVALID');

    // Same-host reverse-proxied requests (e.g. preview deployment) are allowed,
    // while cross-origin login attempts remain blocked.
    const preview = request(app.getHttpServer());
    await preview
      .post('/api/v1/auth/local/login')
      .set('Host', 'preview.example.test')
      .set('X-Forwarded-Host', 'preview.example.test')
      .set('X-Forwarded-Proto', 'https')
      .set('Origin', 'https://preview.example.test')
      .send({ email: 'cookie@example.com', password: 'Password123!' })
      .expect(201);
    const badLogin = await preview
      .post('/api/v1/auth/local/login')
      .set('Host', 'preview.example.test')
      .set('X-Forwarded-Host', 'preview.example.test')
      .set('X-Forwarded-Proto', 'https')
      .set('Origin', 'https://evil.example')
      .send({ email: 'cookie@example.com', password: 'Password123!' })
      .expect(403);
    expect(badLogin.body.errorCode).toBe('CSRF_ORIGIN_INVALID');

    // Logout requires CSRF and clears the session cookie
    const logout = await agent
      .post('/api/v1/auth/logout')
      .set('x-csrf-token', csrfToken)
      .expect(201);
    const logoutCookie = logout.headers['set-cookie'];
    const logoutCookies = Array.isArray(logoutCookie)
      ? logoutCookie.join('\n')
      : String(logoutCookie ?? '');
    expect(logoutCookies).toMatch(/pt_session=;/);
    await agent.get('/api/v1/auth/me').expect(401);
  });

  it('keeps bearer API-client authentication working while browser cookies are primary', async () => {
    const agent = request.agent(app.getHttpServer());
    const guest = await agent.post('/api/v1/auth/guest').expect(201);
    const token = guest.body.accessToken as string;
    expect(token).toBeTruthy();

    const fresh = request(app.getHttpServer());
    await fresh.get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    await fresh
      .post('/api/v1/marketplaces/resolve')
      .set('Authorization', `Bearer ${token}`)
      .send({
        url: 'https://www.amazon.in/dp/B09XS7JWHH',
      })
      .expect(201);
  });
});
