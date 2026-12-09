/**
 * Single-use, expiring tokens for e-mailed links (password reset, email verification).
 * Only a SHA-256 of the token is stored (in KV), so a leak of the store cannot be used to reset accounts.
 */
import type { Env } from '../types';
import { randomHex, sha256Hex } from './crypto';

export type TokenKind = 'reset' | 'verify';

const TTL_SECONDS: Record<TokenKind, number> = { reset: 60 * 60, verify: 7 * 24 * 60 * 60 };

export interface TokenPayload {
  userId: string;
  email: string;
  /** Fingerprint of the password hash at issue time: a reset link dies as soon as the password changes. */
  ph?: string;
}

const keyFor = async (kind: TokenKind, raw: string) => `tok:${kind}:${await sha256Hex(raw)}`;

export const passwordFingerprint = async (passwordHash: string) =>
  (await sha256Hex(passwordHash)).slice(0, 16);

export async function issueToken(env: Env, kind: TokenKind, payload: TokenPayload): Promise<string> {
  const raw = randomHex(32);
  await env.SESSIONS.put(await keyFor(kind, raw), JSON.stringify(payload), {
    expirationTtl: TTL_SECONDS[kind],
  });
  return raw;
}

/** Returns the payload and burns the token, or null when it is unknown, used or expired. */
export async function consumeToken(env: Env, kind: TokenKind, raw: string): Promise<TokenPayload | null> {
  if (!/^[0-9a-f]{64}$/.test(raw)) return null;
  const key = await keyFor(kind, raw);
  const payload = await env.SESSIONS.get<TokenPayload>(key, 'json');
  if (!payload) return null;
  await env.SESSIONS.delete(key);
  return payload;
}
