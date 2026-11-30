import { afterEach, describe, expect, it } from 'vitest';
import { PlatformError, extractErrorMessage, httpRequest } from '../../src/adapters/http';
import { json, mockFetch } from './helpers';

let restore = () => {};
afterEach(() => restore());
const install = (respond: Parameters<typeof mockFetch>[0]) => {
  const mock = mockFetch(respond);
  restore = mock.restore;
  return mock.requests;
};

describe('httpRequest', () => {
  it('sends JSON, merges query params (skipping undefined) and returns parsed JSON', async () => {
    const requests = install(() => json({ ok: true }));
    const result = await httpRequest('https://api.example.com/x', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret' },
      query: { a: 1, b: undefined, c: null, d: 'x y' },
      json: { hello: 'world' },
    });
    expect(result).toEqual({ ok: true });
    expect(requests[0].url.search).toBe('?a=1&d=x+y');
    expect(requests[0].headers.get('content-type')).toBe('application/json');
    expect(requests[0].headers.get('authorization')).toBe('Bearer secret');
    expect(requests[0].body).toEqual({ hello: 'world' });
  });

  it('sends form bodies', async () => {
    const requests = install(() => json({}));
    await httpRequest('https://api.example.com/token', {
      method: 'POST',
      form: { grant_type: 'refresh_token' },
    });
    expect(requests[0].body).toEqual({ grant_type: 'refresh_token' });
  });

  it('classifies HTTP errors: 429/5xx retryable, 401 auth, 400 permanent', async () => {
    const statuses: Record<string, Response> = {
      '/429': json({ error: { message: 'slow down' } }, 429, { 'Retry-After': '7' }),
      '/500': json({ error: { message: 'boom' } }, 500),
      '/401': json({ error: { message: 'bad token' } }, 401),
      '/400': json({ error: { message: 'bad field' } }, 400),
    };
    install((req) => statuses[req.url.pathname]?.clone());

    const rate = await httpRequest('https://x.test/429').catch((e) => e as PlatformError);
    expect(rate).toBeInstanceOf(PlatformError);
    expect(rate).toMatchObject({
      retryable: true,
      code: 'RATE_LIMITED',
      retryAfter: 7,
      message: 'slow down',
    });

    expect(await httpRequest('https://x.test/500').catch((e) => e)).toMatchObject({ retryable: true });
    expect(await httpRequest('https://x.test/401').catch((e) => e)).toMatchObject({
      retryable: false,
      code: 'AUTH_FAILED',
    });
    expect(await httpRequest('https://x.test/400').catch((e) => e)).toMatchObject({
      retryable: false,
      code: 'PLATFORM_ERROR',
      message: 'bad field',
    });
  });

  it('survives non-JSON error pages', async () => {
    install(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await httpRequest('https://x.test/').catch((e) => e as PlatformError);
    expect(error).toMatchObject({ retryable: true, message: 'Platform returned HTTP 502' });
  });

  it('treats network failures and timeouts as retryable', async () => {
    install(() => {
      throw new TypeError('connection refused');
    });
    expect(await httpRequest('https://x.test/').catch((e) => e)).toMatchObject({
      retryable: true,
      code: 'NETWORK_ERROR',
    });
  });

  it('never leaks the token into the error message', async () => {
    install(() => json({ error: { message: 'Invalid OAuth access token' } }, 400));
    const error = await httpRequest('https://x.test/', {
      headers: { Authorization: 'Bearer TOP-SECRET-TOKEN' },
    }).catch((e) => e as Error);
    expect(error.message).not.toContain('TOP-SECRET-TOKEN');
  });
});

describe('extractErrorMessage', () => {
  it.each([
    [{ error: { message: 'meta style' } }, 'meta style'],
    [{ error: { error_user_msg: 'user msg', message: 'tech msg' } }, 'user msg'],
    [{ error: { details: [{ errors: [{ message: 'google style' }] }] } }, 'google style'],
    [{ error: 'plain string' }, 'plain string'],
    [{ message: 'tiktok style' }, 'tiktok style'],
    [null, ''],
    [{}, ''],
  ])('%j -> %s', (body, expected) => {
    expect(extractErrorMessage(body)).toBe(expected);
  });
});
