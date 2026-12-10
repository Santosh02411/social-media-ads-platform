import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv, Env, QueueMessage } from './types';
import { authRoutes } from './routes/auth';
import { campaignRoutes } from './routes/campaigns';
import { platformRoutes } from './routes/platforms';
import { mediaRoutes, publicMediaRoutes } from './routes/media';
import { statusRoutes } from './routes/status';
import { aiRoutes } from './routes/ai';
import { analyticsRoutes } from './routes/analytics';
import { oauthRoutes } from './routes/oauth';
import { errorHandler, configGuard } from './middleware/errorHandler';
import { authMiddleware } from './middleware/auth';
import { originGuard } from './middleware/originGuard';
import { getAllowedOrigins } from './utils/config';
import { CampaignWorker } from './workers/CampaignWorker';
import { enqueueMetricsSync } from './services/metrics';
import { completeFinishedCampaigns } from './services/lifecycle';

const app = new Hono<AppEnv>();

// The one place where errors become responses (routes just throw)
app.onError(errorHandler);

// --- Global middleware (order matters) ---
app.use('*', secureHeaders({ crossOriginResourcePolicy: false })); // CORP is set below, per route

// Cross-Origin-Resource-Policy: API responses are same-origin only; media downloads must be embeddable
// by <img>/<video> on the app's own origin. Set AFTER the handler, because a Response returned by a
// handler would otherwise lose headers set earlier by other middleware.
const MEDIA_DOWNLOAD = /^\/(api\/media\/[^/]+\/file|media-file\/[^/]+)$/;
app.use('*', async (c, next) => {
  await next();
  c.res.headers.set(
    'Cross-Origin-Resource-Policy',
    MEDIA_DOWNLOAD.test(c.req.path) ? 'cross-origin' : 'same-origin',
  );
});

// CORS: only origins listed in ALLOWED_ORIGINS (see wrangler.toml) may call the API with cookies
app.use('*', (c, next) =>
  cors({
    origin: (origin) => (getAllowedOrigins(c.env).includes(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    exposeHeaders: ['Content-Disposition'], // so the app can name downloaded files
    credentials: true,
    maxAge: 600,
  })(c, next),
);

app.use('*', logger());
app.use('*', configGuard); // 500 if JWT_SECRET / ENCRYPTION_KEY are missing
app.use('*', originGuard); // CSRF: state-changing requests must come from an allowed origin

// --- Public routes ---
app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

// JSON APIs get a small body limit (media uploads have their own 50MB check)
const jsonLimit = bodyLimit({
  maxSize: 100 * 1024,
  onError: (c) => c.json({ error: 'Request body too large' }, 413),
});
for (const base of ['/api/auth', '/api/campaigns', '/api/platforms', '/api/ai'])
  app.use(`${base}/*`, jsonLimit);

// /api/auth has its own per-route protection (register/login are public)
app.route('/api/auth', authRoutes);

// Public by design, each protects itself: the OAuth callback (single-use state + session match)
// and signed media downloads (HMAC + expiry) used by the ad platforms
app.route('/api/oauth', oauthRoutes);
app.route('/media-file', publicMediaRoutes);

// --- Protected routes: a valid, non-revoked session is required ---
for (const base of [
  '/api/platforms',
  '/api/campaigns',
  '/api/media',
  '/api/status',
  '/api/ai',
  '/api/analytics',
]) {
  app.use(base, authMiddleware);
  app.use(`${base}/*`, authMiddleware);
}

app.route('/api/platforms', platformRoutes);
app.route('/api/campaigns', campaignRoutes);
app.route('/api/media', mediaRoutes);
app.route('/api/status', statusRoutes);
app.route('/api/ai', aiRoutes);
app.route('/api/analytics', analyticsRoutes);

app.notFound((c) => c.json({ error: 'Not Found' }, 404));

export default {
  fetch: app.fetch,

  // Queue consumer: publishes campaigns, toggles them on/off, syncs metrics
  queue: (batch: MessageBatch<QueueMessage>, env: Env) => new CampaignWorker(env).processBatch(batch),

  // Cron trigger (see wrangler.toml): refresh performance numbers for published campaigns
  scheduled: (_event: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(
      (async () => {
        await completeFinishedCampaigns(env); // end date passed -> "completed"
        await enqueueMetricsSync(env);
      })(),
    );
  },
} satisfies ExportedHandler<Env, QueueMessage>;
