import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import type { AppEnv } from '../types';
import { User, DUMMY_HASH } from '../models/User';
import { Log } from '../models/Log';
import { authMiddleware } from '../middleware/auth';
import { bodyOf, validateJson } from '../middleware/validate';
import {
  rateLimit,
  isLoginLocked,
  recordFailedLogin,
  clearFailedLogins,
  LOGIN_LOCK_SECONDS,
} from '../middleware/rateLimit';
import { createSession, readSession, destroySession, clearSessionCookie } from '../utils/session';
import { conflict, tooManyRequests, unauthorized } from '../utils/errors';
import { loginSchema, registerSchema } from '../validation/schemas';

const auth = new Hono<AppEnv>();

// Register: no session is created; the user signs in afterwards.
auth.post(
  '/register',
  rateLimit({ name: 'register', limit: 5, windowSeconds: 60 * 60 }),
  validateJson(registerSchema),
  async (c) => {
    const { email, password, name } = bodyOf(c, registerSchema);
    const users = new User(c.env.DB);

    if (await users.findByEmail(email)) throw conflict('Email already exists');

    // A concurrent registration of the same email surfaces as the same 409 from User.create
    const created = await users.create({ email, password, name });
    await new Log(c.env.DB).info('User registered', { userId: created.id }, created.id);

    return c.json({ user: created }, 201);
  },
);

// Login: sets an httpOnly session cookie. The token is never put in the response body.
auth.post(
  '/login',
  rateLimit({ name: 'login', limit: 20, windowSeconds: 15 * 60 }),
  validateJson(loginSchema),
  async (c) => {
    const { email, password } = bodyOf(c, loginSchema);

    if (await isLoginLocked(c.env, email)) {
      c.header('Retry-After', String(LOGIN_LOCK_SECONDS));
      throw tooManyRequests('Too many failed attempts. Please try again later.');
    }

    const users = new User(c.env.DB);
    const found = await users.findByEmail(email);

    // Same work and same message whether or not the account exists
    let valid = false;
    if (found) {
      valid = await users.verifyPassword(found, password);
    } else {
      await bcrypt.compare(password, DUMMY_HASH);
    }

    if (!found || !valid) {
      await recordFailedLogin(c.env, email);
      throw unauthorized('Invalid email or password');
    }

    await clearFailedLogins(c.env, email);
    await createSession(c, found);
    await new Log(c.env.DB).info('User logged in', { userId: found.id }, found.id);

    return c.json({ user: { id: found.id, email: found.email, name: found.name } });
  },
);

// Logout: always clears the cookie; revokes the server-side session if there is one.
auth.post('/logout', async (c) => {
  const session = await readSession(c);
  if (session) {
    await destroySession(c.env, session.sessionId);
    await new Log(c.env.DB).info('User logged out', { userId: session.userId }, session.userId);
  }
  clearSessionCookie(c);
  return c.json({ message: 'Logged out successfully' });
});

// Current user (used by the frontend to find out whether it is signed in)
auth.get('/me', authMiddleware, async (c) => {
  const user = await new User(c.env.DB).findById(c.get('userId'));
  if (!user) {
    await destroySession(c.env, c.get('sessionId'));
    clearSessionCookie(c);
    throw unauthorized();
  }
  return c.json({ user: { id: user.id, email: user.email, name: user.name } });
});

// Rotate the session: new id + fresh expiry, old one revoked.
auth.post('/refresh', authMiddleware, async (c) => {
  const user = await new User(c.env.DB).findById(c.get('userId'));
  if (!user) throw unauthorized();

  await destroySession(c.env, c.get('sessionId'));
  await createSession(c, user);
  return c.json({ message: 'Session refreshed' });
});

export { auth as authRoutes };
