import type { Context } from 'hono';

/** Messages on the campaign-jobs queue. */
export type QueueMessage = { jobId: string } | { sync: { campaignId: string; platformId: string } };

/** Cloudflare bindings, secrets and plain variables (see wrangler.toml and .dev.vars). */
export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  MEDIA_BUCKET: R2Bucket;
  CAMPAIGN_QUEUE: Queue<QueueMessage>;

  // Required secrets
  JWT_SECRET: string;
  ENCRYPTION_KEY: string;

  // Settings
  ENVIRONMENT?: string;
  ALLOWED_ORIGINS?: string;
  FRONTEND_URL?: string;
  PUBLIC_API_URL?: string;
  COOKIE_SAMESITE?: string;
  QUEUE_RETRY_BASE_SECONDS?: string;
  META_API_VERSION?: string;
  GOOGLE_ADS_API_VERSION?: string;
  ANTHROPIC_MODEL?: string;
  /** "false" lets unverified users publish even when email is configured. */
  REQUIRE_VERIFIED_EMAIL?: string;

  // Optional secrets: a feature switches on when its secrets exist
  ANTHROPIC_API_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_ADS_DEVELOPER_TOKEN?: string;
  TIKTOK_APP_ID?: string;
  TIKTOK_APP_SECRET?: string;
  /** Transactional email (Resend-compatible API). Password reset and verification switch on when both exist. */
  EMAIL_API_KEY?: string;
  EMAIL_FROM?: string;

  // Sandbox overrides (ignored in production)
  META_GRAPH_BASE?: string;
  META_OAUTH_DIALOG_BASE?: string;
  GOOGLE_ADS_BASE?: string;
  GOOGLE_OAUTH_TOKEN_URL?: string;
  GOOGLE_OAUTH_AUTH_URL?: string;
  TIKTOK_API_BASE?: string;
  TIKTOK_PORTAL_BASE?: string;
  ANTHROPIC_API_BASE?: string;
  EMAIL_API_BASE?: string;
}

/** Values set by middleware and read by handlers via c.get(...). */
export interface Variables {
  userId: string;
  sessionId: string;
  /** The validated request body (set by validateJson). */
  body: unknown;
}

export type AppEnv = { Bindings: Env; Variables: Variables };
export type AppContext = Context<AppEnv>;

/* ----------------------------- domain types ----------------------------- */

export type PlatformType = 'facebook' | 'instagram' | 'google' | 'tiktok';
export type CampaignState = 'draft' | 'publishing' | 'active' | 'paused' | 'completed';
export type PlatformJobState = 'pending' | 'processing' | 'retrying' | 'success' | 'failed';
export type JobAction = 'publish' | 'set_status';

/** Credentials and account details of a platform connection (stored encrypted). */
export interface PlatformConfig {
  accessToken?: string;
  refreshToken?: string;
  accountId?: string;
  pageId?: string;
  instagramUserId?: string;
  loginCustomerId?: string;
  clientId?: string;
  clientSecret?: string;
  developerToken?: string;
  identityId?: string;
  accountName?: string | null;
  currency?: string | null;
  connectedAt?: string;
  disconnectedAt?: string;
  tokenExpiresAt?: string | null;
  authMethod?: 'oauth' | 'manual';
}

/** A platform with its config decrypted. */
export interface PlatformRecord {
  id: string;
  name: string;
  type: PlatformType;
  config: PlatformConfig;
  user_id: string;
  is_connected: number;
  created_at: string;
  updated_at: string;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string | null;
  email_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export type PublicUser = Omit<UserRow, 'password_hash'>;

export interface Targeting {
  countries: string[];
  ageMin: number;
  ageMax: number;
  keywords: string[];
}

export interface CampaignPlatformSummary {
  id: string;
  platformId: string;
  platformName: string;
  platformType: PlatformType;
  status: PlatformJobState;
  errorMessage: string | null;
  retryCount: number;
  externalId: string | null;
  publishedAt: string | null;
}

/** A campaign as the API returns it (JSON columns already parsed). */
export interface Campaign {
  id: string;
  title: string;
  description: string | null;
  budget: number;
  budget_type: 'daily' | 'lifetime';
  objective: 'TRAFFIC' | 'AWARENESS';
  status: CampaignState;
  schedule_start: string | null;
  schedule_end: string | null;
  destination_url: string | null;
  headline: string | null;
  ad_copy: string | null;
  call_to_action: string;
  targeting: Targeting;
  variants: { headlines: string[]; descriptions: string[] };
  publish_paused: boolean;
  /** An activate/pause that is queued or running (the UI keeps polling while this is set). */
  pending_status: 'active' | 'paused' | null;
  user_id: string;
  created_at: string;
  updated_at: string;
  platforms: CampaignPlatformSummary[];
}

export interface JobRow {
  id: string;
  campaign_id: string;
  platform_id: string;
  action: JobAction;
  status: 'pending' | 'processing' | 'success' | 'failed';
  payload: string | null;
  error_message: string | null;
  retry_count: number;
  scheduled_at: string;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CampaignPlatformRow {
  id: string;
  campaign_id: string;
  platform_id: string;
  status: PlatformJobState;
  external_id: string | null;
  external_ref: string | null;
  error_message: string | null;
  retry_count: number;
  published_at: string | null;
}

export interface MediaRow {
  id: string;
  filename: string;
  original_name: string;
  mime_type: string;
  size: number;
  r2_key: string;
  url: string;
  user_id: string;
  created_at: string;
  updated_at: string;
}

export type PublicMedia = Omit<MediaRow, 'r2_key'>;

/** Ids of objects created on a platform (JSON in campaign_platforms.external_ref). */
export type ExternalStateJson = Record<string, string | undefined>;
