import type { AppContext } from '../types';

/**
 * Runs work after the response is sent (Workers: waitUntil), so the answer does not wait for it and its
 * duration cannot leak information (e.g. whether an account exists). Failures are logged, never thrown.
 */
export function runInBackground(c: AppContext, work: Promise<unknown>): void {
  const safe = work.catch((error) => console.error('Background task failed:', (error as Error)?.message));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No execution context (unit tests): the promise simply runs on its own
    void safe;
  }
}
