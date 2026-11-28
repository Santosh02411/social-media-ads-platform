import type {
  Campaign as CampaignDto,
  CampaignState,
  CampaignPlatformSummary,
  PlatformType,
  Targeting,
} from '../types';
import type { CreateCampaignInput, UpdateCampaignInput } from '../validation/schemas';
import { likePattern, Where, type ListQuery } from '../utils/query';

const DEFAULT_TARGETING: Targeting = { countries: ['US'], ageMin: 18, ageMax: 65, keywords: [] };

const parseJson = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

/** Platforms of a campaign as one JSON column (no N+1 queries when listing). */
const PLATFORMS_SUBQUERY = `
  (SELECT json_group_array(json_object(
      'id', cp.id,
      'platformId', cp.platform_id,
      'platformName', p.name,
      'platformType', p.type,
      'status', cp.status,
      'errorMessage', cp.error_message,
      'retryCount', cp.retry_count,
      'externalId', cp.external_id,
      'publishedAt', cp.published_at))
   FROM campaign_platforms cp JOIN platforms p ON p.id = cp.platform_id
   WHERE cp.campaign_id = c.id) AS platforms,
  (SELECT j.payload FROM jobs j
   WHERE j.campaign_id = c.id AND j.action = 'set_status' AND j.status IN ('pending', 'processing')
   ORDER BY j.created_at DESC LIMIT 1) AS pending_payload`;

export const CAMPAIGN_SORT_COLUMNS = {
  created_at: 'c.created_at',
  updated_at: 'c.updated_at',
  title: 'c.title COLLATE NOCASE',
  budget: 'c.budget',
  status: 'c.status',
};

export interface CampaignFilters {
  statuses?: CampaignState[];
  q?: string;
  platformType?: PlatformType;
  objective?: 'TRAFFIC' | 'AWARENESS';
}

export interface MediaLink {
  media_type: string;
  id: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  url: string;
  r2_key: string;
}

type CampaignDbRow = Omit<
  CampaignDto,
  'targeting' | 'variants' | 'publish_paused' | 'platforms' | 'pending_status'
> & {
  pending_payload: string | null;
  targeting: string | null;
  variants: string | null;
  publish_paused: number;
  platforms: string | null;
};

export class Campaign {
  constructor(private readonly db: D1Database) {}

  /** Converts a DB row into the API shape (JSON columns parsed). */
  static hydrate(row: CampaignDbRow): CampaignDto {
    const { pending_payload, ...rest } = row;
    const pending = parseJson<{ status?: string }>(pending_payload, {}).status;
    return {
      ...rest,
      pending_status: pending === 'active' || pending === 'paused' ? pending : null,
      targeting: parseJson(row.targeting, DEFAULT_TARGETING),
      variants: parseJson(row.variants, { headlines: [], descriptions: [] }),
      publish_paused: Boolean(row.publish_paused),
      platforms: parseJson<CampaignPlatformSummary[]>(row.platforms, []),
    };
  }

  async create(data: CreateCampaignInput, userId: string): Promise<CampaignDto> {
    const campaignId = crypto.randomUUID();

    await this.db
      .prepare(
        `INSERT INTO campaigns
           (id, title, description, budget, budget_type, objective, schedule_start, schedule_end,
            destination_url, headline, ad_copy, call_to_action, targeting, variants, publish_paused, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        campaignId,
        data.title,
        data.description ?? null,
        data.budget,
        data.budgetType,
        data.objective,
        data.scheduleStart ?? null,
        data.scheduleEnd ?? null,
        data.destinationUrl ?? null,
        data.headline ?? null,
        data.adCopy ?? null,
        data.callToAction,
        JSON.stringify(data.targeting),
        data.variants ? JSON.stringify(data.variants) : null,
        data.publishPaused ? 1 : 0,
        userId,
      )
      .run();

    for (const platformId of data.platforms) {
      await this.db
        .prepare('INSERT INTO campaign_platforms (id, campaign_id, platform_id) VALUES (?, ?, ?)')
        .bind(crypto.randomUUID(), campaignId, platformId)
        .run();
    }
    for (const mediaId of data.mediaIds) await this.linkMedia(campaignId, mediaId);

    return (await this.findById(campaignId)) as CampaignDto;
  }

  async findById(campaignId: string): Promise<CampaignDto | null> {
    const row = await this.db
      .prepare(`SELECT c.*, ${PLATFORMS_SUBQUERY} FROM campaigns c WHERE c.id = ?`)
      .bind(campaignId)
      .first<CampaignDbRow>();
    return row ? Campaign.hydrate(row) : null;
  }

  /** One page of the user's campaigns plus the total that matches the filters. */
  async list(
    userId: string,
    filters: CampaignFilters,
    query: ListQuery,
  ): Promise<{ items: CampaignDto[]; total: number }> {
    const where = new Where('c.user_id = ?', userId);

    if (filters.statuses?.length) {
      where.and(`c.status IN (${filters.statuses.map(() => '?').join(',')})`, ...filters.statuses);
    }
    if (filters.objective) where.and('c.objective = ?', filters.objective);
    if (filters.q) {
      const pattern = likePattern(filters.q);
      where.and(`(c.title LIKE ? ESCAPE '\\' OR c.description LIKE ? ESCAPE '\\')`, pattern, pattern);
    }
    if (filters.platformType) {
      where.and(
        `EXISTS (SELECT 1 FROM campaign_platforms cp JOIN platforms p ON p.id = cp.platform_id
                 WHERE cp.campaign_id = c.id AND p.type = ?)`,
        filters.platformType,
      );
    }

    const [{ results }, count] = await Promise.all([
      this.db
        .prepare(
          `SELECT c.*, ${PLATFORMS_SUBQUERY} FROM campaigns c
           WHERE ${where.sql} ORDER BY ${query.orderBy}, c.id LIMIT ? OFFSET ?`,
        )
        .bind(...where.params, query.limit, query.offset)
        .all<CampaignDbRow>(),
      this.db
        .prepare(`SELECT COUNT(*) AS total FROM campaigns c WHERE ${where.sql}`)
        .bind(...where.params)
        .first<{ total: number }>(),
    ]);

    return { items: results.map(Campaign.hydrate), total: count?.total ?? 0 };
  }

  /** Applies only the provided fields. */
  async update(campaignId: string, patch: UpdateCampaignInput): Promise<CampaignDto | null> {
    const columns: Record<string, [column: string, convert: (v: never) => unknown]> = {
      title: ['title', (v) => v],
      description: ['description', (v) => v ?? null],
      budget: ['budget', (v) => v],
      budgetType: ['budget_type', (v) => v],
      objective: ['objective', (v) => v],
      scheduleStart: ['schedule_start', (v) => v ?? null],
      scheduleEnd: ['schedule_end', (v) => v ?? null],
      destinationUrl: ['destination_url', (v) => v],
      headline: ['headline', (v) => v],
      adCopy: ['ad_copy', (v) => v],
      callToAction: ['call_to_action', (v) => v],
      targeting: ['targeting', (v) => JSON.stringify(v)],
      variants: ['variants', (v) => JSON.stringify(v)],
      publishPaused: ['publish_paused', (v) => (v ? 1 : 0)],
    };

    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, [column, convert]] of Object.entries(columns)) {
      if (Object.hasOwn(patch, key)) {
        sets.push(`${column} = ?`);
        values.push(convert((patch as Record<string, never>)[key]));
      }
    }

    if (sets.length > 0) {
      await this.db
        .prepare(`UPDATE campaigns SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(...values, campaignId)
        .run();
    }
    if (Array.isArray(patch.mediaIds)) {
      await this.db.prepare('DELETE FROM campaign_media WHERE campaign_id = ?').bind(campaignId).run();
      for (const mediaId of patch.mediaIds) await this.linkMedia(campaignId, mediaId);
    }

    return this.findById(campaignId);
  }

  async setStatus(campaignId: string, status: CampaignState): Promise<void> {
    await this.db
      .prepare('UPDATE campaigns SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(status, campaignId)
      .run();
  }

  async delete(campaignId: string): Promise<void> {
    // campaign_platforms, campaign_media, jobs and metrics are removed by ON DELETE CASCADE
    await this.db.prepare('DELETE FROM campaigns WHERE id = ?').bind(campaignId).run();
  }

  async linkMedia(campaignId: string, mediaId: string): Promise<void> {
    const media = await this.db
      .prepare('SELECT mime_type FROM media WHERE id = ?')
      .bind(mediaId)
      .first<{ mime_type: string }>();
    const type = media?.mime_type.startsWith('video/')
      ? 'video'
      : media?.mime_type.startsWith('image/')
        ? 'image'
        : 'text';
    await this.db
      .prepare('INSERT INTO campaign_media (id, campaign_id, media_id, media_type) VALUES (?, ?, ?, ?)')
      .bind(crypto.randomUUID(), campaignId, mediaId, type)
      .run();
  }

  async getMedia(campaignId: string): Promise<MediaLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT cm.media_type, m.id, m.filename, m.original_name, m.mime_type, m.size, m.url, m.r2_key
         FROM campaign_media cm
         JOIN media m ON cm.media_id = m.id
         WHERE cm.campaign_id = ?
         ORDER BY cm.created_at ASC`,
      )
      .bind(campaignId)
      .all<MediaLink>();
    return results;
  }

  async duplicate(campaignId: string, newTitle: string): Promise<CampaignDto> {
    const original = await this.findById(campaignId);
    if (!original) throw new Error('Campaign not found');

    const media = await this.getMedia(campaignId);
    return this.create(
      {
        title: newTitle,
        description: original.description,
        budget: original.budget,
        budgetType: original.budget_type,
        objective: original.objective,
        scheduleStart: original.schedule_start,
        scheduleEnd: original.schedule_end,
        destinationUrl: original.destination_url ?? undefined,
        headline: original.headline ?? undefined,
        adCopy: original.ad_copy ?? undefined,
        callToAction: original.call_to_action as CreateCampaignInput['callToAction'],
        targeting: original.targeting as CreateCampaignInput['targeting'],
        variants: original.variants,
        publishPaused: original.publish_paused,
        platforms: original.platforms.map((p) => p.platformId),
        mediaIds: media.map((m) => m.id),
      },
      original.user_id,
    );
  }
}
