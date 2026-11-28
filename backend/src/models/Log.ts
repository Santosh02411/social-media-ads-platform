export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogInput {
  level?: LogLevel;
  message: string;
  context?: Record<string, unknown> | null;
  userId?: string | null;
  campaignId?: string | null;
  platformId?: string | null;
}

/**
 * Activity log shown on the dashboard and status pages.
 * Context must never contain credentials.
 */
export class Log {
  constructor(private readonly db: D1Database) {}

  async create({
    level = 'info',
    message,
    context,
    userId,
    campaignId,
    platformId,
  }: LogInput): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO logs (id, level, message, context, user_id, campaign_id, platform_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        level,
        message,
        context ? JSON.stringify(context) : null,
        userId ?? null,
        campaignId ?? null,
        platformId ?? null,
      )
      .run();
  }

  private write(
    level: LogLevel,
    message: string,
    context: Record<string, unknown>,
    userId?: string | null,
    campaignId?: string | null,
    platformId?: string | null,
  ) {
    return this.create({ level, message, context, userId, campaignId, platformId });
  }

  info(
    message: string,
    context: Record<string, unknown> = {},
    userId?: string | null,
    campaignId?: string | null,
    platformId?: string | null,
  ) {
    return this.write('info', message, context, userId, campaignId, platformId);
  }

  warn(
    message: string,
    context: Record<string, unknown> = {},
    userId?: string | null,
    campaignId?: string | null,
    platformId?: string | null,
  ) {
    return this.write('warn', message, context, userId, campaignId, platformId);
  }

  error(
    message: string,
    context: Record<string, unknown> = {},
    userId?: string | null,
    campaignId?: string | null,
    platformId?: string | null,
  ) {
    return this.write('error', message, context, userId, campaignId, platformId);
  }

  /** Housekeeping for a scheduled job. */
  async deleteOldLogs(daysOld = 30): Promise<void> {
    const days = Math.max(1, Math.floor(Number(daysOld)) || 30);
    await this.db
      .prepare(`DELETE FROM logs WHERE created_at < datetime('now', ?)`)
      .bind(`-${days} days`)
      .run();
  }
}
