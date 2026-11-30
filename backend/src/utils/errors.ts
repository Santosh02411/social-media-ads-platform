import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Throw an AppError anywhere in a handler; the global error handler turns it into
 * `{ error, code?, details? }` with the right status. No per-route try/catch needed.
 */
export class AppError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, message, 'BAD_REQUEST', details);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, message, 'UNAUTHORIZED');
export const forbidden = (message: string) => new AppError(403, message, 'FORBIDDEN');
/** Also used for "exists but belongs to someone else", so ids cannot be probed. */
export const notFound = (what: string) => new AppError(404, `${what} not found`, 'NOT_FOUND');
export const conflict = (message: string) => new AppError(409, message, 'CONFLICT');
export const tooManyRequests = (message = 'Too many requests. Please try again later.') =>
  new AppError(429, message, 'RATE_LIMITED');
export const validationFailed = (details: unknown) =>
  new AppError(400, 'Validation failed', 'VALIDATION_ERROR', details);
