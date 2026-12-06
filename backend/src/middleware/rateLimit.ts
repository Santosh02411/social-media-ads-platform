import type { MiddlewareHandler } from 'hono';
import type { AppContext, AppEnv, Env } from '../types';
import { sha256Hex } from '../utils/crypto';
import { tooManyRequests } from '../utils/errors';

const clientIp = (c: AppContext) => c.req.header('CF-Connecting-IP') || 'local';

interface RateLimitOptions {
  name: string;
  limit: number;
  windowSeconds: number;
  /** What to count per. Defaults to the client IP. */
  by?: (c: AppContext) => string;
}

/**
 * Fixed-window rate limiter backed by Workers KV (the SESSIONS namespace).
 * NOTE: KV is eventually consistent and not atomic, so this is a good
 * brute-force speed bump, not an exact limiter. For hard guarantees in
 * production add a Cloudflare WAF rate-limiting rule on /api/auth/*.
 */
export function rateLimit({ name, limit, windowSeconds, by }: RateLimitOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const now = Date.now();
    const windowId = Math.floor(now / (windowSeconds * 1000));
    const key = `rl:${name}:${by ? by(c) : clientIp(c)}:${windowId}`;

    const current = parseInt((await c.env.SESSIONS.get(key)) || '0', 10);
    if (current >= limit) {
      const retryAfter = windowSeconds - (Math.floor(now / 1000) % windowSeconds);
      c.header('Retry-After', String(retryAfter));
      throw tooManyRequests();
    }

    await c.env.SESSIONS.put(key, String(current + 1), { expirationTtl: Math.max(60, windowSeconds) });
    return next();
  };
}

/**
 * Counts one event for `id` (hashed, so addresses never appear in KV keys) and says whether it is still
 * within `limit` per `windowSeconds`. Used to stop an endpoint being aimed at one person's inbox.
 */
export async function allowEvent(
  env: Env,
  name: string,
  id: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const key = `rl:${name}:${await sha256Hex(id.toLowerCase())}`;
  const current = parseInt((await env.SESSIONS.get(key)) || '0', 10);
  if (current >= limit) return false;
  await env.SESSIONS.put(key, String(current + 1), { expirationTtl: Math.max(60, windowSeconds) });
  return true;
}

/* ---- per-account failed-login lockout (so botnets rotating IPs still get throttled) ---- */

const FAILED_LOGIN_LIMIT = 5;
export const LOGIN_LOCK_SECONDS = 15 * 60;

const failedKey = async (email: string) => `rl:login-fail:${await sha256Hex(email)}`;

export async function isLoginLocked(env: Env, email: string): Promise<boolean> {
  const count = parseInt((await env.SESSIONS.get(await failedKey(email))) || '0', 10);
  return count >= FAILED_LOGIN_LIMIT;
}

export async function recordFailedLogin(env: Env, email: string): Promise<void> {
  const key = await failedKey(email);
  const count = parseInt((await env.SESSIONS.get(key)) || '0', 10);
  await env.SESSIONS.put(key, String(count + 1), { expirationTtl: LOGIN_LOCK_SECONDS });
}

export async function clearFailedLogins(env: Env, email: string): Promise<void> {
  await env.SESSIONS.delete(await failedKey(email));
}
