import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { sign } from 'hono/jwt';
import type { AppEnv } from '../../src/types';
import { authMiddleware } from '../../src/middleware/auth';
import { originGuard } from '../../src/middleware/originGuard';
import { rateLimit } from '../../src/middleware/rateLimit';
import { bodyOf, validateJson } from '../../src/middleware/validate';
import { configGuard, errorHandler } from '../../src/middleware/errorHandler';
import { AppError, notFound } from '../../src/utils/errors';
import { PlatformError } from '../../src/adapters/http';
import { cookieName, createSession, destroySession, readSession } from '../../src/utils/session';
import { campaignDuplicateSchema } from '../../src/validation/schemas';
import worker from '../../src/index';
import { TEST_JWT_SECRET, fakeKv, testEnv } from './helpers';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function buildApp() {
  const app = new Hono<AppEnv>();
  app.onError(errorHandler);
  app.use('*', configGuard);
  app.use('*', originGuard);
  app.post('/login-as/:id', async (c) => {
    await createSession(c, { id: c.req.param('id') });
    return c.json({ ok: true });
  });
  app.get('/private', authMiddleware, (c) => c.json({ userId: c.get('userId') }));
  app.post('/limited', rateLimit({ name: 't', limit: 2, windowSeconds: 60 }), (c) => c.json({ ok: true }));
  app.post('/dup', validateJson(campaignDuplicateSchema), (c) => c.json(bodyOf(c, campaignDuplicateSchema)));
  app.get('/boom/:kind', (c) => {
    const kind = c.req.param('kind');
    if (kind === 'app') throw notFound('Thing');
    if (kind === 'platform') throw new PlatformError('Meta says no', { code: 'X', retryable: false });
    if (kind === 'flaky') throw new PlatformError('Try later', { code: 'RATE_LIMITED', retryable: true });
    throw new Error('internal details: db password is hunter2');
  });
  return app;
}

const ORIGIN = 'http://localhost:3000';
const post = (app: Hono<AppEnv>, path: string, env = testEnv(), init: RequestInit = {}) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(init.headers as object) },
      body: init.body ?? '{}',
    },
    env,
  );

/** Logs in through the test app and returns the session cookie, as a browser would send it. */
async function loginCookie(app: Hono<AppEnv>, env: ReturnType<typeof testEnv>, userId = 'user-1') {
  const res = await post(app, `/login-as/${userId}`, env);
  return res.headers.get('set-cookie')!.split(';')[0];
}

describe('authentication middleware', () => {
  it('rejects a request with no cookie', async () => {
    const res = await buildApp().request('/private', {}, testEnv());
    expect(res.status).toBe(401);
  });

  it('accepts a real session and exposes the user id', async () => {
    const app = buildApp();
    const env = testEnv();
    const cookie = await loginCookie(app, env);
    const res = await app.request('/private', { headers: { Cookie: cookie } }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: 'user-1' });
  });

  it('issues an httpOnly, SameSite cookie', async () => {
    const res = await post(buildApp(), '/login-as/u', testEnv());
    const header = res.headers.get('set-cookie')!;
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    expect(header.startsWith(`${cookieName(testEnv())}=`)).toBe(true);
  });

  it('uses the __Host- prefix and Secure in production', async () => {
    const env = testEnv({ ENVIRONMENT: 'production', ALLOWED_ORIGINS: ORIGIN });
    const res = await post(buildApp(), '/login-as/u', env);
    const header = res.headers.get('set-cookie')!;
    expect(header.startsWith('__Host-ads_session=')).toBe(true);
    expect(header).toMatch(/Secure/i);
  });

  it('REJECTS a token signed with the wrong secret (the old decode() fallback is gone)', async () => {
    const forged = await sign(
      { sub: 'victim', sid: 'x', exp: Math.floor(Date.now() / 1000) + 3600 },
      'ads-saas-secret-key',
    );
    const res = await buildApp().request(
      '/private',
      { headers: { Cookie: `${cookieName(testEnv())}=${forged}` } },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });

  it('REJECTS a correctly signed token that has no expiry', async () => {
    const env = testEnv();
    await env.SESSIONS.put('session:s', JSON.stringify({ userId: 'u' })); // a LIVE session, so only the missing exp is at issue
    const noExp = await sign({ sub: 'u', sid: 's' }, TEST_JWT_SECRET);
    const res = await buildApp().request(
      '/private',
      { headers: { Cookie: `${cookieName(env)}=${noExp}` } },
      env,
    );
    expect(res.status).toBe(401);
  });

  it('REJECTS an expired token', async () => {
    const env = testEnv();
    await env.SESSIONS.put('session:s', JSON.stringify({ userId: 'u' })); // live session: only the expiry is at issue
    const expired = await sign(
      { sub: 'u', sid: 's', exp: Math.floor(Date.now() / 1000) - 10 },
      TEST_JWT_SECRET,
    );
    const res = await buildApp().request(
      '/private',
      { headers: { Cookie: `${cookieName(env)}=${expired}` } },
      env,
    );
    expect(res.status).toBe(401);
  });

  it('REJECTS a valid signature whose session no longer exists, so logout really revokes', async () => {
    const app = buildApp();
    const env = testEnv();
    const cookie = await loginCookie(app, env);
    const sessionKey = [...(env.SESSIONS as unknown as { store: Map<string, string> }).store.keys()].find(
      (k) => k.startsWith('session:'),
    )!;
    await destroySession(env, sessionKey.replace('session:', ''));
    const res = await app.request('/private', { headers: { Cookie: cookie } }, env);
    expect(res.status).toBe(401);
  });

  it('REJECTS a session that belongs to a different user than the token claims', async () => {
    const env = testEnv();
    const app = buildApp();
    const cookie = await loginCookie(app, env, 'alice');
    const key = [...(env.SESSIONS as unknown as { store: Map<string, string> }).store.keys()].find((k) =>
      k.startsWith('session:'),
    )!;
    await env.SESSIONS.put(key, JSON.stringify({ userId: 'mallory' }));
    const res = await app.request('/private', { headers: { Cookie: cookie } }, env);
    expect(res.status).toBe(401);
  });

  it('readSession returns null without a cookie', async () => {
    const app = new Hono<AppEnv>();
    app.get('/', async (c) => c.json(await readSession(c)));
    expect(await (await app.request('/', {}, testEnv())).json()).toBeNull();
  });
});

describe('CSRF origin guard', () => {
  it('allows GET without an Origin', async () => {
    expect((await buildApp().request('/private', {}, testEnv())).status).toBe(401); // reached auth, not blocked by the guard
  });

  it.each([
    ['evil origin', 'https://evil.example'],
    ['missing origin', undefined],
    ['null origin', 'null'],
  ])('blocks a state-changing request with %s', async (_label, origin) => {
    const headers: Record<string, string> = origin ? { Origin: origin } : {};
    const res = await buildApp().request('/limited', { method: 'POST', headers }, testEnv());
    expect(res.status).toBe(403);
  });

  it('allows the configured origin', async () => {
    expect((await post(buildApp(), '/limited', testEnv())).status).toBe(200);
  });
});

describe('rate limiting', () => {
  it('blocks after the limit with 429 and a Retry-After header', async () => {
    const app = buildApp();
    const env = testEnv();
    expect((await post(app, '/limited', env)).status).toBe(200);
    expect((await post(app, '/limited', env)).status).toBe(200);
    const blocked = await post(app, '/limited', env);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('counts per client IP', async () => {
    const app = buildApp();
    const env = testEnv({ SESSIONS: fakeKv() });
    for (let i = 0; i < 2; i++)
      await post(app, '/limited', env, { headers: { 'CF-Connecting-IP': '1.1.1.1' } });
    expect((await post(app, '/limited', env, { headers: { 'CF-Connecting-IP': '1.1.1.1' } })).status).toBe(
      429,
    );
    expect((await post(app, '/limited', env, { headers: { 'CF-Connecting-IP': '2.2.2.2' } })).status).toBe(
      200,
    );
  });
});

describe('validation middleware', () => {
  it('returns 400 with per-field details', async () => {
    const res = await post(buildApp(), '/dup', testEnv(), { body: JSON.stringify({ newTitle: '' }) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string; details: { field: string }[] };
    expect(body).toMatchObject({ error: 'Validation failed', code: 'VALIDATION_ERROR' });
    expect(body.details[0].field).toBe('newTitle');
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await post(buildApp(), '/dup', testEnv(), { body: '{not json' });
    expect(res.status).toBe(400);
  });

  it('hands the handler the parsed, trimmed body', async () => {
    const res = await post(buildApp(), '/dup', testEnv(), {
      body: JSON.stringify({ newTitle: '  Copy  ', ignored: true }),
    });
    expect(await res.json()).toEqual({ newTitle: 'Copy' });
  });
});

describe('central error handler', () => {
  it('turns AppError into its status and code', async () => {
    const res = await buildApp().request('/boom/app', {}, testEnv());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Thing not found', code: 'NOT_FOUND' });
  });

  it('maps platform failures: permanent -> 400, retryable -> 502', async () => {
    expect((await buildApp().request('/boom/platform', {}, testEnv())).status).toBe(400);
    expect((await buildApp().request('/boom/flaky', {}, testEnv())).status).toBe(502);
  });

  it('hides internal details in production, shows them in development', async () => {
    const prod = await buildApp().request(
      '/boom/other',
      {},
      testEnv({ ENVIRONMENT: 'production', ALLOWED_ORIGINS: ORIGIN }),
    );
    expect(prod.status).toBe(500);
    expect(JSON.stringify(await prod.json())).not.toContain('hunter2');

    const dev = await buildApp().request('/boom/other', {}, testEnv());
    expect(JSON.stringify(await dev.json())).toContain('hunter2');
  });

  it('AppError exposes its fields', () => {
    const err = new AppError(409, 'Nope', 'CONFLICT', { x: 1 });
    expect(err).toMatchObject({ status: 409, code: 'CONFLICT', details: { x: 1 } });
  });
});

describe('configuration guard', () => {
  it('refuses to serve (500) when secrets are missing', async () => {
    const res = await buildApp().request('/boom/app', {}, testEnv({ JWT_SECRET: '' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Server is not configured correctly' });
  });
});

describe('Cross-Origin-Resource-Policy (regression: previews were blocked in the browser)', () => {
  const call = (path: string) =>
    worker.fetch(new Request(`http://api.test${path}`), testEnv(), {} as ExecutionContext);

  it('lets media downloads be embedded by the app (<img>/<video>)', async () => {
    expect((await call('/api/media/abc/file')).headers.get('cross-origin-resource-policy')).toBe(
      'cross-origin',
    );
    expect((await call('/media-file/abc?exp=1&sig=x')).headers.get('cross-origin-resource-policy')).toBe(
      'cross-origin',
    );
  });

  it('keeps every other API response same-origin', async () => {
    for (const path of ['/api/campaigns', '/api/media', '/api/auth/me', '/health', '/nope']) {
      expect((await call(path)).headers.get('cross-origin-resource-policy'), path).toBe('same-origin');
    }
  });
});
