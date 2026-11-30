import { describe, expect, it } from 'vitest';
import { decryptJson, encryptJson, isEncrypted, randomHex, sha256Hex } from '../../src/utils/crypto';
import { TEST_ENCRYPTION_KEY } from './helpers';

describe('credential encryption (AES-256-GCM)', () => {
  const secret = { accessToken: 'EAAB-super-secret', accountId: '123' };

  it('round-trips a value and never stores it in the clear', async () => {
    const stored = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'platform-1');
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain('EAAB-super-secret');
    expect(await decryptJson(TEST_ENCRYPTION_KEY, stored, 'platform-1')).toEqual(secret);
  });

  it('uses a fresh IV every time (same input, different ciphertext)', async () => {
    const a = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'p');
    const b = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'p');
    expect(a).not.toBe(b);
  });

  it('binds the ciphertext to its row: copying it to another platform id fails', async () => {
    const stored = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'platform-1');
    await expect(decryptJson(TEST_ENCRYPTION_KEY, stored, 'platform-2')).rejects.toThrow();
  });

  it('detects tampering', async () => {
    const stored = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'p');
    const flipped = stored.slice(0, -4) + (stored.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await expect(decryptJson(TEST_ENCRYPTION_KEY, flipped, 'p')).rejects.toThrow();
  });

  it('fails with a different key', async () => {
    const stored = await encryptJson(TEST_ENCRYPTION_KEY, secret, 'p');
    const otherKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
    await expect(decryptJson(otherKey, stored, 'p')).rejects.toThrow();
  });

  it('rejects a key that is not 32 bytes, or missing', async () => {
    await expect(encryptJson(btoa('short'), secret)).rejects.toThrow(/32 bytes/);
    await expect(encryptJson(undefined, secret)).rejects.toThrow(/not configured/);
  });

  it('still reads legacy plaintext JSON, so old rows can be re-saved encrypted', async () => {
    expect(isEncrypted('{"a":1}')).toBe(false);
    expect(await decryptJson(TEST_ENCRYPTION_KEY, '{"a":1}')).toEqual({ a: 1 });
    expect(await decryptJson(TEST_ENCRYPTION_KEY, null)).toEqual({});
  });
});

describe('hash and random helpers', () => {
  it('sha256Hex matches the known test vector', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('randomHex has the right length and is not constant', () => {
    expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
    expect(randomHex(16)).not.toBe(randomHex(16));
  });
});
