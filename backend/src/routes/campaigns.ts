import { Hono } from 'hono';
import type { AppContext, AppEnv, Campaign as CampaignDto } from '../types';
import { Campaign, CAMPAIGN_SORT_COLUMNS, type CampaignFilters } from '../models/Campaign';
import { Log } from '../models/Log';
import { bodyOf, validateJson } from '../middleware/validate';
import { getBoundedInt, parseEnumList, parseListQuery, paginationOf } from '../utils/query';
import { badRequest, conflict, notFound, AppError, validationFailed } from '../utils/errors';
import { enqueueMetricsSync } from '../services/metrics';
import { summarize } from '../services/analytics';
import { verifiedEmailRequired } from '../services/email';
import { User } from '../models/User';
import {
  CAMPAIGN_STATES,
  OBJECTIVES,
  PLATFORM_TYPES,
  campaignCreateSchema,
  campaignDuplicateSchema,
  campaignUpdateSchema,
} from '../validation/schemas';

const campaigns = new Hono<AppEnv>();

const model = (c: AppContext) => new Campaign(c.env.DB);
const log = (c: AppContext) => new Log(c.env.DB);

/** Loads a campaign of the signed-in user (404 for missing and for someone else's). */
async function loadOwned(c: AppContext): Promise<CampaignDto> {
  const found = await model(c).findById(c.req.param('id') ?? '');
  if (!found || found.user_id !== c.get('userId')) throw notFound('Campaign');
  return found;
}

/**
 * Publishing and switching ads on spend real money, so an unconfirmed address cannot do it (only when email
 * is configured: otherwise nobody could confirm). Pausing is always allowed: stopping spend must never be blocked.
 */
async function requireVerifiedEmail(c: AppContext): Promise<void> {
  if (!verifiedEmailRequired(c.env)) return;
  const user = await new User(c.env.DB).findById(c.get('userId'));
  if (!user?.email_verified_at) {
    throw new AppError(
      403,
      'Confirm your email address before publishing ads. Check your inbox, or ask for a new link in Settings.',
      'EMAIL_NOT_VERIFIED',
    );
  }
}

const placeholders = (items: readonly unknown[]) => items.map(() => '?').join(',');

/** Every id must belong to the user (prevents linking someone else's platforms/media). */
async function ownsAll(
  c: AppContext,
  table: 'platforms' | 'media',
  ids: readonly string[],
): Promise<boolean> {
  if (ids.length === 0) return true;
  const { results } = await c.env.DB.prepare(
    `SELECT id FROM ${table} WHERE user_id = ? AND id IN (${placeholders(ids)})`,
  )
    .bind(c.get('userId'), ...ids)
    .all();
  return results.length === new Set(ids).size;
}

/** Creates one pending job per platform and puts them on the queue. */
async function queueJobs(
  c: AppContext,
  campaignId: string,
  platformIds: string[],
  action: 'publish' | 'set_status',
  payload: Record<string, unknown> = {},
) {
  const jobs = platformIds.map((platformId) => ({ id: crypto.randomUUID(), platformId }));

  await c.env.DB.batch(
    jobs.map((job) =>
      c.env.DB.prepare(
        `INSERT INTO jobs (id, campaign_id, platform_id, action, status, payload) VALUES (?, ?, ?, ?, 'pending', ?)`,
      ).bind(job.id, campaignId, job.platformId, action, JSON.stringify(payload)),
    ),
  );

  try {
    await c.env.CAMPAIGN_QUEUE.sendBatch(jobs.map((job) => ({ body: { jobId: job.id } })));
  } catch (error) {
    await c.env.DB.batch(
      jobs.map((job) =>
        c.env.DB.prepare(
          `UPDATE jobs SET status = 'failed', error_message = 'Could not queue the job' WHERE id = ?`,
        ).bind(job.id),
      ),
    );
    throw error;
  }
  return jobs;
}

/**
 * List campaigns.
 *   ?limit=20&offset=0                       pagination (max 100)
 *   ?sort=created_at|updated_at|title|budget|status&order=asc|desc
 *   ?status=draft,paused  ?q=text  ?platform=facebook  ?objective=TRAFFIC
 */
campaigns.get('/', async (c) => {
  const query = parseListQuery(c, { sortColumns: CAMPAIGN_SORT_COLUMNS, defaultSort: 'created_at' });
  const filters: CampaignFilters = {
    statuses: parseEnumList(c.req.query('status'), CAMPAIGN_STATES),
    q: c.req.query('q')?.trim().slice(0, 100) || undefined,
    platformType: parseEnumList(c.req.query('platform'), PLATFORM_TYPES)[0],
    objective: parseEnumList(c.req.query('objective'), OBJECTIVES)[0],
  };

  const { items, total } = await model(c).list(c.get('userId'), filters, query);
  return c.json({
    campaigns: items,
    pagination: paginationOf(query, total),
    sort: query.sort,
    order: query.order,
  });
});

// One campaign, with its media and recent jobs (the UI polls this while publishing)
campaigns.get('/:id', async (c) => {
  const campaign = await loadOwned(c);

  const media = (await model(c).getMedia(campaign.id)).map(({ r2_key: _key, ...rest }) => rest);
  const { results: jobs } = await c.env.DB.prepare(
    `SELECT id, platform_id, action, status, error_message, retry_count, updated_at
       FROM jobs WHERE campaign_id = ? ORDER BY created_at DESC LIMIT 20`,
  )
    .bind(campaign.id)
    .all();

  return c.json({ campaign, media, jobs });
});

// Create
campaigns.post('/', validateJson(campaignCreateSchema), async (c) => {
  const userId = c.get('userId');
  const data = bodyOf(c, campaignCreateSchema);

  if (!(await ownsAll(c, 'platforms', data.platforms)))
    throw badRequest('One or more selected platforms were not found');
  if (!(await ownsAll(c, 'media', data.mediaIds)))
    throw badRequest('One or more selected media files were not found');

  const created = await model(c).create(data, userId);
  await log(c).info(
    'Campaign created',
    { campaignId: created.id, title: created.title, platforms: data.platforms.length },
    userId,
    created.id,
  );
  return c.json({ campaign: created }, 201);
});

// Update the local campaign (what will be sent at the next publish)
campaigns.put('/:id', validateJson(campaignUpdateSchema), async (c) => {
  const campaign = await loadOwned(c);
  if (campaign.status === 'publishing')
    throw conflict('The campaign is being published. Try again in a moment.');

  const patch = bodyOf(c, campaignUpdateSchema);
  if (patch.mediaIds && !(await ownsAll(c, 'media', patch.mediaIds))) {
    throw badRequest('One or more selected media files were not found');
  }

  // The stored lifetime/end-date rule must still hold after a partial update
  const budgetType = patch.budgetType ?? campaign.budget_type;
  const scheduleEnd = 'scheduleEnd' in patch ? patch.scheduleEnd : campaign.schedule_end;
  if (budgetType === 'lifetime' && !scheduleEnd) {
    throw validationFailed([{ field: 'scheduleEnd', message: 'A lifetime budget needs an end date' }]);
  }

  const updated = await model(c).update(campaign.id, patch);
  await log(c).info(
    'Campaign updated',
    { campaignId: campaign.id, updates: Object.keys(patch) },
    c.get('userId'),
    campaign.id,
  );

  const published = campaign.platforms.some((p) => p.status === 'success');
  return c.json({
    campaign: updated,
    ...(published
      ? {
          warning:
            'Changes are saved here only. Ads that are already live on the platforms are not modified.',
        }
      : {}),
  });
});

// Delete
campaigns.delete('/:id', async (c) => {
  const campaign = await loadOwned(c);

  // Deleting the record would orphan ads that keep spending money on the platforms
  if (campaign.status === 'active' || campaign.status === 'publishing') {
    throw conflict('Pause the campaign before deleting it, so no ads keep running on the platforms.');
  }

  await model(c).delete(campaign.id);
  await log(c).info('Campaign deleted', { campaignId: campaign.id, title: campaign.title }, c.get('userId'));

  const leftovers = campaign.platforms.some((p) => p.status === 'success');
  return c.json({
    message: 'Campaign deleted successfully',
    ...(leftovers
      ? {
          warning:
            'Paused ads may still exist in your ad accounts. Remove them there if you no longer need them.',
        }
      : {}),
  });
});

// Publish: creates the campaign on every selected platform (asynchronously, via the queue)
campaigns.post('/:id/publish', async (c) => {
  const campaign = await loadOwned(c);
  await requireVerifiedEmail(c);
  if (campaign.status === 'completed') throw conflict('This campaign has finished its run.');
  if (campaign.status === 'publishing') throw conflict('This campaign is already being published');

  const missing = (
    [
      ['headline', campaign.headline],
      ['ad text', campaign.ad_copy],
      ['destination URL', campaign.destination_url],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([label]) => label);
  if (missing.length > 0) throw badRequest(`Complete the creative first: missing ${missing.join(', ')}`);

  const targets = campaign.platforms.filter((p) => p.status !== 'success');
  if (campaign.platforms.length === 0) throw badRequest('The campaign has no platforms');
  if (targets.length === 0) throw conflict('The campaign is already published on all its platforms');

  const { results: connected } = await c.env.DB.prepare(
    `SELECT id, name FROM platforms WHERE user_id = ? AND is_connected = 1 AND id IN (${placeholders(targets)})`,
  )
    .bind(c.get('userId'), ...targets.map((p) => p.platformId))
    .all<{ id: string; name: string }>();
  const connectedIds = new Set(connected.map((p) => p.id));
  const disconnected = targets.filter((p) => !connectedIds.has(p.platformId)).map((p) => p.platformName);
  if (disconnected.length > 0)
    throw badRequest(`Reconnect these platforms first: ${disconnected.join(', ')}`);

  const platformIds = targets.map((p) => p.platformId);
  await c.env.DB.prepare(
    `UPDATE campaign_platforms SET status = 'pending', error_message = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE campaign_id = ? AND platform_id IN (${placeholders(platformIds)})`,
  )
    .bind(campaign.id, ...platformIds)
    .run();
  await model(c).setStatus(campaign.id, 'publishing');

  let jobs;
  try {
    jobs = await queueJobs(c, campaign.id, platformIds, 'publish');
  } catch (error) {
    await model(c).setStatus(campaign.id, 'draft');
    console.error('Queueing publish jobs failed:', error);
    throw new AppError(503, 'Could not start publishing. Please try again.', 'QUEUE_UNAVAILABLE');
  }

  await log(c).info(
    'Campaign publish started',
    { campaignId: campaign.id, platforms: platformIds.length },
    c.get('userId'),
    campaign.id,
  );

  return c.json(
    {
      message: campaign.publish_paused
        ? 'Publishing started. Ads are created paused on the platforms; activate them when ready.'
        : 'Publishing started.',
      jobs: jobs.map((j) => ({ id: j.id, platformId: j.platformId })),
    },
    202,
  );
});

// Activate / pause what was published (turns the real ads on or off)
for (const [action, status] of [
  ['activate', 'active'],
  ['pause', 'paused'],
] as const) {
  campaigns.post(`/:id/${action}`, async (c) => {
    const campaign = await loadOwned(c);
    if (action === 'activate') {
      await requireVerifiedEmail(c);
      if (campaign.status === 'completed') throw conflict('This campaign has finished its run.');
    }
    if (campaign.status === 'publishing') throw conflict('The campaign is still being published');

    const published = campaign.platforms.filter((p) => p.status === 'success');
    if (published.length === 0) throw badRequest('Publish the campaign first');

    const jobs = await queueJobs(
      c,
      campaign.id,
      published.map((p) => p.platformId),
      'set_status',
      { status },
    );
    await log(c).info(
      `Campaign ${action} requested`,
      { campaignId: campaign.id },
      c.get('userId'),
      campaign.id,
    );
    return c.json(
      {
        message: `${action === 'activate' ? 'Activation' : 'Pause'} requested`,
        jobs: jobs.map((j) => ({ id: j.id, platformId: j.platformId })),
      },
      202,
    );
  });
}

// This campaign's own numbers (same shape as the dashboard summary)
campaigns.get('/:id/metrics', async (c) => {
  const campaign = await loadOwned(c);
  const days = getBoundedInt(c, 'days', { fallback: 30, min: 1, max: 90 });
  return c.json(await summarize(c.env, c.get('userId'), days, campaign.id));
});

// Pull fresh performance numbers now
campaigns.post('/:id/sync-metrics', async (c) => {
  const campaign = await loadOwned(c);
  const queued = await enqueueMetricsSync(c.env, { userId: c.get('userId'), campaignId: campaign.id });
  return c.json({ queued }, 202);
});

// Duplicate
campaigns.post('/:id/duplicate', validateJson(campaignDuplicateSchema), async (c) => {
  const campaign = await loadOwned(c);
  const copy = await model(c).duplicate(campaign.id, bodyOf(c, campaignDuplicateSchema).newTitle);
  await log(c).info(
    'Campaign duplicated',
    { originalId: campaign.id, newId: copy.id },
    c.get('userId'),
    copy.id,
  );
  return c.json({ campaign: copy }, 201);
});

// Media attached to a campaign
campaigns.get('/:id/media', async (c) => {
  const campaign = await loadOwned(c);
  const media = (await model(c).getMedia(campaign.id)).map(({ r2_key: _key, ...rest }) => rest);
  return c.json({ media });
});

export { campaigns as campaignRoutes };
