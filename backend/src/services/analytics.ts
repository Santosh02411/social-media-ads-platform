/**
 * Reads the synced performance numbers (metrics_daily). The same logic serves the whole account and
 * a single campaign, so a campaign's page and the dashboard can never disagree.
 */
import type { Env } from '../types';

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86400000);
const pct = (current: number, previous: number) =>
  previous > 0 ? ((current - previous) / previous) * 100 : null;

interface Totals {
  impressions: number | null;
  clicks: number | null;
  spend: number | null;
  conversions: number | null;
}

function withDerived(t: Totals | null) {
  const impressions = t?.impressions || 0;
  const clicks = t?.clicks || 0;
  const spend = t?.spend || 0;
  return {
    impressions,
    clicks,
    spend,
    conversions: t?.conversions || 0,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
    cpc: clicks > 0 ? spend / clicks : 0,
  };
}

/** The window (inclusive, UTC days) and the previous window of the same length. */
export function periods(days: number) {
  const today = new Date(`${isoDay(new Date())}T00:00:00Z`);
  const curStart = addDays(today, -(days - 1));
  const prevEnd = addDays(curStart, -1);
  const prevStart = addDays(prevEnd, -(days - 1));
  return { today, curStart, prevStart, prevEnd };
}

/** Totals, daily series, per-platform split and top campaigns, compared with the previous period. */
export async function summarize(env: Env, userId: string, days: number, campaignId?: string) {
  const { today, curStart, prevStart, prevEnd } = periods(days);
  const scope = campaignId ? ' AND c.id = ?' : '';
  const args = (from: Date, to: Date): (string | number)[] => [
    userId,
    isoDay(from),
    isoDay(to),
    ...(campaignId ? [campaignId] : []),
  ];

  const totalsQuery = `
    SELECT SUM(m.impressions) AS impressions, SUM(m.clicks) AS clicks, SUM(m.spend) AS spend, SUM(m.conversions) AS conversions
    FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id
    WHERE c.user_id = ? AND m.date BETWEEN ? AND ?${scope}`;

  const [current, previous, daily, byPlatform, topCampaigns, meta] = await Promise.all([
    env.DB.prepare(totalsQuery)
      .bind(...args(curStart, today))
      .first<Totals>(),
    env.DB.prepare(totalsQuery)
      .bind(...args(prevStart, prevEnd))
      .first<Totals>(),
    env.DB.prepare(
      `SELECT m.date, SUM(m.impressions) AS impressions, SUM(m.clicks) AS clicks, SUM(m.spend) AS spend
         FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id
         WHERE c.user_id = ? AND m.date BETWEEN ? AND ?${scope} GROUP BY m.date ORDER BY m.date`,
    )
      .bind(...args(curStart, today))
      .all<{ date: string; impressions: number; clicks: number; spend: number }>(),
    env.DB.prepare(
      `SELECT p.type AS platform, SUM(m.impressions) AS impressions, SUM(m.clicks) AS clicks, SUM(m.spend) AS spend
         FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id JOIN platforms p ON p.id = m.platform_id
         WHERE c.user_id = ? AND m.date BETWEEN ? AND ?${scope} GROUP BY p.type ORDER BY spend DESC`,
    )
      .bind(...args(curStart, today))
      .all(),
    env.DB.prepare(
      `SELECT c.id, c.title, SUM(m.impressions) AS impressions, SUM(m.clicks) AS clicks, SUM(m.spend) AS spend
         FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id
         WHERE c.user_id = ? AND m.date BETWEEN ? AND ?${scope} GROUP BY c.id ORDER BY spend DESC LIMIT 5`,
    )
      .bind(...args(curStart, today))
      .all(),
    env.DB.prepare(
      `SELECT GROUP_CONCAT(DISTINCT m.currency) AS currencies, MAX(m.synced_at) AS last_synced_at
         FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id WHERE c.user_id = ?${scope}`,
    )
      .bind(userId, ...(campaignId ? [campaignId] : []))
      .first<{ currencies: string | null; last_synced_at: string | null }>(),
  ]);

  const cur = withDerived(current);
  const prev = withDerived(previous);
  const byDate = new Map(daily.results.map((r) => [r.date, r]));
  const series = Array.from({ length: days }, (_, i) => {
    const date = isoDay(addDays(curStart, i));
    const row = byDate.get(date);
    return { date, impressions: row?.impressions || 0, clicks: row?.clicks || 0, spend: row?.spend || 0 };
  });
  const currencies = (meta?.currencies || '').split(',').filter(Boolean);

  return {
    days,
    totals: cur,
    // null when there is nothing to compare against (never a made-up number)
    changes: {
      impressions: pct(cur.impressions, prev.impressions),
      clicks: pct(cur.clicks, prev.clicks),
      spend: pct(cur.spend, prev.spend),
      ctr: pct(cur.ctr, prev.ctr),
    },
    series,
    byPlatform: byPlatform.results,
    topCampaigns: topCampaigns.results,
    currency: currencies[0] || null,
    mixedCurrencies: currencies.length > 1,
    hasData: series.some((s) => s.impressions > 0 || s.spend > 0),
    lastSyncedAt: meta?.last_synced_at || null,
  };
}

/** One row per campaign, platform and day, for the CSV export. */
export async function exportRows(env: Env, userId: string, days: number, campaignId?: string) {
  const { today, curStart } = periods(days);
  const { results } = await env.DB.prepare(
    `SELECT m.date, c.title AS campaign, p.type AS platform, m.impressions, m.clicks, m.spend, m.conversions, m.currency
       FROM metrics_daily m JOIN campaigns c ON c.id = m.campaign_id JOIN platforms p ON p.id = m.platform_id
       WHERE c.user_id = ? AND m.date BETWEEN ? AND ?${campaignId ? ' AND c.id = ?' : ''}
       ORDER BY m.date, c.title, p.type`,
  )
    .bind(userId, isoDay(curStart), isoDay(today), ...(campaignId ? [campaignId] : []))
    .all<{
      date: string;
      campaign: string;
      platform: string;
      impressions: number;
      clicks: number;
      spend: number;
      conversions: number;
      currency: string | null;
    }>();
  return { rows: results, from: isoDay(curStart), to: isoDay(today) };
}
