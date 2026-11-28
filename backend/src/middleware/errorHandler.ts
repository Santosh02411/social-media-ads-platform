import type { ErrorHandler, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv } from '../types';
import { PlatformError } from '../adapters/http';
import { getConfigProblems, isProduction } from '../utils/config';
import { AppError } from '../utils/errors';

/**
 * Registered with app.onError(): the single place where errors become responses, so
 * routes just throw (AppError, PlatformError, anything) and need no try/catch.
 * Internal messages are only exposed outside production.
 */
export const errorHandler: ErrorHandler<AppEnv> = (error, c) => {
  if (error instanceof AppError) {
    return c.json(
      {
        error: error.message,
        ...(error.code ? { code: error.code } : {}),
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
      error.status,
    );
  }

  // A platform (Meta, Google, TikTok) refused or failed: 502 if it is worth retrying, else 400
  if (error instanceof PlatformError) {
    return c.json({ error: error.message, code: error.code }, error.retryable ? 502 : 400);
  }

  if (error instanceof HTTPException) return error.getResponse();

  console.error('Unhandled error:', error);
  return c.json(
    { error: 'Internal Server Error', ...(isProduction(c.env) ? {} : { message: error.message }) },
    500,
  );
};

/** Refuses to serve requests when required secrets are missing or malformed. */
export const configGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const problems = getConfigProblems(c.env);
  if (problems.length > 0) {
    console.error('Server misconfigured:', problems.join('; '));
    return c.json({ error: 'Server is not configured correctly' }, 500);
  }
  return next();
};
