import { Hono } from 'hono';
import type { AppContext, AppEnv, MediaRow } from '../types';
import { Media, MEDIA_SORT_COLUMNS, type MediaKind } from '../models/Media';
import { Log } from '../models/Log';
import { bodyOf, validateJson } from '../middleware/validate';
import { mediaLinkSchema } from '../validation/schemas';
import { signMediaUrl, verifyMediaSignature } from '../utils/mediaUrls';
import { getBoundedInt, parseEnumList, parseListQuery, paginationOf } from '../utils/query';
import { badRequest, forbidden, notFound } from '../utils/errors';
import { ACCEPTED_TYPES, sanitizeFilename, signatureMatches } from '../utils/fileSignature';

const media = new Hono<AppEnv>();

const model = (c: AppContext) => new Media(c.env.DB, c.env.MEDIA_BUCKET);

const MAX_SIZE = 50 * 1024 * 1024; // 50MB

/** Loads a media file of the signed-in user (404 for missing and for someone else's). */
async function loadOwned(c: AppContext): Promise<MediaRow> {
  const file = await model(c).findById(c.req.param('id') ?? '');
  if (!file || file.user_id !== c.get('userId')) throw notFound('Media');
  return file;
}

/** Streams an R2 object with safe headers (no sniffing, no inline scripts). */
async function streamMedia(c: AppContext, file: MediaRow): Promise<Response> {
  const object = await c.env.MEDIA_BUCKET.get(file.r2_key);
  if (!object) throw notFound('File');
  return new Response(object.body, {
    headers: {
      'Content-Type': file.mime_type,
      'Content-Length': String(object.size),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=300',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}

/**
 * List media.
 *   ?limit&offset  ?sort=created_at|size|original_name&order=asc|desc  ?type=image|video|text  ?q=text
 */
media.get('/', async (c) => {
  const query = parseListQuery(c, { sortColumns: MEDIA_SORT_COLUMNS, defaultSort: 'created_at' });
  const { items, total } = await model(c).list(
    c.get('userId'),
    {
      kind: parseEnumList<MediaKind>(c.req.query('type'), ['image', 'video', 'text'])[0],
      q: c.req.query('q')?.trim().slice(0, 100) || undefined,
    },
    query,
  );
  return c.json({
    media: items,
    pagination: paginationOf(query, total),
    sort: query.sort,
    order: query.order,
  });
});

// Get media stats (declared before '/:id' routes)
media.get('/stats/summary', async (c) => c.json({ stats: await model(c).getStats(c.get('userId')) }));

// Upload
media.post('/', async (c) => {
  const form = await c.req.formData().catch(() => {
    throw badRequest('Upload the file as multipart/form-data in a "file" field');
  });
  const file = form.get('file');
  if (!file || typeof file === 'string') throw badRequest('No file provided');

  if (!ACCEPTED_TYPES.includes(file.type))
    throw badRequest('Invalid file type. Supported types: JPEG, PNG, GIF, MP4, MOV, TXT');
  if (file.size > MAX_SIZE) throw badRequest('File too large. Maximum size is 50MB');

  // The type is only a claim by the browser: the file's own first bytes must agree with it
  const head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  if (!signatureMatches(file.type, head)) {
    throw badRequest(
      'The file content does not match its type. Upload a real JPEG, PNG, GIF, MP4, MOV or plain-text file.',
    );
  }

  const userId = c.get('userId');
  const created = await model(c).create(
    {
      filename: sanitizeFilename(file.name),
      originalName: sanitizeFilename(file.name),
      mimeType: file.type,
      size: file.size,
    },
    userId,
    file,
  );

  await new Log(c.env.DB).info(
    'Media uploaded',
    { mediaId: created.id, filename: created.filename, size: created.size, mimeType: created.mime_type },
    userId,
  );
  return c.json({ media: created }, 201);
});

// Stream the file to its owner (used by <img>/<video> in the dashboard)
media.get('/:id/file', async (c) => streamMedia(c, await loadOwned(c)));

// Signed URL for ad platforms (see utils/mediaUrls.ts)
media.get('/:id/signed-url', async (c) => {
  const file = await loadOwned(c);
  const expiresIn = getBoundedInt(c, 'expiresIn', { fallback: 3600, min: 60, max: 86400 });
  return c.json({ signedUrl: await signMediaUrl(c.env, file.id, expiresIn) });
});

// Link media to a campaign
media.post('/:id/link-to-campaign', validateJson(mediaLinkSchema), async (c) => {
  const userId = c.get('userId');
  const file = await loadOwned(c);
  const { campaignId, mediaType, adCopy } = bodyOf(c, mediaLinkSchema);

  const owned = await c.env.DB.prepare('SELECT id FROM campaigns WHERE id = ? AND user_id = ?')
    .bind(campaignId, userId)
    .first();
  if (!owned) throw notFound('Campaign');

  const campaignMedia = await model(c).linkToCampaign(file.id, campaignId, mediaType, adCopy ?? null);
  await new Log(c.env.DB).info(
    'Media linked to campaign',
    { mediaId: file.id, campaignId, mediaType },
    userId,
    campaignId,
  );
  return c.json({ campaignMedia }, 201);
});

media.delete('/:id/unlink-from-campaign', async (c) => {
  const userId = c.get('userId');
  const file = await loadOwned(c);
  const campaignId = c.req.query('campaignId');
  if (!campaignId) throw badRequest('Campaign ID is required');

  const owned = await c.env.DB.prepare('SELECT id FROM campaigns WHERE id = ? AND user_id = ?')
    .bind(campaignId, userId)
    .first();
  if (!owned) throw notFound('Campaign');

  await model(c).unlinkFromCampaign(file.id, campaignId);
  await new Log(c.env.DB).info(
    'Media unlinked from campaign',
    { mediaId: file.id, campaignId },
    userId,
    campaignId,
  );
  return c.json({ message: 'Media unlinked from campaign successfully' });
});

// One media file (metadata only; no storage key)
media.get('/:id', async (c) => {
  const file = await loadOwned(c);
  const { r2_key: _key, ...publicFile } = file;
  return c.json({ media: publicFile });
});

media.delete('/:id', async (c) => {
  const file = await loadOwned(c);
  await model(c).delete(file);
  await new Log(c.env.DB).info(
    'Media deleted',
    { mediaId: file.id, filename: file.filename },
    c.get('userId'),
  );
  return c.json({ message: 'Media deleted successfully' });
});

export { media as mediaRoutes };

// Public, HMAC-signed download used by ad platforms (no cookie needed)
export const publicMediaRoutes = new Hono<AppEnv>();
publicMediaRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  const { exp, sig } = c.req.query();
  if (!(await verifyMediaSignature(c.env, id, exp, sig))) throw forbidden('Invalid or expired link');
  const file = await model(c).findById(id);
  if (!file) throw notFound('Media');
  return streamMedia(c, file);
});
