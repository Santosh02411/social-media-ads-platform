import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types';
import { readSession } from '../utils/session';
import { unauthorized } from '../utils/errors';

/**
 * Requires a valid session cookie. There is deliberately no fallback that
 * trusts an unverified token: anything that fails verification is a 401.
 */
export const authMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await readSession(c);
  if (!session) throw unauthorized();

  c.set('userId', session.userId);
  c.set('sessionId', session.sessionId);
  await next();
};
