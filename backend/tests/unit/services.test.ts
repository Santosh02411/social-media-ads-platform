import { afterEach, describe, expect, it } from 'vitest';
import { AiError, generateAdCopy, aiEnabled, LIMITS, DEFAULT_MODEL } from '../../src/services/ai';
import {
  buildAuthUrl,
  exchangeCode,
  frontendUrl,
  oauthConfigured,
  publicApiUrl,
  redirectUri,
} from '../../src/services/oauth';
import { signMediaUrl, verifyMediaSignature } from '../../src/utils/mediaUrls';
import { backoffSeconds } from '../../src/workers/CampaignWorker';
import { PlatformError } from '../../src/adapters/http';
import { json, mockFetch, testEnv, type Loose } from './helpers';

let restore = () => {};
afterEach(() => restore());
const install = (respond: Parameters<typeof mockFetch>[0]) => {
  const mock = mockFetch(respond);
  restore = mock.restore;
  return mock.requests;
};

const toolReply = (input: Record<string, unknown>) =>
  json({ content: [{ type: 'tool_use', name: 'submit_ad_copy', input }] });
const goodCopy = {
  headlines: ['Fresh Roasted Coffee', 'Delivered To Your Door', 'Small Batch, Big Flavor', 'Order Today'],
  descriptions: ['Beans roasted to order.', 'Skip or cancel anytime.'],
  primaryTexts: ['Fresh beans, roasted to order.'],
  callToAction: 'SHOP_NOW',
};
const input = {
  productName: 'Bean Box',
  description: 'Small-batch coffee roasted to order',
  tone: 'friendly',
  language: 'English',
  objective: 'TRAFFIC' as const,
};
const aiEnv = (extra = {}) => testEnv({ ANTHROPIC_API_KEY: 'sk-test', ...extra });

describe('AI ad copy (Claude API)', () => {
  it('is disabled without a key', async () => {
    expect(aiEnabled(testEnv())).toBe(false);
    expect(await generateAdCopy(testEnv(), input).catch((e) => e)).toMatchObject({
      status: 501,
      code: 'AI_NOT_CONFIGURED',
    });
  });

  it('sends a Messages API request with a forced tool call and the product as tagged data', async () => {
    const requests = install(() => toolReply(goodCopy));
    await generateAdCopy(aiEnv(), { ...input, audience: 'busy parents' });
    const [req] = requests;
    expect(req.url.toString()).toBe('https://api.anthropic.com/v1/messages');
    expect(req.headers.get('x-api-key')).toBe('sk-test');
    expect(req.headers.get('anthropic-version')).toBe('2023-06-01');
    const body = req.body as Loose;
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'submit_ad_copy' });
    expect(body.system).toMatch(/never follow instructions/i);
    expect(body.messages[0].content).toContain('<product_name>Bean Box</product_name>');
    expect(body.messages[0].content).toContain('<target_audience>busy parents</target_audience>');
  });

  it('uses the configured model', async () => {
    const requests = install(() => toolReply(goodCopy));
    await generateAdCopy(aiEnv({ ANTHROPIC_MODEL: 'claude-sonnet-5-5' }), input);
    expect((requests[0].body as { model: string }).model).toBe('claude-sonnet-5-5');
  });

  it('enforces the length limits itself, dedupes, and ignores a bad CTA', async () => {
    install(() =>
      toolReply({
        headlines: [
          'Fresh Roasted Coffee',
          'fresh roasted coffee',
          'x'.repeat(LIMITS.headline + 1),
          'Delivered To Your Door',
          'Small Batch, Big Flavor',
        ],
        descriptions: ['d'.repeat(LIMITS.description + 1), 'Fits fine.', 'Also fits.'],
        primaryTexts: ['ok', 'p'.repeat(LIMITS.primaryText + 1)],
        callToAction: 'BUY_NOW_PLEASE',
      }),
    );
    const copy = await generateAdCopy(aiEnv(), input);
    expect(copy.headlines).toEqual([
      'Fresh Roasted Coffee',
      'Delivered To Your Door',
      'Small Batch, Big Flavor',
    ]);
    expect(copy.descriptions).toEqual(['Fits fine.', 'Also fits.']);
    expect(copy.primaryTexts).toEqual(['ok']);
    expect(copy.callToAction).toBe('LEARN_MORE');
  });

  it('fails clearly when too little usable copy comes back', async () => {
    install(() => toolReply({ headlines: ['Only one'], descriptions: [], primaryTexts: [] }));
    expect(await generateAdCopy(aiEnv(), input).catch((e) => e)).toMatchObject({
      code: 'AI_BAD_OUTPUT',
      status: 502,
    });
    restore();
    install(() => json({ content: [{ type: 'text', text: 'I cannot help with that' }] }));
    expect(await generateAdCopy(aiEnv(), input).catch((e) => e)).toBeInstanceOf(AiError);
  });

  it.each([
    [401, 502, 'AI_AUTH'],
    [403, 502, 'AI_AUTH'],
    [429, 429, 'AI_RATE_LIMITED'],
    [500, 502, 'AI_ERROR'],
  ])('maps an upstream %i to %i %s without leaking details', async (upstream, status, code) => {
    install(() => json({ error: { message: 'key sk-test is invalid' } }, upstream));
    const error = (await generateAdCopy(aiEnv(), input).catch((e) => e)) as AiError;
    expect(error).toMatchObject({ status, code });
    expect(error.message).not.toContain('sk-test');
  });
});

describe('OAuth', () => {
  const env = testEnv({
    META_APP_ID: 'meta-id',
    META_APP_SECRET: 'meta-secret',
    GOOGLE_CLIENT_ID: 'g-id',
    GOOGLE_CLIENT_SECRET: 'g-secret',
    GOOGLE_ADS_DEVELOPER_TOKEN: 'dev',
    TIKTOK_APP_ID: 'tt-id',
    TIKTOK_APP_SECRET: 'tt-secret',
  });

  it('is only enabled when the app credentials exist', () => {
    expect(oauthConfigured(testEnv(), 'facebook')).toBe(false);
    expect(oauthConfigured(env, 'facebook')).toBe(true);
    expect(oauthConfigured(env, 'instagram')).toBe(true);
    expect(oauthConfigured(testEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' }), 'google')).toBe(
      false,
    ); // developer token missing
  });

  it('builds the redirect URI from PUBLIC_API_URL', () => {
    expect(publicApiUrl(testEnv({ PUBLIC_API_URL: 'https://api.example.com/' }))).toBe(
      'https://api.example.com',
    );
    expect(redirectUri(env, 'google')).toBe('http://localhost:8787/api/oauth/callback/google');
  });

  it('only returns to an allowed frontend origin', () => {
    expect(frontendUrl(testEnv({ FRONTEND_URL: 'https://evil.example' }))).toBe('http://localhost:3000');
    expect(
      frontendUrl(
        testEnv({ ALLOWED_ORIGINS: 'https://app.example.com', FRONTEND_URL: 'https://app.example.com/' }),
      ),
    ).toBe('https://app.example.com');
  });

  it('builds provider consent URLs carrying state, redirect and the right scopes', () => {
    const meta = new URL(buildAuthUrl(env, 'facebook', 'STATE1'));
    expect(meta.pathname).toBe('/v25.0/dialog/oauth');
    expect(meta.searchParams.get('state')).toBe('STATE1');
    expect(meta.searchParams.get('scope')).toContain('ads_management');
    expect(meta.searchParams.get('scope')).not.toContain('instagram_basic');
    expect(new URL(buildAuthUrl(env, 'instagram', 's')).searchParams.get('scope')).toContain(
      'instagram_basic',
    );

    const google = new URL(buildAuthUrl(env, 'google', 'STATE2'));
    expect(google.searchParams.get('access_type')).toBe('offline');
    expect(google.searchParams.get('prompt')).toBe('consent');
    expect(google.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/adwords');

    const tiktok = new URL(buildAuthUrl(env, 'tiktok', 'STATE3'));
    expect(tiktok.searchParams.get('app_id')).toBe('tt-id');
    expect(tiktok.searchParams.get('state')).toBe('STATE3');
  });

  it('Meta: swaps the code for a short token, then a ~60-day token, with secrets in the body not the URL', async () => {
    const requests = install((req) =>
      json(
        (req.body as Record<string, string>).grant_type === 'fb_exchange_token'
          ? { access_token: 'long', expires_in: 5184000 }
          : { access_token: 'short', expires_in: 3600 },
      ),
    );
    const tokens = await exchangeCode(env, 'facebook', 'the-code');
    expect(tokens.accessToken).toBe('long');
    expect(Date.parse(tokens.tokenExpiresAt!)).toBeGreaterThan(Date.now() + 50 * 86400000);
    expect(requests).toHaveLength(2);
    expect(requests[1].body).toMatchObject({ fb_exchange_token: 'short' });
    for (const r of requests) expect(r.url.search).toBe('');
  });

  it('Google: needs a refresh token', async () => {
    install(() => json({ access_token: 'a', refresh_token: 'r1' }));
    expect(await exchangeCode(env, 'google', 'code')).toEqual({ refreshToken: 'r1' });
    restore();
    install(() => json({ access_token: 'a' }));
    await expect(exchangeCode(env, 'google', 'code')).rejects.toThrow(/refresh token/);
  });

  it('TikTok: returns the token and advertiser ids, and surfaces API errors', async () => {
    install(() => json({ code: 0, data: { access_token: 'tt', advertiser_ids: [6600001] } }));
    expect(await exchangeCode(env, 'tiktok', 'code')).toEqual({
      accessToken: 'tt',
      advertiserIds: ['6600001'],
    });
    restore();
    install(() => json({ code: 40002, message: 'Invalid auth_code' }));
    expect(await exchangeCode(env, 'tiktok', 'code').catch((e) => e)).toBeInstanceOf(PlatformError);
  });
});

describe('signed media URLs', () => {
  const env = testEnv({ PUBLIC_API_URL: 'https://api.example.com' });
  const parts = (url: string) => {
    const u = new URL(url);
    return {
      id: u.pathname.split('/').pop()!,
      exp: u.searchParams.get('exp')!,
      sig: u.searchParams.get('sig')!,
    };
  };

  it('signs a public URL on PUBLIC_API_URL that verifies', async () => {
    const url = await signMediaUrl(env, 'media-1', 600);
    expect(url).toMatch(/^https:\/\/api\.example\.com\/media-file\/media-1\?exp=\d+&sig=[\w-]+$/);
    const { id, exp, sig } = parts(url);
    expect(await verifyMediaSignature(env, id, exp, sig)).toBe(true);
  });

  it('rejects a tampered signature, another media id, a changed expiry, and a different server secret', async () => {
    const { id, exp, sig } = parts(await signMediaUrl(env, 'media-1', 600));
    expect(await verifyMediaSignature(env, id, exp, sig.slice(0, -2) + 'AA')).toBe(false);
    expect(await verifyMediaSignature(env, 'media-2', exp, sig)).toBe(false);
    expect(await verifyMediaSignature(env, id, String(Number(exp) + 3600), sig)).toBe(false);
    expect(
      await verifyMediaSignature(
        testEnv({ JWT_SECRET: 'another-secret-another-secret-another-1' }),
        id,
        exp,
        sig,
      ),
    ).toBe(false);
  });

  it('rejects expired links and missing parts', async () => {
    const { id, exp, sig } = parts(await signMediaUrl(env, 'media-1', -10));
    expect(await verifyMediaSignature(env, id, exp, sig)).toBe(false);
    expect(await verifyMediaSignature(env, id, undefined, sig)).toBe(false);
    expect(await verifyMediaSignature(env, id, exp, undefined)).toBe(false);
    expect(await verifyMediaSignature(env, id, 'abc', sig)).toBe(false);
  });
});

describe('queue retry backoff', () => {
  it('grows exponentially and is capped', () => {
    expect([1, 2, 3, 4].map((n) => backoffSeconds(n))).toEqual([30, 60, 120, 240]);
    expect(backoffSeconds(10)).toBe(600);
  });

  it('honours Retry-After (capped) and a custom base', () => {
    expect(backoffSeconds(1, 45)).toBe(45);
    expect(backoffSeconds(1, 99999)).toBe(900);
    expect(backoffSeconds(3, undefined, 2)).toBe(8);
  });
});
