import { describe, expect, it } from 'vitest';
import { consumeToken, issueToken, passwordFingerprint } from '../../src/utils/tokens';
import { fakeKv, testEnv } from './helpers';

const payload = { userId: 'u1', email: 'a@example.com' };

describe('e-mailed link tokens', () => {
  it('issues a 64-hex token and stores only its hash (a leaked store cannot be used to take over accounts)', async () => {
    const env = testEnv();
    const raw = await issueToken(env, 'reset', payload);
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
    const kv = env.SESSIONS as unknown as { store: Map<string, string> };
    const [key] = [...kv.store.keys()];
    expect(key.startsWith('tok:reset:')).toBe(true);
    expect(key).not.toContain(raw);
    expect([...kv.store.values()].join()).not.toContain(raw);
  });

  it('returns the payload once and burns the token', async () => {
    const env = testEnv();
    const raw = await issueToken(env, 'verify', payload);
    expect(await consumeToken(env, 'verify', raw)).toEqual(payload);
    expect(await consumeToken(env, 'verify', raw)).toBeNull();
  });

  it('keeps kinds apart: a reset token cannot verify an address (or the other way round)', async () => {
    const env = testEnv();
    const raw = await issueToken(env, 'reset', payload);
    expect(await consumeToken(env, 'verify', raw)).toBeNull();
    expect(await consumeToken(env, 'reset', raw)).toEqual(payload);
  });

  it('rejects unknown and malformed tokens without touching the store', async () => {
    const env = testEnv({ SESSIONS: fakeKv() });
    expect(await consumeToken(env, 'reset', '0'.repeat(64))).toBeNull();
    for (const bad of ['', 'short', 'z'.repeat(64), '0'.repeat(63), `${'0'.repeat(64)}0`, "' OR 1=1 --"]) {
      expect(await consumeToken(env, 'reset', bad)).toBeNull();
    }
  });

  it('expires reset links after 1 hour and verification links after 7 days', async () => {
    const env = testEnv();
    await issueToken(env, 'reset', payload);
    await issueToken(env, 'verify', payload);
    const ttls = (env.SESSIONS as unknown as { ttls: Map<string, number> }).ttls;
    const byKind = Object.fromEntries([...ttls].map(([key, ttl]) => [key.split(':')[1], ttl]));
    expect(byKind).toEqual({ reset: 3600, verify: 604800 });
  });

  it('password fingerprints are stable, short and change with the password', async () => {
    const a = await passwordFingerprint('$2a$12$abc');
    expect(a).toBe(await passwordFingerprint('$2a$12$abc'));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toBe(await passwordFingerprint('$2a$12$abd'));
  });
});
