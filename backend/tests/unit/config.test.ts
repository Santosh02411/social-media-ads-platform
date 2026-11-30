import { describe, expect, it } from 'vitest';
import { getAllowedOrigins, getConfigProblems, isProduction } from '../../src/utils/config';
import { getEndpoints, isSandbox } from '../../src/adapters/endpoints';
import { testEnv } from './helpers';

describe('allowed origins', () => {
  it('falls back to localhost in development', () => {
    expect(getAllowedOrigins(testEnv())).toContain('http://localhost:3000');
  });

  it('has NO fallback in production, so a missing value blocks browsers instead of allowing all', () => {
    expect(getAllowedOrigins(testEnv({ ENVIRONMENT: 'production' }))).toEqual([]);
  });

  it('parses a comma-separated list, trimming spaces and trailing slashes', () => {
    const env = testEnv({ ALLOWED_ORIGINS: ' https://a.example.com/ , https://b.example.com' });
    expect(getAllowedOrigins(env)).toEqual(['https://a.example.com', 'https://b.example.com']);
  });
});

describe('configuration problems (the server refuses to run misconfigured)', () => {
  it('is clean for a valid environment', () => {
    expect(getConfigProblems(testEnv())).toEqual([]);
  });

  it('flags a short JWT secret and a bad encryption key', () => {
    const problems = getConfigProblems(testEnv({ JWT_SECRET: 'short', ENCRYPTION_KEY: 'not-base64!!' }));
    expect(problems).toHaveLength(2);
  });

  it('requires ALLOWED_ORIGINS in production', () => {
    const problems = getConfigProblems(testEnv({ ENVIRONMENT: 'production' }));
    expect(problems.join()).toMatch(/ALLOWED_ORIGINS/);
    expect(isProduction(testEnv({ ENVIRONMENT: 'production' }))).toBe(true);
  });
});

describe('platform endpoints', () => {
  it('defaults to the real services', () => {
    const ep = getEndpoints(testEnv());
    expect(ep.metaGraph).toBe('https://graph.facebook.com');
    expect(ep.googleAds).toBe('https://googleads.googleapis.com');
    expect(ep.tiktok).toBe('https://business-api.tiktok.com/open_api/v1.3');
    expect(isSandbox(testEnv())).toBe(false);
  });

  it('honours sandbox overrides in development', () => {
    const env = testEnv({ META_GRAPH_BASE: 'http://localhost:9100/meta/' });
    expect(getEndpoints(env).metaGraph).toBe('http://localhost:9100/meta');
    expect(isSandbox(env)).toBe(true);
  });

  it('IGNORES overrides in production so real tokens can never be sent elsewhere', () => {
    const env = testEnv({
      ENVIRONMENT: 'production',
      META_GRAPH_BASE: 'https://evil.example',
      TIKTOK_API_BASE: 'https://evil.example',
    });
    expect(getEndpoints(env).metaGraph).toBe('https://graph.facebook.com');
    expect(getEndpoints(env).tiktok).toBe('https://business-api.tiktok.com/open_api/v1.3');
    expect(isSandbox(env)).toBe(false);
  });
});
