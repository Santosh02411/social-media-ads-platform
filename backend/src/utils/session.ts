import { sign, verify } from 'hono/jwt';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppContext, Env } from '../types';
import { isProduction } from './config';
import { randomHex, sha256Hex } from './crypto';
import { describeUserAgent } from './userAgent';

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const JWT_ALG = 'HS256';

/** `__Host-` prefix (production only) stops sibling subdomains overwriting the cookie. */
export const cookieName = (env: Env) => (isProduction(env) ? '__Host-ads_session' : 'ads_session');

function cookieOptions(env: Env) {
  const configured = (env.COOKIE_SAMESITE || 'Lax').toLowerCase();
  const sameSite =
    ({ strict: 'Strict', lax: 'Lax', none: 'None' } as const)[configured as 'strict' | 'lax' | 'none'] ??
    'Lax';
  return {
    httpOnly: true, // JavaScript (and therefore XSS) can never read the token
    secure: isProduction(env),
    sameSite,
    path: '/',
  };
}

/**
 * Creates a server-side session (KV) and a signed JWT that points at it,
 * then sets the JWT as an httpOnly cookie. Deleting the KV entry revokes
 * the token immediately, which a bare JWT cannot do.
 */
/** Public handle of a session (safe to show and to send back to revoke it; it is not the session id). */
export const sessionHandle = async (sessionId: string) => (await sha256Hex(sessionId)).slice(0, 16);

const indexKey = (userId: string, handle: string) => `usess:${userId}:${handle}`;

export async function createSession(c: AppContext, user: { id: string }): Promise<string> {
  const sessionId = randomHex(32);
  const now = Math.floor(Date.now() / 1000);
  const createdAt = new Date().toISOString();
  const device = describeUserAgent(c.req.header('User-Agent'));

  await c.env.SESSIONS.put(`session:${sessionId}`, JSON.stringify({ userId: user.id, createdAt }), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  // The index is what lets a user see their sessions and sign out everywhere
  await c.env.SESSIONS.put(
    indexKey(user.id, await sessionHandle(sessionId)),
    JSON.stringify({ sessionId, createdAt, device }),
    {
      expirationTtl: SESSION_TTL_SECONDS,
    },
  );

  const token = await sign(
    { sub: user.id, sid: sessionId, iat: now, exp: now + SESSION_TTL_SECONDS },
    c.env.JWT_SECRET,
    JWT_ALG,
  );

  setCookie(c, cookieName(c.env), token, { ...cookieOptions(c.env), maxAge: SESSION_TTL_SECONDS });
  return sessionId;
}

export function clearSessionCookie(c: AppContext): void {
  deleteCookie(c, cookieName(c.env), cookieOptions(c.env));
}

/**
 * Verifies the session cookie. Returns { userId, sessionId } or null.
 * - signature must be valid HS256 (no decode-only fallback)
 * - exp is REQUIRED (hono's verify() only checks it when present)
 * - the session must still exist in KV (logout / revocation)
 */
export async function readSession(c: AppContext): Promise<{ userId: string; sessionId: string } | null> {
  const token = getCookie(c, cookieName(c.env));
  if (!token) return null;

  let payload: Record<string, unknown>;
  try {
    payload = await verify(token, c.env.JWT_SECRET, JWT_ALG);
  } catch {
    return null;
  }

  const { exp, sub, sid } = payload;
  if (typeof exp !== 'number' || typeof sub !== 'string' || typeof sid !== 'string') return null;

  const session = await c.env.SESSIONS.get<{ userId: string }>(`session:${sid}`, 'json');
  if (!session || session.userId !== sub) return null;

  return { userId: sub, sessionId: sid };
}

export async function destroySession(env: Env, sessionId: string): Promise<void> {
  const record = await env.SESSIONS.get<{ userId: string }>(`session:${sessionId}`, 'json');
  await env.SESSIONS.delete(`session:${sessionId}`);
  if (record) await env.SESSIONS.delete(indexKey(record.userId, await sessionHandle(sessionId)));
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  device: string;
  current: boolean;
}

interface IndexEntry {
  sessionId: string;
  createdAt: string;
  device: string;
}

async function indexEntries(env: Env, userId: string): Promise<{ handle: string; entry: IndexEntry }[]> {
  const prefix = `usess:${userId}:`;
  const found: { handle: string; entry: IndexEntry }[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.SESSIONS.list({ prefix, cursor });
    for (const key of page.keys) {
      const entry = await env.SESSIONS.get<IndexEntry>(key.name, 'json');
      if (entry) found.push({ handle: key.name.slice(prefix.length), entry });
    }
    cursor = page.list_complete ? undefined : (page as { cursor?: string }).cursor;
  } while (cursor);
  return found;
}

/** The user's active sessions, newest first. */
export async function listSessions(
  env: Env,
  userId: string,
  currentSessionId: string,
): Promise<SessionInfo[]> {
  const currentHandle = await sessionHandle(currentSessionId);
  return (await indexEntries(env, userId))
    .map(({ handle, entry }) => ({
      id: handle,
      createdAt: entry.createdAt,
      device: entry.device,
      current: handle === currentHandle,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Revokes one session by its public handle. Returns false when the user has no such session. */
export async function revokeSessionByHandle(env: Env, userId: string, handle: string): Promise<boolean> {
  const entry = await env.SESSIONS.get<IndexEntry>(indexKey(userId, handle), 'json');
  if (!entry) return false;
  await destroySession(env, entry.sessionId);
  await env.SESSIONS.delete(indexKey(userId, handle));
  return true;
}

/** Signs the user out everywhere (optionally keeping the current session). Returns how many were revoked. */
export async function destroyAllSessions(
  env: Env,
  userId: string,
  exceptSessionId?: string,
): Promise<number> {
  const keep = exceptSessionId ? await sessionHandle(exceptSessionId) : null;
  let count = 0;
  for (const { handle, entry } of await indexEntries(env, userId)) {
    if (handle === keep) continue;
    await destroySession(env, entry.sessionId);
    await env.SESSIONS.delete(indexKey(userId, handle));
    count += 1;
  }
  return count;
}
