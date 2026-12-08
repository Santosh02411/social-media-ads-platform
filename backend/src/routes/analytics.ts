import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { enqueueMetricsSync } from '../services/metrics';
import { exportRows, summarize } from '../services/analytics';
import { getBoundedInt } from '../utils/query';
import { toCsv } from '../utils/csv';

const analytics = new Hono<AppEnv>();

// Real numbers from the ad platforms, compared with the previous period of the same length
analytics.get('/summary', async (c) => {
  const days = getBoundedInt(c, 'days', { fallback: 7, min: 1, max: 90 });
  return c.json(await summarize(c.env, c.get('userId'), days));
});

// CSV for spreadsheets: one row per campaign, platform and day (?days=1..365, ?campaignId=...)
analytics.get('/export', async (c) => {
  const days = getBoundedInt(c, 'days', { fallback: 30, min: 1, max: 365 });
  const { rows, from, to } = await exportRows(
    c.env,
    c.get('userId'),
    days,
    c.req.query('campaignId') || undefined,
  );

  const csv = toCsv(
    [
      'date',
      'campaign',
      'platform',
      'impressions',
      'clicks',
      'ctr_percent',
      'spend',
      'conversions',
      'currency',
    ],
    rows.map((r) => [
      r.date,
      r.campaign,
      r.platform,
      r.impressions,
      r.clicks,
      r.impressions > 0 ? Number(((r.clicks / r.impressions) * 100).toFixed(4)) : 0,
      r.spend,
      r.conversions,
      r.currency,
    ]),
  );
  return c.body(csv, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="performance-${from}-to-${to}.csv"`,
    'Cache-Control': 'no-store',
  });
});

// "Refresh" button: queue a sync for all of the user's published campaigns
analytics.post('/sync', async (c) => {
  const queued = await enqueueMetricsSync(c.env, { userId: c.get('userId') });
  return c.json({ queued }, 202);
});

export { analytics as analyticsRoutes };
