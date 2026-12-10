import type { Env } from '../../src/types';

/** Minimal in-memory KV (the subset of KVNamespace the app uses), remembering each key's TTL. */
export function fakeKv() {
  const store = new Map<string, string>();
  const ttls = new Map<string, number | undefined>();
  const kv = {
    store,
    ttls,
    async get(key: string, type?: string) {
      const value = store.get(key);
      if (value === undefined) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }) {
      store.set(key, value);
      ttls.set(key, options?.expirationTtl);
    },
    async delete(key: string) {
      store.delete(key);
      ttls.delete(key);
    },
    async list({ prefix = '' }: { prefix?: string; cursor?: string } = {}) {
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true as const };
    },
  };
  return kv as typeof kv & KVNamespace;
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export const TEST_ENCRYPTION_KEY = b64(new Uint8Array(32).map((_, i) => i + 1));
export const TEST_JWT_SECRET = 'unit-test-jwt-secret-that-is-long-enough-123';

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    SESSIONS: fakeKv(),
    MEDIA_BUCKET: {} as R2Bucket,
    CAMPAIGN_QUEUE: {} as Queue<never>,
    JWT_SECRET: TEST_JWT_SECRET,
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    ...overrides,
  } as Env;
}

export interface RecordedRequest {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
}

type Responder = (req: RecordedRequest) => Response | Promise<Response> | undefined;

/** Replaces global fetch with a router; returns the recorded requests. Call restore() in afterEach. */
export function mockFetch(respond: Responder) {
  const original = globalThis.fetch;
  const requests: RecordedRequest[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const raw = init?.body;
    let body: unknown = raw;
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    } else if (raw instanceof URLSearchParams) {
      body = Object.fromEntries(raw);
    }
    const request = { url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body };
    requests.push(request);
    const response = await respond(request);
    if (!response) throw new Error(`Unexpected request: ${request.method} ${url}`);
    return response;
  }) as typeof fetch;

  return { requests, restore: () => (globalThis.fetch = original) };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/**
 * Recorded request bodies are third-party-shaped JSON that tests inspect deeply.
 * One documented escape hatch here keeps `any` out of the individual tests.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any;
