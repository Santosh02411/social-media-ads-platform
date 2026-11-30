import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapterFactory } from '../../src/adapters/AdapterFactory';
import { FacebookAdapter } from '../../src/adapters/facebook/FacebookAdapter';
import { GoogleAdapter } from '../../src/adapters/google/GoogleAdapter';
import { InstagramAdapter } from '../../src/adapters/instagram/InstagramAdapter';
import { TikTokAdapter } from '../../src/adapters/tiktok/TikTokAdapter';
import { PlatformError } from '../../src/adapters/http';
import type { Ad, AdMedia, ExternalState } from '../../src/adapters/types';
import type { PlatformConfig, PlatformType } from '../../src/types';
import { json, mockFetch, testEnv, type Loose, type RecordedRequest } from './helpers';

let restore = () => {};
beforeEach(() => vi.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => {
  restore();
  vi.restoreAllMocks();
});
const install = (respond: Parameters<typeof mockFetch>[0]) => {
  const mock = mockFetch(respond);
  restore = mock.restore;
  return mock.requests;
};

const PNG = new Uint8Array([137, 80, 78, 71]);
const image: AdMedia = {
  id: 'img1',
  kind: 'image',
  mimeType: 'image/png',
  name: 'a.png',
  getBytes: async () => PNG.buffer,
  publicUrl: async () => 'https://api.example.com/media-file/img1?sig=x',
};
const video: AdMedia = {
  ...image,
  id: 'vid1',
  kind: 'video',
  mimeType: 'video/mp4',
  name: 'a.mp4',
  publicUrl: async () => 'https://api.example.com/media-file/vid1?sig=x',
};

const makeAd = (patch: Partial<Ad> = {}): Ad => ({
  name: 'Coffee Launch',
  objective: 'TRAFFIC',
  budget: { amount: 20, type: 'daily' },
  schedule: { start: null, end: null },
  targeting: { countries: ['US', 'GB'], ageMin: 21, ageMax: 55, keywords: ['fresh coffee'] },
  creative: {
    headline: 'Fresh Roasted Coffee',
    body: 'Beans roasted to order and shipped fresh.',
    url: 'https://example.com/coffee',
    cta: 'SHOP_NOW',
    headlines: ['Delivered To Your Door', 'Small Batch, Big Flavor'],
    descriptions: ['Choose your roast and grind.', 'Skip or cancel anytime.'],
  },
  media: [image],
  startPaused: true,
  ...patch,
});

const make = (type: PlatformType, config: PlatformConfig, env = testEnv()) =>
  adapterFactory.create({ type, name: `${type} account`, config }, env);
const paths = (requests: RecordedRequest[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);

describe('adapter factory', () => {
  it('creates the right adapter per platform type', () => {
    expect(make('facebook', {})).toBeInstanceOf(FacebookAdapter);
    expect(make('instagram', {})).toBeInstanceOf(InstagramAdapter);
    expect(make('google', {})).toBeInstanceOf(GoogleAdapter);
    expect(make('tiktok', {})).toBeInstanceOf(TikTokAdapter);
    expect(() =>
      adapterFactory.create({ type: 'myspace' as PlatformType, name: 'x', config: {} }, testEnv()),
    ).toThrow(/Unsupported/);
  });
});

describe('Facebook adapter', () => {
  const config: PlatformConfig = { accessToken: 'tok-123', accountId: '555', pageId: '777', currency: 'USD' };

  /** A fake Marketing API that records what it is asked to create. */
  const metaApi =
    (overrides: Record<string, () => Response> = {}) =>
    (req: RecordedRequest) => {
      const key = req.url.pathname.replace(/^\/v[\d.]+/, '');
      for (const [pattern, response] of Object.entries(overrides))
        if (key.includes(pattern)) return response();
      if (key.endsWith('/campaigns')) return json({ id: 'camp1' });
      if (key.endsWith('/adsets')) return json({ id: 'set1' });
      if (key.endsWith('/adimages')) return json({ images: { bytes: { hash: 'hash1' } } });
      if (key.endsWith('/adcreatives')) return json({ id: 'cr1' });
      if (key.endsWith('/ads')) return json({ id: 'ad1' });
      return json({ success: true });
    };

  it('creates campaign -> ad set -> image -> creative -> ad, all PAUSED, with the token in a header only', async () => {
    const requests = install(metaApi());
    const saved: ExternalState[] = [];
    const result = await make('facebook', config).publishAd(makeAd(), {
      saveState: async (s) => void saved.push({ ...s }),
    });

    expect(paths(requests)).toEqual([
      'POST /v25.0/act_555/campaigns',
      'POST /v25.0/act_555/adsets',
      'POST /v25.0/act_555/adimages',
      'POST /v25.0/act_555/adcreatives',
      'POST /v25.0/act_555/ads',
    ]);
    expect(result).toMatchObject({
      externalId: 'ad1',
      externalRef: {
        campaignId: 'camp1',
        adSetId: 'set1',
        imageHash: 'hash1',
        creativeId: 'cr1',
        adId: 'ad1',
      },
    });
    expect(saved).toHaveLength(5); // progress is persisted after EVERY remote object

    for (const r of requests) {
      expect(r.headers.get('authorization')).toBe('Bearer tok-123');
      expect(r.url.toString()).not.toContain('tok-123');
    }
    const [campaign, adSet, , creative, ad] = requests.map((r) => r.body as Loose);
    expect(campaign).toMatchObject({
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      special_ad_categories: [],
    });
    expect(adSet).toMatchObject({
      daily_budget: 2000,
      optimization_goal: 'LINK_CLICKS',
      targeting: {
        age_min: 21,
        age_max: 55,
        publisher_platforms: ['facebook'],
        geo_locations: { countries: ['US', 'GB'] },
      },
    });
    expect(creative.object_story_spec).toMatchObject({
      page_id: '777',
      link_data: {
        link: 'https://example.com/coffee',
        image_hash: 'hash1',
        call_to_action: { type: 'SHOP_NOW' },
      },
    });
    expect(ad).toMatchObject({ status: 'PAUSED', adset_id: 'set1', creative: { creative_id: 'cr1' } });
  });

  it('uploads the real image bytes as base64', async () => {
    const requests = install(metaApi());
    await make('facebook', config).publishAd(makeAd());
    expect((requests[2].body as { bytes: string }).bytes).toBe(btoa(String.fromCharCode(...PNG)));
  });

  it('RESUMES: with saved progress it only creates what is missing (no duplicate campaigns)', async () => {
    const requests = install(metaApi());
    await make('facebook', config).publishAd(makeAd(), {
      state: { campaignId: 'camp1', adSetId: 'set1', imageHash: 'hash1' },
    });
    expect(paths(requests)).toEqual(['POST /v25.0/act_555/adcreatives', 'POST /v25.0/act_555/ads']);
  });

  it('a failure halfway keeps the progress, and the retry continues from it', async () => {
    let attempt = 1;
    const requests = install((req) =>
      attempt === 1 && req.url.pathname.endsWith('/adcreatives')
        ? json({ error: { code: 2, message: 'Service temporarily unavailable' } }, 500)
        : metaApi()(req),
    );
    const state: ExternalState = {};
    const saved: ExternalState[] = [];
    const adapter = make('facebook', config);

    const failure = await adapter
      .publishAd(makeAd(), { state, saveState: async (s) => void saved.push({ ...s }) })
      .catch((e) => e as PlatformError);
    expect(failure).toMatchObject({ retryable: true });
    expect(saved.at(-1)).toMatchObject({ campaignId: 'camp1', adSetId: 'set1', imageHash: 'hash1' });

    attempt = 2;
    requests.length = 0;
    const result = await adapter.publishAd(makeAd(), { state: saved.at(-1) });
    expect(result.externalId).toBe('ad1');
    expect(paths(requests)).toEqual(['POST /v25.0/act_555/adcreatives', 'POST /v25.0/act_555/ads']);
  });

  it('knows zero-decimal currencies (no x100) and lifetime budgets', async () => {
    const requests = install(metaApi());
    await make('facebook', { ...config, currency: 'JPY' }).publishAd(
      makeAd({
        budget: { amount: 1500, type: 'lifetime' },
        schedule: { start: null, end: '2026-12-31T00:00:00.000Z' },
      }),
    );
    const adSet = requests[1].body as Record<string, unknown>;
    expect(adSet).toMatchObject({ lifetime_budget: 1500, end_time: '2026-12-31T00:00:00.000Z' });
    expect(adSet).not.toHaveProperty('daily_budget');
  });

  it('awareness campaigns optimise for reach', async () => {
    const requests = install(metaApi());
    await make('facebook', config).publishAd(makeAd({ objective: 'AWARENESS' }));
    expect(requests[0].body).toMatchObject({ objective: 'OUTCOME_AWARENESS' });
    expect(requests[1].body).toMatchObject({ optimization_goal: 'REACH' });
    expect(requests[1].body).not.toHaveProperty('destination_type');
  });

  it.each([
    [190, 'AUTH_FAILED', false],
    [4, 'RATE_LIMITED', true],
    [80004, 'RATE_LIMITED', true],
    [2, 'TEMPORARY_FAILURE', true],
  ])('classifies Meta error code %i as %s (retryable: %s)', async (code, expectedCode, retryable) => {
    install(() => json({ error: { code, message: 'x' } }, 400));
    const error = (await make('facebook', config)
      .validateCredentials()
      .catch((e) => e)) as PlatformError;
    expect(error).toMatchObject({ code: expectedCode, retryable });
    if (code === 190) expect(error.message).toMatch(/Reconnect/);
  });

  it('validateCredentials returns the account name and refuses inactive accounts', async () => {
    install((req) =>
      req.url.pathname.endsWith('/me')
        ? json({ id: '1', name: 'Me' })
        : req.url.pathname.includes('/act_')
          ? json({ name: 'Shop', account_status: 1, currency: 'EUR' })
          : json({ id: '777' }),
    );
    expect(await make('facebook', config).validateCredentials()).toEqual({
      accountName: 'Shop',
      currency: 'EUR',
    });
    restore();

    install((req) =>
      req.url.pathname.endsWith('/me')
        ? json({ id: '1', name: 'Me' })
        : json({ name: 'Shop', account_status: 2, currency: 'EUR' }),
    );
    expect(
      await make('facebook', config)
        .validateCredentials()
        .catch((e) => e),
    ).toMatchObject({ code: 'ACCOUNT_INACTIVE' });
  });

  it('fails fast with a clear message when the creative is incomplete', async () => {
    install(metaApi());
    await expect(
      make('facebook', { ...config, pageId: undefined }).publishAd(makeAd()),
    ).rejects.toMatchObject({ code: 'INVALID_CREATIVE', retryable: false });
    await expect(make('facebook', config).publishAd(makeAd({ media: [video] }))).rejects.toThrow(
      /need an image/,
    );
    await expect(
      make('facebook', config).publishAd(makeAd({ creative: { ...makeAd().creative, url: null } })),
    ).rejects.toThrow(/destination URL/);
  });

  it('turns the whole chain on or off', async () => {
    const requests = install(metaApi());
    await make('facebook', config).setStatus({ campaignId: 'camp1', adSetId: 'set1', adId: 'ad1' }, 'active');
    expect(paths(requests)).toEqual(['POST /v25.0/camp1', 'POST /v25.0/set1', 'POST /v25.0/ad1']);
    expect(requests.every((r) => (r.body as { status: string }).status === 'ACTIVE')).toBe(true);
  });

  it('maps insight rows and counts purchase/lead actions as conversions', async () => {
    install(() =>
      json({
        data: [
          {
            date_start: '2026-11-01',
            impressions: '1000',
            clicks: '50',
            spend: '25.50',
            actions: [
              { action_type: 'purchase', value: '2' },
              { action_type: 'lead', value: '1' },
              { action_type: 'link_click', value: '50' },
            ],
          },
        ],
      }),
    );
    expect(
      await make('facebook', config).getInsights(
        { campaignId: 'camp1' },
        { since: '2026-11-01', until: '2026-11-02' },
      ),
    ).toEqual([{ date: '2026-11-01', impressions: 1000, clicks: 50, spend: 25.5, conversions: 3 }]);
  });

  it('lists ad accounts (active only) and pages with their Instagram accounts', async () => {
    install((req) =>
      req.url.pathname.endsWith('/adaccounts')
        ? json({
            data: [
              { account_id: '1', name: 'A', account_status: 1, currency: 'USD' },
              { account_id: '2', name: 'Disabled', account_status: 2 },
            ],
          })
        : json({
            data: [
              { id: '9', name: 'Page', instagram_business_account: { id: '88', username: 'ig' } },
              { id: '10', name: 'No IG' },
            ],
          }),
    );
    const options = await make('facebook', config).listAccounts();
    expect(options.accounts).toEqual([{ id: '1', name: 'A', currency: 'USD' }]);
    expect(options.pages).toEqual([
      { id: '9', name: 'Page', instagramUserId: '88', instagramUsername: 'ig' },
      { id: '10', name: 'No IG', instagramUserId: null, instagramUsername: null },
    ]);
  });
});

describe('Instagram adapter', () => {
  const config: PlatformConfig = {
    accessToken: 't',
    accountId: '555',
    pageId: '777',
    instagramUserId: '888',
    currency: 'USD',
  };
  const api = (req: RecordedRequest) =>
    json({ id: 'x', images: { bytes: { hash: 'h' } } }, 200, { 'x-path': req.url.pathname });

  it('targets Instagram placements and publishes as the Instagram account', async () => {
    const requests = install(api);
    await make('instagram', config).publishAd(makeAd());
    expect((requests[1].body as Loose).targeting.publisher_platforms).toEqual(['instagram']);
    expect((requests[3].body as Loose).object_story_spec).toMatchObject({
      page_id: '777',
      instagram_user_id: '888',
    });
  });

  it('refuses to publish without a linked Instagram account', async () => {
    install(api);
    await expect(
      make('instagram', { ...config, instagramUserId: undefined }).publishAd(makeAd()),
    ).rejects.toThrow(/Instagram business account/);
  });
});

describe('Google Ads adapter', () => {
  const config: PlatformConfig = {
    accountId: '123-456-7890',
    refreshToken: 'refresh-1',
    clientId: 'cid',
    clientSecret: 'csecret',
    developerToken: 'dev-tok',
    loginCustomerId: '999-888-7777',
  };

  const googleApi =
    (extra: (req: RecordedRequest) => Response | undefined = () => undefined) =>
    (req: RecordedRequest) => {
      if (req.url.pathname === '/token')
        return json(
          req.body && (req.body as Loose).refresh_token === 'bad'
            ? { error: 'invalid_grant' }
            : { access_token: 'access-1' },
          (req.body as Loose).refresh_token === 'bad' ? 400 : 200,
        );
      const custom = extra(req);
      if (custom) return custom;
      if (req.url.pathname.endsWith('googleAds:mutate')) {
        const ops = (req.body as { mutateOperations: Record<string, unknown>[] }).mutateOperations;
        return json({
          mutateOperationResponses: ops.map((o, i) => ({
            [Object.keys(o)[0].replace('Operation', 'Result')]: {
              resourceName: `customers/1234567890/x/${i + 1}`,
            },
          })),
        });
      }
      return json({});
    };
  const withToken = (g: ReturnType<typeof googleApi>) => (req: RecordedRequest) =>
    req.url.hostname === 'googleads.googleapis.com' || req.url.pathname === '/token' ? g(req) : undefined;

  it('refreshes the access token, then sends ONE atomic mutate with the right headers', async () => {
    const requests = install(withToken(googleApi()));
    await make('google', config).publishAd(makeAd());

    expect(requests[0].url.toString()).toBe('https://oauth2.googleapis.com/token');
    expect(requests[0].body).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'cid',
    });
    expect(requests).toHaveLength(2);
    const mutate = requests[1];
    expect(mutate.url.pathname).toBe('/v25/customers/1234567890/googleAds:mutate'); // dashes stripped
    expect(mutate.headers.get('authorization')).toBe('Bearer access-1');
    expect(mutate.headers.get('developer-token')).toBe('dev-tok');
    expect(mutate.headers.get('login-customer-id')).toBe('9998887777');
  });

  it('builds budget, campaign (PAUSED + EU flag), geo targets, keywords and the responsive search ad', async () => {
    const requests = install(withToken(googleApi()));
    await make('google', config).publishAd(makeAd());
    const ops = (requests[1].body as { mutateOperations: Loose[] }).mutateOperations;
    const of = (key: string) => ops.filter((o) => o[key]).map((o) => o[key].create);

    expect(of('campaignBudgetOperation')[0]).toMatchObject({
      amountMicros: '20000000',
      explicitlyShared: false,
    });
    expect(of('campaignOperation')[0]).toMatchObject({
      status: 'PAUSED',
      advertisingChannelType: 'SEARCH',
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    });
    expect(of('campaignCriterionOperation').map((c) => c.location.geoTargetConstant)).toEqual([
      'geoTargetConstants/2840',
      'geoTargetConstants/2826',
    ]);
    expect(of('adGroupCriterionOperation')).toHaveLength(1);
    const rsa = of('adGroupAdOperation')[0].ad.responsiveSearchAd;
    expect(rsa.headlines).toHaveLength(3);
    expect(rsa.descriptions).toHaveLength(3);
  });

  it('spreads a lifetime budget over the days of the run (Google budgets are per day)', async () => {
    const requests = install(withToken(googleApi()));
    await make('google', config).publishAd(
      makeAd({
        budget: { amount: 100, type: 'lifetime' },
        schedule: { start: '2026-12-01T00:00:00.000Z', end: '2026-12-10T00:00:00.000Z' },
      }),
    );
    const ops = (requests[1].body as { mutateOperations: Loose[] }).mutateOperations;
    expect(ops[0].campaignBudgetOperation.create.amountMicros).toBe('10000000'); // 100 / 10 days
  });

  it('leaves out headlines/descriptions that are too long instead of failing', async () => {
    const requests = install(withToken(googleApi()));
    const longHeadline = 'This headline is much longer than thirty characters';
    await make('google', config).publishAd(
      makeAd({
        creative: {
          ...makeAd().creative,
          headline: longHeadline,
          headlines: ['One', 'Two', 'Three'],
          body: 'x'.repeat(95),
        },
      }),
    );
    const rsa = (requests[1].body as Loose).mutateOperations.find((o: Loose) => o.adGroupAdOperation)
      .adGroupAdOperation.create.ad.responsiveSearchAd;
    expect(rsa.headlines.map((h: { text: string }) => h.text)).not.toContain(longHeadline);
    expect(rsa.descriptions.every((d: { text: string }) => d.text.length <= 90)).toBe(true);
  });

  it('explains what is missing when there are too few variants, or no keywords', async () => {
    install(withToken(googleApi()));
    const few = makeAd({ creative: { ...makeAd().creative, headlines: [], descriptions: [] } });
    await expect(make('google', config).publishAd(few)).rejects.toThrow(/at least 3 distinct headlines/);
    await expect(
      make('google', config).publishAd(makeAd({ targeting: { ...makeAd().targeting, keywords: [] } })),
    ).rejects.toThrow(/keyword/);
  });

  it('is idempotent: an already-created campaign makes no API call at all', async () => {
    const requests = install(withToken(googleApi()));
    const result = await make('google', config).publishAd(makeAd(), {
      state: { campaign: 'customers/1/campaigns/55' },
    });
    expect(result.externalId).toBe('customers/1/campaigns/55');
    expect(requests).toHaveLength(0);
  });

  it('a revoked refresh token is a permanent AUTH_FAILED asking to reconnect', async () => {
    install(withToken(googleApi()));
    const error = (await make('google', { ...config, refreshToken: 'bad' })
      .validateCredentials()
      .catch((e) => e)) as PlatformError;
    expect(error).toMatchObject({ code: 'AUTH_FAILED', retryable: false });
    expect(error.message).toMatch(/Reconnect/);
  });

  it('treats RESOURCE_EXHAUSTED as retryable', async () => {
    install(
      withToken(
        googleApi((req) =>
          req.url.pathname.endsWith('googleAds:search')
            ? json({ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }, 429)
            : undefined,
        ),
      ),
    );
    expect(
      await make('google', config)
        .validateCredentials()
        .catch((e) => e),
    ).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
  });

  it('pauses/activates the campaign and maps insights (micros -> currency)', async () => {
    const requests = install(
      withToken(
        googleApi((req) =>
          req.url.pathname.endsWith('googleAds:search')
            ? json({
                results: [
                  {
                    segments: { date: '2026-11-01' },
                    metrics: { impressions: '2000', clicks: '80', costMicros: '40000000', conversions: 3 },
                  },
                ],
              })
            : undefined,
        ),
      ),
    );
    const adapter = make('google', config);
    expect(
      await adapter.getInsights(
        { campaign: "customers/1/campaigns/5'; DROP" },
        { since: '2026-11-01', until: '2026-11-02' },
      ),
    ).toEqual([{ date: '2026-11-01', impressions: 2000, clicks: 80, spend: 40, conversions: 3 }]);
    expect((requests.at(-1)!.body as { query: string }).query).not.toContain("'; DROP"); // quotes stripped from the resource name
    await adapter.setStatus({ campaign: 'customers/1/campaigns/5' }, 'paused');
    expect((requests.at(-1)!.body as Loose).operations[0]).toMatchObject({
      updateMask: 'status',
      update: { status: 'PAUSED' },
    });
  });
});

describe('TikTok adapter', () => {
  const config: PlatformConfig = { accessToken: 'tt-token', accountId: '6600001' };
  const ok = (data: unknown = {}) => json({ code: 0, message: 'OK', data });

  const tiktokApi =
    (overrides: Record<string, () => Response> = {}) =>
    (req: RecordedRequest) => {
      const route = req.url.pathname.replace('/open_api/v1.3', '');
      for (const [pattern, response] of Object.entries(overrides))
        if (route.includes(pattern)) return response();
      if (route === '/campaign/create/') return ok({ campaign_id: 'c1' });
      if (route === '/file/video/ad/upload/') return ok([{ video_id: 'v1' }]);
      if (route === '/file/video/suggestcover/get/')
        return ok({ list: [{ url: 'https://cdn.example/cover.jpg' }] });
      if (route === '/file/image/ad/upload/') return ok({ image_id: 'i1' });
      if (route === '/adgroup/create/') return ok({ adgroup_id: 'g1' });
      if (route === '/identity/create/') return ok({ identity_id: 'id1' });
      if (route === '/ad/create/') return ok({ ad_ids: ['a1'] });
      return ok();
    };

  it('creates campaign, video, cover, ad group, identity and ad (paused), authenticating by header', async () => {
    const requests = install(tiktokApi());
    const result = await make('tiktok', config).publishAd(
      makeAd({ media: [video], budget: { amount: 20, type: 'daily' } }),
    );

    expect(requests.map((r) => r.url.pathname.replace('/open_api/v1.3', ''))).toEqual([
      '/campaign/create/',
      '/file/video/ad/upload/',
      '/file/video/suggestcover/get/',
      '/file/image/ad/upload/',
      '/adgroup/create/',
      '/identity/create/',
      '/ad/create/',
    ]);
    expect(result).toMatchObject({
      externalId: 'c1',
      externalRef: {
        campaignId: 'c1',
        videoId: 'v1',
        coverImageId: 'i1',
        adgroupId: 'g1',
        identityId: 'id1',
        adId: 'a1',
      },
    });
    for (const r of requests) {
      expect(r.headers.get('access-token')).toBe('tt-token');
      expect(r.url.toString()).not.toContain('tt-token');
    }
    const body = (n: number) => requests[n].body as Loose;
    expect(body(1)).toMatchObject({
      upload_type: 'UPLOAD_BY_URL',
      video_url: expect.stringContaining('/media-file/vid1'),
    });
    expect(body(4)).toMatchObject({
      budget_mode: 'BUDGET_MODE_DAY',
      budget: 20,
      location_ids: ['6252001', '2635167'],
      operation_status: 'DISABLE',
      optimization_goal: 'CLICK',
    });
    expect(body(6)).toMatchObject({
      operation_status: 'DISABLE',
      creatives: [
        {
          video_id: 'v1',
          image_ids: ['i1'],
          call_to_action: 'SHOP_NOW',
          landing_page_url: 'https://example.com/coffee',
        },
      ],
    });
  });

  it('spells DOWNLOAD as DOWNLOAD_NOW and uses a total budget for lifetime campaigns', async () => {
    const requests = install(tiktokApi());
    await make('tiktok', config).publishAd(
      makeAd({
        media: [video],
        creative: { ...makeAd().creative, cta: 'DOWNLOAD' },
        budget: { amount: 300, type: 'lifetime' },
        schedule: { start: null, end: '2026-12-31T00:00:00.000Z' },
      }),
    );
    expect(requests[4].body as Loose).toMatchObject({
      budget_mode: 'BUDGET_MODE_TOTAL',
      schedule_type: 'SCHEDULE_START_END',
      schedule_end_time: '2026-12-31 00:00:00',
    });
    expect((requests[6].body as Loose).creatives[0].call_to_action).toBe('DOWNLOAD_NOW');
  });

  it('needs a video', async () => {
    install(tiktokApi());
    await expect(make('tiktok', config).publishAd(makeAd({ media: [image] }))).rejects.toThrow(/video/);
  });

  it('RESUMES from saved progress without recreating anything', async () => {
    const requests = install(tiktokApi());
    await make('tiktok', config).publishAd(makeAd({ media: [video] }), {
      state: { campaignId: 'c1', videoId: 'v1', coverImageId: 'i1', adgroupId: 'g1', identityId: 'id1' },
    });
    expect(requests.map((r) => r.url.pathname)).toEqual(['/open_api/v1.3/ad/create/']);
  });

  it('treats HTTP 200 with a non-zero code as an error, and classifies the codes', async () => {
    const fail =
      (code: number, message = 'nope') =>
      () =>
        json({ code, message });
    const run = async (code: number) => {
      const restoreFetch = mockFetch(tiktokApi({ '/campaign/create/': fail(code) }));
      try {
        return await make('tiktok', config)
          .publishAd(makeAd({ media: [video] }))
          .catch((e) => e as PlatformError);
      } finally {
        restoreFetch.restore();
      }
    };
    expect(await run(40105)).toMatchObject({ code: 'AUTH_FAILED', retryable: false });
    expect(await run(40100)).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(await run(50002)).toMatchObject({ code: 'TEMPORARY_FAILURE', retryable: true });
    expect(await run(40002)).toMatchObject({ code: 'PLATFORM_ERROR', retryable: false, message: 'nope' });
  });

  it('retries when TikTok has not produced a cover image yet', async () => {
    install(tiktokApi({ '/suggestcover/': () => ok({ list: [] }) }));
    expect(
      await make('tiktok', config)
        .publishAd(makeAd({ media: [video] }))
        .catch((e) => e),
    ).toMatchObject({ retryable: true });
  });

  it('enables/disables campaign, ad group and ad', async () => {
    const requests = install(tiktokApi());
    await make('tiktok', config).setStatus({ campaignId: 'c1', adgroupId: 'g1', adId: 'a1' }, 'active');
    expect(
      requests.map((r) => `${r.url.pathname.split('/').at(-4)}:${(r.body as Loose).operation_status}`),
    ).toEqual(['campaign:ENABLE', 'adgroup:ENABLE', 'ad:ENABLE']);
  });

  it('maps report rows', async () => {
    install(
      tiktokApi({
        '/report/integrated/get/': () =>
          ok({
            list: [
              {
                dimensions: { stat_time_day: '2026-11-01 00:00:00' },
                metrics: { spend: '10.5', impressions: '500', clicks: '20', conversion: '1' },
              },
            ],
          }),
      }),
    );
    expect(
      await make('tiktok', config).getInsights(
        { campaignId: 'c1' },
        { since: '2026-11-01', until: '2026-11-01' },
      ),
    ).toEqual([{ date: '2026-11-01', impressions: 500, clicks: 20, spend: 10.5, conversions: 1 }]);
  });
});
