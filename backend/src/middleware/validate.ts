import type { MiddlewareHandler } from 'hono';
import type { ZodError, ZodTypeAny, z } from 'zod';
import type { AppEnv } from '../types';
import { badRequest, validationFailed } from '../utils/errors';

/** Formats zod issues into a small, client-friendly list. */
export const formatIssues = (error: ZodError) =>
  error.issues.map((issue) => ({ field: issue.path.join('.') || undefined, message: issue.message }));

/** Validates raw data against a schema; throws a 400 AppError with per-field details on failure. */
export function parseWith<S extends ZodTypeAny>(schema: S, raw: unknown): z.infer<S> {
  const result = schema.safeParse(raw);
  if (!result.success) throw validationFailed(formatIssues(result.error));
  return result.data;
}

/** Reads the JSON body of a request, or throws a 400. */
export async function readJson(c: { req: { json(): Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

/** Reads the JSON body, validates it, and exposes the clean result as c.get('body'). */
export const validateJson =
  (schema: ZodTypeAny): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    c.set('body', parseWith(schema, await readJson(c)));
    await next();
  };

/** Typed access to the body validated by validateJson(schema). */
export const bodyOf = <S extends ZodTypeAny>(c: { get(key: 'body'): unknown }, _schema: S): z.infer<S> =>
  c.get('body') as z.infer<S>;
