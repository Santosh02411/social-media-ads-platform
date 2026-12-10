import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AppEnv } from '../../src/types';
import { authMiddleware } from '../../src/middleware/auth';
import { errorHandler } from '../../src/middleware/errorHandler';
import {
  createSession,
  destroyAllSessions,
  destroySession,
  listSessions,
  revokeSessionByHandle,
  sessionHandle,
} from '../../src/utils/session';
import { testEnv } from './helpers';

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

const ORIGIN = 'http://localhost:3000';

function app() {
  const a = new Hono<AppEnv>();
  a.onError(errorHandler);
  a.post('/login/:id', async (c) => c.json({ sessionId: await createSession(c, { id: c.req.param('id') }) }));
  a.get('/me', authMiddleware, (c) => c.json({ userId: c.get('userId') }));
  return a;
}

async function signIn(
  a: Hono<AppEnv>,
  env: ReturnType<typeof testEnv>,
  userId: string,
  userAgent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36',
) {
  const res = await a.request(
    `/login/${userId}`,
    { method: 'POST', headers: { Origin: ORIGIN, 'User-Agent': userAgent } },
    env,
  );
  const { sessionId } = (await res.json()) as { sessionId: string };
  return { sessionId, cookie: res.headers.get('set-cookie')!.split(';')[0] };
}

const alive = async (a: Hono<AppEnv>, env: ReturnType<typeof testEnv>, cookie: string) =>
  (await a.request('/me', { headers: { Cookie: cookie } }, env)).status === 200;

describe('the per-user session index', () => {
  it("lists a user's sessions with a device label, newest first, and marks the current one", async () => {
    const a = app();
    const env = testEnv();
    const first = await signIn(
      a,
      env,
      'alice',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1.15 Version/17',
    );
    await new Promise((r) => setTimeout(r, 5));
    const second = await signIn(a, env, 'alice');

    const sessions = await listSessions(env, 'alice', second.sessionId);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ current: true, device: 'Chrome on Windows' }); // newest first
    expect(sessions[1]).toMatchObject({ current: false, device: 'Safari on macOS' });
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    expect(first.sessionId).not.toBe(second.sessionId);
  });

  it('never exposes the real session id: the public handle is a one-way hash', async () => {
    const a = app();
    const env = testEnv();
    const { sessionId } = await signIn(a, env, 'alice');
    const [info] = await listSessions(env, 'alice', sessionId);
    expect(info.id).toMatch(/^[0-9a-f]{16}$/);
    expect(info.id).toBe(await sessionHandle(sessionId));
    expect(JSON.stringify(info)).not.toContain(sessionId);
  });

  it("only returns the user's own sessions", async () => {
    const a = app();
    const env = testEnv();
    await signIn(a, env, 'alice');
    const bob = await signIn(a, env, 'bob');
    expect(await listSessions(env, 'alice', bob.sessionId)).toHaveLength(1);
    expect(await listSessions(env, 'bob', bob.sessionId)).toHaveLength(1);
    expect(await listSessions(env, 'nobody', bob.sessionId)).toHaveLength(0);
  });

  it('revokes one session by handle, and the cookie stops working', async () => {
    const a = app();
    const env = testEnv();
    const laptop = await signIn(a, env, 'alice');
    const phone = await signIn(a, env, 'alice');

    expect(await revokeSessionByHandle(env, 'alice', await sessionHandle(phone.sessionId))).toBe(true);
    expect(await alive(a, env, phone.cookie)).toBe(false);
    expect(await alive(a, env, laptop.cookie)).toBe(true);
    expect(await listSessions(env, 'alice', laptop.sessionId)).toHaveLength(1);
  });

  it("cannot revoke a session that is someone else's or unknown", async () => {
    const a = app();
    const env = testEnv();
    const alice = await signIn(a, env, 'alice');
    const bob = await signIn(a, env, 'bob');
    expect(await revokeSessionByHandle(env, 'bob', await sessionHandle(alice.sessionId))).toBe(false); // right handle, wrong owner
    expect(await revokeSessionByHandle(env, 'alice', 'f'.repeat(16))).toBe(false);
    expect(await alive(a, env, alice.cookie)).toBe(true);
    expect(await alive(a, env, bob.cookie)).toBe(true);
  });

  it('signs a user out everywhere, optionally keeping the current session, without touching others', async () => {
    const a = app();
    const env = testEnv();
    const here = await signIn(a, env, 'alice');
    const there = await signIn(a, env, 'alice');
    const bob = await signIn(a, env, 'bob');

    expect(await destroyAllSessions(env, 'alice', here.sessionId)).toBe(1);
    expect(await alive(a, env, here.cookie)).toBe(true);
    expect(await alive(a, env, there.cookie)).toBe(false);

    expect(await destroyAllSessions(env, 'alice')).toBe(1);
    expect(await alive(a, env, here.cookie)).toBe(false);
    expect(await alive(a, env, bob.cookie)).toBe(true);
  });

  it('destroying a session (logout) also removes it from the list', async () => {
    const a = app();
    const env = testEnv();
    const one = await signIn(a, env, 'alice');
    const two = await signIn(a, env, 'alice');
    await destroySession(env, one.sessionId);
    const left = await listSessions(env, 'alice', two.sessionId);
    expect(left).toHaveLength(1);
    expect(left[0].current).toBe(true);
  });
});
