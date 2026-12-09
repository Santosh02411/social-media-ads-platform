import type { Env } from '../types';

/**
 * Campaigns whose end date has passed are finished: the platforms stop delivering by themselves (the end
 * date was sent with the ad), so here the campaign just becomes "completed". Run by the cron trigger.
 * date() understands both "2026-12-31" and full ISO timestamps; an unparsable value never matches.
 */
export async function completeFinishedCampaigns(env: Env): Promise<number> {
  const result = await env.DB.prepare(
    `UPDATE campaigns SET status = 'completed', updated_at = CURRENT_TIMESTAMP
       WHERE status IN ('active', 'paused') AND schedule_end IS NOT NULL AND date(schedule_end) < date('now')`,
  ).run();
  return result.meta.changes ?? 0;
}
