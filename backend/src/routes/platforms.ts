import { Hono } from 'hono';
import type { AppContext, AppEnv, PlatformConfig, PlatformRecord } from '../types';
import { Platform } from '../models/Platform';
import { Log } from '../models/Log';
import { bodyOf, parseWith, readJson, validateJson } from '../middleware/validate';
import {
  accountSelectSchema,
  credentialSchemaFor,
  platformCreateSchema,
  platformUpdateSchema,
} from '../validation/schemas';
import { adapterFactory, SUPPORTED_PLATFORMS } from '../adapters/AdapterFactory';
import { PlatformError } from '../adapters/http';
import { getEndpoints, isSandbox } from '../adapters/endpoints';
import { buildAuthUrl, oauthConfigured, OAUTH_STATE_TTL_SECONDS } from '../services/oauth';
import { randomHex } from '../utils/crypto';
import { badRequest, notFound, AppError } from '../utils/errors';

const platforms = new Hono<AppEnv>();

const model = (c: AppContext) => new Platform(c.env.DB, c.env.ENCRYPTION_KEY);
const log = (c: AppContext) => new Log(c.env.DB);

/** Loads a platform of the signed-in user; "missing" and "someone else's" look the same (404). */
async function loadOwned(c: AppContext): Promise<PlatformRecord> {
  const platform = await model(c).findById(c.req.param('id') ?? '');
  if (!platform || platform.user_id !== c.get('userId')) throw notFound('Platform');
  return platform;
}

/** Checks credentials against the real platform API. */
const validateAgainstPlatform = (c: AppContext, platform: PlatformRecord, config: PlatformConfig) =>
  adapterFactory.create({ ...platform, config }, c.env).validateCredentials();

// Which providers can use "Connect with ..." and whether we are talking to a sandbox
platforms.get('/providers', (c) => {
  const ep = getEndpoints(c.env);
  const providers = Object.fromEntries(
    SUPPORTED_PLATFORMS.map((type) => [type, { oauth: oauthConfigured(c.env, type) }]),
  );
  return c.json({
    providers,
    sandbox: isSandbox(c.env),
    apiVersions: { meta: ep.metaVersion, googleAds: ep.googleAdsVersion },
  });
});

// List the user's platforms (credentials are never returned)
platforms.get('/', async (c) => {
  const list = await model(c).findByUserId(c.get('userId'));
  return c.json({ platforms: list.map(Platform.toPublic) });
});

platforms.get('/connected', async (c) => {
  const list = await model(c).getConnectedPlatforms(c.get('userId'));
  return c.json({ platforms: list.map(Platform.toPublic) });
});

platforms.get('/:id', async (c) => c.json({ platform: Platform.toPublic(await loadOwned(c)) }));

platforms.post('/', validateJson(platformCreateSchema), async (c) => {
  const userId = c.get('userId');
  const created = await model(c).create(bodyOf(c, platformCreateSchema), userId);
  await log(c).info(
    'Platform created',
    { platformId: created.id, name: created.name, type: created.type },
    userId,
    null,
    created.id,
  );
  return c.json({ platform: Platform.toPublic(created) }, 201);
});

platforms.put('/:id', validateJson(platformUpdateSchema), async (c) => {
  const platform = await loadOwned(c);
  const updated = await model(c).rename(platform.id, bodyOf(c, platformUpdateSchema).name);
  await log(c).info(
    'Platform updated',
    { platformId: platform.id, updates: ['name'] },
    c.get('userId'),
    null,
    platform.id,
  );
  return c.json({ platform: Platform.toPublic(updated as PlatformRecord) });
});

platforms.delete('/:id', async (c) => {
  const platform = await loadOwned(c);
  await model(c).delete(platform.id);
  await log(c).info('Platform deleted', { platformId: platform.id, name: platform.name }, c.get('userId'));
  return c.json({ message: 'Platform deleted successfully' });
});

// Manual connect: the credentials are verified against the real platform before they are saved
platforms.post('/:id/connect', async (c) => {
  const platform = await loadOwned(c);
  const schema = credentialSchemaFor(platform.type);
  if (!schema) throw badRequest('Unknown platform type');

  const credentials = parseWith(schema, await readJson(c)) as PlatformConfig;
  const info = await validateAgainstPlatform(c, platform, { ...platform.config, ...credentials });
  const connected = await model(c).connect(platform.id, { ...credentials, authMethod: 'manual' }, info);

  // Log which platform, never the credential values
  await log(c).info(
    'Platform connected',
    { platformId: platform.id, platformType: platform.type, method: 'manual' },
    c.get('userId'),
    null,
    platform.id,
  );
  return c.json({ platform: Platform.toPublic(connected) });
});

// Disconnect: also wipes the stored credentials
platforms.post('/:id/disconnect', async (c) => {
  const platform = await loadOwned(c);
  const disconnected = await model(c).disconnect(platform.id);
  await log(c).info(
    'Platform disconnected',
    { platformId: platform.id, platformType: platform.type },
    c.get('userId'),
    null,
    platform.id,
  );
  return c.json({ platform: Platform.toPublic(disconnected) });
});

// Test connection: a real call to the platform with the stored credentials
platforms.post('/:id/test', async (c) => {
  const platform = await loadOwned(c);
  if (!platform.is_connected) throw badRequest('Platform is not connected');

  let result: { success: boolean; message: string; code?: string };
  try {
    const info = await validateAgainstPlatform(c, platform, platform.config);
    result = { success: true, message: `Connected to ${info.accountName || 'your account'}` };
  } catch (error) {
    // A failed test is a normal answer here, not an HTTP error
    if (!(error instanceof PlatformError)) throw error;
    result = { success: false, message: error.message, code: error.code };
  }

  await log(c).info(
    'Platform connection tested',
    { platformId: platform.id, success: result.success },
    c.get('userId'),
    null,
    platform.id,
  );
  return c.json(result);
});

// Start "Connect with <platform>": returns the provider's consent-screen URL
platforms.post('/:id/oauth/start', async (c) => {
  const platform = await loadOwned(c);

  if (!oauthConfigured(c.env, platform.type)) {
    throw new AppError(
      501,
      `One-click connect is not configured for ${platform.type}. Enter credentials manually.`,
      'OAUTH_NOT_CONFIGURED',
    );
  }

  // Single-use, short-lived, bound to this user and platform (CSRF protection for the flow)
  const state = randomHex(24);
  await c.env.SESSIONS.put(
    `oauth:${state}`,
    JSON.stringify({ userId: c.get('userId'), platformId: platform.id, type: platform.type }),
    { expirationTtl: OAUTH_STATE_TTL_SECONDS },
  );

  return c.json({ url: buildAuthUrl(c.env, platform.type, state) });
});

// Ad accounts / pages the connected token can use
platforms.get('/:id/accounts', async (c) => {
  const platform = await loadOwned(c);
  if (!platform.is_connected) throw badRequest('Platform is not connected');

  const options = await adapterFactory.create(platform, c.env).listAccounts();
  return c.json({
    ...options,
    selected: {
      accountId: platform.config.accountId || null,
      pageId: platform.config.pageId || null,
      instagramUserId: platform.config.instagramUserId || null,
    },
  });
});

// Switch the ad account / page used for publishing (must be one the token can access)
platforms.post('/:id/select-account', validateJson(accountSelectSchema), async (c) => {
  const platform = await loadOwned(c);
  if (!platform.is_connected) throw badRequest('Platform is not connected');

  const choice = bodyOf(c, accountSelectSchema);
  const options = await adapterFactory.create(platform, c.env).listAccounts();

  const account = options.accounts.find((a) => a.id === choice.accountId);
  if (!account) throw badRequest('That account is not available for this connection');

  const patch: PlatformConfig = {
    accountId: account.id,
    accountName: account.name,
    currency: account.currency || platform.config.currency || null,
  };

  if (platform.type === 'facebook' || platform.type === 'instagram') {
    const page = (options.pages || []).find((p) => p.id === choice.pageId);
    if (!page) throw badRequest('Choose one of your Facebook Pages');
    patch.pageId = page.id;
    if (platform.type === 'instagram') {
      if (!page.instagramUserId) throw badRequest('That Page has no linked Instagram business account');
      patch.instagramUserId = page.instagramUserId;
    }
  }

  const updated = await model(c).connect(platform.id, patch, {
    accountName: patch.accountName,
    currency: patch.currency,
  });
  return c.json({ platform: Platform.toPublic(updated) });
});

export { platforms as platformRoutes };
