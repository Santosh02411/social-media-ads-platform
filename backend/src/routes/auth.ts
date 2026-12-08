import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import type { AppEnv } from '../types';
import { User, DUMMY_HASH } from '../models/User';
import { Log } from '../models/Log';
import { authMiddleware } from '../middleware/auth';
import {
  appLink,
  emailEnabled,
  passwordResetEmail,
  sendEmail,
  verificationEmail,
  verifiedEmailRequired,
} from '../services/email';
import { consumeToken, issueToken, passwordFingerprint } from '../utils/tokens';
import { runInBackground } from '../utils/background';
import { isProduction } from '../utils/config';
import { bodyOf, validateJson } from '../middleware/validate';
import {
  rateLimit,
  allowEvent,
  isLoginLocked,
  recordFailedLogin,
  clearFailedLogins,
  LOGIN_LOCK_SECONDS,
} from '../middleware/rateLimit';
import {
  createSession,
  readSession,
  destroySession,
  destroyAllSessions,
  listSessions,
  revokeSessionByHandle,
  clearSessionCookie,
} from '../utils/session';
import { AppError, badRequest, conflict, notFound, tooManyRequests, unauthorized } from '../utils/errors';
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  profileSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../validation/schemas';

const auth = new Hono<AppEnv>();

const publicUser = (user: {
  id: string;
  email: string;
  name: string | null;
  email_verified_at: string | null;
}) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  emailVerified: Boolean(user.email_verified_at),
});

// What this server can do, so the UI only offers flows that work (public)
auth.get('/capabilities', (c) =>
  c.json({
    email: emailEnabled(c.env),
    passwordReset: emailEnabled(c.env),
    emailVerificationRequired: verifiedEmailRequired(c.env),
    // Sandbox only: where the mail the app "sent" can be read (the mock provider's inbox page)
    sandboxInbox:
      !isProduction(c.env) && c.env.EMAIL_API_BASE
        ? new URL('/inbox', c.env.EMAIL_API_BASE).toString()
        : null,
  }),
);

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

    // Ask the new user to confirm the address (in the background: sign-up must not wait for the mail provider)
    if (emailEnabled(c.env)) {
      runInBackground(
        c,
        (async () => {
          const token = await issueToken(c.env, 'verify', { userId: created.id, email: created.email });
          await sendEmail(
            c.env,
            verificationEmail(created.email, appLink(c.env, '/verify-email', { token })),
          );
        })(),
      );
    }

    return c.json({ user: { ...created, emailVerified: false } }, 201);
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

    return c.json({ user: publicUser(found) });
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
  return c.json({ user: publicUser(user) });
});

// Rotate the session: new id + fresh expiry, old one revoked.
auth.post('/refresh', authMiddleware, async (c) => {
  const user = await new User(c.env.DB).findById(c.get('userId'));
  if (!user) throw unauthorized();

  await destroySession(c.env, c.get('sessionId'));
  await createSession(c, user);
  return c.json({ message: 'Session refreshed' });
});

/* ---------------------------------------------------------------- password reset + verification */

const NOT_CONFIGURED = () =>
  new AppError(501, 'Email is not set up on this server, so this is not available.', 'EMAIL_NOT_CONFIGURED');

// Always answers 202 with the same text, whether or not the address has an account
auth.post(
  '/forgot-password',
  rateLimit({ name: 'forgot', limit: 5, windowSeconds: 60 * 60 }),
  validateJson(forgotPasswordSchema),
  async (c) => {
    if (!emailEnabled(c.env)) throw NOT_CONFIGURED();
    const { email } = bodyOf(c, forgotPasswordSchema);
    const answer = () =>
      c.json({ message: 'If an account exists for that address, a reset link is on its way.' }, 202);

    // Per address too, so this endpoint cannot be used to flood one person's inbox
    if (!(await allowEvent(c.env, 'forgot-email', email, 3, 60 * 60))) return answer();

    const user = await new User(c.env.DB).findByEmail(email);
    if (user) {
      runInBackground(
        c,
        (async () => {
          const token = await issueToken(c.env, 'reset', {
            userId: user.id,
            email: user.email,
            ph: await passwordFingerprint(user.password_hash),
          });
          await sendEmail(
            c.env,
            passwordResetEmail(user.email, appLink(c.env, '/reset-password', { token })),
          );
          await new Log(c.env.DB).info('Password reset requested', {}, user.id);
        })(),
      );
    }
    return answer();
  },
);

auth.post(
  '/reset-password',
  rateLimit({ name: 'reset', limit: 10, windowSeconds: 60 * 60 }),
  validateJson(resetPasswordSchema),
  async (c) => {
    const { token, password } = bodyOf(c, resetPasswordSchema);
    const info = await consumeToken(c.env, 'reset', token);
    const users = new User(c.env.DB);
    const user = info ? await users.findByIdWithHash(info.userId) : null;

    // The link also dies once the password has changed since it was issued
    if (!info || !user || info.ph !== (await passwordFingerprint(user.password_hash))) {
      throw new AppError(
        400,
        'This reset link is invalid or has expired. Request a new one.',
        'INVALID_TOKEN',
      );
    }

    await users.setPassword(user.id, password);
    await users.markEmailVerified(user.id); // opening the e-mailed link proves control of the address
    await destroyAllSessions(c.env, user.id); // anyone who had the old password is signed out
    await clearFailedLogins(c.env, user.email);
    await new Log(c.env.DB).info('Password reset completed', {}, user.id);
    return c.json({ message: 'Password updated. You can sign in now.' });
  },
);

auth.post(
  '/verify-email',
  rateLimit({ name: 'verify', limit: 20, windowSeconds: 60 * 60 }),
  validateJson(verifyEmailSchema),
  async (c) => {
    const info = await consumeToken(c.env, 'verify', bodyOf(c, verifyEmailSchema).token);
    const users = new User(c.env.DB);
    const user = info ? await users.findById(info.userId) : null;
    if (!info || !user || user.email.toLowerCase() !== info.email.toLowerCase()) {
      throw new AppError(
        400,
        'This confirmation link is invalid or has expired. Request a new one in Settings.',
        'INVALID_TOKEN',
      );
    }
    await users.markEmailVerified(user.id);
    await new Log(c.env.DB).info('Email verified', {}, user.id);
    return c.json({ verified: true });
  },
);

auth.post(
  '/resend-verification',
  authMiddleware,
  rateLimit({ name: 'resend-verification', limit: 3, windowSeconds: 60 * 60, by: (c) => c.get('userId') }),
  async (c) => {
    if (!emailEnabled(c.env)) throw NOT_CONFIGURED();
    const user = await new User(c.env.DB).findById(c.get('userId'));
    if (!user) throw unauthorized();
    if (user.email_verified_at) return c.json({ alreadyVerified: true });

    const token = await issueToken(c.env, 'verify', { userId: user.id, email: user.email });
    await sendEmail(c.env, verificationEmail(user.email, appLink(c.env, '/verify-email', { token })));
    return c.json({ message: 'Confirmation email sent.' }, 202);
  },
);

/* --------------------------------------------------------------------------------- account */

auth.put('/profile', authMiddleware, validateJson(profileSchema), async (c) => {
  const user = await new User(c.env.DB).update(c.get('userId'), { name: bodyOf(c, profileSchema).name });
  if (!user) throw unauthorized();
  return c.json({ user: publicUser(user) });
});

auth.post(
  '/change-password',
  authMiddleware,
  rateLimit({ name: 'change-password', limit: 10, windowSeconds: 60 * 60, by: (c) => c.get('userId') }),
  validateJson(changePasswordSchema),
  async (c) => {
    const { currentPassword, newPassword } = bodyOf(c, changePasswordSchema);
    const users = new User(c.env.DB);
    const user = await users.findByIdWithHash(c.get('userId'));
    if (!user) throw unauthorized();

    if (!(await users.verifyPassword(user, currentPassword))) {
      throw new AppError(403, 'Your current password is incorrect.', 'WRONG_PASSWORD');
    }
    if (currentPassword === newPassword)
      throw badRequest('Choose a password different from the current one.');

    await users.setPassword(user.id, newPassword);
    const signedOut = await destroyAllSessions(c.env, user.id, c.get('sessionId')); // keep this device
    await new Log(c.env.DB).info('Password changed', { otherSessionsSignedOut: signedOut }, user.id);
    return c.json({ message: 'Password changed.', signedOutElsewhere: signedOut });
  },
);

auth.get('/sessions', authMiddleware, async (c) => {
  return c.json({ sessions: await listSessions(c.env, c.get('userId'), c.get('sessionId')) });
});

auth.delete('/sessions/:id', authMiddleware, async (c) => {
  const revoked = await revokeSessionByHandle(c.env, c.get('userId'), c.req.param('id') ?? '');
  if (!revoked) throw notFound('Session');
  return c.json({ message: 'Session signed out.' });
});

// Signs the account out on every device, this one included
auth.post('/logout-all', authMiddleware, async (c) => {
  const count = await destroyAllSessions(c.env, c.get('userId'));
  clearSessionCookie(c);
  await new Log(c.env.DB).info('Signed out everywhere', { sessions: count }, c.get('userId'));
  return c.json({ message: 'Signed out everywhere.', sessions: count });
});

// Deletes the account and everything it owns
auth.delete(
  '/account',
  authMiddleware,
  rateLimit({ name: 'delete-account', limit: 5, windowSeconds: 60 * 60, by: (c) => c.get('userId') }),
  validateJson(deleteAccountSchema),
  async (c) => {
    const userId = c.get('userId');
    const users = new User(c.env.DB);
    const user = await users.findByIdWithHash(userId);
    if (!user) throw unauthorized();

    if (!(await users.verifyPassword(user, bodyOf(c, deleteAccountSchema).password))) {
      throw new AppError(403, 'Password is incorrect.', 'WRONG_PASSWORD');
    }

    // Deleting the records would orphan ads that keep spending money on the platforms
    const running = await c.env.DB.prepare(
      `SELECT COUNT(*) AS n FROM campaigns WHERE user_id = ? AND status IN ('active', 'publishing')`,
    )
      .bind(userId)
      .first<{ n: number }>();
    if (running?.n) {
      throw conflict(
        'Pause your running campaigns first. Deleting the account would leave their ads running and spending on the platforms.',
      );
    }

    // Files first (the rows that point at them vanish with the user), then logs (they only SET NULL), then the user
    const { results: files } = await c.env.DB.prepare('SELECT r2_key FROM media WHERE user_id = ?')
      .bind(userId)
      .all<{ r2_key: string }>();
    for (let i = 0; i < files.length; i += 500) {
      await c.env.MEDIA_BUCKET.delete(files.slice(i, i + 500).map((f) => f.r2_key));
    }
    await c.env.DB.prepare('DELETE FROM logs WHERE user_id = ?').bind(userId).run();
    await users.delete(userId);
    await destroyAllSessions(c.env, userId);
    clearSessionCookie(c);
    return c.json({ message: 'Your account and its data were deleted.' });
  },
);

export { auth as authRoutes };
