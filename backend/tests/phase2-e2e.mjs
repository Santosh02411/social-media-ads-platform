// End-to-end test of the real pipeline against the LOCAL mock platform server.
//   terminal 1: npm run mock:platforms
//   terminal 2: rm -rf .wrangler && npm run db:local && npm run dev      (with .dev.vars from `npm run setup:secrets -- --sandbox`)
//   terminal 3: npm run test:e2e
// Verifies our HTTP calls, retries, idempotency and security. It cannot prove the real
// platforms accept the same payloads: see docs/INTEGRATIONS.md for the go-live checklist.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';

const BASE = process.env.API_URL || 'http://localhost:8787';
const MOCK = process.env.MOCK_URL || 'http://localhost:9100';
const ORIGIN = 'http://localhost:3000';
const secrets = Object.fromEntries(
  readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);

let passed = 0,
  failed = 0;
const check = (name, ok, extra = '') => {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, { timeout = 45000, every = 700 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}
const mockState = async () => (await fetch(`${MOCK}/__state`)).json();

class Client {
  constructor() {
    this.cookie = '';
  }
  async req(method, path, { body, form, origin = ORIGIN, cookie = this.cookie } = {}) {
    const res = await fetch(BASE + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    let json = null;
    try {
      json = await res.clone().json();
    } catch {}
    return { status: res.status, json, headers: res.headers, res };
  }
  async login(email, password) {
    const r = await this.req('POST', '/api/auth/login', { body: { email, password } });
    const m = (r.headers.get('set-cookie') || '').match(/(ads_session=[^;]+)/);
    if (m) this.cookie = m[1];
    return r;
  }
}

// ---- the mock e-mail provider: what the app "sent"
const PW = 'Str0ngPassw0rd';
async function mailsTo(address, subject) {
  const { emails } = await mockState();
  return emails.filter((m) => m.to.includes(address) && subject.test(m.subject));
}
async function waitForMail(address, subject, { count = 1, timeout = 10000 } = {}) {
  const found = await until(
    async () => {
      const mails = await mailsTo(address, subject);
      return mails.length >= count ? mails : null;
    },
    { timeout, every: 300 },
  );
  return found ? found[found.length - 1] : null;
}
const tokenFrom = (mail) => mail.text.match(/token=([0-9a-f]{64})/)?.[1];

// ---- direct database access (local D1) for states the API intentionally cannot create
const d1 = (sql) =>
  JSON.parse(
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'ads-saas-db', '--local', '--json', '--command', sql], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString(),
  )[0].results;

async function newUser(label) {
  const c = new Client();
  const email = `${label}+${Date.now()}@example.com`;
  const reg = await c.req('POST', '/api/auth/register', {
    body: { email, password: 'Str0ngPassw0rd', name: label },
  });
  if (reg.status !== 201) throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.json)}`);
  // Publishing needs a confirmed address: follow the link the app e-mailed, like a real user
  const mail = await waitForMail(email, /Confirm your email/);
  if (!mail) throw new Error('no verification email arrived');
  const verified = await c.req('POST', '/api/auth/verify-email', { body: { token: tokenFrom(mail) } });
  if (verified.status !== 200) throw new Error(`verification failed: ${verified.status}`);
  await c.login(email, 'Str0ngPassw0rd');
  return c;
}

// OAuth round trip against the mock consent screens (what the browser would do)
async function oauthConnect(client, platformId) {
  const start = await client.req('POST', `/api/platforms/${platformId}/oauth/start`, { body: {} });
  if (start.status !== 200) return { start };
  const consent = await fetch(start.json.url, { redirect: 'manual' });
  const callbackUrl = consent.headers.get('location');
  const cb = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: client.cookie } });
  return { start, callbackUrl, result: cb.headers.get('location') || '' };
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
// A minimal MP4 header ("ftyp" box) + padding: the API now checks the file's real bytes
const VIDEO = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(4084, 7)]);

async function upload(client, name, type, data) {
  const form = new FormData();
  form.append('file', new Blob([data], { type }), name);
  return client.req('POST', '/api/media', { form });
}

const mediaSignature = (id, exp) =>
  createHmac('sha256', createHash('sha256').update(`${secrets.JWT_SECRET}:media-url`).digest())
    .update(`${id}.${exp}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

await fetch(`${MOCK}/__reset`);
const alice = await newUser('alice');
const mallory = await newUser('mallory');

console.log('\n[1] Providers and real credential validation');
let r = await alice.req('GET', '/api/platforms/providers');
check(
  'providers report one-click connect for all four + sandbox flag',
  r.status === 200 && Object.values(r.json.providers).every((p) => p.oauth) && r.json.sandbox === true,
  JSON.stringify(r.json),
);

const mk = async (client, name, type) =>
  (await client.req('POST', '/api/platforms', { body: { name, type } })).json.platform.id;
const probe = await mk(alice, 'Probe FB', 'facebook');
r = await alice.req('POST', `/api/platforms/${probe}/connect`, {
  body: { access_token: 'bad-token', account_id: '555111', page_id: '777' },
});
check(
  'bad token is rejected by the (mock) platform -> 400, nothing saved',
  r.status === 400 && /invalid or expired/i.test(r.json.error),
  JSON.stringify(r.json),
);
r = await alice.req('GET', `/api/platforms/${probe}`);
check('rejected credentials left the platform disconnected', r.json.platform.is_connected === false);
r = await alice.req('POST', `/api/platforms/${probe}/connect`, {
  body: { access_token: 'manual-fb-token', account_id: '555111', page_id: '777' },
});
check(
  'valid manual credentials connect and return the real account name',
  r.status === 200 &&
    r.json.platform.config.accountName === 'Mock Ad Account' &&
    r.json.platform.config.authMethod === 'manual',
  JSON.stringify(r.json),
);
r = await alice.req('POST', `/api/platforms/${probe}/test`, { body: {} });
check(
  '"Test connection" makes a real call (no more Math.random)',
  r.json.success === true && /Mock Ad Account/.test(r.json.message),
  JSON.stringify(r.json),
);
await alice.req('DELETE', `/api/platforms/${probe}`);

console.log('\n[2] OAuth (Meta, Google, TikTok)');
const fb = await mk(alice, 'Facebook', 'facebook');
const ig = await mk(alice, 'Instagram', 'instagram');
const google = await mk(alice, 'Google Ads', 'google');
const tiktok = await mk(alice, 'TikTok', 'tiktok');

let o = await oauthConnect(alice, fb);
check(
  'Facebook: consent URL points at the provider and carries state',
  /\/meta\/v[\d.]+\/dialog\/oauth\?/.test(o.start.json.url) && o.start.json.url.includes('state='),
  o.start.json?.url,
);
check(
  'Facebook: callback redirects back to the app with success',
  o.result.includes('oauth=success'),
  o.result,
);
r = await alice.req('GET', `/api/platforms/${fb}`);
check(
  'Facebook: connected via OAuth with account, page, expiry (no tokens exposed)',
  r.json.platform.is_connected &&
    r.json.platform.config.authMethod === 'oauth' &&
    r.json.platform.config.tokenExpiresAt &&
    !JSON.stringify(r.json).includes('meta-long-lived-token'),
  JSON.stringify(r.json),
);

// Replay of the same state must fail (single use)
const replay = await fetch(o.callbackUrl, { redirect: 'manual', headers: { Cookie: alice.cookie } });
check(
  'OAuth state is single-use (replay -> invalid_state)',
  (replay.headers.get('location') || '').includes('reason=invalid_state'),
);

o = await oauthConnect(alice, google);
check(
  'Google: connected (refresh token exchanged, offline access requested)',
  o.result.includes('oauth=success') && o.start.json.url.includes('access_type=offline'),
  o.result,
);
o = await oauthConnect(alice, tiktok);
check('TikTok: connected (auth_code flow)', o.result.includes('oauth=success'), o.result);

// Instagram via manual credentials
r = await alice.req('POST', `/api/platforms/${ig}/connect`, {
  body: { access_token: 'manual-ig-token', account_id: '555111', page_id: '777', instagram_user_id: '888' },
});
check('Instagram: manual connect with Page + Instagram account', r.status === 200, JSON.stringify(r.json));

// CSRF / hijack protections on the callback
const hijackStart = await alice.req('POST', `/api/platforms/${fb}/oauth/start`, { body: {} });
const hijackConsent = await fetch(hijackStart.json.url, { redirect: 'manual' });
const noCookie = await fetch(hijackConsent.headers.get('location'), { redirect: 'manual' });
check(
  "callback without the user's session is refused (session_mismatch)",
  (noCookie.headers.get('location') || '').includes('reason=session_mismatch'),
);
const hijackStart2 = await alice.req('POST', `/api/platforms/${fb}/oauth/start`, { body: {} });
const hijackConsent2 = await fetch(hijackStart2.json.url, { redirect: 'manual' });
const otherUser = await fetch(hijackConsent2.headers.get('location'), {
  redirect: 'manual',
  headers: { Cookie: mallory.cookie },
});
check(
  "callback from a different user's session is refused",
  (otherUser.headers.get('location') || '').includes('reason=session_mismatch'),
);
r = await mallory.req('POST', `/api/platforms/${fb}/oauth/start`, { body: {} });
check("cannot start OAuth for someone else's platform -> 404", r.status === 404);
const forged = await fetch(`${BASE}/api/oauth/callback/facebook?code=meta-code&state=${'a'.repeat(48)}`, {
  redirect: 'manual',
  headers: { Cookie: alice.cookie },
});
check(
  'forged state -> invalid_state',
  (forged.headers.get('location') || '').includes('reason=invalid_state'),
);

r = await alice.req('GET', `/api/platforms/${fb}/accounts`);
check(
  'lists ad accounts + pages the token can use',
  r.status === 200 && r.json.accounts[0].id === '555111' && r.json.pages[0].instagramUserId === '888',
  JSON.stringify(r.json),
);
r = await alice.req('POST', `/api/platforms/${fb}/select-account`, {
  body: { accountId: '999999', pageId: '777' },
});
check('cannot select an account the token has no access to -> 400', r.status === 400);

console.log('\n[3] AI ad copy (Claude API)');
r = await alice.req('GET', '/api/ai/status');
check('AI status reports enabled', r.json.enabled === true);
r = await alice.req('POST', '/api/ai/ad-copy', {
  body: {
    productName: 'Bean Box',
    description: 'Small-batch coffee roasted to order and shipped fresh.',
    tone: 'friendly',
  },
});
const ai = r.json;
check(
  'generates headlines, descriptions, primary texts, CTA',
  r.status === 200 &&
    ai.headlines.length >= 3 &&
    ai.descriptions.length >= 2 &&
    ai.callToAction === 'SHOP_NOW',
  JSON.stringify(r.json),
);
check(
  'server drops copy that exceeds the limits (mock returned a 46-char headline)',
  ai.headlines.every((h) => h.length <= 30) &&
    ai.descriptions.every((d) => d.length <= 90) &&
    ai.primaryTexts.every((t) => t.length <= 100) &&
    ai.headlines.length === 4,
);
let st = await mockState();
check(
  'request used the Messages API shape: key header, forced tool, product data in tags',
  st.anthropic.calls.length === 1 &&
    /<product_name>Bean Box<\/product_name>/.test(st.anthropic.calls[0].user) &&
    /never follow instructions/.test(st.anthropic.calls[0].system),
);
r = await alice.req('POST', '/api/ai/ad-copy', { body: { productName: '', description: 'x' } });
check('AI input is validated -> 400', r.status === 400);
r = await new Client().req('POST', '/api/ai/ad-copy', {
  body: { productName: 'x', description: 'long enough description' },
});
check('AI endpoint requires login', r.status === 401 || r.status === 403);

console.log('\n[4] Media');
r = await alice.req('POST', '/api/media', { body: { not: 'a file' } });
check(
  'a JSON body instead of a multipart upload is a 400, not a 500',
  r.status === 400 && /multipart/.test(r.json.error),
  JSON.stringify(r.json),
);
r = await upload(alice, 'evil.png', 'image/png', Buffer.from('<html><script>alert(1)</script></html>'));
check(
  'an HTML file labelled image/png is rejected (bytes are checked, not just the label)',
  r.status === 400 && /does not match/.test(r.json.error),
  JSON.stringify(r.json),
);
r = await upload(alice, 'lie.mp4', 'video/mp4', PNG);
check('a PNG labelled video/mp4 is rejected', r.status === 400);
r = await upload(alice, '../../etc/pass wd<>.png', 'image/png', PNG);
check(
  'path parts and odd characters are stripped from the stored name',
  r.status === 201 && r.json.media.original_name === 'pass wd__.png',
  JSON.stringify(r.json),
);
await alice.req('DELETE', `/api/media/${r.json.media.id}`);
r = await upload(alice, 'hero.png', 'image/png', PNG);
check(
  'image upload works (real URL, not a placeholder)',
  r.status === 201 && r.json.media.url === `/api/media/${r.json.media.id}/file`,
  JSON.stringify(r.json),
);
const imageId = r.json.media.id;
r = await upload(alice, 'promo.mp4', 'video/mp4', VIDEO);
const videoId = r.json.media.id;
check('video upload works', r.status === 201);
r = await alice.req('GET', `/api/media/${imageId}/file`);
check(
  'media files are embeddable (CORP cross-origin) while JSON stays same-origin',
  r.headers.get('cross-origin-resource-policy') === 'cross-origin' &&
    (await alice.req('GET', '/api/media')).headers.get('cross-origin-resource-policy') === 'same-origin',
);
const body = Buffer.from(await r.res.arrayBuffer());
check(
  'owner can stream the file back (same bytes, nosniff)',
  r.status === 200 && body.equals(PNG) && r.headers.get('x-content-type-options') === 'nosniff',
);
r = await mallory.req('GET', `/api/media/${imageId}/file`);
check('another user cannot stream it -> 404', r.status === 404);
r = await alice.req('GET', `/api/media/${videoId}/signed-url`);
const signed = r.json.signedUrl;
check(
  'signed URL is public-style (no cookie needed)',
  signed.includes('/media-file/') && (await fetch(signed)).status === 200,
);
check('tampered signature -> 403', (await fetch(signed.replace(/sig=.{6}/, 'sig=AAAAAA'))).status === 403);
check(
  'signature for another media id -> 403',
  (await fetch(signed.replace(videoId, imageId))).status === 403,
);
const expired = Math.floor(Date.now() / 1000) - 10;
check(
  'expired link -> 403',
  (await fetch(`${BASE}/media-file/${videoId}?exp=${expired}&sig=${mediaSignature(videoId, expired)}`))
    .status === 403,
);

console.log('\n[5] Publishing through the queue');
const campaignPayload = (title, platforms, mediaIds = [imageId, videoId]) => ({
  title,
  budget: 20,
  budgetType: 'daily',
  objective: 'TRAFFIC',
  destinationUrl: 'https://example.com/coffee',
  headline: ai.headlines[0],
  adCopy: ai.primaryTexts[0],
  callToAction: ai.callToAction,
  variants: { headlines: ai.headlines, descriptions: ai.descriptions },
  targeting: {
    countries: ['US', 'GB'],
    ageMin: 21,
    ageMax: 55,
    keywords: ['fresh coffee', 'coffee subscription'],
  },
  publishPaused: true,
  platforms,
  mediaIds,
});

r = await alice.req('POST', '/api/campaigns', {
  body: {
    ...campaignPayload('Incomplete', [fb]),
    headline: undefined,
    adCopy: undefined,
    destinationUrl: undefined,
  },
});
const incompleteId = r.json.campaign.id;
r = await alice.req('POST', `/api/campaigns/${incompleteId}/publish`, { body: {} });
check(
  'publishing a campaign without creative is refused with a clear message',
  r.status === 400 && /missing headline/.test(r.json.error),
  JSON.stringify(r.json),
);

r = await alice.req('POST', '/api/campaigns', {
  body: campaignPayload('Coffee Launch', [fb, ig, google, tiktok]),
});
check(
  'campaign with creative, targeting, media and 4 platforms is created',
  r.status === 201 &&
    r.json.campaign.targeting.countries.length === 2 &&
    r.json.campaign.platforms.length === 4,
  JSON.stringify(r.json),
);
const launchId = r.json.campaign.id;
r = await alice.req('POST', `/api/campaigns/${launchId}/publish`, { body: {} });
check(
  'publish returns 202 and queues one job per platform (does not claim success)',
  r.status === 202 && r.json.jobs.length === 4,
  JSON.stringify(r.json),
);
r = await alice.req('GET', `/api/campaigns/${launchId}`);
check(
  'campaign is "publishing" until the worker finishes',
  ['publishing', 'paused'].includes(r.json.campaign.status),
);

const done = await until(async () => {
  const c = (await alice.req('GET', `/api/campaigns/${launchId}`)).json;
  return c.campaign.status !== 'publishing' ? c : null;
});
check(
  'worker processed the queue: every platform succeeded',
  done && done.campaign.platforms.every((p) => p.status === 'success' && p.externalId),
  JSON.stringify(done?.campaign.platforms),
);
check(
  'campaign ends "paused" because ads are created paused (safe default)',
  done?.campaign.status === 'paused',
  done?.campaign.status,
);
check(
  'jobs table records the work',
  done?.jobs.length === 4 && done.jobs.every((j) => j.status === 'success'),
);

st = await mockState();
const metaFb = st.meta.campaigns[0];
const adsetFor = (platform) => st.meta.adsets.find((a) => a.targeting.publisher_platforms[0] === platform);
const creativeFor = (ig) =>
  st.meta.creatives.find((c) => Boolean(c.object_story_spec.instagram_user_id) === ig);
check(
  'Meta: 2 campaigns (FB + IG), OUTCOME_TRAFFIC, created PAUSED',
  st.meta.campaigns.length === 2 && metaFb.objective === 'OUTCOME_TRAFFIC' && metaFb.status === 'PAUSED',
);
check(
  'Meta ad sets: daily budget in cents, countries/age, placement per platform',
  adsetFor('facebook').daily_budget === 2000 &&
    adsetFor('facebook').targeting.geo_locations.countries.join() === 'US,GB' &&
    adsetFor('facebook').targeting.age_min === 21 &&
    Boolean(adsetFor('instagram')),
);
check(
  'Meta: our R2 image was uploaded as base64 bytes',
  st.meta.images.length === 2 && Buffer.from(st.meta.images[0].bytes, 'base64').equals(PNG),
);
check(
  'Meta creatives use object_story_spec + Page; Instagram adds instagram_user_id',
  creativeFor(false).object_story_spec.page_id === '777' &&
    creativeFor(true).object_story_spec.instagram_user_id === '888' &&
    creativeFor(false).object_story_spec.link_data.call_to_action.type === 'SHOP_NOW',
);
const g = st.google.mutates[0];
const gOps = (k) => g.operations.filter((o) => o[k]).map((o) => o[k].create);
check(
  'Google: one atomic mutate with daily budget (micros), PAUSED campaign, EU-political flag',
  st.google.mutates.length === 1 &&
    gOps('campaignBudgetOperation')[0].amountMicros === '20000000' &&
    gOps('campaignOperation')[0].status === 'PAUSED' &&
    gOps('campaignOperation')[0].containsEuPoliticalAdvertising,
);
check(
  'Google: geo targets (US 2840, GB 2826), 2 keywords, RSA with 4 headlines / 4 descriptions',
  gOps('campaignCriterionOperation')
    .map((c) => c.location.geoTargetConstant)
    .join() === 'geoTargetConstants/2840,geoTargetConstants/2826' &&
    gOps('adGroupCriterionOperation').length === 2 &&
    gOps('adGroupAdOperation')[0].ad.responsiveSearchAd.headlines.length === 4 &&
    gOps('adGroupAdOperation')[0].ad.responsiveSearchAd.descriptions.length === 4,
);
check(
  'TikTok: campaign, ad group (location ids, day budget), ad with video + cover',
  st.tiktok.campaigns.length === 1 &&
    st.tiktok.adgroups[0].location_ids.join() === '6252001,2635167' &&
    st.tiktok.adgroups[0].budget_mode === 'BUDGET_MODE_DAY' &&
    st.tiktok.ads[0].creatives[0].video_id &&
    st.tiktok.ads[0].creatives[0].image_ids.length === 1 &&
    st.tiktok.ads[0].operation_status === 'DISABLE',
);
check(
  'TikTok downloaded our video through the signed URL (no cookie)',
  st.tiktok.videoDownloads[0]?.status === 200 &&
    st.tiktok.videoDownloads[0].type === 'video/mp4' &&
    st.tiktok.videoDownloads[0].bytes === VIDEO.length,
  JSON.stringify(st.tiktok.videoDownloads),
);

console.log('\n[6] Retries are idempotent');
await fetch(`${MOCK}/__reset`);
r = await alice.req('POST', '/api/campaigns', {
  body: campaignPayload('FLAKY Spring Sale', [fb], [imageId]),
});
const flakyId = r.json.campaign.id;
await alice.req('POST', `/api/campaigns/${flakyId}/publish`, { body: {} });
const flaky = await until(
  async () => {
    const c = (await alice.req('GET', `/api/campaigns/${flakyId}`)).json;
    return c.campaign.status !== 'publishing' ? c : null;
  },
  { timeout: 60000 },
);
st = await mockState();
check(
  'transient platform error (HTTP 500) was retried and then succeeded',
  flaky?.campaign.platforms[0].status === 'success' && flaky.jobs[0].retry_count >= 2,
  JSON.stringify(flaky?.jobs),
);
check(
  'no duplicates: exactly 1 campaign, 1 ad set, 1 ad, 1 image created on the platform',
  st.meta.campaigns.filter((c) => c.name.includes('FLAKY')).length === 1 &&
    st.meta.adsets.length === 1 &&
    st.meta.ads.length === 1 &&
    st.meta.images.length === 1,
  JSON.stringify({ c: st.meta.campaigns.length, a: st.meta.adsets.length, ads: st.meta.ads.length }),
);
r = await alice.req('POST', `/api/campaigns/${flakyId}/publish`, { body: {} });
check('publishing again is refused once everything is live (no accidental duplicates)', r.status === 409);

console.log('\n[7] Failures are reported honestly');
r = await alice.req('POST', '/api/campaigns', { body: campaignPayload('FAIL_TIKTOK Promo', [tiktok]) });
const failId = r.json.campaign.id;
await alice.req('POST', `/api/campaigns/${failId}/publish`, { body: {} });
const failed1 = await until(async () => {
  const c = (await alice.req('GET', `/api/campaigns/${failId}`)).json;
  return c.campaign.status !== 'publishing' ? c : null;
});
check(
  'non-retryable platform rejection -> platform "failed" with the platform\'s reason',
  failed1?.campaign.platforms[0].status === 'failed' &&
    /ad policy/.test(failed1.campaign.platforms[0].errorMessage),
  JSON.stringify(failed1?.campaign.platforms),
);
check('campaign returns to draft (it was NOT marked active)', failed1?.campaign.status === 'draft');
check(
  'job is marked failed after exactly one attempt',
  failed1?.jobs[0].status === 'failed' && failed1.jobs[0].retry_count === 1,
);

r = await alice.req('POST', '/api/campaigns', {
  body: campaignPayload('Image only for TikTok', [tiktok], [imageId]),
});
const noVideoId = r.json.campaign.id;
await alice.req('POST', `/api/campaigns/${noVideoId}/publish`, { body: {} });
const noVideo = await until(async () => {
  const c = (await alice.req('GET', `/api/campaigns/${noVideoId}`)).json;
  return c.campaign.status !== 'publishing' ? c : null;
});
check(
  'TikTok without a video fails fast with an actionable message',
  noVideo?.campaign.platforms[0].status === 'failed' &&
    /video/i.test(noVideo.campaign.platforms[0].errorMessage),
  JSON.stringify(noVideo?.campaign.platforms),
);

await alice.req('POST', `/api/platforms/${tiktok}/disconnect`, { body: {} });
r = await alice.req('POST', `/api/campaigns/${noVideoId}/publish`, { body: {} });
check(
  'publishing to a disconnected platform is blocked before anything is queued',
  r.status === 400 && /Reconnect/.test(r.json.error),
  JSON.stringify(r.json),
);
r = await alice.req('POST', `/api/platforms/${tiktok}/oauth/start`, { body: {} });
const re = await fetch((await fetch(r.json.url, { redirect: 'manual' })).headers.get('location'), {
  redirect: 'manual',
  headers: { Cookie: alice.cookie },
});
check(
  'platform can be reconnected through OAuth',
  (re.headers.get('location') || '').includes('oauth=success'),
);

console.log('\n[8] Activate / pause the real ads');
await fetch(`${MOCK}/__reset`).catch(() => {});
st = await mockState();
r = await alice.req('POST', `/api/campaigns/${incompleteId}/activate`, { body: {} });
check('cannot activate a campaign that was never published -> 400', r.status === 400);
r = await alice.req('POST', `/api/campaigns/${launchId}/activate`, { body: {} });
check('activate -> 202', r.status === 202 && r.json.jobs.length === 4, JSON.stringify(r.json));
const justAfter = (await alice.req('GET', `/api/campaigns/${launchId}`)).json.campaign;
check(
  'the campaign reports the pending activation (so the UI keeps polling)',
  justAfter.pending_status === 'active' || justAfter.status === 'active',
  JSON.stringify({ s: justAfter.status, p: justAfter.pending_status }),
);
const active = await until(async () =>
  (await alice.req('GET', `/api/campaigns/${launchId}`)).json.campaign.status === 'active' ? true : null,
);
check('campaign becomes active once the platforms confirmed', Boolean(active));
check(
  'and the pending marker is cleared',
  (await alice.req('GET', `/api/campaigns/${launchId}`)).json.campaign.pending_status === null,
);
st = await mockState();
const tiktokRoutes = st.tiktok.statusUpdates
  .map((u) => `${u.route.split('/')[1]}:${u.operation_status}`)
  .sort()
  .join();
check(
  'TikTok campaign + ad group + ad all enabled',
  tiktokRoutes === 'ad:ENABLE,adgroup:ENABLE,campaign:ENABLE',
  tiktokRoutes,
);
check(
  'Google campaign set to ENABLED',
  st.google.statusUpdates.some((u) => u.update.status === 'ENABLED'),
);
check(
  'Meta campaign/ad set/ad all ACTIVE',
  Object.values(st.meta.statuses).filter((s) => s === 'ACTIVE').length >= 3,
);
r = await alice.req('DELETE', `/api/campaigns/${launchId}`);
check('deleting a live campaign is blocked (would orphan spending ads)', r.status === 409);
await alice.req('POST', `/api/campaigns/${launchId}/pause`, { body: {} });
await until(async () =>
  (await alice.req('GET', `/api/campaigns/${launchId}`)).json.campaign.status === 'paused' ? true : null,
);
st = await mockState();
check(
  'pause switches the platform ads off again',
  st.google.statusUpdates.some((u) => u.update.status === 'PAUSED') &&
    st.tiktok.statusUpdates.some((u) => u.operation_status === 'DISABLE'),
);

console.log('\n[9] Real metrics on the dashboard');
r = await alice.req('GET', '/api/analytics/summary?days=7');
check(
  'before any sync the dashboard says there is no data (no fake numbers)',
  r.json.hasData === false && r.json.totals.impressions === 0 && r.json.changes.impressions === null,
);
r = await alice.req('POST', `/api/campaigns/${launchId}/sync-metrics`, { body: {} });
check(
  'sync-metrics queues one sync per published platform',
  r.status === 202 && r.json.queued === 4,
  JSON.stringify(r.json),
);
const summary = await until(async () => {
  const s = (await alice.req('GET', '/api/analytics/summary?days=7')).json;
  return s.byPlatform.length === 4 ? s : null;
});
check(
  'totals equal the sum of what the platforms reported',
  summary &&
    summary.totals.impressions === 14430 &&
    summary.totals.clicks === 636 &&
    Math.abs(summary.totals.spend - 312) < 0.001,
  JSON.stringify(summary?.totals),
);
check(
  'CTR and CPC are derived from real totals',
  summary &&
    Math.abs(summary.totals.ctr - (636 / 14430) * 100) < 0.001 &&
    Math.abs(summary.totals.cpc - 312 / 636) < 0.001,
);
check(
  'series covers each day of the period; per-platform and top-campaign breakdowns present',
  summary?.series.length === 7 &&
    summary.byPlatform
      .map((p) => p.platform)
      .sort()
      .join() === 'facebook,google,instagram,tiktok' &&
    summary.topCampaigns[0].title === 'Coffee Launch' &&
    summary.hasData,
);
check(
  'period-over-period change is null when there is no previous data (never invented)',
  summary?.changes.spend === null && summary.currency === 'USD',
);
const mallorySummary = (await mallory.req('GET', '/api/analytics/summary?days=7')).json;
check(
  "another user sees none of Alice's numbers",
  mallorySummary.hasData === false && mallorySummary.totals.spend === 0,
);

console.log('\n[10] Secrets stay out of URLs');
st = await mockState();
const tokens = [
  'meta-long-lived-token',
  'meta-short-token',
  'google-access',
  'google-refresh-token',
  'tiktok-token',
  'manual-fb-token',
  'manual-ig-token',
  'test-anthropic-key',
];
const leaked = st.requests.filter(
  (q) => Object.values(q.query).some((v) => tokens.includes(v)) || tokens.some((t) => q.path.includes(t)),
);
check(
  'no access token, refresh token or API key ever appeared in a URL or query string',
  leaked.length === 0,
  JSON.stringify(leaked.slice(0, 2)),
);
check(
  'every platform API call carried credentials in a header',
  st.requests
    .filter((q) => /\/(act_|campaigns|adsets|ads|customers\/)/.test(q.path))
    .every((q) => q.hasAuthHeader),
);

console.log('\n[11] API shapes the UI relies on, and job retry');
r = await alice.req('GET', '/api/campaigns');
check(
  'GET /api/campaigns returns an array (not a raw D1 result)',
  Array.isArray(r.json.campaigns) && r.json.campaigns.length >= 5,
);
r = await alice.req('GET', '/api/media');
check('GET /api/media returns an array', Array.isArray(r.json.media) && r.json.media.length === 2);
r = await alice.req('GET', '/api/status/overview');
check(
  'overview: recentActivity is an array and failed jobs are counted',
  Array.isArray(r.json.recentActivity) && r.json.jobs.failed_jobs >= 2,
  JSON.stringify(r.json.jobs),
);
r = await alice.req('GET', '/api/status/jobs?status=failed');
check(
  'failed jobs list is an array with the platform error text',
  Array.isArray(r.json.jobs) && r.json.jobs.some((j) => /ad policy/.test(j.error_message || '')),
);
for (const path of [
  '/api/status/overview',
  '/api/status/jobs',
  '/api/status/logs',
  `/api/status/campaigns/${launchId}`,
  `/api/status/platforms/${fb}`,
  '/api/status/health',
]) {
  const res = await alice.req('GET', path);
  check(
    `GET ${path.replace(launchId, ':id').replace(fb, ':id')} works (200)`,
    res.status === 200,
    `(got ${res.status}: ${JSON.stringify(res.json).slice(0, 120)})`,
  );
}
const failedJobId = failed1.jobs[0].id;
r = await alice.req('POST', `/api/status/jobs/${failedJobId}/retry`, { body: {} });
check('retrying a failed job is accepted', r.status === 200, JSON.stringify(r.json));
const retried = await until(async () => {
  const c = (await alice.req('GET', `/api/campaigns/${failId}`)).json;
  const job = c.jobs.find((j) => j.id === failedJobId);
  return job && job.status === 'failed' && c.campaign.platforms[0].status === 'failed' ? job : null;
});
check(
  'the retry really ran again and failed again for the same (policy) reason',
  retried && retried.retry_count === 1 && /ad policy/.test(retried.error_message),
  JSON.stringify(retried),
);
r = await mallory.req('POST', `/api/status/jobs/${failedJobId}/retry`, { body: {} });
check("another user cannot retry Alice's job -> 404", r.status === 404);

console.log('\n[12] Pagination, sorting and filtering');
const mkDraft = async (title, budget) =>
  (await alice.req('POST', '/api/campaigns', { body: { title, budget, platforms: [fb] } })).json.campaign.id;
await mkDraft('Zebra Promo', 5);
await mkDraft('apple promo', 50);
await mkDraft('100% Off Sale', 7);
await mkDraft('a_b test', 9);
const list = async (qs = '') => (await alice.req('GET', `/api/campaigns${qs}`)).json;
const titles = (body) => body.campaigns.map((c) => c.title);

const all = await list('?limit=100');
const total = all.pagination.total;
check(
  'list reports a total and hasMore=false when everything fits',
  total >= 9 && all.pagination.hasMore === false && all.campaigns.length === total,
  JSON.stringify(all.pagination),
);
const page1 = await list('?limit=2&offset=0');
const page2 = await list('?limit=2&offset=2');
check(
  'pagination: limit/offset return distinct pages with hasMore',
  page1.campaigns.length === 2 &&
    page1.pagination.hasMore === true &&
    page1.pagination.total === total &&
    !titles(page1).some((t) => titles(page2).includes(t)),
);
const last = await list(`?limit=5&offset=${total - 1}`);
check(
  'last page has the remaining item and hasMore=false',
  last.campaigns.length === 1 && last.pagination.hasMore === false,
);
check(
  'limit is clamped to 100 and to at least 1',
  (await list('?limit=1000')).pagination.limit === 100 && (await list('?limit=-3')).pagination.limit === 1,
);

const byTitle = titles(await list('?sort=title&order=asc&limit=100')).map((t) => t.toLowerCase());
check(
  'sort by title ascending is case-insensitive',
  byTitle.every((t, i) => i === 0 || byTitle[i - 1] <= t),
  JSON.stringify(byTitle),
);
const budgets = (await list('?sort=budget&order=desc&limit=100')).campaigns.map((c) => Number(c.budget));
check(
  'sort by budget descending',
  budgets.every((b, i) => i === 0 || budgets[i - 1] >= b),
  JSON.stringify(budgets),
);

const drafts = await list('?status=draft&limit=100');
check(
  'filter by status',
  drafts.campaigns.length >= 5 &&
    drafts.campaigns.every((c) => c.status === 'draft') &&
    titles(drafts).includes('Zebra Promo') &&
    drafts.pagination.total === drafts.campaigns.length,
);
const multi = await list('?status=draft,paused&limit=100');
check(
  'filter by several statuses at once',
  multi.campaigns.some((c) => c.status === 'paused') &&
    multi.campaigns.some((c) => c.status === 'draft') &&
    multi.campaigns.every((c) => ['draft', 'paused'].includes(c.status)),
);
check(
  'unknown statuses are ignored, not an error',
  (await list('?status=bogus&limit=100')).pagination.total === total,
);

const promo = await list('?q=promo&limit=100');
check(
  'text search is case-insensitive',
  titles(promo).includes('Zebra Promo') &&
    titles(promo).includes('apple promo') &&
    titles(promo).every((t) => /promo/i.test(t)),
);
const percent = await list('?q=%25');
check(
  'search treats % literally (no wildcard)',
  titles(percent).join() === '100% Off Sale',
  JSON.stringify(titles(percent)),
);
const underscore = await list('?q=_&limit=100');
check(
  'search treats _ literally (no wildcard)',
  underscore.campaigns.length >= 2 && underscore.campaigns.every((c) => c.title.includes('_')),
  JSON.stringify(titles(underscore)),
);

const tiktokOnly = await list('?platform=tiktok&limit=100');
check(
  'filter by platform type',
  tiktokOnly.campaigns.length >= 1 &&
    tiktokOnly.campaigns.every((c) => c.platforms.some((p) => p.platformType === 'tiktok')),
);
check(
  'platforms come inline in the list (no N+1 requests needed)',
  all.campaigns.every((c) => Array.isArray(c.platforms)) &&
    all.campaigns.some((c) => c.platforms.length === 4),
);
check(
  'combined filters are ANDed',
  (await list('?status=draft&platform=tiktok&limit=100')).campaigns.every(
    (c) => c.status === 'draft' && c.platforms.some((p) => p.platformType === 'tiktok'),
  ),
);

const bad = await list('?sort=password_hash&order=sideways');
check(
  'sorting by a non-whitelisted column falls back to the default',
  bad.sort === 'created_at' && bad.order === 'desc',
);
const inject = await alice.req(
  'GET',
  '/api/campaigns?sort=title;DROP%20TABLE%20campaigns&q=%27%20OR%201%3D1%20--',
);
check(
  'SQL-injection-style sort and search are harmless',
  inject.status === 200 && (await list('?limit=100')).pagination.total === total,
);
check(
  "another user's list is isolated and empty",
  (await mallory.req('GET', '/api/campaigns')).json.pagination.total === 0,
);

let m = (await alice.req('GET', '/api/media?sort=size&order=desc')).json;
check(
  'media: sort by size, with pagination',
  m.media.length === 2 && m.media[0].size >= m.media[1].size && m.pagination.total === 2,
  JSON.stringify(m.pagination),
);
check(
  'media: filter by type',
  (await alice.req('GET', '/api/media?type=video')).json.media.every((x) =>
    x.mime_type.startsWith('video/'),
  ) && (await alice.req('GET', '/api/media?type=image')).json.media.length === 1,
);
check(
  'media: search by name; never exposes the storage key',
  (await alice.req('GET', '/api/media?q=promo')).json.media.length === 1 &&
    !JSON.stringify(m).includes('r2_key'),
);

let jobsRes = (await alice.req('GET', '/api/status/jobs?status=failed')).json;
check(
  'jobs: filter by status with a total',
  jobsRes.jobs.length >= 2 &&
    jobsRes.jobs.every((j) => j.status === 'failed') &&
    jobsRes.pagination.total >= 2,
);
jobsRes = (await alice.req('GET', `/api/status/jobs?campaignId=${failId}`)).json;
check(
  'jobs: filter by campaign (and platform/campaign names included)',
  jobsRes.jobs.length >= 1 &&
    jobsRes.jobs.every((j) => j.campaign_id === failId) &&
    jobsRes.jobs[0].campaign_title === 'FAIL_TIKTOK Promo',
);
check('jobs: limit and offset', (await alice.req('GET', '/api/status/jobs?limit=1')).json.jobs.length === 1);

let logsRes = (await alice.req('GET', '/api/status/logs?level=error')).json;
check(
  'logs: filter by level',
  logsRes.logs.length >= 2 &&
    logsRes.logs.every((l) => l.level === 'error') &&
    typeof logsRes.logs[0].context === 'object',
);
check(
  'logs: since in the future matches nothing',
  (
    await alice.req(
      'GET',
      `/api/status/logs?since=${encodeURIComponent(new Date(Date.now() + 86400000).toISOString())}`,
    )
  ).json.pagination.total === 0,
);
check(
  'logs: an invalid date is a clear 400',
  (await alice.req('GET', '/api/status/logs?since=not-a-date')).status === 400,
);
check(
  'logs: search the message text',
  (await alice.req('GET', '/api/status/logs?q=publish')).json.logs.every((l) => /publish/i.test(l.message)),
);

console.log('\n[13] Email verification');
const anon = new Client();
const dana = new Client();
const danaEmail = `dana+${Date.now()}@example.com`;
r = await anon.req('GET', '/api/auth/capabilities');
check(
  'capabilities: the sandbox points at its inbox',
  r.json.sandboxInbox === 'http://localhost:9100/inbox',
  JSON.stringify(r.json),
);
check(
  'capabilities: email, password reset and verification are on in the sandbox',
  r.json.email === true && r.json.passwordReset === true && r.json.emailVerificationRequired === true,
  JSON.stringify(r.json),
);
r = await dana.req('POST', '/api/auth/register', { body: { email: danaEmail, password: PW, name: 'Dana' } });
check(
  'registering reports the address as not verified yet',
  r.status === 201 && r.json.user.emailVerified === false,
  JSON.stringify(r.json),
);
let mail = await waitForMail(danaEmail, /Confirm your email/);
check(
  'a confirmation email with a one-time link was sent',
  mail &&
    mail.to[0] === danaEmail &&
    mail.text.includes('http://localhost:3000/verify-email?token=') &&
    /^[0-9a-f]{64}$/.test(tokenFrom(mail)),
  JSON.stringify(mail?.text),
);
check(
  'the email is escaped, readable HTML as well as text',
  /<a href="http:\/\/localhost:3000\/verify-email/.test(mail.html) && !mail.html.includes('<script'),
);
await dana.login(danaEmail, PW);
check(
  '/me says the address is not verified',
  (await dana.req('GET', '/api/auth/me')).json.user.emailVerified === false,
);

const danaPlatform = (await dana.req('POST', '/api/platforms', { body: { name: 'FB', type: 'facebook' } }))
  .json.platform.id;
const danaCampaign = (
  await dana.req('POST', '/api/campaigns', {
    body: { title: 'Dana draft', budget: 5, platforms: [danaPlatform] },
  })
).json.campaign.id;
r = await dana.req('POST', `/api/campaigns/${danaCampaign}/publish`, { body: {} });
check(
  'an unverified user cannot publish (403 EMAIL_NOT_VERIFIED)',
  r.status === 403 && r.json.code === 'EMAIL_NOT_VERIFIED',
  JSON.stringify(r.json),
);
r = await dana.req('POST', `/api/campaigns/${danaCampaign}/activate`, { body: {} });
check('...nor activate ads', r.status === 403 && r.json.code === 'EMAIL_NOT_VERIFIED');

r = await dana.req('POST', '/api/auth/resend-verification', { body: {} });
mail = await waitForMail(danaEmail, /Confirm your email/, { count: 2 });
check(
  '"resend" sends a fresh email',
  r.status === 202 && (await mailsTo(danaEmail, /Confirm your email/)).length === 2,
);
const verifyToken = tokenFrom(mail);
r = await anon.req('POST', '/api/auth/verify-email', { body: { token: '0'.repeat(64) } });
check('a made-up token is rejected', r.status === 400 && r.json.code === 'INVALID_TOKEN');
r = await anon.req('POST', '/api/auth/verify-email', { body: { token: verifyToken } });
check(
  'the real link verifies the address (no login needed: it may be opened on another device)',
  r.status === 200 && r.json.verified === true,
  JSON.stringify(r.json),
);
r = await anon.req('POST', '/api/auth/verify-email', { body: { token: verifyToken } });
check('a link works only once', r.status === 400 && r.json.code === 'INVALID_TOKEN');
check('/me now says verified', (await dana.req('GET', '/api/auth/me')).json.user.emailVerified === true);
r = await dana.req('POST', `/api/campaigns/${danaCampaign}/publish`, { body: {} });
check(
  'a verified user passes the gate (and is then told what the draft still lacks)',
  r.status === 400 && /creative/i.test(r.json.error),
  JSON.stringify(r.json),
);
check(
  'resending when already verified says so',
  (await dana.req('POST', '/api/auth/resend-verification', { body: {} })).json.alreadyVerified === true,
);

console.log('\n[14] Password reset');
const unknown = `nobody+${Date.now()}@example.com`;
const forUnknown = await anon.req('POST', '/api/auth/forgot-password', { body: { email: unknown } });
const forDana = await anon.req('POST', '/api/auth/forgot-password', {
  body: { email: danaEmail.toUpperCase() },
});
check(
  'forgot-password answers identically for known and unknown addresses (no account enumeration)',
  forUnknown.status === 202 && forDana.status === 202 && forUnknown.json.message === forDana.json.message,
  JSON.stringify([forUnknown.json, forDana.json]),
);
const resetA = tokenFrom(await waitForMail(danaEmail, /Reset your/));
check(
  'a known address gets a reset email (address matched case-insensitively)',
  /^[0-9a-f]{64}$/.test(resetA),
);
await sleep(1200);
check('an unknown address gets nothing', (await mailsTo(unknown, /./)).length === 0);
await anon.req('POST', '/api/auth/forgot-password', { body: { email: danaEmail } });
const resetB = tokenFrom(await waitForMail(danaEmail, /Reset your/, { count: 2 }));
check('every request gets its own token', resetA !== resetB);

const oldCookie = dana.cookie;
r = await anon.req('POST', '/api/auth/reset-password', { body: { token: resetA, password: 'short1' } });
check(
  'a weak new password is refused without burning the link',
  r.status === 400 && r.json.code === 'VALIDATION_ERROR',
);
const NEW_PW = 'N3wPassw0rdXyz';
r = await anon.req('POST', '/api/auth/reset-password', { body: { token: resetA, password: NEW_PW } });
check('the link sets the new password', r.status === 200, JSON.stringify(r.json));
check(
  'every existing session was signed out',
  (await anon.req('GET', '/api/auth/me', { cookie: oldCookie })).status === 401,
);
check('the old password no longer works', (await new Client().login(danaEmail, PW)).status === 401);
const danaNew = new Client();
check('the new password works', (await danaNew.login(danaEmail, NEW_PW)).status === 200);
r = await anon.req('POST', '/api/auth/reset-password', {
  body: { token: resetA, password: 'An0therPassw0rd' },
});
check('a reset link works only once', r.status === 400 && r.json.code === 'INVALID_TOKEN');
r = await anon.req('POST', '/api/auth/reset-password', {
  body: { token: resetB, password: 'An0therPassw0rd' },
});
check(
  'an older, unused link dies when the password has changed since',
  r.status === 400 && r.json.code === 'INVALID_TOKEN',
  JSON.stringify(r.json),
);
await anon.req('POST', '/api/auth/forgot-password', { body: { email: danaEmail } });
await anon.req('POST', '/api/auth/forgot-password', { body: { email: danaEmail } });
await sleep(1500);
check(
  'one address cannot be flooded: only 3 emails per hour, silently',
  (await mailsTo(danaEmail, /Reset your/)).length === 3,
);

console.log('\n[15] Account: profile, password, sessions');
Object.assign(dana, { cookie: danaNew.cookie });
r = await dana.req('PUT', '/api/auth/profile', { body: { name: '  Dana Doe  ' } });
check(
  'profile name can be changed (trimmed)',
  r.status === 200 &&
    r.json.user.name === 'Dana Doe' &&
    (await dana.req('GET', '/api/auth/me')).json.user.name === 'Dana Doe',
);
r = await dana.req('PUT', '/api/auth/profile', { body: { name: '' } });
check('an empty name is refused', r.status === 400);

const second = new Client();
await second.login(danaEmail, NEW_PW);
r = await dana.req('POST', '/api/auth/change-password', {
  body: { currentPassword: 'WrongPassw0rd', newPassword: 'An0therPassw0rd' },
});
check('wrong current password -> 403', r.status === 403 && r.json.code === 'WRONG_PASSWORD');
r = await dana.req('POST', '/api/auth/change-password', {
  body: { currentPassword: NEW_PW, newPassword: NEW_PW },
});
check('reusing the same password is refused', r.status === 400);
r = await dana.req('POST', '/api/auth/change-password', {
  body: { currentPassword: NEW_PW, newPassword: 'weak' },
});
check('the password policy applies', r.status === 400 && r.json.code === 'VALIDATION_ERROR');
const CHANGED_PW = 'An0therPassw0rd';
r = await dana.req('POST', '/api/auth/change-password', {
  body: { currentPassword: NEW_PW, newPassword: CHANGED_PW },
});
check(
  'changing the password works and reports how many other sessions it signed out',
  r.status === 200 && r.json.signedOutElsewhere >= 1,
  JSON.stringify(r.json),
);
check(
  'this device stays signed in, other devices are signed out',
  (await dana.req('GET', '/api/auth/me')).status === 200 &&
    (await second.req('GET', '/api/auth/me')).status === 401,
);
check(
  'only the new password logs in',
  (await new Client().login(danaEmail, NEW_PW)).status === 401 &&
    (await new Client().login(danaEmail, CHANGED_PW)).status === 200,
);

const phone = new Client();
const tablet = new Client();
await phone.login(danaEmail, CHANGED_PW);
await tablet.login(danaEmail, CHANGED_PW);
r = await dana.req('GET', '/api/auth/sessions');
const sessions = r.json.sessions;
check(
  'sessions list: every device, newest first, exactly one marked current, no secrets',
  r.status === 200 &&
    sessions.length >= 3 &&
    sessions.filter((x) => x.current).length === 1 &&
    sessions.every((x) => /^[0-9a-f]{16}$/.test(x.id) && x.device && x.createdAt) &&
    !JSON.stringify(sessions).match(/[0-9a-f]{64}/),
  JSON.stringify(sessions),
);
const others = sessions.filter((x) => !x.current);
r = await dana.req('DELETE', `/api/auth/sessions/${others[0].id}`);
check(
  'one session can be signed out remotely',
  r.status === 200 &&
    (await dana.req('GET', '/api/auth/sessions')).json.sessions.length === sessions.length - 1,
);
check(
  'unknown session -> 404',
  (await dana.req('DELETE', `/api/auth/sessions/${'f'.repeat(16)}`)).status === 404,
);
check(
  "one user cannot sign out another user's session",
  (await alice.req('DELETE', `/api/auth/sessions/${sessions.find((x) => x.current).id}`)).status === 404,
);
r = await phone.req('POST', '/api/auth/logout-all', { body: {} });
check(
  '"sign out everywhere" ends every session including this one, and clears the cookie',
  r.status === 200 &&
    (await dana.req('GET', '/api/auth/me')).status === 401 &&
    (await phone.req('GET', '/api/auth/me')).status === 401 &&
    (await tablet.req('GET', '/api/auth/me')).status === 401 &&
    /ads_session=;|max-age=0/i.test(r.headers.get('set-cookie') || ''),
);
await dana.login(danaEmail, CHANGED_PW);

console.log("\n[16] A campaign's own metrics and the CSV export");
r = await alice.req('GET', `/api/campaigns/${launchId}/metrics?days=7`);
check(
  "a campaign's metrics: same shape as the dashboard, just for it",
  r.status === 200 &&
    r.json.totals.impressions === 14430 &&
    r.json.totals.clicks === 636 &&
    r.json.byPlatform.length === 4 &&
    r.json.hasData === true,
  JSON.stringify(r.json.totals),
);
check(
  'a campaign with no synced data says so',
  (await alice.req('GET', `/api/campaigns/${flakyId}/metrics`)).json.hasData === false,
);
check(
  "another user's campaign -> 404",
  (await mallory.req('GET', `/api/campaigns/${launchId}/metrics`)).status === 404,
);
check(
  'days is clamped to 1..90',
  (await alice.req('GET', `/api/campaigns/${launchId}/metrics?days=5000`)).json.days === 90,
);

r = await alice.req('GET', '/api/analytics/export?days=7');
const csvText = await r.res.text();
const csvLines = csvText.trim().split('\r\n');
check(
  'export is a CSV download with a dated filename',
  r.status === 200 &&
    /^text\/csv/.test(r.headers.get('content-type')) &&
    /attachment; filename="performance-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"/.test(
      r.headers.get('content-disposition'),
    ),
  r.headers.get('content-disposition'),
);
check(
  'header row + one row per campaign x platform x day (4 platforms x 3 days)',
  csvLines[0] === 'date,campaign,platform,impressions,clicks,ctr_percent,spend,conversions,currency' &&
    csvLines.length === 13,
  csvLines[0] + ' / ' + csvLines.length,
);
check(
  'rows carry the real numbers and the currency',
  csvLines.slice(1).every((l) => l.split(',').length === 9 && l.endsWith(',USD')) &&
    csvLines.slice(1).some((l) => l.includes(',google,')),
);
check(
  'the campaign filter gives the same rows',
  (await (await alice.req('GET', `/api/analytics/export?days=7&campaignId=${launchId}`)).res.text())
    .trim()
    .split('\r\n').length === 13,
);
check(
  "another user's export is just the header",
  (await (await mallory.req('GET', '/api/analytics/export?days=7')).res.text()).trim().split('\r\n')
    .length === 1,
);
check('the export is not cacheable', r.headers.get('cache-control') === 'no-store');

// formula injection: a campaign called =HYPERLINK(...) must not become a live formula in Excel/Sheets
const evilTitle = '=HYPERLINK("http://evil.example","click")';
const evilId = (
  await alice.req('POST', '/api/campaigns', { body: { title: evilTitle, budget: 5, platforms: [fb] } })
).json.campaign.id;
const today = new Date().toISOString().slice(0, 10);
d1(
  `INSERT INTO metrics_daily (campaign_id, platform_id, date, impressions, clicks, spend, conversions, currency) VALUES ('${evilId}', '${fb}', '${today}', 10, 1, 1.5, 0, 'USD')`,
);
const evilCsv = await (
  await alice.req('GET', `/api/analytics/export?days=1&campaignId=${evilId}`)
).res.text();
check(
  'formula injection is neutralised in the CSV',
  evilCsv.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`) && !/(^|,)=HYPERLINK/m.test(evilCsv),
  evilCsv,
);

console.log('\n[17] Campaigns finish when their end date has passed');
const mkEnded = async (title, extra) =>
  (await alice.req('POST', '/api/campaigns', { body: { title, budget: 5, platforms: [fb], ...extra } })).json
    .campaign.id;
const ended = await mkEnded('Ended Promo', { scheduleEnd: '2020-01-01' });
const endedIso = await mkEnded('Ended Promo (iso)', { scheduleEnd: '2021-06-30T23:00:00Z' });
const future = await mkEnded('Future Promo', { scheduleEnd: '2099-01-01' });
const openEnded = await mkEnded('Open-ended Promo', {});
const neverRan = await mkEnded('Old draft', { scheduleEnd: '2020-01-01' });
for (const id of [ended, endedIso, future, openEnded])
  d1(`UPDATE campaigns SET status = 'paused' WHERE id = '${id}'`);
let cron = await fetch(`${BASE}/cdn-cgi/handler/scheduled`);
if (cron.status === 404) cron = await fetch(`${BASE}/__scheduled`);
check(
  'the cron trigger can be fired locally (wrangler dev --test-scheduled)',
  cron.status === 200,
  `status ${cron.status}`,
);
const statusOf = async (id) => (await alice.req('GET', `/api/campaigns/${id}`)).json.campaign.status;
const settled = await until(async () => ((await statusOf(ended)) === 'completed' ? true : null), {
  timeout: 15000,
});
check(
  'past end date (paused or active) -> completed',
  Boolean(settled) && (await statusOf(endedIso)) === 'completed',
);
check(
  'a future end date, an open-ended campaign and a never-published draft are left alone',
  (await statusOf(future)) === 'paused' &&
    (await statusOf(openEnded)) === 'paused' &&
    (await statusOf(neverRan)) === 'draft',
);
r = await alice.req('POST', `/api/campaigns/${ended}/activate`, { body: {} });
check(
  'a finished campaign cannot be activated or published again',
  r.status === 409 &&
    (await alice.req('POST', `/api/campaigns/${ended}/publish`, { body: {} })).status === 409,
  JSON.stringify(r.json),
);
check(
  'the status filter finds finished campaigns',
  (await alice.req('GET', '/api/campaigns?status=completed&limit=100')).json.campaigns.length === 2,
);

console.log('\n[18] Deleting an account');
r = await upload(dana, 'dana.png', 'image/png', PNG);
const danaMedia = r.json.media;
const danaId = (await dana.req('GET', '/api/auth/me')).json.user.id;
const r2Key = `${danaId}/${danaMedia.id}-dana.png`;
const r2Exists = () => {
  try {
    execFileSync('npx', ['wrangler', 'r2', 'object', 'get', `ads-saas-media/${r2Key}`, '--local', '--pipe'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
};
check('the uploaded file is in storage', r2Exists());
r = await dana.req('DELETE', '/api/auth/account', { body: { password: 'WrongPassw0rd' } });
check('the wrong password cannot delete the account', r.status === 403 && r.json.code === 'WRONG_PASSWORD');
d1(`UPDATE campaigns SET status = 'active' WHERE id = '${danaCampaign}'`);
r = await dana.req('DELETE', '/api/auth/account', { body: { password: CHANGED_PW } });
check(
  'a running campaign blocks deletion (its ads would keep spending)',
  r.status === 409 && /Pause your running campaigns/.test(r.json.error),
  JSON.stringify(r.json),
);
d1(`UPDATE campaigns SET status = 'draft' WHERE id = '${danaCampaign}'`);
const danaSession = dana.cookie;
r = await dana.req('DELETE', '/api/auth/account', { body: { password: CHANGED_PW } });
check('with nothing running, the account is deleted', r.status === 200, JSON.stringify(r.json));
const count = (table, col = 'user_id') =>
  d1(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = '${danaId}'`)[0].n;
check(
  'everything the account owned is gone: user, platforms, campaigns, media rows and logs',
  count('users', 'id') === 0 &&
    count('platforms') === 0 &&
    count('campaigns') === 0 &&
    count('media') === 0 &&
    count('logs') === 0,
);
check('the uploaded file was erased from storage too', !r2Exists());
check(
  'the session is dead and the credentials no longer log in',
  (await anon.req('GET', '/api/auth/me', { cookie: danaSession })).status === 401 &&
    (await new Client().login(danaEmail, CHANGED_PW)).status === 401,
);
check(
  'other users are untouched',
  (await alice.req('GET', '/api/auth/me')).status === 200 &&
    (await alice.req('GET', '/api/campaigns?limit=1')).json.campaigns.length === 1,
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
