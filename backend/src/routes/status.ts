import { Hono } from 'hono';
import type { AppContext, AppEnv } from '../types';
import { Campaign } from '../models/Campaign';
import { Log } from '../models/Log';
import { badRequest, notFound } from '../utils/errors';
import { likePattern, parseEnumList, parseListQuery, paginationOf, Where } from '../utils/query';

const status = new Hono<AppEnv>();

const rows = <T>(result: D1Result<T>) => result.results;

const JOB_SORT = { created_at: 'j.created_at', updated_at: 'j.updated_at', status: 'j.status' };
const LOG_SORT = { created_at: 'created_at', level: 'level' };
const JOB_STATUSES = ['pending', 'processing', 'success', 'failed'] as const;
const JOB_ACTIONS = ['publish', 'set_status'] as const;
const LOG_LEVELS = ['info', 'warn', 'error', 'debug'] as const;

/** Throws unless the campaign belongs to the signed-in user. */
async function requireCampaign(c: AppContext, campaignId: string) {
  const campaign = await new Campaign(c.env.DB).findById(campaignId);
  if (!campaign || campaign.user_id !== c.get('userId')) throw notFound('Campaign');
  return campaign;
}

// Overall counts for the dashboard
status.get('/overview', async (c) => {
  const userId = c.get('userId');

  const [campaigns, platforms, jobs, recentActivity] = await Promise.all([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total_campaigns,
                COUNT(CASE WHEN status = 'active' THEN 1 END) AS active_campaigns,
                COUNT(CASE WHEN status = 'draft' THEN 1 END) AS draft_campaigns,
                COUNT(CASE WHEN status = 'paused' THEN 1 END) AS paused_campaigns,
                COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed_campaigns,
                SUM(budget) AS total_budget
         FROM campaigns WHERE user_id = ?`,
    )
      .bind(userId)
      .first(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total_platforms,
                COUNT(CASE WHEN is_connected = 1 THEN 1 END) AS connected_platforms,
                COUNT(CASE WHEN is_connected = 0 THEN 1 END) AS disconnected_platforms
         FROM platforms WHERE user_id = ?`,
    )
      .bind(userId)
      .first(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total_jobs,
                COUNT(CASE WHEN j.status = 'pending' THEN 1 END) AS pending_jobs,
                COUNT(CASE WHEN j.status = 'processing' THEN 1 END) AS processing_jobs,
                COUNT(CASE WHEN j.status = 'success' THEN 1 END) AS success_jobs,
                COUNT(CASE WHEN j.status = 'failed' THEN 1 END) AS failed_jobs
         FROM jobs j JOIN campaigns c ON j.campaign_id = c.id
         WHERE c.user_id = ?`,
    )
      .bind(userId)
      .first(),
    c.env.DB.prepare(
      `SELECT level, message, campaign_id, platform_id, created_at
         FROM logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`,
    )
      .bind(userId)
      .all()
      .then(rows),
  ]);

  return c.json({ campaigns, platforms, jobs, recentActivity });
});

// One campaign: platform state, job history, recent logs
status.get('/campaigns/:id', async (c) => {
  const campaign = await requireCampaign(c, c.req.param('id') ?? '');
  const id = campaign.id;

  const [platformStatus, jobHistory, recentLogs] = await Promise.all([
    c.env.DB.prepare(
      `SELECT cp.id, cp.platform_id, p.name AS platform_name, p.type AS platform_type, cp.status,
                cp.error_message, cp.retry_count, cp.created_at, cp.updated_at
         FROM campaign_platforms cp JOIN platforms p ON cp.platform_id = p.id
         WHERE cp.campaign_id = ? ORDER BY cp.created_at DESC`,
    )
      .bind(id)
      .all()
      .then(rows),
    c.env.DB.prepare(
      `SELECT id, action, status, error_message, retry_count, scheduled_at, processed_at, created_at
         FROM jobs WHERE campaign_id = ? ORDER BY created_at DESC LIMIT 20`,
    )
      .bind(id)
      .all()
      .then(rows),
    c.env.DB.prepare(
      `SELECT level, message, context, created_at FROM logs WHERE campaign_id = ? ORDER BY created_at DESC LIMIT 10`,
    )
      .bind(id)
      .all()
      .then(rows),
  ]);

  return c.json({ campaign, platformStatus, jobHistory, recentLogs });
});

// One platform: where it is used, recent logs
status.get('/platforms/:id', async (c) => {
  const platformId = c.req.param('id') ?? '';
  const platform = await c.env.DB.prepare(
    'SELECT id, name, type, is_connected, created_at FROM platforms WHERE id = ? AND user_id = ?',
  )
    .bind(platformId, c.get('userId'))
    .first();
  if (!platform) throw notFound('Platform');

  const [campaignPerformance, recentLogs] = await Promise.all([
    c.env.DB.prepare(
      `SELECT c.id, c.title, c.status AS campaign_status, cp.status AS platform_status,
                cp.error_message, cp.retry_count, cp.created_at
         FROM campaign_platforms cp JOIN campaigns c ON cp.campaign_id = c.id
         WHERE cp.platform_id = ? ORDER BY cp.created_at DESC LIMIT 20`,
    )
      .bind(platformId)
      .all()
      .then(rows),
    c.env.DB.prepare(
      `SELECT level, message, context, campaign_id, created_at FROM logs WHERE platform_id = ? ORDER BY created_at DESC LIMIT 10`,
    )
      .bind(platformId)
      .all()
      .then(rows),
  ]);

  return c.json({ platform, campaignPerformance, recentLogs });
});

/**
 * Publishing jobs.
 *   ?limit&offset  ?sort=created_at|updated_at|status&order=asc|desc
 *   ?status=failed,pending  ?action=publish  ?campaignId=...
 */
status.get('/jobs', async (c) => {
  const query = parseListQuery(c, { sortColumns: JOB_SORT, defaultSort: 'created_at' });
  const where = new Where('c.user_id = ?', c.get('userId'));

  const statuses = parseEnumList(c.req.query('status'), JOB_STATUSES);
  if (statuses.length) where.and(`j.status IN (${statuses.map(() => '?').join(',')})`, ...statuses);
  const action = parseEnumList(c.req.query('action'), JOB_ACTIONS)[0];
  if (action) where.and('j.action = ?', action);
  const campaignId = c.req.query('campaignId');
  if (campaignId) where.and('j.campaign_id = ?', campaignId);

  const from =
    'FROM jobs j JOIN campaigns c ON j.campaign_id = c.id JOIN platforms p ON j.platform_id = p.id';
  const [jobs, count] = await Promise.all([
    c.env.DB.prepare(
      `SELECT j.id, j.campaign_id, j.platform_id, j.action, j.status, j.error_message, j.retry_count,
                j.scheduled_at, j.processed_at, j.created_at, c.title AS campaign_title, p.name AS platform_name
         ${from} WHERE ${where.sql} ORDER BY ${query.orderBy}, j.id LIMIT ? OFFSET ?`,
    )
      .bind(...where.params, query.limit, query.offset)
      .all()
      .then(rows),
    c.env.DB.prepare(`SELECT COUNT(*) AS total ${from} WHERE ${where.sql}`)
      .bind(...where.params)
      .first<{ total: number }>(),
  ]);

  return c.json({ jobs, pagination: paginationOf(query, count?.total ?? 0) });
});

/**
 * Activity logs.
 *   ?limit&offset  ?sort=created_at|level&order  ?level=error,warn  ?campaignId  ?platformId
 *   ?since=ISO  ?until=ISO  ?q=text in the message
 */
status.get('/logs', async (c) => {
  const query = parseListQuery(c, { sortColumns: LOG_SORT, defaultSort: 'created_at', defaultLimit: 50 });
  const where = new Where('user_id = ?', c.get('userId'));

  const levels = parseEnumList(c.req.query('level'), LOG_LEVELS);
  if (levels.length) where.and(`level IN (${levels.map(() => '?').join(',')})`, ...levels);
  const campaignId = c.req.query('campaignId');
  if (campaignId) where.and('campaign_id = ?', campaignId);
  const platformId = c.req.query('platformId');
  if (platformId) where.and('platform_id = ?', platformId);

  for (const [param, op] of [
    ['since', '>='],
    ['until', '<='],
  ] as const) {
    const raw = c.req.query(param);
    if (!raw) continue;
    const time = Date.parse(raw);
    if (Number.isNaN(time)) throw badRequest(`"${param}" must be a valid date`);
    // logs.created_at is stored as "YYYY-MM-DD HH:MM:SS" (UTC)
    where.and(`created_at ${op} ?`, new Date(time).toISOString().replace('T', ' ').slice(0, 19));
  }
  const text = c.req.query('q')?.trim().slice(0, 100);
  if (text) where.and(`message LIKE ? ESCAPE '\\'`, likePattern(text));

  const [logs, count] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, level, message, context, campaign_id, platform_id, created_at
         FROM logs WHERE ${where.sql} ORDER BY ${query.orderBy}, id LIMIT ? OFFSET ?`,
    )
      .bind(...where.params, query.limit, query.offset)
      .all<{ context: string | null } & Record<string, unknown>>()
      .then(rows),
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM logs WHERE ${where.sql}`)
      .bind(...where.params)
      .first<{ total: number }>(),
  ]);

  const parsed = logs.map((log) => {
    let context: unknown = {};
    try {
      context = log.context ? JSON.parse(log.context) : {};
    } catch {
      // keep an empty context for malformed rows
    }
    return { ...log, context };
  });

  return c.json({ logs: parsed, pagination: paginationOf(query, count?.total ?? 0) });
});

// Retry a failed job (fresh attempt budget; the worker rebuilds everything from the database)
status.post('/jobs/:id/retry', async (c) => {
  const userId = c.get('userId');
  const jobId = c.req.param('id') ?? '';

  const job = await c.env.DB.prepare(
    `SELECT j.id, j.campaign_id, j.platform_id, j.action, j.status
       FROM jobs j JOIN campaigns c ON j.campaign_id = c.id
       WHERE j.id = ? AND c.user_id = ?`,
  )
    .bind(jobId, userId)
    .first<{ id: string; campaign_id: string; platform_id: string; action: string; status: string }>();

  if (!job) throw notFound('Job');
  if (job.status !== 'failed') throw badRequest('Only failed jobs can be retried');

  await c.env.DB.prepare(
    `UPDATE jobs SET status = 'pending', retry_count = 0, error_message = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  )
    .bind(jobId)
    .run();

  if (job.action === 'publish') {
    await c.env.DB.prepare(
      `UPDATE campaign_platforms SET status = 'pending', error_message = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE campaign_id = ? AND platform_id = ?`,
    )
      .bind(job.campaign_id, job.platform_id)
      .run();
  }

  await c.env.CAMPAIGN_QUEUE.send({ jobId });
  await new Log(c.env.DB).info('Job retried', { jobId }, userId, job.campaign_id, job.platform_id);
  return c.json({ message: 'Job retried successfully' });
});

// Health of the services this API depends on
status.get('/health', async (c) => {
  const probe = async (check: () => Promise<boolean>) => {
    try {
      return await check();
    } catch (error) {
      console.error('Health check failed:', error);
      return false;
    }
  };

  const services = {
    database: await probe(async () => Boolean(await c.env.DB.prepare('SELECT 1 AS ok').first())),
    kv: await probe(async () => {
      await c.env.SESSIONS.put('health-check', 'ok', { expirationTtl: 60 });
      return (await c.env.SESSIONS.get('health-check')) === 'ok';
    }),
    r2: await probe(async () => {
      await c.env.MEDIA_BUCKET.list({ limit: 1 });
      return true;
    }),
    queue: Boolean(c.env.CAMPAIGN_QUEUE),
  };

  const healthy = Object.values(services).every(Boolean);
  return c.json({ status: healthy ? 'healthy' : 'degraded', timestamp: new Date().toISOString(), services });
});

export { status as statusRoutes };
