import type { MediaRow, PublicMedia } from '../types';
import { likePattern, Where, type ListQuery } from '../utils/query';

const PUBLIC_COLUMNS = 'id, filename, original_name, mime_type, size, url, user_id, created_at, updated_at';

export const MEDIA_SORT_COLUMNS = {
  created_at: 'created_at',
  size: 'size',
  original_name: 'original_name COLLATE NOCASE',
};

export type MediaKind = 'image' | 'video' | 'text';

export interface MediaFilters {
  kind?: MediaKind;
  q?: string;
}

interface CampaignMediaLink {
  id: string;
  campaign_id: string;
  media_id: string;
  media_type: string;
  ad_copy: string | null;
  created_at: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  url: string;
}

export interface MediaStats {
  total_files: number;
  total_size: number | null;
  image_count: number;
  video_count: number;
  text_count: number;
}

export class Media {
  constructor(
    private readonly db: D1Database,
    private readonly bucket: R2Bucket,
  ) {}

  async create(
    data: { filename: string; originalName: string; mimeType: string; size: number },
    userId: string,
    file: Blob,
  ): Promise<PublicMedia> {
    const mediaId = crypto.randomUUID();
    const r2Key = `${userId}/${mediaId}-${data.filename}`;

    // R2 objects have no public URL; files are served through the API
    await this.bucket.put(r2Key, file, { httpMetadata: { contentType: data.mimeType } });
    const url = `/api/media/${mediaId}/file`;

    await this.db
      .prepare(
        `INSERT INTO media (id, filename, original_name, mime_type, size, r2_key, url, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(mediaId, data.filename, data.originalName, data.mimeType, data.size, r2Key, url, userId)
      .run();

    return (await this.findPublicById(mediaId)) as PublicMedia;
  }

  findById(mediaId: string): Promise<MediaRow | null> {
    return this.db.prepare('SELECT * FROM media WHERE id = ?').bind(mediaId).first<MediaRow>();
  }

  findPublicById(mediaId: string): Promise<PublicMedia | null> {
    return this.db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM media WHERE id = ?`)
      .bind(mediaId)
      .first<PublicMedia>();
  }

  /** One page of the user's media plus the total that matches the filters. */
  async list(
    userId: string,
    filters: MediaFilters,
    query: ListQuery,
  ): Promise<{ items: PublicMedia[]; total: number }> {
    const where = new Where('user_id = ?', userId);
    if (filters.kind) where.and('mime_type LIKE ?', `${filters.kind}/%`);
    if (filters.q) {
      where.and(
        `(original_name LIKE ? ESCAPE '\\' OR filename LIKE ? ESCAPE '\\')`,
        likePattern(filters.q),
        likePattern(filters.q),
      );
    }

    const [{ results }, count] = await Promise.all([
      this.db
        .prepare(
          `SELECT ${PUBLIC_COLUMNS} FROM media WHERE ${where.sql} ORDER BY ${query.orderBy}, id LIMIT ? OFFSET ?`,
        )
        .bind(...where.params, query.limit, query.offset)
        .all<PublicMedia>(),
      this.db
        .prepare(`SELECT COUNT(*) AS total FROM media WHERE ${where.sql}`)
        .bind(...where.params)
        .first<{ total: number }>(),
    ]);

    return { items: results, total: count?.total ?? 0 };
  }

  async delete(media: MediaRow): Promise<void> {
    await this.bucket.delete(media.r2_key);
    await this.db
      .prepare('DELETE FROM media WHERE id = ? AND user_id = ?')
      .bind(media.id, media.user_id)
      .run();
  }

  async linkToCampaign(mediaId: string, campaignId: string, mediaType: string, adCopy: string | null = null) {
    await this.db
      .prepare(
        'INSERT INTO campaign_media (id, campaign_id, media_id, media_type, ad_copy) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(crypto.randomUUID(), campaignId, mediaId, mediaType, adCopy)
      .run();
    return this.getCampaignMedia(campaignId);
  }

  async unlinkFromCampaign(mediaId: string, campaignId: string) {
    await this.db
      .prepare('DELETE FROM campaign_media WHERE campaign_id = ? AND media_id = ?')
      .bind(campaignId, mediaId)
      .run();
    return this.getCampaignMedia(campaignId);
  }

  async getCampaignMedia(campaignId: string): Promise<CampaignMediaLink[]> {
    const { results } = await this.db
      .prepare(
        `SELECT cm.*, m.filename, m.original_name, m.mime_type, m.size, m.url
         FROM campaign_media cm
         JOIN media m ON cm.media_id = m.id
         WHERE cm.campaign_id = ?
         ORDER BY cm.created_at DESC`,
      )
      .bind(campaignId)
      .all<CampaignMediaLink>();
    return results;
  }

  getStats(userId: string): Promise<MediaStats | null> {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS total_files, SUM(size) AS total_size,
                COUNT(CASE WHEN mime_type LIKE 'image/%' THEN 1 END) AS image_count,
                COUNT(CASE WHEN mime_type LIKE 'video/%' THEN 1 END) AS video_count,
                COUNT(CASE WHEN mime_type LIKE 'text/%' THEN 1 END) AS text_count
         FROM media WHERE user_id = ?`,
      )
      .bind(userId)
      .first<MediaStats>();
  }
}
