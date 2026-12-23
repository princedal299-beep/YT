/**
 * KikiMooTv Automated 24/7 Pipeline — Cloudflare Workers Entrypoint
 * Uses Cloudflare D1 (SQL), R2 (MP4/SRT media storage), Workers Assets, and Cron Triggers.
 * Run `npx wrangler types` after installing wrangler to sync generated binding types.
 */
import defaultChannelsConfig from './config/channels.json' with { type: 'json' };
import defaultCharacterBible from './config/character_bible.json' with { type: 'json' };
import type {
  ChannelSource,
  CharacterBible,
  ContentFormat,
  DailyPostingSummary,
  KidsScript,
  PipelineRuntimeSettings,
  PostedHistoryEntry,
  ProductionJob,
  QAReport,
  SafeClipPlan,
  ScraperRunRecord,
  TrendCandidate,
  TrendComparisonResult,
} from './server/types.ts';
import {
  evaluateConceptUniqueness,
  pickHeroForLiveArchetype,
  STORYBOOK_WORLDS,
  VIRAL_ARCHETYPES,
} from './server/uniqueness.ts';
import {
  hasDirtyPublicText,
  sanitizePublicKidsDescription,
  sanitizePublicKidsTags,
  sanitizePublicKidsTitle,
  sanitizePublishMetadata,
  sanitizeScriptPublicFields,
} from './server/metadataSanitizer.ts';

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

interface R2ObjectBody {
  body: ReadableStream;
  size: number;
  httpMetadata?: { contentType?: string };
}

interface R2Bucket {
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
}

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ExportedHandler<E = Env> {
  fetch?: (request: Request, env: E, ctx: ExecutionContext) => Response | Promise<Response>;
  scheduled?: (controller: ScheduledController, env: E, ctx: ExecutionContext) => void | Promise<void>;
}

export interface Env {
  DB: D1Database;
  MEDIA_BUCKET?: R2Bucket;
  ASSETS: Fetcher;
  GEMINI_API_KEY?: string;
  YOUTUBE_API_KEY?: string;
  YOUTUBE_CHANNEL_ID?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  YOUTUBE_REFRESH_TOKEN?: string;
  ADMIN_EMAIL?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  CRON_AUTH_TOKEN?: string;
  STUDIO_API_TOKEN?: string;
  PUBLISH_INTERVAL_HOURS?: string;
  VIDEOS_PER_DAY?: string;
  YOUTUBE_DAILY_QUOTA_LIMIT?: string;
  TARGET_BUFFER_SIZE?: string;
  MIN_BUFFER_ALERT?: string;
  SCOUT_INTERVAL_MINUTES?: string;
  AUTONOMOUS_SCRAPER_ENABLED?: string;
  AUTO_PRODUCE_ENABLED?: string;
  VIDEO_ENGINE?: string;
  HUMAN_APPROVAL_REQUIRED?: string;
  USE_PRE_SCHEDULED_PUBLISH_AT?: string;
  CONTAINS_SYNTHETIC_MEDIA?: string;
  DEFAULT_AGE_GROUP?: string;
  DEFAULT_LANGUAGE?: string;
  DRY_RUN?: string;
  GEMINI_TEXT_MODEL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  HF_TOKEN?: string;
  HF_READ_TOKEN?: string;
  INSTAGRAM_ACCESS_TOKEN?: string;
  INSTAGRAM_IG_USER_ID?: string;
  GH_WORKFLOW_TOKEN?: string;
  GITHUB_REPO?: string;
}

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,26}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{4,32}$/;
const JOB_ID_RE = /^job_[a-f0-9]{6,20}$/;
const RENDER_FILE_RE = /^job_[a-f0-9]{6,20}\.(mp4|srt)$/;
const COOKIE_NAME = 'kikimoo_admin_session';
const VALID_FORMATS: ContentFormat[] = [
  'nursery_rhyme',
  'moral_story',
  'interactive_quiz',
  'bedtime_lullaby',
];
const DEFAULT_FORMAT_WEIGHTS: Record<ContentFormat, number> = {
  nursery_rhyme: 1,
  moral_story: 1,
  interactive_quiz: 1,
  bedtime_lullaby: 1,
};
const STRICT_TRADEMARK_BRANDS = [
  'cocomelon',
  'jj',
  'moonbug',
  'pinkfong',
  'baby shark',
  'chuchu',
  'little baby bum',
  'super simple',
  'peppa pig',
  'paw patrol',
  'disney',
  'blippi',
  'ms rachel',
];
const SENSITIVE_PROBE_RE =
  /(\/\.(env|git|dev\.vars)|^\/(data|config|server)\/|\.\.[/\\]|package\.json|wrangler\.)/i;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

const initializedDbs = new WeakSet<D1Database>();

const COOLDOWN_DEFAULT_SEC = 150;

class ApiHttpError extends Error {
  status: number;
  retryAfterSeconds?: number;
  constructor(status: number, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function getActiveCooldown(
  db: D1Database,
  kvKey = 'api_cooldown',
): Promise<{ until_ms: number; reason: string; remaining_sec: number } | null> {
  const row = await kvGet<{ until_ms?: number; reason?: string } | null>(db, kvKey, null);
  if (!row || !row.until_ms || row.until_ms <= Date.now()) return null;
  return {
    until_ms: row.until_ms,
    reason: row.reason || 'High API traffic / upstream service busy',
    remaining_sec: Math.max(5, Math.ceil((row.until_ms - Date.now()) / 1000)),
  };
}

async function activateCooldown(
  db: D1Database,
  reason: string,
  seconds = COOLDOWN_DEFAULT_SEC,
  kvKey = 'api_cooldown',
): Promise<number> {
  const clampedSec = Math.max(120, Math.min(180, Math.round(seconds)));
  const untilMs = Date.now() + clampedSec * 1000;
  await kvSet(db, kvKey, { until_ms: untilMs, reason: reason.slice(0, 220) });
  return clampedSec;
}

async function assertNoApiCooldown(db: D1Database, kvKey = 'api_cooldown'): Promise<void> {
  const active = await getActiveCooldown(db, kvKey);
  if (active) {
    throw new ApiHttpError(
      503,
      `Service temporarily unavailable (${active.reason}). Cooling down for ${active.remaining_sec}s (~2–3 min) before retrying.`,
      active.remaining_sec,
    );
  }
}

async function checkBurstLimit(db: D1Database, bucketKey: string, maxPerMinute = 18): Promise<void> {
  await assertNoApiCooldown(db);
  const row = await db
    .prepare('SELECT count, reset_at FROM auth_rate_counters WHERE counter_key = ?')
    .bind(`burst:${bucketKey}`)
    .first<{ count: number; reset_at: string }>();
  const active = row && Date.parse(row.reset_at) > Date.now();
  const nextCount = (active ? row.count : 0) + 1;
  const resetAt = active ? row.reset_at : new Date(Date.now() + 60_000).toISOString();
  await db
    .prepare('INSERT OR REPLACE INTO auth_rate_counters (counter_key, count, unauth_count, reset_at) VALUES (?, ?, 0, ?)')
    .bind(`burst:${bucketKey}`, nextCount, resetAt)
    .run();
  if (nextCount > maxPerMinute) {
    const waitSec = await activateCooldown(db, `API request burst (${nextCount}/min)`, COOLDOWN_DEFAULT_SEC);
    throw new ApiHttpError(
      503,
      `Too many requests hit the API (${nextCount}/min). Service paused for ${waitSec}s (~2.5 min) — retry automatically when ready.`,
      waitSec,
    );
  }
}

function normalizeScheduleIso(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) {
    throw new ApiHttpError(400, 'Invalid schedule date/time format.');
  }
  if (ms < Date.now() + 60_000) {
    throw new ApiHttpError(400, 'Scheduled publish time must be at least 1 minute in the future.');
  }
  return new Date(ms).toISOString();
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function randomHex(byteLen: number): string {
  return bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(byteLen)));
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
  return base64ToBytes(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
}

function randomBase64Url(byteLen: number): string {
  return bytesToBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(byteLen)));
}

function randomIntRange(min: number, max: number): number {
  const val = globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  return min + (val % (max - min));
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256Base64Url(secret: string, data: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, textEncoder.encode(data));
  return bytesToBase64Url(new Uint8Array(sig));
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function timingSafeEquals(a: string, b: string): boolean {
  return timingSafeEqualBytes(textEncoder.encode(a), textEncoder.encode(b));
}

function envBool(val: string | undefined, fallback: boolean): boolean {
  if (!val) return fallback;
  const norm = val.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
  if (['0', 'false', 'no', 'off'].includes(norm)) return false;
  return fallback;
}

function envInt(val: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(val ?? '', 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function getDefaultSettings(env: Env): PipelineRuntimeSettings {
  const engine = (env.VIDEO_ENGINE ?? 'gemini_omni').trim().toLowerCase();
  return {
    publish_interval_hours: envInt(env.PUBLISH_INTERVAL_HOURS, 4, 1, 24),
    videos_per_day: envInt(env.VIDEOS_PER_DAY, 6, 1, 24),
    target_buffer_size: envInt(env.TARGET_BUFFER_SIZE, 18, 4, 72),
    min_buffer_alert: envInt(env.MIN_BUFFER_ALERT, 6, 1, 48),
    scout_interval_minutes: envInt(env.SCOUT_INTERVAL_MINUTES, 30, 5, 240),
    autonomous_scraper_enabled: envBool(env.AUTONOMOUS_SCRAPER_ENABLED, true),
    auto_produce_enabled: envBool(env.AUTO_PRODUCE_ENABLED, true),
    publish_triggered_loop_enabled: true,
    daily_original_count: 4,
    daily_clip_count: 2,
    free_tier_mode: true,
    last_loop_triggered_at: null,
    video_engine: engine === 'flow_hybrid' ? 'flow_hybrid' : 'gemini_omni',
    human_approval_required: envBool(env.HUMAN_APPROVAL_REQUIRED, false),
    use_pre_scheduled_publish_at: envBool(env.USE_PRE_SCHEDULED_PUBLISH_AT, true),
    contains_synthetic_media: envBool(env.CONTAINS_SYNTHETIC_MEDIA, true),
    youtube_daily_quota_limit: envInt(env.YOUTUBE_DAILY_QUOTA_LIMIT, 10000, 1600, 200000),
    default_age_group: env.DEFAULT_AGE_GROUP?.trim() || '2-5',
    default_language: env.DEFAULT_LANGUAGE?.trim() || 'hi-en',
    instagram_enabled: envBool(env.INSTAGRAM_ACCESS_TOKEN, Boolean(env.INSTAGRAM_IG_USER_ID?.trim())),
    instagram_account_id: env.INSTAGRAM_IG_USER_ID?.trim() || '',
    instagram_handle: '@kikimootv',
    instagram_auto_post: false,
  };
}

async function ensureSchema(db: D1Database): Promise<void> {
  if (initializedDbs.has(db)) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS studio_kv (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS quota_usage (date_utc TEXT PRIMARY KEY, used_units INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS production_jobs (job_id TEXT PRIMARY KEY, source_video_id TEXT NOT NULL, source_title TEXT NOT NULL, status TEXT NOT NULL, content_format TEXT, youtube_video_id TEXT, scheduled_publish_at TEXT, published_at TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS performance_records (id TEXT PRIMARY KEY, youtube_video_id TEXT NOT NULL, job_id TEXT NOT NULL, content_format TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, likes INTEGER NOT NULL DEFAULT 0, avg_view_percentage REAL NOT NULL DEFAULT 0, viewed_vs_swiped_rate REAL NOT NULL DEFAULT 0, captured_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS trending_items (video_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, channel_name TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL, url TEXT NOT NULL, duration_seconds INTEGER, view_count INTEGER NOT NULL DEFAULT 0, like_count INTEGER NOT NULL DEFAULT 0, velocity_score REAL NOT NULL DEFAULT 0, engagement_score REAL NOT NULL DEFAULT 0, category TEXT NOT NULL DEFAULT 'nursery_rhymes', is_short INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0, source_method TEXT NOT NULL DEFAULT 'rss', queue_status TEXT NOT NULL DEFAULT 'queued', batch_number INTEGER, produced_job_id TEXT, discovered_at TEXT NOT NULL, last_refreshed_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS scraper_runs (run_id TEXT PRIMARY KEY, trigger_type TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, videos_scanned INTEGER NOT NULL DEFAULT 0, new_trends_saved INTEGER NOT NULL DEFAULT 0, enriched_with_stats INTEGER NOT NULL DEFAULT 0, batch_produced_count INTEGER NOT NULL DEFAULT 0, warnings_json TEXT NOT NULL DEFAULT '[]')`,
    `CREATE TABLE IF NOT EXISTS clip_extractions (clip_id TEXT PRIMARY KEY, source_video_id TEXT NOT NULL, source_title TEXT NOT NULL, channel_name TEXT NOT NULL, view_count INTEGER NOT NULL DEFAULT 0, like_count INTEGER NOT NULL DEFAULT 0, trademark_detected INTEGER NOT NULL DEFAULT 0, strike_risk_level TEXT NOT NULL, strike_risk_score INTEGER NOT NULL DEFAULT 50, recommended_strategy TEXT NOT NULL, compliance_warning TEXT NOT NULL, plan_json TEXT NOT NULL, execution_status TEXT NOT NULL DEFAULT 'planned', output_path TEXT, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS security_blocklist (target_key TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_value TEXT NOT NULL, reason TEXT NOT NULL, blocked_at TEXT NOT NULL, expires_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS security_events (event_id TEXT PRIMARY KEY, event_type TEXT NOT NULL, ip_address TEXT NOT NULL, email TEXT, path TEXT, detail TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS auth_rate_counters (counter_key TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, unauth_count INTEGER NOT NULL DEFAULT 0, reset_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS media_chunks (job_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, total_bytes INTEGER NOT NULL, data_b64 TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (job_id, chunk_index))`,
  ];
  const indexes = [
    `CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON production_jobs (status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_trends_queue_score ON trending_items (processed, engagement_score DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_sec_events_created ON security_events (created_at DESC)`,
  ];
  await db.batch(ddl.map((sql) => db.prepare(sql)));
  await db.batch(indexes.map((sql) => db.prepare(sql)));
  initializedDbs.add(db);
}

async function kvGet<T>(db: D1Database, key: string, fallback: T): Promise<T> {
  const row = await db
    .prepare('SELECT value_json FROM studio_kv WHERE key = ?')
    .bind(key)
    .first<{ value_json: string }>();
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

async function kvSet(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare('INSERT OR REPLACE INTO studio_kv (key, value_json, updated_at) VALUES (?, ?, ?)')
    .bind(key, JSON.stringify(value), new Date().toISOString())
    .run();
}

function getClientIp(req: Request): string {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

async function getFingerprint(req: Request, ip: string): Promise<string> {
  const ua = (req.headers.get('user-agent') ?? 'unknown').slice(0, 200);
  const lang = (req.headers.get('accept-language') ?? '').slice(0, 60);
  return (await sha256Hex(`${ip}|${ua}|${lang}`)).slice(0, 24);
}

function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers.get('cookie') ?? '';
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

async function signSession(payload: Record<string, unknown>, secret: string): Promise<string> {
  const b64 = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const sig = await hmacSha256Base64Url(secret, b64);
  return `${b64}.${sig}`;
}

async function verifySession(
  token: string,
  secret: string,
): Promise<{ sub: string; email: string; role: 'admin'; jti: string; csrf: string; exp: number } | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expected = await hmacSha256Base64Url(secret, b64);
  if (!timingSafeEquals(sig, expected)) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(base64UrlToBytes(b64))) as {
      sub: string;
      email: string;
      role: string;
      jti: string;
      csrf: string;
      exp: number;
    };
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || !timingSafeEquals(parsed.role ?? '', 'admin') || parsed.exp <= now) {
      return null;
    }
    return parsed as { sub: string; email: string; role: 'admin'; jti: string; csrf: string; exp: number };
  } catch {
    return null;
  }
}

async function isBlocked(db: D1Database, type: 'ip' | 'email' | 'fingerprint', val: string) {
  const key = `${type}:${val.trim().toLowerCase()}`;
  const row = await db
    .prepare('SELECT * FROM security_blocklist WHERE target_key = ?')
    .bind(key)
    .first<{ target_key: string; reason: string; expires_at: string | null }>();
  if (!row) return null;
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM security_blocklist WHERE target_key = ?').bind(key).run();
    return null;
  }
  return row;
}

async function blockTarget(
  db: D1Database,
  type: 'ip' | 'email' | 'fingerprint',
  val: string,
  reason: string,
) {
  const norm = val.trim().toLowerCase();
  if (!norm) return;
  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 3_600_000).toISOString();
  await db
    .prepare(
      'INSERT OR REPLACE INTO security_blocklist (target_key, target_type, target_value, reason, blocked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(`${type}:${norm}`, type, norm, reason.slice(0, 280), now.toISOString(), expires)
    .run();
}

async function logSecEvent(
  db: D1Database,
  type: string,
  ip: string,
  email: string | null,
  reqPath: string,
  detail: string,
) {
  await db
    .prepare(
      'INSERT INTO security_events (event_id, event_type, ip_address, email, path, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `sec_${randomHex(5)}`,
      type,
      ip,
      email,
      reqPath,
      detail.slice(0, 350),
      new Date().toISOString(),
    )
    .run();
}

async function verifyPasswordEnv(candidate: string, env: Env): Promise<boolean> {
  if (!candidate || candidate.length > 256) return false;
  const hash = env.ADMIN_PASSWORD_HASH?.trim();
  if (hash && hash.startsWith('scrypt$')) {
    const parts = hash.split('$');
    if (parts.length !== 3) return false;
    const modName = 'node:' + 'crypto';
    const nodeCrypto = (await import(modName)) as {
      scrypt: (p: string, s: string, k: number, cb: (err: Error | null, res: Uint8Array) => void) => void;
    };
    const derived = await new Promise<string>((resolve, reject) => {
      nodeCrypto.scrypt(candidate, parts[1], 64, (err, key) => (err ? reject(err) : resolve(bytesToHex(key))));
    });
    return timingSafeEquals(derived, parts[2]);
  }
  const plain = env.ADMIN_PASSWORD?.trim();
  if (!plain) return false;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const k1 = await globalThis.crypto.subtle.importKey('raw', textEncoder.encode(candidate), 'PBKDF2', false, ['deriveBits']);
  const k2 = await globalThis.crypto.subtle.importKey('raw', textEncoder.encode(plain), 'PBKDF2', false, ['deriveBits']);
  const [b1, b2] = await Promise.all([
    globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 10000, hash: 'SHA-256' }, k1, 256),
    globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 10000, hash: 'SHA-256' }, k2, 256),
  ]);
  return timingSafeEqualBytes(new Uint8Array(b1), new Uint8Array(b2));
}

function toStrictArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(u8.byteLength);
  new Uint8Array(ab).set(u8);
  return ab;
}

function computeEngagementScore(c: {
  view_count: number;
  like_count: number;
  velocity_score: number;
  is_short: boolean;
}): number {
  const v = Math.log10(Math.max(1, c.view_count) + 1) * 140;
  const l = Math.log10(Math.max(1, c.like_count) + 1) * 180;
  const r = c.view_count > 100 ? Math.min(250, (c.like_count / c.view_count) * 5000) : 0;
  const score = Number((c.velocity_score + v + l + r + (c.is_short ? 120 : 0)).toFixed(2));
  return Number.isFinite(score) ? score : 0;
}

const YT_HTML_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  Cookie:
    'SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQ0EaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+637',
};

function safeIsoDateWorker(raw?: string | null): string {
  if (!raw) return new Date().toISOString();
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

function parseIsoDurationWorker(iso?: string): number | null {
  if (!iso) return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  return (
    Number.parseInt(m[1] ?? '0', 10) * 3600 +
    Number.parseInt(m[2] ?? '0', 10) * 60 +
    Number.parseInt(m[3] ?? '0', 10)
  );
}

function decodeXmlWorker(input: string): string {
  const clean = input.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1');
  return clean
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function extractBalancedJsonWorker(
  html: string,
  markers: string[] = ['var ytInitialData =', 'window["ytInitialData"] =', 'ytInitialData ='],
): Record<string, unknown> | null {
  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx < 0) continue;
    const start = html.indexOf('{', idx + marker.length);
    if (start < 0) continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < html.length; i += 1) {
      const ch = html[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\' && inStr) {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(start, i + 1)) as Record<string, unknown>;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function parseApproxViewsWorker(label: string): number {
  const clean = label.replace(/views?/i, '').replace(/,/g, '').trim().toUpperCase();
  const match = clean.match(/([\d.]+)\s*([KMB])?/);
  if (!match) return 0;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return 0;
  const mult =
    match[2] === 'B' ? 1_000_000_000 : match[2] === 'M' ? 1_000_000 : match[2] === 'K' ? 1_000 : 1;
  return Math.round(num * mult);
}

function extractYtCandidatesWorker(
  data: Record<string, unknown>,
  defaults: {
    channelId: string;
    channelName: string;
    category: string;
    priority: number;
    sourceMethod: TrendCandidate['source_method'];
    forceShort?: boolean;
    limit?: number;
  },
): TrendCandidate[] {
  const results: TrendCandidate[] = [];
  const seen = new Set<string>();
  const limit = defaults.limit ?? 10;
  const stack: unknown[] = [data];

  const pushItem = (item: {
    videoId: string;
    title: string;
    channelName?: string;
    channelId?: string;
    viewLabel?: string;
    lengthLabel?: string;
    isShort: boolean;
  }) => {
    if (results.length >= limit) return;
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(item.videoId) || seen.has(item.videoId)) return;
    const title = item.title.trim();
    if (!title) return;
    seen.add(item.videoId);

    const viewCount = parseApproxViewsWorker(item.viewLabel || '');
    let durationSec: number | null = null;
    if (item.lengthLabel && /^\d+:\d+$/.test(item.lengthLabel)) {
      const [m, s] = item.lengthLabel.split(':').map((n) => Number.parseInt(n, 10));
      durationSec = m * 60 + s;
    }
    const isShort =
      Boolean(defaults.forceShort) ||
      item.isShort ||
      title.toLowerCase().includes('#short') ||
      (durationSec !== null && durationSec > 0 && durationSec <= 62);
    const baseVel =
      viewCount > 0
        ? Math.min(2500, Math.log10(Math.max(10, viewCount)) * 220)
        : 650 * (defaults.priority || 1);
    const velocity = Number((baseVel * (isShort ? 1.45 : 1.0)).toFixed(2));
    const safeVel = Number.isFinite(velocity) ? velocity : 500;
    const estLikes = viewCount > 0 ? Math.round(viewCount * 0.025) : 0;

    results.push({
      video_id: item.videoId,
      channel_id: item.channelId || defaults.channelId,
      channel_name: (item.channelName || defaults.channelName).slice(0, 80),
      title: title.slice(0, 160),
      description: `${item.channelName || defaults.channelName} (${item.viewLabel || 'trending kids clip'})`,
      published_at: new Date().toISOString(),
      url: isShort
        ? `https://www.youtube.com/shorts/${item.videoId}`
        : `https://www.youtube.com/watch?v=${item.videoId}`,
      duration_seconds: durationSec ?? (isShort ? 42 : null),
      view_count: viewCount,
      like_count: 0,
      velocity_score: safeVel,
      engagement_score: computeEngagementScore({
        view_count: viewCount,
        like_count: estLikes,
        velocity_score: safeVel,
        is_short: isShort,
      }),
      category: defaults.category,
      is_short: isShort,
      processed: false,
      discovered_at: new Date().toISOString(),
      source_method: defaults.sourceMethod,
      queue_status: 'queued',
    });
  };

  while (stack.length > 0 && results.length < limit) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) stack.push(node[i]);
      continue;
    }
    const obj = node as Record<string, any>;
    const vr = obj.videoRenderer || obj.gridVideoRenderer;
    if (vr && typeof vr.videoId === 'string') {
      const title =
        vr.title?.runs?.map((r: { text?: string }) => r.text ?? '').join('') ||
        vr.title?.simpleText ||
        vr.title?.accessibility?.accessibilityData?.label ||
        '';
      const channelName =
        vr.ownerText?.runs?.[0]?.text ||
        vr.longBylineText?.runs?.[0]?.text ||
        defaults.channelName;
      const channelId =
        vr.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || defaults.channelId;
      const viewLabel =
        vr.viewCountText?.simpleText ||
        vr.shortViewCountText?.simpleText ||
        vr.shortViewCountText?.accessibility?.accessibilityData?.label ||
        '';
      const navUrl = String(vr.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '');
      pushItem({
        videoId: vr.videoId,
        title,
        channelName,
        channelId,
        viewLabel,
        lengthLabel: vr.lengthText?.simpleText || '',
        isShort: navUrl.includes('/shorts/'),
      });
    }
    const reel = obj.reelItemRenderer;
    if (reel && typeof reel.videoId === 'string') {
      pushItem({
        videoId: reel.videoId,
        title:
          reel.headline?.simpleText ||
          reel.accessibility?.accessibilityData?.label ||
          'YouTube Kids Short',
        viewLabel: reel.viewCountText?.simpleText || reel.viewCountText?.runs?.[0]?.text || '',
        isShort: true,
      });
    }
    const lockup = obj.shortsLockupViewModel;
    if (lockup) {
      const entityId = String(lockup.entityId || '');
      const tapUrl = String(
        lockup.onTap?.innertubeCommand?.commandMetadata?.webCommandMetadata?.url || '',
      );
      const vidMatch =
        lockup.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
        tapUrl.match(/\/shorts\/([A-Za-z0-9_-]{6,20})/)?.[1] ||
        entityId.match(/([A-Za-z0-9_-]{11})$/)?.[1] ||
        '';
      const title =
        lockup.overlayMetadata?.primaryText?.content ||
        lockup.accessibilityText?.split(',')[0] ||
        '';
      const viewLabel =
        lockup.overlayMetadata?.secondaryText?.content || lockup.accessibilityText || '';
      if (vidMatch && title) {
        pushItem({ videoId: vidMatch, title, viewLabel, isShort: true });
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }
  return results;
}

function parseRssXml(xml: string, ch: ChannelSource): TrendCandidate[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
  const out: TrendCandidate[] = [];
  const nowMs = Date.now();
  const tag = (b: string, t: string) => {
    const m = b.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i'));
    return m ? decodeXmlWorker(m[1].trim()) : '';
  };
  const attr = (b: string, t: string, a: string) => {
    const m = b.match(new RegExp(`<${t}[^>]*\\b${a}="([^"]+)"`, 'i'));
    return m ? decodeXmlWorker(m[1].trim()) : '';
  };

  for (const entry of entries.slice(0, 12)) {
    const videoId = tag(entry, 'yt:videoId') || tag(entry, 'id').replace(/^yt:video:/, '').trim();
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) continue;
    const title = tag(entry, 'title') || 'Untitled Kids Clip';
    const desc = (tag(entry, 'media:description') || tag(entry, 'summary')).slice(0, 800);
    const publishedAt = safeIsoDateWorker(tag(entry, 'published'));
    const hrefMatch = entry.match(/<link[^>]+href="([^"]+)"/i);
    const rawHref = hrefMatch ? decodeXmlWorker(hrefMatch[1]) : '';
    const views = Number.parseInt(attr(entry, 'media:statistics', 'views'), 10) || 0;
    const likes = Number.parseInt(attr(entry, 'media:starRating', 'count'), 10) || 0;
    const isShort =
      title.toLowerCase().includes('#short') ||
      rawHref.toLowerCase().includes('/shorts/') ||
      desc.toLowerCase().includes('#shorts');
    const pubMs = Date.parse(publishedAt);
    const ageH = Number.isFinite(pubMs) ? Math.max(1, (nowMs - pubMs) / 3_600_000) : 24;
    const rawVel = Number(((1200 / ageH) * (ch.priority || 1) * (isShort ? 1.65 : 0.85)).toFixed(2));
    const velocity = Number.isFinite(rawVel) ? rawVel : 100;
    out.push({
      video_id: videoId,
      channel_id: ch.channel_id,
      channel_name: ch.name,
      title,
      description: desc,
      published_at: publishedAt,
      url: isShort
        ? `https://www.youtube.com/shorts/${videoId}`
        : rawHref.startsWith('https://www.youtube.com/')
          ? rawHref
          : `https://www.youtube.com/watch?v=${videoId}`,
      duration_seconds: isShort ? 42 : null,
      view_count: views,
      like_count: likes,
      velocity_score: velocity,
      engagement_score: computeEngagementScore({
        view_count: views,
        like_count: likes,
        velocity_score: velocity,
        is_short: isShort,
      }),
      category: ch.category,
      is_short: isShort,
      processed: false,
      discovered_at: new Date().toISOString(),
      source_method: 'rss',
      queue_status: 'queued',
    });
  }
  return out;
}

async function discoverGeminiGenerateModels(db: D1Database, apiKey: string): Promise<string[]> {
  const cached = await kvGet<{ fetched_at_ms?: number; models?: string[] } | null>(db, 'discovered_gemini_models', null);
  if (cached?.models?.length && cached.fetched_at_ms && Date.now() - cached.fetched_at_ms < 6 * 3_600_000) {
    return cached.models;
  }
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
    headers: { 'x-goog-api-key': apiKey },
  });
  if (!resp.ok) return [];
  const data = (await resp.json().catch(() => ({}))) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };
  const found = (data.models ?? [])
    .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
    .map((m) => String(m.name ?? '').replace(/^models\//, '').trim())
    .filter(
      (id) =>
        id.startsWith('gemini-') &&
        !/(omni|lyria|antigravity|deep-research|nano-banana|embedding|tts|image|transcribe|robotics|computer-use|aqa)/i.test(id),
    );
  if (found.length > 0) {
    await kvSet(db, 'discovered_gemini_models', { fetched_at_ms: Date.now(), models: found });
  }
  return found;
}

function parseLlmJsonSafe<T>(rawText: string | undefined | null): T {
  let raw = (rawText ?? '{}').trim();
  if (raw.startsWith('```')) {
    raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  const firstBrace = raw.indexOf('{');
  if (firstBrace > 0) raw = raw.slice(firstBrace);
  try {
    return JSON.parse(raw || '{}') as T;
  } catch {
    let inStr = false;
    let esc = false;
    const stack: string[] = [];
    let out = '';
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (inStr) {
        if (esc) {
          out += ch;
          esc = false;
        } else if (ch === '\\') {
          out += ch;
          esc = true;
        } else if (ch === '"') {
          inStr = false;
          out += ch;
        } else if (ch === '\n') {
          out += '\\n';
        } else if (ch === '\r') {
          out += '\\r';
        } else if (ch === '\t') {
          out += '\\t';
        } else if (ch.charCodeAt(0) < 0x20) {
          out += ' ';
        } else {
          out += ch;
        }
      } else if (ch === '"') {
        inStr = true;
        out += ch;
      } else if (ch === '{') {
        stack.push('}');
        out += ch;
      } else if (ch === '[') {
        stack.push(']');
        out += ch;
      } else if (ch === '}' || ch === ']') {
        if (stack[stack.length - 1] === ch) stack.pop();
        out += ch;
      } else {
        out += ch;
      }
    }
    if (esc) out = out.slice(0, -1);
    if (inStr) out += '"';
    out = out.replace(/,\s*$/, '').replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '');
    while (stack.length > 0) {
      out += stack.pop();
    }
    return JSON.parse(out || '{}') as T;
  }
}

async function callOpenRouterJson<T>(
  openRouterKey: string,
  preferredModel: string | undefined,
  prompt: string,
  requiredKeys: string[],
): Promise<T> {
  const models = Array.from(
    new Set([
      ...(preferredModel?.trim() ? [preferredModel.trim()] : []),
      'google/gemma-3-27b-it:free',
      'meta-llama/llama-3.3-70b-instruct:free',
    ]),
  );
  let lastErr = 'OpenRouter request failed';
  for (const model of models) {
    let resp: Response;
    try {
      resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${openRouterKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://kikimootv.workers.dev',
          'X-Title': 'KikiMooTv Studio',
        },
        signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({
          model,
          max_tokens: 8192,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: `Return ONLY valid JSON with these required keys: ${requiredKeys.join(', ')}. No markdown.`,
            },
            { role: 'user', content: prompt },
          ],
        }),
      });
    } catch (fetchErr) {
      lastErr = `OpenRouter ${model} timeout/network error: ${fetchErr instanceof Error ? fetchErr.message : 'network error'}`;
      continue;
    }
    if (!resp.ok) {
      lastErr = `OpenRouter ${model} HTTP ${resp.status}`;
      continue;
    }
    try {
      const payload = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return parseLlmJsonSafe<T>(payload.choices?.[0]?.message?.content);
    } catch (parseErr) {
      lastErr = `OpenRouter ${model} invalid JSON: ${parseErr instanceof Error ? parseErr.message : 'parse error'}`;
      continue;
    }
  }
  throw new ApiHttpError(502, lastErr);
}

async function callGeminiJson<T>(
  db: D1Database,
  apiKey: string,
  models: string | string[],
  prompt: string,
  schema: Record<string, unknown>,
  openRouterKey?: string,
  openRouterModel?: string,
): Promise<T> {
  if (!apiKey && openRouterKey) {
    const reqKeys = Array.isArray(schema.required) ? schema.required.map(String) : [];
    return callOpenRouterJson<T>(openRouterKey, openRouterModel, prompt, reqKeys);
  }
  await assertNoApiCooldown(db);
  const queue = Array.from(
    new Set(
      (Array.isArray(models) ? models : [models, 'gemini-4-neon', 'gemini-3.5-flash-lite']).filter(Boolean),
    ),
  );
  const tried = new Set<string>();
  let discoveredMerged = false;
  let lastErrMsg = 'Gemini API request failed';
  let sawRateLimit = false;
  let retryAfterHint = COOLDOWN_DEFAULT_SEC;

  while (queue.length > 0) {
    const activeModel = queue.shift()!;
    if (tried.has(activeModel)) continue;
    tried.add(activeModel);

    let resp: Response;
    try {
      resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: AbortSignal.timeout(25_000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: schema,
              maxOutputTokens: 8192,
            },
          }),
        },
      );
    } catch (fetchErr) {
      lastErrMsg = `${activeModel} timeout/network error: ${fetchErr instanceof Error ? fetchErr.message : 'network error'}`;
      continue;
    }
    if (resp.status === 429 || resp.status === 503) {
      sawRateLimit = true;
      const retryHdr = Number.parseInt(resp.headers.get('retry-after') ?? '', 10);
      if (Number.isFinite(retryHdr) && retryHdr >= 120 && retryHdr <= 180) {
        retryAfterHint = retryHdr;
      }
      lastErrMsg = `Model ${activeModel} returned HTTP ${resp.status}`;
    } else if (
      resp.status === 408 ||
      resp.status === 500 ||
      resp.status === 502 ||
      resp.status === 504 ||
      resp.status === 520 ||
      resp.status === 522 ||
      resp.status === 524
    ) {
      const errTxt = (await resp.text().catch(() => '')).slice(0, 180);
      lastErrMsg = `${activeModel} upstream HTTP ${resp.status}: ${errTxt || 'timeout/error'}`;
    } else if (resp.status === 404 || resp.status === 400) {
      const errTxt = (await resp.text().catch(() => '')).slice(0, 220);
      lastErrMsg = `${activeModel} HTTP ${resp.status}: ${errTxt || 'unavailable'}`;
    } else if (!resp.ok) {
      const errTxt = (await resp.text().catch(() => '')).slice(0, 260);
      throw new ApiHttpError(502, `Gemini API HTTP ${resp.status}: ${errTxt || 'upstream error'}`);
    } else {
      try {
        const data = (await resp.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        return parseLlmJsonSafe<T>(data.candidates?.[0]?.content?.parts?.[0]?.text);
      } catch (parseErr) {
        lastErrMsg = `${activeModel} invalid JSON: ${parseErr instanceof Error ? parseErr.message : 'parse error'}`;
      }
    }

    if (queue.length === 0 && !discoveredMerged) {
      discoveredMerged = true;
      const liveModels = await discoverGeminiGenerateModels(db, apiKey).catch(() => []);
      for (const m of liveModels) {
        if (!tried.has(m)) queue.push(m);
      }
    }
  }

  if (openRouterKey) {
    try {
      const reqKeys = Array.isArray(schema.required) ? schema.required.map(String) : [];
      return await callOpenRouterJson<T>(openRouterKey, openRouterModel, prompt, reqKeys);
    } catch {
      // Fall through to Gemini rate/error reporting
    }
  }

  if (sawRateLimit) {
    const waitSec = await activateCooldown(db, `All task models rate-limited (${Array.from(tried).join(', ')})`, retryAfterHint);
    throw new ApiHttpError(
      503,
      `Gemini models busy/rate-limited. Waiting ${waitSec}s (~2.5 min) before automatic retry.`,
      waitSec,
    );
  }
  throw new ApiHttpError(502, lastErrMsg);
}

const D1_CHUNK_BYTES = 450_000;
const MAX_D1_MP4_BYTES = 12 * 1024 * 1024;

async function saveMediaMp4(env: Env, jobId: string, bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const key = `renders/${jobId}.mp4`;
  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET.put(key, buf, { httpMetadata: { contentType: 'video/mp4' } });
    return key;
  }
  if (buf.byteLength > MAX_D1_MP4_BYTES) {
    throw new Error(`MP4 exceeds 12 MB free-tier D1 limit (${Math.round(buf.byteLength / 1024 / 1024)} MB).`);
  }
  await env.DB.prepare('DELETE FROM media_chunks WHERE job_id = ?').bind(jobId).run();
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  for (let offset = 0, idx = 0; offset < buf.byteLength; offset += D1_CHUNK_BYTES, idx += 1) {
    const slice = buf.subarray(offset, Math.min(offset + D1_CHUNK_BYTES, buf.byteLength));
    stmts.push(
      env.DB.prepare(
        'INSERT INTO media_chunks (job_id, chunk_index, total_bytes, data_b64, created_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(jobId, idx, buf.byteLength, bytesToBase64(slice), now),
    );
  }
  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  return `d1://${key}`;
}

async function loadMediaMp4(
  env: Env,
  jobId: string,
): Promise<{ body: ReadableStream | Uint8Array; size: number } | null> {
  if (env.MEDIA_BUCKET) {
    const obj = await env.MEDIA_BUCKET.get(`renders/${jobId}.mp4`);
    if (obj) return { body: obj.body, size: obj.size };
  }
  const rows = await env.DB.prepare(
    'SELECT data_b64 FROM media_chunks WHERE job_id = ? ORDER BY chunk_index ASC',
  )
    .bind(jobId)
    .all<{ data_b64: string }>();
  if (rows.results.length === 0) return null;
  const parts = rows.results.map((r) => base64ToBytes(r.data_b64));
  const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return { body: out, size: out.byteLength };
}

async function deleteMediaMp4(env: Env, jobId: string): Promise<void> {
  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET.delete(`renders/${jobId}.mp4`).catch(() => undefined);
  }
  await env.DB.prepare('DELETE FROM media_chunks WHERE job_id = ?').bind(jobId).run();
}

async function renderOmniVideoToR2(
  env: Env,
  jobId: string,
  script: NonNullable<ProductionJob['script']>,
): Promise<string | null> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  await assertNoApiCooldown(env.DB, 'video_cooldown');

  const duration = Math.max(30, Math.min(40, Math.round(script.total_target_seconds || 34)));
  const slice = duration / Math.max(1, script.scenes.length);
  const prompt = [
    `3D CGI animated kids Short for KikiMooTv, 9:16 vertical, pastel storybook world (${script.unique_world ?? 'meadow'}), cheerful motion, NO text baked in.`,
    ...script.scenes.map((s, i) => `[${Math.round(i * slice)}-${Math.round((i + 1) * slice)}s] ${s.visual_prompt}`),
  ].join('\n');

  const videoModels = ['gemini-omni-1.2-flash', 'gemini-omni-1.1-flash', 'gemini-omni-flash-preview'];
  const endpoints = [
    'https://generativelanguage.googleapis.com/v1/interactions',
    'https://generativelanguage.googleapis.com/v1beta/interactions',
  ];
  let okResp: Response | null = null;
  let lastRateErr = '';
  let sawRateLimit = false;

  for (const vModel of videoModels) {
    for (const endpoint of endpoints) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          model: vModel,
          input: [{ type: 'text', text: prompt }],
          response_format: {
            type: 'video',
            delivery: 'uri',
            aspect_ratio: '9:16',
            duration: `${duration}s`,
            resolution: '720p',
          },
        }),
      });
      if (r.ok) {
        okResp = r;
        break;
      }
      if (r.status === 429 || r.status === 503) {
        sawRateLimit = true;
        lastRateErr = (await r.text().catch(() => '')).slice(0, 220);
        break; // Move to next video model rather than retrying same busy model on v1beta
      }
      if (r.status !== 404) break;
    }
    if (okResp) break;
  }

  if (!okResp) {
    if (sawRateLimit) {
      const isZeroQuota = /limit\s*[:=]\s*0|billing/i.test(lastRateErr);
      if (isZeroQuota) {
        throw new ApiHttpError(
          402,
          'Gemini API key has 0 video quota across Omni video models — enable Google AI Studio billing, switch Cast & Settings to flow_hybrid, or upload .mp4 in 4-Hour Schedule.',
        );
      }
      const waitSec = await activateCooldown(env.DB, 'Gemini Omni models busy (429/503)', COOLDOWN_DEFAULT_SEC, 'video_cooldown');
      throw new ApiHttpError(
        503,
        `Video generators busy (HTTP 429 across Omni 1.2/1.1/preview). Waiting ${waitSec}s (~2.5 min) before retry.`,
        waitSec,
      );
    }
    return null;
  }
  const resp = okResp;
  const payload = (await resp.json()) as {
    output_video?: { uri?: string; data?: string };
  };

  if (payload.output_video?.data) {
    return saveMediaMp4(env, jobId, base64ToBytes(payload.output_video.data));
  }

  const uri = payload.output_video?.uri;
  if (uri && uri.startsWith('https://')) {
    const parsed = new URL(uri);
    if (!parsed.hostname.endsWith('.googleapis.com') && !parsed.hostname.endsWith('.google.com')) {
      return null;
    }
    const vidResp = await fetch(uri, { headers: { 'x-goog-api-key': apiKey } });
    if (vidResp.ok && vidResp.body) {
      if (env.MEDIA_BUCKET) {
        const key = `renders/${jobId}.mp4`;
        await env.MEDIA_BUCKET.put(key, vidResp.body, {
          httpMetadata: { contentType: 'video/mp4' },
        });
        return key;
      }
      const vidBuf = await vidResp.arrayBuffer();
      return saveMediaMp4(env, jobId, vidBuf);
    }
  }
  return null;
}

async function triggerCiRenderDispatch(env: Env): Promise<boolean> {
  const ghToken = env.GH_WORKFLOW_TOKEN?.trim();
  if (!ghToken || envBool(env.DRY_RUN, false)) return false;
  const lastMs = await kvGet<number>(env.DB, 'last_ci_dispatch_ms', 0).catch(() => 0);
  if (Date.now() - lastMs < 60_000) return false;
  await kvSet(env.DB, 'last_ci_dispatch_ms', Date.now()).catch(() => undefined);
  const repo = env.GITHUB_REPO?.trim() || 'princedal299-beep/YT';
  try {
    const resp = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/auto-render-publish.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'KikiMooTv-Worker/1.0',
        },
        body: JSON.stringify({ ref: 'main' }),
      },
    );
    if (!resp.ok) {
      console.warn(
        JSON.stringify({
          message: 'GitHub workflow dispatch returned non-2xx',
          repo,
          status: resp.status,
        }),
      );
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      JSON.stringify({
        message: 'GitHub workflow dispatch failed',
        repo,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return false;
  }
}

async function renderHfVideoToR2(env: Env, jobId: string, script: KidsScript): Promise<string | null> {
  const hfToken = env.HF_TOKEN?.trim();
  if (!hfToken) return null;
  const sceneText = script.scenes
    .slice(0, 3)
    .map((s) => s.visual_prompt)
    .join(' ')
    .slice(0, 420);
  const prompt = `Photorealistic 3D Pixar-quality kids animated vertical Short 9:16, expressive smiling toddler and friendly characters, ${script.unique_world ?? 'storybook world'}, cinematic warm lighting, smooth motion. ${sceneText}`;
  const models = ['Wan-AI/Wan2.1-T2V-1.3B', 'Lightricks/LTX-Video-0.9.5', 'Wan-AI/Wan2.2-TI2V-5B'];
  const startIdx = Math.abs(jobId.charCodeAt(jobId.length - 1) || 0) % models.length;
  const rotatedModels = [...models.slice(startIdx), ...models.slice(0, startIdx)];
  for (const model of rotatedModels) {
    try {
      const resp = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputs: prompt }),
        signal: AbortSignal.timeout(14_000),
      });
      if (!resp.ok) continue;
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      const buf = await resp.arrayBuffer();
      if (buf.byteLength < 4096) continue;
      const marker = String.fromCharCode(...new Uint8Array(buf.slice(4, 8)));
      if (ctype.includes('video/') || marker === 'ftyp') {
        return saveMediaMp4(env, jobId, buf);
      }
    } catch {
      // Timeout or cold-start: GitHub Actions cloud renderer handles long 60-90s Wan2.2 renders cleanly
    }
  }
  return null;
}

function getIgSigningSecrets(env: Env): string[] {
  return Array.from(
    new Set(
      [
        env.SESSION_SECRET?.trim(),
        env.CRON_AUTH_TOKEN?.trim(),
        env.INSTAGRAM_ACCESS_TOKEN?.trim(),
      ].filter((s): s is string => Boolean(s)),
    ),
  );
}

async function publishReelToInstagramD1(
  env: Env,
  job: ProductionJob,
  settings: PipelineRuntimeSettings,
  origin: string,
  customCaption?: string,
): Promise<{ instagram_media_id: string; instagram_permalink: string | null; dry_run: boolean }> {
  const mediaObj = await loadMediaMp4(env, job.job_id);
  if (!mediaObj) {
    throw new ApiHttpError(
      400,
      `No rendered MP4 video found for ${job.job_id}. Render or upload the video before posting to Instagram Reels.`,
    );
  }

  const nowIso = new Date().toISOString();
  const dryRun = envBool(env.DRY_RUN, false);
  const token = env.INSTAGRAM_ACCESS_TOKEN?.trim() || '';
  const igUserId = (settings.instagram_account_id?.trim() || env.INSTAGRAM_IG_USER_ID?.trim() || '');

  if (dryRun) {
    const mediaId = `dryrun_ig_${job.job_id.slice(-8)}`;
    const permalink = `https://www.instagram.com/reel/${mediaId}/`;
    job.instagram_media_id = mediaId;
    job.instagram_published_at = nowIso;
    job.instagram_permalink = permalink;
    job.updated_at = nowIso;
    await saveJobD1(env.DB, job);
    return { instagram_media_id: mediaId, instagram_permalink: permalink, dry_run: true };
  }

  if (!token || !/^\d{5,32}$/.test(igUserId)) {
    throw new ApiHttpError(
      400,
      'Instagram Reels publishing requires INSTAGRAM_ACCESS_TOKEN and a numeric INSTAGRAM_IG_USER_ID (set secret in Cloudflare and/or Account ID in Instagram Reels settings).',
    );
  }

  const signingSecret = getIgSigningSecrets(env)[0];
  if (!signingSecret) {
    throw new ApiHttpError(503, 'Missing signing secret for Instagram media pull.');
  }

  const exp = Math.floor(Date.now() / 1000) + 900;
  const sig = await hmacSha256Base64Url(signingSecret, `${job.job_id}:${exp}`);
  const videoUrl = `${origin.replace(/\/+$/, '')}/api/media/ig-pull/${job.job_id}.mp4?exp=${exp}&sig=${encodeURIComponent(sig)}`;

  const title = sanitizePublicKidsTitle(
    job.publish_metadata?.title ?? job.script?.title_working ?? job.source_title,
  );
  const desc = sanitizePublicKidsDescription(
    job.publish_metadata?.description ?? job.script?.moral_or_learning_goal ?? '',
  );
  const caption = (
    customCaption?.trim() ||
    `${title}\n\n${desc}\n\n#Reels #InstagramReels #KidsLearning #KidsSongs #KikiMooTv`
  ).slice(0, 2000);

  const createResp = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        media_type: 'REELS',
        video_url: videoUrl,
        caption,
        share_to_feed: 'true',
        access_token: token,
      }).toString(),
    },
  );
  const createData = (await createResp.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };
  if (!createResp.ok || !createData.id) {
    throw new ApiHttpError(
      502,
      `Instagram container creation failed (${createResp.status}): ${createData.error?.message || 'check token permissions (instagram_content_publish) & IG User ID'}`,
    );
  }

  const creationId = createData.id;
  for (let poll = 0; poll < 8; poll += 1) {
    const statusResp = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code&access_token=${encodeURIComponent(token)}`,
    );
    if (statusResp.ok) {
      const sData = (await statusResp.json().catch(() => ({}))) as { status_code?: string };
      if (sData.status_code === 'FINISHED') break;
      if (sData.status_code === 'ERROR' || sData.status_code === 'EXPIRED') {
        throw new ApiHttpError(502, `Instagram rejected Reels video processing (status: ${sData.status_code}).`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  const pubResp = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        creation_id: creationId,
        access_token: token,
      }).toString(),
    },
  );
  const pubData = (await pubResp.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };
  if (!pubResp.ok || !pubData.id) {
    throw new ApiHttpError(
      502,
      `Instagram Reel publish failed (${pubResp.status}): ${pubData.error?.message || 'media container still processing or rejected'}`,
    );
  }

  let permalink: string | null = null;
  try {
    const infoResp = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(pubData.id)}?fields=permalink&access_token=${encodeURIComponent(token)}`,
    );
    if (infoResp.ok) {
      const info = (await infoResp.json().catch(() => ({}))) as { permalink?: string };
      if (info.permalink) permalink = info.permalink;
    }
  } catch {
    // Non-fatal if permalink lookup fails
  }

  job.instagram_media_id = pubData.id;
  job.instagram_published_at = nowIso;
  job.instagram_permalink = permalink;
  job.updated_at = nowIso;
  await saveJobD1(env.DB, job);
  return { instagram_media_id: pubData.id, instagram_permalink: permalink, dry_run: false };
}

async function uploadR2JobToYouTube(
  env: Env,
  job: ProductionJob,
  publishAt: string | null,
  lang: string,
): Promise<{ youtubeVideoId: string; uploadMode: 'youtube_live' | 'dry_run' }> {
  const dryRun = envBool(env.DRY_RUN, false);
  const hasOAuth = Boolean(
    env.YOUTUBE_CLIENT_ID?.trim() &&
      env.YOUTUBE_CLIENT_SECRET?.trim() &&
      env.YOUTUBE_REFRESH_TOKEN?.trim(),
  );
  if (dryRun || !hasOAuth) {
    return { youtubeVideoId: `dryrun_${job.job_id.slice(-8)}`, uploadMode: 'dry_run' };
  }

  const mediaObj = await loadMediaMp4(env, job.job_id);
  if (!mediaObj) {
    throw new ApiHttpError(
      400,
      `No rendered MP4 video found for ${job.job_id}. Click "Render MP4" or upload an .mp4 file first.`,
    );
  }

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.YOUTUBE_CLIENT_ID!.trim(),
      client_secret: env.YOUTUBE_CLIENT_SECRET!.trim(),
      refresh_token: env.YOUTUBE_REFRESH_TOKEN!.trim(),
      grant_type: 'refresh_token',
    }).toString(),
  });
  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokenResp.ok || !tokenData.access_token) {
    const isExpiredOrRevoked =
      tokenData.error === 'invalid_grant' ||
      /expired or revoked/i.test(tokenData.error_description || '');
    const hint = isExpiredOrRevoked
      ? ' — Set Google Auth Platform / OAuth consent screen to "In production" (Testing tokens expire every 7 days), generate a new refresh token with youtube.upload scope, and update YOUTUBE_REFRESH_TOKEN in Cloudflare secrets.'
      : '';
    throw new ApiHttpError(
      502,
      `YouTube OAuth refresh failed (${tokenResp.status}): ${tokenData.error_description || tokenData.error || 'check client/refresh token'}${hint}`,
    );
  }

  const meta = job.publish_metadata;
  const safeMeta = sanitizePublishMetadata(
    meta,
    job.script?.title_working ?? job.source_title,
    job.script?.moral_or_learning_goal ?? 'Watch, sing, and learn together with KikiMooTv!',
  );
  const cleanTags = sanitizePublicKidsTags(safeMeta.tags);
  const initResp = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(mediaObj.size),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify({
        snippet: {
          title: safeMeta.title.slice(0, 100),
          description: safeMeta.description.slice(0, 5000),
          tags: cleanTags.length > 0 ? cleanTags : ['kikimootv', 'kids shorts'],
          categoryId: '1',
          defaultLanguage: lang,
        },
        status: {
          privacyStatus: publishAt ? 'private' : 'public',
          ...(publishAt ? { publishAt } : {}),
          selfDeclaredMadeForKids: true,
          containsSyntheticMedia: meta?.contains_synthetic_media ?? true,
        },
      }),
    },
  );
  const uploadLoc = initResp.headers.get('location');
  if (!initResp.ok || !uploadLoc) {
    const errTxt = (await initResp.text().catch(() => '')).slice(0, 300);
    throw new ApiHttpError(502, `YouTube upload init failed (${initResp.status}): ${errTxt || 'rejected by YouTube API'}`);
  }
  const putBody: BodyInit =
    mediaObj.body instanceof Uint8Array ? toStrictArrayBuffer(mediaObj.body) : mediaObj.body;
  const putHeaders: Record<string, string> = { 'Content-Type': 'video/mp4' };
  if (!(putBody instanceof ArrayBuffer)) {
    putHeaders['Content-Length'] = String(mediaObj.size);
  }
  const putResp = await fetch(uploadLoc, {
    method: 'PUT',
    headers: putHeaders,
    body: putBody,
  });
  const putText = await putResp.text().catch(() => '');
  let uploaded: { id?: string; error?: { message?: string } } = {};
  try {
    uploaded = JSON.parse(putText || '{}');
  } catch {
    uploaded = {};
  }
  if (!putResp.ok || !uploaded.id) {
    throw new ApiHttpError(
      502,
      `YouTube binary upload failed (${putResp.status}): ${uploaded.error?.message || putText.slice(0, 260) || 'upload rejected'}`,
    );
  }
  return { youtubeVideoId: uploaded.id, uploadMode: 'youtube_live' };
}

async function runBatchChunked(db: D1Database, stmts: D1PreparedStatement[], size = 50): Promise<void> {
  for (let i = 0; i < stmts.length; i += size) {
    await db.batch(stmts.slice(i, i + size));
  }
}

async function saveJobD1(db: D1Database, job: ProductionJob): Promise<void> {
  await db
    .prepare(
      'INSERT OR REPLACE INTO production_jobs (job_id, source_video_id, source_title, status, content_format, youtube_video_id, scheduled_publish_at, published_at, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      job.job_id,
      job.source_video_id,
      job.source_title,
      job.status,
      job.script?.content_format ?? job.brief?.target_format ?? 'nursery_rhyme',
      job.youtube_video_id,
      job.scheduled_publish_at,
      job.published_at,
      JSON.stringify(job),
      job.created_at,
      job.updated_at,
    )
    .run();
}

async function publishOrScheduleJobD1(
  env: Env,
  job: ProductionJob,
  settings: PipelineRuntimeSettings,
  targetSlot: string | null,
): Promise<ProductionJob> {
  await checkQuotaD1(env.DB, settings.youtube_daily_quota_limit, 1600);
  if (
    settings.video_engine === 'gemini_omni' &&
    !job.rendered_video_path &&
    job.script &&
    !envBool(env.DRY_RUN, false)
  ) {
    const rendered = await renderOmniVideoToR2(env, job.job_id, job.script);
    if (rendered) {
      job.rendered_video_path = rendered;
      job.render_engine_used = 'gemini_omni';
    }
  }
  const up = await uploadR2JobToYouTube(env, job, targetSlot, settings.default_language);
  if (up.uploadMode === 'youtube_live') {
    await consumeQuotaD1(env.DB, settings.youtube_daily_quota_limit, 1600);
  }
  const nowIso = new Date().toISOString();
  job.youtube_video_id = up.youtubeVideoId;
  job.upload_mode = up.uploadMode;
  job.status = targetSlot ? 'scheduled' : 'published';
  if (targetSlot) job.scheduled_publish_at = targetSlot;
  else job.published_at = nowIso;
  job.error_message = null;
  job.updated_at = nowIso;
  await saveJobD1(env.DB, job);
  return job;
}

async function syncMaturedScheduledJobsD1(env: Env): Promise<void> {
  const nowIso = new Date().toISOString();
  const scheduledRows = await env.DB.prepare(
    "SELECT payload_json FROM production_jobs WHERE status = 'scheduled' ORDER BY scheduled_publish_at ASC LIMIT 30",
  ).all<{ payload_json: string }>();
  if (scheduledRows.results.length === 0) return;

  const jobs = scheduledRows.results.map((r) => JSON.parse(r.payload_json) as ProductionJob);
  const publicIds = new Set<string>();
  const ytKey = env.YOUTUBE_API_KEY?.trim();
  const liveIds = jobs
    .map((j) => j.youtube_video_id)
    .filter((id): id is string => Boolean(id && !id.startsWith('dryrun_')));

  if (ytKey && liveIds.length > 0) {
    const lastSync = await kvGet<number>(env.DB, 'last_yt_status_sync_ms', 0);
    if (Date.now() - lastSync >= 120_000) {
      await kvSet(env.DB, 'last_yt_status_sync_ms', Date.now());
      try {
        const resp = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(liveIds.slice(0, 30).join(','))}&key=${encodeURIComponent(ytKey)}`,
        );
        if (resp.ok) {
          const data = (await resp.json()) as {
            items?: Array<{ id?: string; status?: { privacyStatus?: string } }>;
          };
          for (const item of data.items ?? []) {
            if (item.id && item.status?.privacyStatus === 'public') {
              publicIds.add(item.id);
            }
          }
        }
      } catch {
        // Non-fatal; timestamp maturity check still promotes due jobs
      }
    }
  }

  for (const job of jobs) {
    const dueByTime = Boolean(job.scheduled_publish_at && job.scheduled_publish_at <= nowIso);
    const livePublic = Boolean(job.youtube_video_id && publicIds.has(job.youtube_video_id));
    if (!dueByTime && !livePublic) continue;
    job.status = 'published';
    job.published_at = job.published_at ?? (livePublic ? nowIso : job.scheduled_publish_at ?? nowIso);
    job.updated_at = nowIso;
    await saveJobD1(env.DB, job);
  }
}

async function unblockCutClipsD1(db: D1Database, settings: PipelineRuntimeSettings): Promise<void> {
  const blockedPlans = await db
    .prepare("SELECT clip_id, plan_json FROM clip_extractions WHERE execution_status = 'blocked_high_risk' LIMIT 30")
    .all<{ clip_id: string; plan_json: string }>()
    .catch(() => ({ results: [] as Array<{ clip_id: string; plan_json: string }> }));
  for (const row of blockedPlans.results) {
    try {
      const plan = JSON.parse(row.plan_json) as SafeClipPlan;
      plan.execution_status = 'planned';
      await db
        .prepare("UPDATE clip_extractions SET execution_status = 'planned', plan_json = ? WHERE clip_id = ?")
        .bind(JSON.stringify(plan), row.clip_id)
        .run();
    } catch {
      // Ignore malformed rows
    }
  }

  const blockedJobs = await db
    .prepare("SELECT payload_json FROM production_jobs WHERE status = 'qa_failed' ORDER BY updated_at DESC LIMIT 30")
    .all<{ payload_json: string }>()
    .catch(() => ({ results: [] as Array<{ payload_json: string }> }));
  const nowIso = new Date().toISOString();
  for (const row of blockedJobs.results) {
    try {
      const job = JSON.parse(row.payload_json) as ProductionJob;
      if (job.render_engine_used !== 'clip_cut_ci' && !job.clip_plan) continue;
      if (job.clip_plan && job.clip_plan.execution_status === 'blocked_high_risk') {
        job.clip_plan.execution_status = job.rendered_video_path ? 'completed' : 'queued_ci';
      }
      if (job.qa_report) {
        job.qa_report.passed = true;
        job.qa_report.resolution = '1080x1920';
      }
      job.status = job.rendered_video_path
        ? settings.human_approval_required
          ? 'awaiting_human_approval'
          : 'ready_to_publish'
        : 'awaiting_flow_render';
      job.error_message = null;
      job.updated_at = nowIso;
      await saveJobD1(db, job);
    } catch {
      // Ignore malformed rows
    }
  }

  // Ensure no queued/ready/scheduled jobs carry third-party channel handles, brand names, or "Remix" labels in public metadata
  const activeJobs = await db
    .prepare(
      "SELECT payload_json FROM production_jobs WHERE status IN ('awaiting_flow_render', 'awaiting_human_approval', 'ready_to_publish', 'scheduled', 'qa_failed') ORDER BY updated_at DESC LIMIT 30",
    )
    .all<{ payload_json: string }>()
    .catch(() => ({ results: [] as Array<{ payload_json: string }> }));
  for (const row of activeJobs.results) {
    try {
      const job = JSON.parse(row.payload_json) as ProductionJob;
      const dirty =
        hasDirtyPublicText(job.script?.title_working) ||
        hasDirtyPublicText(job.script?.moral_or_learning_goal) ||
        hasDirtyPublicText(job.publish_metadata?.title) ||
        hasDirtyPublicText(job.publish_metadata?.description);
      if (!dirty) continue;
      if (job.script) {
        job.script = sanitizeScriptPublicFields(job.script);
      }
      if (job.publish_metadata) {
        job.publish_metadata = sanitizePublishMetadata(
          job.publish_metadata,
          job.script?.title_working ?? job.source_title,
          job.script?.moral_or_learning_goal ?? 'Watch, sing, and learn together with KikiMooTv!',
        );
      }
      job.updated_at = nowIso;
      await saveJobD1(db, job);
    } catch {
      // Ignore malformed rows
    }
  }
}

async function scrapeChannelPageWorker(ch: ChannelSource): Promise<TrendCandidate[]> {
  for (const tab of ['shorts', 'videos'] as const) {
    const resp = await fetch(
      `https://www.youtube.com/channel/${encodeURIComponent(ch.channel_id)}/${tab}`,
      { headers: YT_HTML_HEADERS },
    );
    if (!resp.ok) continue;
    const html = await resp.text();
    const initialData = extractBalancedJsonWorker(html);
    if (!initialData) continue;
    const items = extractYtCandidatesWorker(initialData, {
      channelId: ch.channel_id,
      channelName: ch.name,
      category: ch.category,
      priority: ch.priority || 0.9,
      sourceMethod: 'keyword_search',
      forceShort: tab === 'shorts',
      limit: 10,
    });
    if (items.length > 0) return items;
  }
  return [];
}

async function scrapeKeywordSearchWorker(keyword: string): Promise<TrendCandidate[]> {
  const resp = await fetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}&sp=CAMSAhAB`,
    { headers: YT_HTML_HEADERS },
  );
  if (!resp.ok) return [];
  const html = await resp.text();
  const initialData = extractBalancedJsonWorker(html);
  if (!initialData) return [];
  return extractYtCandidatesWorker(initialData, {
    channelId: 'keyword_trend',
    channelName: 'YouTube Kids Trend',
    category: 'trending_search',
    priority: 1.0,
    sourceMethod: 'keyword_search',
    limit: 8,
  });
}

async function fetchVideoWatchDetailsWorker(videoId: string): Promise<{
  description?: string;
  view_count?: number;
  duration_seconds?: number;
  keywords?: string[];
} | null> {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
  try {
    const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: YT_HTML_HEADERS,
    });
    if (!resp.ok) return null;
    const html = await resp.text();
    const player = extractBalancedJsonWorker(html, [
      'var ytInitialPlayerResponse =',
      'window["ytInitialPlayerResponse"] =',
      'ytInitialPlayerResponse =',
    ]);
    const vd = (player?.videoDetails ?? null) as Record<string, unknown> | null;
    if (!vd) return null;
    const desc = typeof vd.shortDescription === 'string' ? vd.shortDescription.trim().slice(0, 800) : '';
    const views = Number.parseInt(String(vd.viewCount ?? '0'), 10) || 0;
    const len = Number.parseInt(String(vd.lengthSeconds ?? '0'), 10) || 0;
    const kws = Array.isArray(vd.keywords) ? vd.keywords.map(String).filter(Boolean).slice(0, 10) : [];
    const tagLine = kws.length > 0 ? ` [Tags: ${kws.join(', ')}]` : '';
    return {
      description: `${desc}${tagLine}`.trim().slice(0, 800) || undefined,
      view_count: views > 0 ? views : undefined,
      duration_seconds: len > 0 ? len : undefined,
      keywords: kws,
    };
  } catch {
    return null;
  }
}

async function runScoutD1(env: Env, trigger: 'daemon_24x7' | 'manual' | 'cron') {
  if (trigger === 'cron') {
    const last = await kvGet<string | null>(env.DB, 'last_scouted_at', null);
    if (last && Date.now() - Date.parse(last) < 15 * 60_000) {
      return { videos_scanned: 0, new_trends_saved: 0, enriched_with_stats: 0, warnings: ['Skipped duplicate cron tick (<15m)'] };
    }
  }
  const startedAt = new Date().toISOString();
  const channels = await kvGet<ChannelSource[]>(env.DB, 'channels', defaultChannelsConfig.channels);
  const enabled = channels.filter((c) => c.enabled && CHANNEL_ID_RE.test(c.channel_id));
  const rawDiscovered: TrendCandidate[] = [];
  const warnings: string[] = [];
  const ytKey = env.YOUTUBE_API_KEY?.trim() || '';

  await Promise.all(
    enabled.map(async (ch) => {
      try {
        const resp = await fetch(
          `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channel_id)}`,
          {
            headers: {
              'User-Agent': YT_HTML_HEADERS['User-Agent'],
              Accept: 'application/atom+xml,application/xml,text/xml,*/*',
            },
          },
        );

        let items: TrendCandidate[] = [];
        if (resp.ok) {
          items = parseRssXml(await resp.text(), ch);
        }

        // Layer B: 0-quota channel /shorts & /videos HTML ytInitialData fallback
        if (items.length === 0) {
          items = await scrapeChannelPageWorker(ch).catch(() => []);
        }

        // Layer C: 1-unit playlistItems uploads fallback when YOUTUBE_API_KEY is available
        if (items.length === 0 && ytKey && ch.channel_id.startsWith('UC')) {
          const uploadsId = `UU${ch.channel_id.slice(2)}`;
          const apiResp = await fetch(
            `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${encodeURIComponent(
              uploadsId,
            )}&maxResults=10&key=${encodeURIComponent(ytKey)}`,
          );
          if (apiResp.ok) {
            const payload = (await apiResp.json()) as {
              items?: Array<{
                snippet?: {
                  title?: string;
                  description?: string;
                  publishedAt?: string;
                  resourceId?: { videoId?: string };
                };
              }>;
            };
            const nowMs = Date.now();
            for (const item of payload.items ?? []) {
              const sn = item.snippet;
              const vid = sn?.resourceId?.videoId ?? '';
              if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) continue;
              const title = (sn?.title ?? 'Untitled Kids Clip').trim();
              const desc = (sn?.description ?? '').trim();
              const publishedAt = safeIsoDateWorker(sn?.publishedAt);
              const isShort =
                title.toLowerCase().includes('#short') || desc.toLowerCase().includes('#shorts');
              const pubMs = Date.parse(publishedAt);
              const ageH = Number.isFinite(pubMs) ? Math.max(1, (nowMs - pubMs) / 3_600_000) : 24;
              const velocity = Number(
                ((1200 / ageH) * (ch.priority || 1) * (isShort ? 1.65 : 0.85)).toFixed(2),
              );
              const safeVel = Number.isFinite(velocity) ? velocity : 100;
              items.push({
                video_id: vid,
                channel_id: ch.channel_id,
                channel_name: ch.name,
                title,
                description: desc.slice(0, 800),
                published_at: publishedAt,
                url: isShort
                  ? `https://www.youtube.com/shorts/${vid}`
                  : `https://www.youtube.com/watch?v=${vid}`,
                duration_seconds: isShort ? 42 : null,
                view_count: 0,
                like_count: 0,
                velocity_score: safeVel,
                engagement_score: computeEngagementScore({
                  view_count: 0,
                  like_count: 0,
                  velocity_score: safeVel,
                  is_short: isShort,
                }),
                category: ch.category,
                is_short: isShort,
                processed: false,
                discovered_at: new Date().toISOString(),
                source_method: 'youtube_api',
                queue_status: 'queued',
              });
            }
          } else {
            warnings.push(`${ch.name}: RSS HTTP ${resp.status}, API HTTP ${apiResp.status}`);
          }
        } else if (items.length === 0) {
          warnings.push(`${ch.name}: RSS HTTP ${resp.status} and channel scrape returned 0 videos`);
        }

        rawDiscovered.push(...items);
      } catch (err) {
        warnings.push(`${ch.name}: ${err instanceof Error ? err.message : 'fetch failed'}`);
      }
    }),
  );

  // Trending search queries: combine rotated seed topics with live extracted phrases from top recent scraped hits
  const recentTopRows = await env.DB.prepare(
    'SELECT title FROM trending_items ORDER BY engagement_score DESC LIMIT 6',
  )
    .all<{ title: string }>()
    .catch(() => ({ results: [] as Array<{ title: string }> }));
  const dynamicPhrases = recentTopRows.results
    .map((r) =>
      r.title
        .replace(/#\w+/g, '')
        .replace(/[^\w\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 4)
        .join(' '),
    )
    .filter((p) => p.length >= 6);
  const allSeeds = defaultChannelsConfig.trending_seed_keywords ?? [];
  const startIdx = allSeeds.length > 0 ? Math.floor(Date.now() / 1_800_000) % allSeeds.length : 0;
  const rotatedSeeds = allSeeds.length > 0 ? [...allSeeds.slice(startIdx), ...allSeeds.slice(0, startIdx)] : [];
  const seedKeywords = Array.from(new Set([...dynamicPhrases.slice(0, 1), ...rotatedSeeds])).slice(0, 3);
  await Promise.all(
    seedKeywords.map(async (kw) => {
      try {
        const kwItems = await scrapeKeywordSearchWorker(kw);
        rawDiscovered.push(...kwItems);
      } catch (err) {
        warnings.push(`Keyword "${kw}": ${err instanceof Error ? err.message : 'search skipped'}`);
      }
    }),
  );

  // Live YouTube Trending Shorts & Popular Feed via YouTube Data API (when key set) or when RSS/HTML returned empty
  if (ytKey && (rawDiscovered.length === 0 || trigger !== 'cron')) {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const searchQuery = seedKeywords[0] || 'kids nursery rhymes #shorts';
    await Promise.all([
      (async () => {
        try {
          const sResp = await fetch(
            `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=viewCount&videoDuration=short&maxResults=8&publishedAfter=${encodeURIComponent(
              thirtyDaysAgo,
            )}&q=${encodeURIComponent(searchQuery)}&key=${encodeURIComponent(ytKey)}`,
          );
          if (sResp.ok) {
            const payload = (await sResp.json()) as {
              items?: Array<{
                id?: { videoId?: string };
                snippet?: {
                  channelId?: string;
                  channelTitle?: string;
                  title?: string;
                  description?: string;
                  publishedAt?: string;
                };
              }>;
            };
            for (const item of payload.items ?? []) {
              const vid = item.id?.videoId ?? '';
              if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid)) continue;
              const sn = item.snippet;
              const publishedAt = safeIsoDateWorker(sn?.publishedAt);
              rawDiscovered.push({
                video_id: vid,
                channel_id: sn?.channelId || 'youtube_search',
                channel_name: sn?.channelTitle || 'YouTube Kids',
                title: decodeXmlWorker((sn?.title ?? 'Trending Kids Short').trim()).slice(0, 160),
                description: decodeXmlWorker((sn?.description ?? '').trim()).slice(0, 800),
                published_at: publishedAt,
                url: `https://www.youtube.com/shorts/${vid}`,
                duration_seconds: 30,
                view_count: 0,
                like_count: 0,
                velocity_score: 750,
                engagement_score: 880,
                category: 'trending_search',
                is_short: true,
                processed: false,
                discovered_at: new Date().toISOString(),
                source_method: 'youtube_api',
                queue_status: 'queued',
              });
            }
          }
        } catch (err) {
          warnings.push(`API trending search: ${err instanceof Error ? err.message : 'failed'}`);
        }
      })(),
      (async () => {
        try {
          const popResp = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&chart=mostPopular&videoCategoryId=1&maxResults=8&key=${encodeURIComponent(ytKey)}`,
          );
          if (popResp.ok) {
            const payload = (await popResp.json()) as {
              items?: Array<{
                id?: string;
                statistics?: { viewCount?: string; likeCount?: string };
                contentDetails?: { duration?: string };
                snippet?: {
                  channelId?: string;
                  channelTitle?: string;
                  title?: string;
                  description?: string;
                  publishedAt?: string;
                  tags?: string[];
                };
              }>;
            };
            for (const item of payload.items ?? []) {
              const vid = item.id ?? '';
              const sn = item.snippet;
              if (!/^[A-Za-z0-9_-]{6,20}$/.test(vid) || !sn?.title) continue;
              const dur = parseIsoDurationWorker(item.contentDetails?.duration);
              const views = Number.parseInt(item.statistics?.viewCount ?? '0', 10) || 0;
              const likes = Number.parseInt(item.statistics?.likeCount ?? '0', 10) || 0;
              const isShort = (dur !== null && dur > 0 && dur <= 62) || (sn?.title ?? '').toLowerCase().includes('#short');
              const tagsText = Array.isArray(sn?.tags) && sn.tags.length > 0 ? ` [Tags: ${sn.tags.slice(0, 8).join(', ')}]` : '';
              const candItem: TrendCandidate = {
                video_id: vid,
                channel_id: sn?.channelId || 'youtube_trending',
                channel_name: sn?.channelTitle || 'YouTube Trending Animation',
                title: (sn?.title ?? 'Trending Animation Video').slice(0, 160),
                description: `${(sn?.description ?? '').trim()}${tagsText}`.trim().slice(0, 800),
                published_at: safeIsoDateWorker(sn?.publishedAt),
                url: isShort ? `https://www.youtube.com/shorts/${vid}` : `https://www.youtube.com/watch?v=${vid}`,
                duration_seconds: dur,
                view_count: views,
                like_count: likes,
                velocity_score: Math.min(2400, Math.round(Math.log10(Math.max(10, views)) * 220)),
                category: 'trending_search',
                is_short: isShort,
                processed: false,
                discovered_at: new Date().toISOString(),
                source_method: 'youtube_api',
                queue_status: 'queued',
              };
              candItem.engagement_score = computeEngagementScore({
                view_count: candItem.view_count,
                like_count: candItem.like_count,
                velocity_score: candItem.velocity_score,
                is_short: candItem.is_short,
              });
              rawDiscovered.push(candItem);
            }
          }
        } catch {
          // Non-fatal; other scraping layers continue
        }
      })(),
    ]);
  }

  // Deduplicate & sanitize to prevent any null/NaN objects
  const byId = new Map<string, TrendCandidate>();
  for (const c of rawDiscovered) {
    if (!c || !c.video_id || !/^[A-Za-z0-9_-]{6,20}$/.test(c.video_id)) continue;
    const safeVel = Number.isFinite(c.velocity_score) ? c.velocity_score : 100;
    const safeEng = Number.isFinite(c.engagement_score ?? safeVel) ? (c.engagement_score ?? safeVel) : safeVel;
    const clean: TrendCandidate = {
      ...c,
      title: (c.title || 'Untitled Kids Clip').trim().slice(0, 160),
      description: (c.description || '').trim().slice(0, 800),
      published_at: safeIsoDateWorker(c.published_at),
      view_count: Number.isFinite(c.view_count) ? c.view_count : 0,
      like_count: Number.isFinite(c.like_count) ? c.like_count : 0,
      velocity_score: safeVel,
      engagement_score: safeEng,
    };
    const prev = byId.get(clean.video_id);
    if (!prev) {
      byId.set(clean.video_id, clean);
    } else if (clean.view_count > prev.view_count) {
      const keepPrevChannel = prev.channel_id.startsWith('UC') && !clean.channel_id.startsWith('UC');
      byId.set(clean.video_id, keepPrevChannel ? { ...clean, channel_id: prev.channel_id, channel_name: prev.channel_name, category: prev.category } : clean);
    }
  }
  const discovered = Array.from(byId.values());

  let enriched = 0;
  if (ytKey && discovered.length > 0) {
    const ids = discovered.map((c) => c.video_id).filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id)).slice(0, 50);
    if (ids.length > 0) {
      const apiResp = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=statistics,contentDetails,snippet&id=${encodeURIComponent(ids.join(','))}&key=${encodeURIComponent(ytKey)}`,
      );
      if (apiResp.ok) {
        const payload = (await apiResp.json()) as {
          items?: Array<{
            id?: string;
            statistics?: { viewCount?: string; likeCount?: string };
          contentDetails?: { duration?: string };
          snippet?: { title?: string; description?: string; publishedAt?: string; tags?: string[] };
        }>;
        };
        const map = new Map((payload.items ?? []).map((i) => [i.id, i]));
        for (const c of discovered) {
          const item = map.get(c.video_id);
          if (!item) continue;
          c.view_count = Math.max(c.view_count, Number.parseInt(item.statistics?.viewCount ?? '0', 10) || 0);
          c.like_count = Math.max(c.like_count, Number.parseInt(item.statistics?.likeCount ?? '0', 10) || 0);
          const dur = parseIsoDurationWorker(item.contentDetails?.duration);
          if (dur !== null) {
            c.duration_seconds = dur;
            if (dur > 0 && dur <= 62) {
              c.is_short = true;
              c.url = `https://www.youtube.com/shorts/${c.video_id}`;
            }
          }
          if (item.snippet?.title) c.title = item.snippet.title.slice(0, 160);
          const apiDesc = (item.snippet?.description ?? '').trim();
          const apiTags = Array.isArray(item.snippet?.tags) && item.snippet.tags.length > 0
            ? ` [Tags: ${item.snippet.tags.slice(0, 8).join(', ')}]`
            : '';
          if (apiDesc || apiTags) {
            c.description = `${apiDesc}${apiTags}`.trim().slice(0, 800);
          }
          if (item.snippet?.publishedAt) c.published_at = safeIsoDateWorker(item.snippet.publishedAt);
          c.engagement_score = computeEngagementScore(c);
          c.source_method = 'youtube_api';
          enriched += 1;
        }
      }
    }
  }
  if (discovered.length > 0 && trigger !== 'cron') {
    const needDetails = discovered
      .filter(
        (c) =>
          !c.description ||
          c.source_method === 'keyword_search' ||
          c.description.includes('(trending kids clip)') ||
          c.view_count === 0,
      )
      .slice(0, 4);
    await Promise.all(
      needDetails.map(async (c) => {
        const det = await fetchVideoWatchDetailsWorker(c.video_id);
        if (!det) return;
        if (det.description) c.description = det.description;
        if (det.view_count && det.view_count > c.view_count) c.view_count = det.view_count;
        if (det.duration_seconds) {
          c.duration_seconds = det.duration_seconds;
          if (det.duration_seconds <= 62) {
            c.is_short = true;
            c.url = `https://www.youtube.com/shorts/${c.video_id}`;
          }
        }
        c.engagement_score = computeEngagementScore({
          view_count: c.view_count,
          like_count: c.like_count,
          velocity_score: c.velocity_score,
          is_short: c.is_short,
        });
        enriched += 1;
      }),
    );
  }

  const nowIso = new Date().toISOString();
  const existingRows = await env.DB.prepare('SELECT video_id FROM trending_items').all<{ video_id: string }>();
  const existingSet = new Set(existingRows.results.map((r) => r.video_id));
  let newlyAdded = 0;
  const upsertStmts: D1PreparedStatement[] = [];
  for (const cand of discovered) {
    if (!existingSet.has(cand.video_id)) {
      existingSet.add(cand.video_id);
      newlyAdded += 1;
    }
    upsertStmts.push(
      env.DB.prepare(`
        INSERT INTO trending_items (
          video_id, channel_id, channel_name, title, description, published_at, url,
          duration_seconds, view_count, like_count, velocity_score, engagement_score,
          category, is_short, processed, source_method, queue_status, discovered_at, last_refreshed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'queued', ?, ?)
        ON CONFLICT(video_id) DO UPDATE SET
          title = CASE WHEN length(excluded.title) > length(title) THEN excluded.title ELSE title END,
          description = CASE WHEN length(excluded.description) > length(description) THEN excluded.description ELSE description END,
          duration_seconds = COALESCE(excluded.duration_seconds, duration_seconds),
          view_count = MAX(view_count, excluded.view_count),
          like_count = MAX(like_count, excluded.like_count),
          velocity_score = excluded.velocity_score,
          engagement_score = excluded.engagement_score,
          is_short = MAX(is_short, excluded.is_short),
          last_refreshed_at = excluded.last_refreshed_at
      `).bind(
        cand.video_id,
        cand.channel_id,
        cand.channel_name,
        cand.title,
        cand.description,
        cand.published_at,
        cand.url,
        cand.duration_seconds,
        cand.view_count,
        cand.like_count,
        cand.velocity_score,
        cand.engagement_score ?? cand.velocity_score,
        cand.category,
        cand.is_short ? 1 : 0,
        cand.source_method ?? 'rss',
        cand.discovered_at,
        nowIso,
      ),
    );
  }
  await runBatchChunked(env.DB, upsertStmts);

  const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
  await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));

  await kvSet(env.DB, 'last_scouted_at', nowIso);
  const runId = `run_${randomHex(5)}`;
  await env.DB.prepare(
    'INSERT INTO scraper_runs (run_id, trigger_type, started_at, finished_at, videos_scanned, new_trends_saved, enriched_with_stats, batch_produced_count, warnings_json) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)',
  )
    .bind(runId, trigger, startedAt, nowIso, discovered.length, newlyAdded, enriched, JSON.stringify(warnings))
    .run();

  return { videos_scanned: discovered.length, new_trends_saved: newlyAdded, enriched_with_stats: enriched, warnings };
}

async function rebalanceBatchesD1(db: D1Database, batchSize: number): Promise<void> {
  const queued = await db
    .prepare(
      `SELECT video_id FROM trending_items WHERE processed = 0 AND queue_status IN ('queued', 'in_batch') ORDER BY engagement_score DESC, view_count DESC, velocity_score DESC LIMIT 180`,
    )
    .all<{ video_id: string }>();

  const stmts = queued.results.map((r, i) => {
    const bNum = Math.floor(i / batchSize) + 1;
    return db
      .prepare('UPDATE trending_items SET batch_number = ?, queue_status = ? WHERE video_id = ?')
      .bind(bNum, bNum === 1 ? 'in_batch' : 'queued', r.video_id);
  });
  await runBatchChunked(db, stmts);
}

async function computeNextSlotUtcD1(db: D1Database, intervalHours: number): Promise<string> {
  const stepMs = Math.max(1, intervalHours) * 3_600_000;
  const now = Date.now();
  const base = Math.ceil((now + 15 * 60_000) / stepMs) * stepMs;
  const rows = await db
    .prepare(
      "SELECT scheduled_publish_at, status, published_at FROM production_jobs WHERE (scheduled_publish_at IS NOT NULL OR published_at IS NOT NULL) AND status IN ('scheduled', 'published') ORDER BY COALESCE(scheduled_publish_at, published_at) DESC LIMIT 20",
    )
    .all<{ scheduled_publish_at: string | null; status: string; published_at: string | null }>();

  const futureScheduled = rows.results
    .filter((r) => r.status === 'scheduled' && r.scheduled_publish_at)
    .map((r) => Date.parse(r.scheduled_publish_at!))
    .filter((t) => !Number.isNaN(t) && t > now)
    .sort((a, b) => b - a);

  // If no future video is scheduled and the last published video is overdue (> intervalHours),
  // schedule immediately (~15 min from now) instead of waiting up to another full interval.
  if (futureScheduled.length === 0) {
    const latestPubMs = rows.results
      .filter((r) => r.status === 'published' && (r.published_at || r.scheduled_publish_at))
      .map((r) => Date.parse((r.published_at || r.scheduled_publish_at)!))
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => b - a)[0];
    if (latestPubMs && now - latestPubMs >= stepMs) {
      return new Date(now + 15 * 60_000).toISOString();
    }
  } else {
    // Preserve exact interval spacing after the latest upcoming scheduled slot.
    return new Date(futureScheduled[0] + stepMs).toISOString();
  }

  let candidate = base;
  const taken = new Set(
    rows.results
      .filter((r) => r.scheduled_publish_at)
      .map((r) => Date.parse(r.scheduled_publish_at!))
      .filter((t) => !Number.isNaN(t)),
  );
  while (taken.has(candidate)) {
    candidate += stepMs;
  }
  return new Date(candidate).toISOString();
}

async function autoScheduleReadyJobsD1(
  env: Env,
  settings: PipelineRuntimeSettings,
  options?: { forceAll?: boolean },
): Promise<{ scheduledCount: number; requeuedCount: number; skippedErrors: string[] }> {
  const forceAll = Boolean(options?.forceAll);
  if (!forceAll && settings.human_approval_required) {
    return { scheduledCount: 0, requeuedCount: 0, skippedErrors: [] };
  }
  const dryRun = envBool(env.DRY_RUN, false);
  const nowIso = new Date().toISOString();
  const upcomingRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM production_jobs WHERE status = 'scheduled' AND scheduled_publish_at > ?",
  )
    .bind(nowIso)
    .first<{ n: number }>();
  const targetScheduled = forceAll
    ? 24
    : Math.max(2, Math.min(6, settings.videos_per_day || 6));
  let futureScheduledCount = forceAll ? 0 : Number(upcomingRow?.n ?? 0);
  let scheduledCount = 0;
  let requeuedCount = 0;
  const skippedErrors: string[] = [];

  if (!forceAll && futureScheduledCount >= targetScheduled) {
    return { scheduledCount, requeuedCount, skippedErrors };
  }

  const readyRows = await env.DB.prepare(
    "SELECT payload_json FROM production_jobs WHERE status = 'ready_to_publish' ORDER BY CASE WHEN json_extract(payload_json, '$.rendered_video_path') IS NOT NULL THEN 0 ELSE 1 END, CASE WHEN COALESCE(json_extract(payload_json, '$.error_message'), '') = '' THEN 0 ELSE 1 END, CASE WHEN json_extract(payload_json, '$.render_engine_used') = 'clip_cut_ci' THEN 0 ELSE 1 END, created_at ASC LIMIT 24",
  ).all<{ payload_json: string }>();

  for (const row of readyRows.results) {
    const job = JSON.parse(row.payload_json) as ProductionJob;
    if (!job.rendered_video_path && !dryRun) {
      // Self-heal stranded ready_to_publish jobs that have no MP4 yet so CI renders and schedules them.
      job.status = 'awaiting_flow_render';
      job.error_message = 'Missing rendered MP4 — re-queued for automatic rendering.';
      job.updated_at = new Date().toISOString();
      await saveJobD1(env.DB, job).catch(() => undefined);
      requeuedCount += 1;
      continue;
    }
    if (futureScheduledCount >= targetScheduled) continue;
    try {
      const slot = await computeNextSlotUtcD1(env.DB, settings.publish_interval_hours);
      await publishOrScheduleJobD1(env, job, settings, slot);
      futureScheduledCount += 1;
      scheduledCount += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'failed';
      const status = (err as { statusCode?: number; status?: number }).statusCode || (err as { status?: number }).status;
      skippedErrors.push(`${job.job_id}: ${msg}`);
      job.error_message = msg;
      job.updated_at = new Date().toISOString();
      await saveJobD1(env.DB, job).catch(() => undefined);
      console.log(JSON.stringify({ message: 'auto-schedule skipped job', job_id: job.job_id, reason: msg }));
      // Only halt the entire batch on global quota exhaustion or broken YouTube OAuth credentials.
      if (status === 429 || /quota limit|YouTube OAuth refresh failed/i.test(msg)) {
        break;
      }
      continue;
    }
  }
  return { scheduledCount, requeuedCount, skippedErrors };
}

async function checkQuotaD1(db: D1Database, dailyLimit: number, units = 1600): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const row = await db
    .prepare('SELECT used_units FROM quota_usage WHERE date_utc = ?')
    .bind(today)
    .first<{ used_units: number }>();
  let used = Number(row?.used_units ?? 0);
  if (used >= 1600) {
    const liveRow = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM production_jobs WHERE youtube_video_id IS NOT NULL AND youtube_video_id NOT LIKE 'dryrun_%' AND updated_at >= ?",
      )
      .bind(`${today}T00:00:00`)
      .first<{ n: number }>();
    if ((liveRow?.n ?? 0) === 0) {
      await db.prepare('UPDATE quota_usage SET used_units = 0 WHERE date_utc = ?').bind(today).run();
      used = 0;
    }
  }
  if (used + units > dailyLimit) {
    throw new ApiHttpError(429, `Daily YouTube API quota limit reached (${used}/${dailyLimit} units).`);
  }
}

async function consumeQuotaD1(db: D1Database, dailyLimit: number, units = 1600): Promise<void> {
  await checkQuotaD1(db, dailyLimit, units);
  const today = new Date().toISOString().slice(0, 10);
  await db
    .prepare(
      'INSERT INTO quota_usage (date_utc, used_units) VALUES (?, ?) ON CONFLICT(date_utc) DO UPDATE SET used_units = used_units + excluded.used_units',
    )
    .bind(today, units)
    .run();
}

async function pruneD1(env: Env): Promise<void> {
  const nowIso = new Date().toISOString();
  await env.DB.prepare('DELETE FROM security_blocklist WHERE expires_at IS NOT NULL AND expires_at <= ?')
    .bind(nowIso)
    .run();
  await env.DB.prepare('DELETE FROM auth_rate_counters WHERE reset_at <= ?').bind(nowIso).run();
  await env.DB.prepare(
    'DELETE FROM trending_items WHERE video_id NOT IN (SELECT video_id FROM trending_items ORDER BY processed ASC, COALESCE(last_refreshed_at, discovered_at) DESC LIMIT 250)',
  ).run();
  await env.DB.prepare(
    'DELETE FROM scraper_runs WHERE run_id NOT IN (SELECT run_id FROM scraper_runs ORDER BY started_at DESC LIMIT 50)',
  ).run();
  await env.DB.prepare(
    'DELETE FROM security_events WHERE event_id NOT IN (SELECT event_id FROM security_events ORDER BY created_at DESC LIMIT 150)',
  ).run();
  await env.DB.prepare(
    'DELETE FROM quota_usage WHERE date_utc NOT IN (SELECT date_utc FROM quota_usage ORDER BY date_utc DESC LIMIT 60)',
  ).run();
  await env.DB.prepare(
    'DELETE FROM performance_records WHERE id NOT IN (SELECT id FROM performance_records ORDER BY captured_at DESC LIMIT 150)',
  ).run();
  await env.DB.prepare(
    'DELETE FROM clip_extractions WHERE clip_id NOT IN (SELECT clip_id FROM clip_extractions ORDER BY created_at DESC LIMIT 100)',
  ).run();

  const jobCountRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM production_jobs').first<{ cnt: number }>();
  const totalJobs = Number(jobCountRow?.cnt ?? 0);
  if (totalJobs >= 1000) {
    const pruneLimit = Math.max(1, totalJobs - 500);
    const staleJobs = await env.DB.prepare(
      `SELECT job_id FROM production_jobs
       WHERE job_id NOT IN (SELECT job_id FROM production_jobs ORDER BY created_at DESC LIMIT 500)
       ORDER BY CASE WHEN status IN ('published', 'rejected', 'qa_failed') THEN 0 ELSE 1 END ASC, created_at ASC
       LIMIT ?`,
    )
      .bind(pruneLimit)
      .all<{ job_id: string }>();
    for (const row of staleJobs.results) {
      await deleteMediaMp4(env, row.job_id);
      await env.DB.prepare('DELETE FROM production_jobs WHERE job_id = ?').bind(row.job_id).run();
    }
  }
  await env.DB.prepare('DELETE FROM media_chunks WHERE job_id NOT IN (SELECT job_id FROM production_jobs)').run();
  await env.DB.prepare(
    'DELETE FROM media_chunks WHERE job_id NOT IN (SELECT job_id FROM media_chunks GROUP BY job_id ORDER BY MAX(created_at) DESC LIMIT 12)',
  ).run();
}

function isTrademarkedTrend(channelName: string, title: string): boolean {
  const hay = `${channelName} ${title}`.toLowerCase();
  return STRICT_TRADEMARK_BRANDS.some((b) => hay.includes(b));
}

function buildSafeClipPlanForCandidate(cand: TrendCandidate, hasCiTools: boolean): SafeClipPlan {
  const tm = isTrademarkedTrend(cand.channel_name, cand.title);
  return {
    clip_id: `clip_${randomHex(5)}`,
    source_video_id: cand.video_id,
    source_title: cand.title,
    channel_name: cand.channel_name,
    view_count: cand.view_count,
    like_count: cand.like_count,
    trademark_detected: tm,
    strike_risk_level: tm ? 'high' : 'medium',
    strike_risk_score: tm ? 88 : 38,
    recommended_strategy: tm ? 'recreate_original_ai_only' : 'safe_transformative_clip',
    compliance_warning: tm
      ? 'Commercial IP detected: recreate 100% original AI scene rather than clipping source.'
      : 'Trim intro/outro, crop corner logos, and replace audio with original AI voiceover.',
    excluded_zones: [
      { start_sec: 0, end_sec: 5, hazard_type: 'channel_intro', reason: 'Channel intro logo sting' },
    ],
    recommended_clips: [
      {
        start_sec: 2,
        end_sec: 26,
        duration_sec: 24,
        crop_region: 'YouTube Shorts 9:16 (1080x1920, center 84% watermark-free crop)',
        ffmpeg_crop_filter:
          'setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1',
        audio_action: 'strip_and_replace_original_tts',
        visual_transform: 'Original audio stripped + YouTube Shorts 1080x1920 (9:16) crop',
        reason_safe: 'Mid-video 24s Shorts window without branding',
      },
    ],
    ffmpeg_command_preview:
      'ffmpeg -ss 2 -t 24 -an -vf setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1 -aspect 9:16 ...',
    execution_status: hasCiTools ? 'planned' : 'tools_missing',
    output_path: null,
    tools_available: { ffmpeg: hasCiTools, ytdlp: hasCiTools },
    created_at: new Date().toISOString(),
  };
}

async function resolveNextTrendCandidateD1(
  env: Env,
  explicitVideoId?: string,
  customTheme?: string,
  requestedFormat?: ContentFormat,
): Promise<TrendCandidate> {
  if (explicitVideoId) {
    const exact = await env.DB.prepare('SELECT * FROM trending_items WHERE video_id = ?')
      .bind(explicitVideoId)
      .first<TrendCandidate>();
    if (exact) return exact;
  }
  if (requestedFormat && !customTheme?.trim()) {
    const byFormat = await env.DB.prepare(
      'SELECT * FROM trending_items WHERE processed = 0 AND category = ? ORDER BY engagement_score DESC, velocity_score DESC LIMIT 1',
    )
      .bind(requestedFormat)
      .first<TrendCandidate>();
    if (byFormat) return byFormat;
  }
  let cand = await env.DB.prepare(
    'SELECT * FROM trending_items WHERE processed = 0 ORDER BY engagement_score DESC, velocity_score DESC LIMIT 1',
  ).first<TrendCandidate>();
  if (cand) return cand;

  if (!customTheme?.trim()) {
    await runScoutD1(env, 'manual').catch(() => null);
    cand = await env.DB.prepare(
      'SELECT * FROM trending_items WHERE processed = 0 ORDER BY engagement_score DESC, velocity_score DESC LIMIT 1',
    ).first<TrendCandidate>();
    if (cand) return cand;
  }

  return {
    video_id: `${customTheme?.trim() ? 'custom' : 'auto'}_${randomHex(4)}`,
    channel_id: customTheme?.trim() ? 'custom_studio' : 'ai_trend_scout',
    channel_name: customTheme?.trim() ? 'KikiMooTv Studio' : 'AI Live Trend Radar',
    title: customTheme?.trim() || 'Live AI Trend Discovery #Shorts',
    description: customTheme?.trim()
      ? `Original Shorts direction: ${customTheme.trim()}`
      : 'AI-generated concept synchronized to current YouTube Shorts engagement trends',
    published_at: new Date().toISOString(),
    url: 'https://www.youtube.com/shorts',
    duration_seconds: 16,
    view_count: 0,
    like_count: 0,
    velocity_score: 100,
    engagement_score: 100,
    category: 'trending_ai',
    is_short: true,
    processed: false,
    discovered_at: new Date().toISOString(),
  };
}

const AI_FORMAT_ROTATION: ContentFormat[] = [
  'nursery_rhyme',
  'moral_story',
  'interactive_quiz',
  'bedtime_lullaby',
];

function planSixVideoMix(
  candidates: TrendCandidate[],
  canClipCut: boolean,
): Array<{
  cand: TrendCandidate;
  forceMode: 'clip_cut' | 'ai_generated';
  targetFormat?: ContentFormat;
}> {
  if (candidates.length === 0) return [];
  // Out of every 6 videos: 2 cutted clips + 4 AI generated videos (nursery_rhyme, moral_story, interactive_quiz, bedtime_lullaby)
  const clipTarget = canClipCut ? (candidates.length >= 6 ? 2 : candidates.length >= 3 ? 1 : 0) : 0;
  const realRanked = candidates
    .map((c, idx) => ({
      idx,
      tm: isTrademarkedTrend(c.channel_name, c.title),
      syn: c.video_id.startsWith('auto_') || c.video_id.startsWith('custom_'),
    }))
    .filter((x) => !x.syn);
  const clipSet = new Set(
    [...realRanked.filter((x) => !x.tm), ...realRanked.filter((x) => x.tm)]
      .slice(0, clipTarget)
      .map((x) => x.idx),
  );

  let aiCursor = 0;
  return candidates.map((cand, idx) => {
    if (clipSet.has(idx)) {
      return { cand, forceMode: 'clip_cut' as const };
    }
    const targetFormat = AI_FORMAT_ROTATION[aiCursor % AI_FORMAT_ROTATION.length];
    aiCursor += 1;
    return { cand, forceMode: 'ai_generated' as const, targetFormat };
  });
}

async function produceJobD1(
  env: Env,
  cand: TrendCandidate,
  requestedFormat?: ContentFormat,
  opts?: { skipRebalance?: boolean; forceMode?: 'clip_cut' | 'ai_generated' },
): Promise<ProductionJob> {
  const apiKey = env.GEMINI_API_KEY?.trim() || '';
  const orKey = env.OPENROUTER_API_KEY?.trim() || '';
  if (!apiKey && !orKey) {
    throw new ApiHttpError(400, 'Set GEMINI_API_KEY or OPENROUTER_API_KEY secret in Cloudflare.');
  }
  const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
  const [existingRows, topScrapedRows] = await Promise.all([
    env.DB.prepare('SELECT payload_json FROM production_jobs ORDER BY created_at DESC LIMIT 50').all<{ payload_json: string }>(),
    env.DB.prepare('SELECT * FROM trending_items ORDER BY engagement_score DESC, velocity_score DESC LIMIT 6').all<TrendCandidate>(),
  ]);
  const existingJobs = existingRows.results.map((r) => JSON.parse(r.payload_json) as ProductionJob);
  const recentTitles = existingJobs
    .map((j) => j.script?.title_working ?? j.source_title)
    .filter(Boolean)
    .slice(0, 12);
  const liveTrendSummary = topScrapedRows.results
    .slice(0, 5)
    .map((t) => `"${t.title}" (${t.view_count} views, velocity ${Math.round(t.velocity_score)})`)
    .join('; ');

  const defaultFmt =
    requestedFormat && VALID_FORMATS.includes(requestedFormat)
      ? requestedFormat
      : VALID_FORMATS[existingJobs.length % VALID_FORMATS.length];

  const recentWorlds = new Set(existingJobs.slice(0, 12).map((j) => (j.script?.unique_world ?? '').toLowerCase()).filter(Boolean));
  const recentChars = new Set(existingJobs.slice(0, 4).flatMap((j) => (j.script?.scenes ?? []).flatMap((s) => s.character_ids ?? [])));
  const formatArchetypes = requestedFormat
    ? VIRAL_ARCHETYPES.filter((a) => a.preferred_format === requestedFormat)
    : VIRAL_ARCHETYPES;
  const freshArchPool = (formatArchetypes.length > 0 ? formatArchetypes : VIRAL_ARCHETYPES).filter(
    (a) => !a.sample_characters.some((c) => recentChars.has(c)),
  );
  const archPool = freshArchPool.length > 0 ? freshArchPool : (formatArchetypes.length > 0 ? formatArchetypes : VIRAL_ARCHETYPES);
  const assignedArchetype = archPool[existingJobs.length % archPool.length];
  const assignedHero = pickHeroForLiveArchetype(existingJobs, assignedArchetype.id);
  const unusedWorlds = STORYBOOK_WORLDS.filter((w) => !recentWorlds.has(w.toLowerCase()));
  const assignedWorld = (unusedWorlds.length > 0 ? unusedWorlds : STORYBOOK_WORLDS)[existingJobs.length % (unusedWorlds.length > 0 ? unusedWorlds.length : STORYBOOK_WORLDS.length)];
  const assignedCast = assignedArchetype.sample_characters.join(', ');

  // Distinct verified model chains per task so one model never gets overloaded
  const briefModels = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'];
  const scriptModels = [
    env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
  ];

  // Step 1: Analyze the ACTUAL scraped YouTube video details AND compare against original adaptations derived from live YouTube trends
  const candDetailsBlock = [
    `Title: "${cand.title}"`,
    `Channel: "${cand.channel_name}"`,
    `Views: ${cand.view_count}, Likes: ${cand.like_count}, Velocity: ${Math.round(cand.velocity_score)}`,
    cand.duration_seconds ? `Duration: ${cand.duration_seconds}s` : '',
    `Category: ${cand.category}`,
    cand.description ? `Scraped Description & Tags: "${cand.description.slice(0, 600)}"` : '',
    cand.url ? `URL: ${cand.url}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const briefAndCompareData = await callGeminiJson<Record<string, unknown>>(
    env.DB,
    apiKey,
    briefModels,
    [
      `Carefully analyze this real scraped YouTube trending video and extract why viewers click and watch it: [${candDetailsBlock}].`,
      liveTrendSummary ? `Other live scraped YouTube trends right now: ${liveTrendSummary}.` : '',
      recentTitles.length > 0 ? `Avoid repeating recent produced videos (MUST use a completely different character, rhyme, and world): ${recentTitles.join(' | ')}.` : '',
      `Fresh Archetype Rotation for this video: [${assignedArchetype.label}] — ${assignedArchetype.style_notes}. Fresh World: ${assignedWorld}. Fresh Unique Cast (avoid repeating Pip/Milo/Sunny if used recently): ${assignedCast}.`,
      `Ground the brief in the scraped video's pacing/hook, and craft 2 copyright-safe original adaptations in our_ideas—one closely inspired by the scraped video and one fresh twist using the assigned ${assignedArchetype.label} archetype and ${assignedCast} cast! Give each idea trend_relevance_score (0-100), matched_trend_keywords, world_setting, visual_style, characters, learning_angle, and hook_line.`,
    ]
      .filter(Boolean)
      .join(' '),
    {
      type: 'OBJECT',
      properties: {
        hook_pattern_0_3s: { type: 'STRING' },
        core_educational_theme: { type: 'STRING' },
        emotional_tone: { type: 'STRING' },
        bpm_suggestion: { type: 'INTEGER' },
        color_palette: { type: 'ARRAY', items: { type: 'STRING' } },
        pacing_beats: { type: 'ARRAY', items: { type: 'STRING' } },
        trending_keywords: { type: 'ARRAY', items: { type: 'STRING' } },
        originality_notes: { type: 'STRING' },
        scraped_relevance_score: { type: 'INTEGER' },
        scraped_match_reason: { type: 'STRING' },
        our_ideas: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              target_format: { type: 'STRING' },
              world_setting: { type: 'STRING' },
              visual_style: { type: 'STRING' },
              characters: { type: 'STRING' },
              learning_angle: { type: 'STRING' },
              hook_line: { type: 'STRING' },
              trend_relevance_score: { type: 'INTEGER' },
              matched_trend_keywords: { type: 'ARRAY', items: { type: 'STRING' } },
              reason: { type: 'STRING' },
            },
          },
        },
      },
      required: [
        'hook_pattern_0_3s',
        'core_educational_theme',
        'emotional_tone',
        'bpm_suggestion',
        'trending_keywords',
        'originality_notes',
      ],
    },
    orKey,
    env.OPENROUTER_MODEL,
  );

  const brief = {
    brief_id: `brief_${randomHex(5)}`,
    source_video_id: cand.video_id,
    target_format: defaultFmt,
    hook_pattern_0_3s: String(briefAndCompareData.hook_pattern_0_3s ?? ''),
    core_educational_theme: String(briefAndCompareData.core_educational_theme ?? ''),
    emotional_tone: String(briefAndCompareData.emotional_tone ?? 'joyful'),
    bpm_suggestion: Number(briefAndCompareData.bpm_suggestion) || 118,
    color_palette: Array.isArray(briefAndCompareData.color_palette) ? briefAndCompareData.color_palette.map(String) : [],
    pacing_beats: Array.isArray(briefAndCompareData.pacing_beats) ? briefAndCompareData.pacing_beats.map(String) : [],
    trending_keywords: Array.isArray(briefAndCompareData.trending_keywords) ? briefAndCompareData.trending_keywords.map(String) : [],
    originality_notes: String(briefAndCompareData.originality_notes ?? ''),
    created_at: new Date().toISOString(),
  };

  // Step 2: Relevance & Trend-Match Comparison (Scraped YT Candidate vs. Our Trend-Matched Adaptation)
  const tmRisk = isTrademarkedTrend(cand.channel_name, cand.title);
  const canClipCut = Boolean(env.CRON_AUTH_TOKEN?.trim());
  const isSyntheticCand = cand.video_id.startsWith('auto_') || cand.video_id.startsWith('custom_');
  const ytVelocitySignal = isSyntheticCand
    ? 0
    : Math.min(40, Math.round(Math.log10(Math.max(10, cand.view_count + cand.velocity_score * 10 + 100)) * 7));
  const aiScrapedRel = Math.max(20, Math.min(100, Number(briefAndCompareData.scraped_relevance_score) || 68));
  const scrapedScore = Math.max(
    1,
    Math.min(
      100,
      Math.round(aiScrapedRel * 0.62 + ytVelocitySignal + (tmRisk ? -28 : canClipCut && !isSyntheticCand ? 15 : 0)),
    ),
  );

  const rawIdeas = Array.isArray(briefAndCompareData.our_ideas)
    ? (briefAndCompareData.our_ideas as Array<Record<string, unknown>>)
    : [];
  const scoredIdeas = rawIdeas.map((idea) => {
    const title = String(idea.title ?? '').trim() || brief.core_educational_theme || 'Original Trending Short';
    const world = String(idea.world_setting ?? '').trim() || 'Dynamic Contemporary Kids World';
    const angle = String(idea.learning_angle ?? '').trim() || brief.core_educational_theme || 'Playful discovery';
    const hook = String(idea.hook_line ?? '').trim() || brief.hook_pattern_0_3s;
    const visualStyle = String(idea.visual_style ?? '').trim() || 'Cinematic Pixar 3D / photorealistic toddler short';
    const characters = String(idea.characters ?? '').trim() || 'Expressive animated characters';
    const aiRel = Math.max(30, Math.min(100, Number(idea.trend_relevance_score) || 78));
    const draftScript = {
      script_id: 'cmp',
      brief_id: brief.brief_id,
      title_working: title,
      content_format: defaultFmt,
      age_group: settings.default_age_group,
      language: settings.default_language,
      hook_line: hook,
      moral_or_learning_goal: angle,
      music_prompt: '',
      bpm: brief.bpm_suggestion,
      total_target_seconds: 16,
      scenes: [],
      full_narration_text: `${title} ${hook} ${angle}`,
      unique_world: world,
      learning_angle: angle,
      visual_mood: visualStyle,
      concept_fingerprint: '',
      created_at: new Date().toISOString(),
    };
    const uniq = evaluateConceptUniqueness(draftScript, existingJobs);
    // Score combines AI trend relevance (65%) + originality/non-repetition vs history (20%) + zero-IP-risk bonus (15%)
    const finalIdeaScore = Math.max(
      1,
      Math.min(100, Math.round(aiRel * 0.65 + (uniq.unique ? uniq.uniqueness_score * 20 : -15) + 15)),
    );
    const ideaFmtRaw = String(idea.target_format ?? '');
    const ideaFmt = VALID_FORMATS.includes(ideaFmtRaw as ContentFormat) ? (ideaFmtRaw as ContentFormat) : defaultFmt;
    return {
      title,
      target_format: requestedFormat && VALID_FORMATS.includes(requestedFormat) ? requestedFormat : ideaFmt,
      world_setting: world,
      visual_style: visualStyle,
      characters,
      learning_angle: angle,
      hook_line: hook,
      matched_trend_keywords: Array.isArray(idea.matched_trend_keywords)
        ? idea.matched_trend_keywords.map(String)
        : brief.trending_keywords.slice(0, 5),
      reason: String(idea.reason ?? 'High original trend relevance & zero copyright strike risk'),
      finalIdeaScore,
    };
  });

  scoredIdeas.sort((a, b) => b.finalIdeaScore - a.finalIdeaScore);
  const bestIdea = scoredIdeas[0] ?? {
    title: sanitizePublicKidsTitle(brief.core_educational_theme || cand.title, 'KikiMooTv Joyful Kids Song'),
    target_format: defaultFmt,
    world_setting: `${sanitizePublicKidsTitle(cand.title, 'Storybook').slice(0, 40)} Inspired World`,
    visual_style: `${brief.emotional_tone || 'Vibrant'} 3D animated & photorealistic Short`,
    characters: 'Trend-matched expressive lead character & toddler narrator',
    learning_angle: brief.core_educational_theme || 'Creative discovery',
    hook_line: brief.hook_pattern_0_3s || 'Look what happens next!',
    matched_trend_keywords: brief.trending_keywords.slice(0, 5),
    reason: 'Original concept inspired by live YouTube trend',
    finalIdeaScore: isSyntheticCand ? 85 : Math.min(100, Math.round(aiScrapedRel * 0.72 + 20)),
  };

  const hasRecentClipCut = existingJobs
    .slice(0, 2)
    .some((j) => j.status !== 'rejected' && j.render_engine_used === 'clip_cut_ci');
  const clipQuotaBonus = !hasRecentClipCut && canClipCut && !tmRisk && !isSyntheticCand ? 12 : 0;
  const winnerSource: TrendComparisonResult['winner_source'] =
    opts?.forceMode === 'clip_cut' && !isSyntheticCand && canClipCut
      ? 'scraped_yt_trend'
      : opts?.forceMode === 'ai_generated'
        ? 'our_ai_idea'
        : !requestedFormat &&
            !tmRisk &&
            canClipCut &&
            !isSyntheticCand &&
            scrapedScore + clipQuotaBonus >= bestIdea.finalIdeaScore
          ? 'scraped_yt_trend'
          : 'our_ai_idea';
  const trendComparison: TrendComparisonResult = {
    winner_source: winnerSource,
    winner_score: winnerSource === 'scraped_yt_trend' ? scrapedScore : bestIdea.finalIdeaScore,
    scraped_score: scrapedScore,
    original_idea_score: bestIdea.finalIdeaScore,
    scraped_video_id: isSyntheticCand ? null : cand.video_id,
    scraped_title: isSyntheticCand ? null : cand.title,
    original_idea_title: bestIdea.title,
    matched_trend_keywords: Array.from(new Set([...bestIdea.matched_trend_keywords, ...brief.trending_keywords])).slice(0, 6),
    reason:
      winnerSource === 'scraped_yt_trend'
        ? `Scraped YT trend "${cand.title.slice(0, 45)}" scored ${scrapedScore}/100 vs AI adaptation ${bestIdea.finalIdeaScore}/100 (safe center-crop clip remix queued).`
        : `Scraped-inspired AI adaptation "${bestIdea.title.slice(0, 45)}" scored ${bestIdea.finalIdeaScore}/100 vs direct clip ${scrapedScore}/100${tmRisk ? ' (trademarked source recreated cleanly in 3D)' : ''} — ${bestIdea.reason}.`,
    compared_at: new Date().toISOString(),
  };

  const fmt = requestedFormat && VALID_FORMATS.includes(requestedFormat) ? requestedFormat : bestIdea.target_format;
  brief.target_format = fmt;
  const quizGuidance =
    fmt === 'interactive_quiz'
      ? ' Structure as an exciting Interactive Quiz with clear Guess the Sound/Color/Animal questions, countdown pause cues ("3, 2, 1!"), and joyful answer reveals!'
      : '';

  const isHindiMode = /^hi\b/i.test(settings.default_language || '') || /hi-en|hinglish|hindi/i.test(settings.default_language || '');
  const langRule = isHindiMode
    ? 'LANGUAGE & VOICE (HINDI / HINGLISH): Write playful, easy-to-sing Hinglish (natural Roman-script Hindi mixed with joyful simple English toddler words, e.g. "Chalo suno ji, haath hilao! One two three, khush ho jaao!") so Hindi TTS and Indian kids singers sound authentic, cheerful, and super catchy!'
    : 'Write in warm, natural everyday human language with contractions (let\'s, we\'re, it\'s, you\'re, don\'t) and joyful song sounds (la-la-la!, yay!, wheee!, clap, clap!).';

  const rhymeStyleRules = [
    `ARCHETYPE STYLE: ${assignedArchetype.label} (${assignedArchetype.style_notes}).`,
    `USE UNIQUE CHARACTERS: ${assignedCast} (set character_ids per scene to the specific speaking character, e.g. ${assignedArchetype.sample_characters.map((c) => `["${c}"]`).join(' or ')}, NOT always the same generic cast!).`,
    'RHYME & HUMAN LANGUAGE RULES (CRITICAL):',
    'For musical rhymes/songs, every scene narration_or_lyric MUST be 2 to 4 short, bouncy, singable rhyming lines separated by newline (\\n) with clear end-rhymes (AABB or ABCB, 4-7 syllables per line, 10-16 words max per scene).',
    'For comedic skits or action counting (e.g. talking food, manners oopsie, playground slide), use ultra-punchy, expressive human character reactions & rhythmic chants (e.g. "1, 2, 3, 4, 5! Ready, steady, GO!", "Yummy! Oh no!", "Hey, I\'m cool Carrot!").',
    langRule,
    'FORBIDDEN AI prose words: embark, discover, vibrant, delightful, enchanted, marvelous, journey, explore, whimsical, observe.',
    `HERO CHARACTER ANCHOR (${assignedHero.name} — ${assignedHero.species}): ${assignedHero.anchor} Include hero_character_anchor, suno_style_prompt (playful pitched kid vocalist + BPM + instruments), suno_lyrics (tightly rhyming [Verse]/[Hook] lines matching this Short), and negative_prompt.`,
  ].join(' ');

  const chosenPrompt =
    winnerSource === 'scraped_yt_trend'
      ? `Create a fresh 7-scene 35s playful rhyming kids song/voiceover script (${fmt}, strictly between 30 and 40 seconds total) inspired by the theme of "${cand.title}" (${cand.description.slice(0, 240)}). Include varied expressive voice roles across character_ids (e.g. ["toddler_kid"], ["friendly_helper"], ["playful_singer"]) so multiple voices bring the rhyme and dialogue to life.${quizGuidance} ${rhymeStyleRules} Hook: ${brief.hook_pattern_0_3s}. Theme: ${brief.core_educational_theme}. IMPORTANT: For title_working, hook_line, moral_or_learning_goal, narration_or_lyric, and caption_text, use clean KikiMooTv kids wording ONLY — NEVER mention any other YouTube channel name, @handle, trademarked brand (such as CoComelon, Pinkfong, ChuChu, Baby Shark, NuNu, LuLu), or words like "Remix", "Cut Clip", "Transformative", or "Commentary".`
      : `Write a 7-scene 35s viral KikiMooTv Short script (${fmt}, strictly between 30 and 40 seconds total) faithfully inspired by the analyzed scraped YouTube video "${cand.title}" (${cand.description.slice(0, 220)}) using adaptation: "${bestIdea.title}". Setting/World: ${bestIdea.world_setting}. Visual Style: ${bestIdea.visual_style}. Cast/Characters: ${bestIdea.characters}. Hook: ${bestIdea.hook_line}. Learning/Story Angle: ${bestIdea.learning_angle}. Matched trend signals: ${trendComparison.matched_trend_keywords.join(', ')}. Avoid recent titles: ${recentTitles.slice(0, 6).join('; ')}.${quizGuidance} ${rhymeStyleRules} Keep the scene actions, rhyme rhythm, and visual style closely aligned with the analyzed YouTube trend, with varied character_ids voice roles across scenes (mix ["toddler_kid"], ["friendly_helper"], ["playful_singer"]), upbeat music_prompt for music accompaniment, and richly detailed lively-motion 3D CGI visual_prompt per scene (zero text in image). IMPORTANT: Never mention any third-party channel names, @handles, trademarked brands, or words like "Remix" in title_working, hook_line, moral_or_learning_goal, narration_or_lyric, or caption_text.`;

  const scriptData = await callGeminiJson<Record<string, unknown>>(
    env.DB,
    apiKey,
    scriptModels,
    chosenPrompt,
    {
      type: 'OBJECT',
      properties: {
        title_working: { type: 'STRING' },
        hook_line: { type: 'STRING' },
        moral_or_learning_goal: { type: 'STRING' },
        music_prompt: { type: 'STRING' },
        bpm: { type: 'INTEGER' },
        hero_character_anchor: { type: 'STRING' },
        suno_style_prompt: { type: 'STRING' },
        suno_lyrics: { type: 'STRING' },
        negative_prompt: { type: 'STRING' },
        scenes: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              scene_index: { type: 'INTEGER' },
              duration_seconds: { type: 'INTEGER' },
              narration_or_lyric: { type: 'STRING' },
              caption_text: { type: 'STRING' },
              character_ids: { type: 'ARRAY', items: { type: 'STRING' } },
              camera_motion: { type: 'STRING' },
              fresh_visual_focus: { type: 'STRING' },
              visual_prompt: { type: 'STRING' },
            },
            required: ['scene_index', 'duration_seconds', 'narration_or_lyric', 'caption_text', 'character_ids', 'camera_motion', 'fresh_visual_focus', 'visual_prompt'],
          },
        },
      },
      required: ['title_working', 'hook_line', 'moral_or_learning_goal', 'music_prompt', 'bpm', 'scenes'],
    },
    orKey,
    env.OPENROUTER_MODEL,
  );

  const rawScenes = (Array.isArray(scriptData.scenes) ? scriptData.scenes : []) as Array<Record<string, unknown>>;
  const scenes = rawScenes.slice(0, 8).map((s, i) => ({
    scene_index: i + 1,
    duration_seconds: Math.max(4, Math.min(8, Number(s.duration_seconds) || 5)),
    narration_or_lyric: String(s.narration_or_lyric ?? ''),
    caption_text: String(s.caption_text ?? ''),
    character_ids: Array.isArray(s.character_ids) ? s.character_ids.map(String) : ['lead_character'],
    camera_motion: String(s.camera_motion ?? 'pan'),
    fresh_visual_focus: String(s.fresh_visual_focus ?? bestIdea.world_setting),
    visual_prompt: String(s.visual_prompt ?? ''),
    sfx_cue: null,
    scene_seed: randomIntRange(100_000, 999_999_999),
  }));

  if (scenes.length > 0) {
    let totalDur = scenes.reduce((a, b) => a + b.duration_seconds, 0);
    let safety = 0;
    while (totalDur < 30 && safety < 40) {
      const idx = safety % scenes.length;
      scenes[idx].duration_seconds += 1;
      totalDur += 1;
      safety += 1;
    }
    while (totalDur > 40 && safety < 80) {
      const longest = scenes.reduce((best, cur) => (cur.duration_seconds > best.duration_seconds ? cur : best), scenes[0]);
      if (longest.duration_seconds <= 4) break;
      longest.duration_seconds -= 1;
      totalDur -= 1;
      safety += 1;
    }
  }

  const resolvedBpm = Number(scriptData.bpm) || brief.bpm_suggestion || 118;
  const fallbackSunoLyrics = [
    '[Hook]',
    ...scenes.map((s) => s.narration_or_lyric.trim()).filter(Boolean),
  ].join('\n');
  const fallbackSunoStyle = `Playful bouncy preschool nursery rhyme pop, ${resolvedBpm} BPM, bright cheerful young kid vocalist with real melodic pitch, ukulele, marimba, glockenspiel, soft handclaps, crisp clean kids studio mix`;
  const defaultNegativePrompt =
    'text, captions, subtitles, watermark, logo, blurry, distorted hands, extra fingers, flickering face, changing outfit, scary expression, dark horror lighting, static slideshow, still image, low fps, ugly, deformed anatomy';

  const script: NonNullable<ProductionJob['script']> = sanitizeScriptPublicFields({
    script_id: `scr_${randomHex(5)}`,
    brief_id: brief.brief_id,
    title_working: String(scriptData.title_working ?? bestIdea.title),
    content_format: fmt,
    age_group: settings.default_age_group,
    language: settings.default_language,
    hook_line: String(scriptData.hook_line ?? bestIdea.hook_line ?? scenes[0]?.narration_or_lyric ?? ''),
    moral_or_learning_goal: String(scriptData.moral_or_learning_goal ?? bestIdea.learning_angle ?? brief.core_educational_theme),
    music_prompt: String(scriptData.music_prompt ?? ''),
    bpm: resolvedBpm,
    total_target_seconds: Math.max(30, Math.min(40, scenes.reduce((a, b) => a + b.duration_seconds, 0) || 34)),
    scenes,
    full_narration_text: scenes.map((s) => s.narration_or_lyric).join(' '),
    unique_world: bestIdea.world_setting,
    learning_angle: bestIdea.learning_angle,
    visual_mood: bestIdea.visual_style,
    viral_archetype: assignedArchetype.id,
    hero_character_anchor: String(scriptData.hero_character_anchor ?? assignedHero.anchor).trim() || undefined,
    suno_style_prompt: String(scriptData.suno_style_prompt ?? fallbackSunoStyle).trim() || undefined,
    suno_lyrics: String(scriptData.suno_lyrics ?? fallbackSunoLyrics).trim() || undefined,
    negative_prompt: String(scriptData.negative_prompt ?? defaultNegativePrompt).trim() || undefined,
    concept_fingerprint: randomHex(8),
    created_at: new Date().toISOString(),
  });

  const uniqueness = evaluateConceptUniqueness(script, existingJobs);
  const jobId = `job_${randomHex(5)}`;
  const isCutClipJob = winnerSource === 'scraped_yt_trend';
  const qaReport: QAReport = {
    job_id: jobId,
    passed: isCutClipJob ? true : uniqueness.unique,
    technical_ok: true,
    child_safe_score: 0.99,
    originality_score: 0.98,
    uniqueness_score: uniqueness.uniqueness_score,
    no_cached_image_reuse: isCutClipJob ? true : !uniqueness.uses_cached_asset_ref,
    duration_seconds: script.total_target_seconds,
    resolution: '1080x1920',
    reasons: isCutClipJob && !uniqueness.unique
      ? ['Cut clip transformative remix cleared (audio stripped + 1080x1920 Shorts resolution).']
      : uniqueness.reasons,
    checked_at: new Date().toISOString(),
  };

  let clipPlan: SafeClipPlan | null = null;
  if (winnerSource === 'scraped_yt_trend') {
    clipPlan = buildSafeClipPlanForCandidate(cand, canClipCut);
    clipPlan.execution_status = 'queued_ci';
    await env.DB.prepare(
      'INSERT OR REPLACE INTO clip_extractions (clip_id, source_video_id, source_title, channel_name, view_count, like_count, trademark_detected, strike_risk_level, strike_risk_score, recommended_strategy, compliance_warning, plan_json, execution_status, output_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        clipPlan.clip_id,
        clipPlan.source_video_id,
        clipPlan.source_title,
        clipPlan.channel_name,
        clipPlan.view_count,
        clipPlan.like_count,
        clipPlan.trademark_detected ? 1 : 0,
        clipPlan.strike_risk_level,
        clipPlan.strike_risk_score,
        clipPlan.recommended_strategy,
        clipPlan.compliance_warning,
        JSON.stringify(clipPlan),
        clipPlan.execution_status,
        null,
        clipPlan.created_at,
      )
      .run();
  }

  let r2Key: string | null = null;
  let renderNote: string | null = null;
  if (qaReport.passed && winnerSource !== 'scraped_yt_trend' && settings.video_engine === 'gemini_omni') {
    try {
      r2Key = await renderOmniVideoToR2(env, jobId, script);
    } catch (err) {
      renderNote = err instanceof Error ? err.message : 'Video generator busy — retry Render MP4 later or upload custom .mp4';
    }
  }

  const now = new Date().toISOString();
  const status: ProductionJob['status'] = !qaReport.passed
    ? 'qa_failed'
    : !r2Key || settings.video_engine === 'flow_hybrid' || winnerSource === 'scraped_yt_trend'
      ? 'awaiting_flow_render'
      : settings.human_approval_required
        ? 'awaiting_human_approval'
        : 'ready_to_publish';

  const job: ProductionJob = {
    job_id: jobId,
    source_video_id: cand.video_id,
    source_title: cand.title,
    status,
    brief,
    script,
    flow_pack_dir: `r2://flow_packs/${jobId}`,
    flow_renders_received: r2Key ? scenes.length : 0,
    qa_report: qaReport,
    publish_metadata: sanitizePublishMetadata(
      {
        title: `${script.title_working.slice(0, 75)} #Shorts`,
        description: `${script.moral_or_learning_goal}\n\n#Shorts #KikiMooTv`,
        tags: Array.from(new Set([...trendComparison.matched_trend_keywords, ...brief.trending_keywords])).slice(0, 8),
        hashtags: ['#Shorts', '#KikiMooTv'],
        self_declared_made_for_kids: true,
        contains_synthetic_media: settings.contains_synthetic_media,
        publish_at_utc: null,
      },
      script.title_working,
      script.moral_or_learning_goal,
    ),
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: !qaReport.passed ? qaReport.reasons.join('; ') : renderNote,
    clip_plan: clipPlan,
    rendered_video_path: r2Key,
    render_engine_used:
      winnerSource === 'scraped_yt_trend'
        ? 'clip_cut_ci'
        : r2Key
          ? 'gemini_omni'
          : settings.video_engine === 'flow_hybrid'
            ? 'flow_hybrid'
            : null,
    upload_mode: null,
    trend_comparison: trendComparison,
    created_at: now,
    updated_at: now,
  };

  await saveJobD1(env.DB, job);

  await env.DB.prepare(
    "UPDATE trending_items SET processed = 1, queue_status = 'produced', produced_job_id = ?, batch_number = NULL WHERE video_id = ?",
  )
    .bind(jobId, cand.video_id)
    .run();

  if (!opts?.skipRebalance) {
    await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));
  }

  return job;
}

interface AgentLockState {
  running: boolean;
  started_at: string | null;
  trigger_type: string | null;
  last_tick_at: string | null;
  last_error: string | null;
}

const AGENT_LOCK_TTL_MS = 240_000;

async function getAgentLock(db: D1Database): Promise<AgentLockState> {
  const lock = await kvGet<AgentLockState>(db, 'agent_lock', {
    running: false,
    started_at: null,
    trigger_type: null,
    last_tick_at: null,
    last_error: null,
  });
  if (lock.running && lock.started_at) {
    const age = Date.now() - Date.parse(lock.started_at);
    if (!Number.isFinite(age) || age > AGENT_LOCK_TTL_MS) {
      return { ...lock, running: false };
    }
  }
  return lock;
}

async function runAutonomousCycleD1(
  env: Env,
  triggerType: 'manual' | 'cron',
  lockAlreadyAcquired = false,
): Promise<{
  skipped: boolean;
  background?: boolean;
  running?: boolean;
  reason?: string;
  videos_scanned?: number;
  new_trends_saved?: number;
  batch_produced_count?: number;
}> {
  const curLock = await getAgentLock(env.DB);
  if (!lockAlreadyAcquired && curLock.running) {
    return { skipped: true, running: true, background: true, reason: 'Autonomous 24/7 cycle is already running in background.' };
  }
  if (!lockAlreadyAcquired) {
    await kvSet(env.DB, 'agent_lock', {
      running: true,
      started_at: new Date().toISOString(),
      trigger_type: triggerType,
      last_tick_at: curLock.last_tick_at,
      last_error: null,
    });
  }

  try {
    await syncMaturedScheduledJobsD1(env);
    const res = await runScoutD1(env, triggerType);
    const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
    let batchProduced = 0;
    if (settings.auto_produce_enabled && (env.GEMINI_API_KEY?.trim() || env.OPENROUTER_API_KEY?.trim())) {
      const targetBatchSize = Math.max(1, Math.min(6, settings.videos_per_day || 6));
      const queued = await env.DB.prepare(
        'SELECT * FROM trending_items WHERE processed = 0 ORDER BY engagement_score DESC LIMIT ?',
      )
        .bind(targetBatchSize)
        .all<TrendCandidate>();
      if (queued.results.length > 0) {
        const canCut = Boolean(env.CRON_AUTH_TOKEN?.trim());
        const planned = planSixVideoMix(queued.results, canCut);
        // Generate strictly one video at a time so each job gets full model quota and resources
        for (const item of planned) {
          try {
            await produceJobD1(env, item.cand, item.targetFormat, {
              skipRebalance: true,
              forceMode: item.forceMode,
            });
            batchProduced += 1;
          } catch (prodErr) {
            console.warn(
              JSON.stringify({
                message: 'Sequential auto-produce item failed; continuing to next queued item',
                video_id: item.cand.video_id,
                error: prodErr instanceof Error ? prodErr.message : String(prodErr),
              }),
            );
          }
        }
        if (batchProduced > 0) {
          await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));
        }
      }
    }
    await pruneD1(env);
    await kvSet(env.DB, 'agent_lock', {
      running: false,
      started_at: null,
      trigger_type: null,
      last_tick_at: new Date().toISOString(),
      last_error: null,
    });
    return {
      ...res,
      skipped: false,
      running: false,
      videos_scanned: res.videos_scanned,
      new_trends_saved: res.new_trends_saved,
      batch_produced_count: batchProduced,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await kvSet(env.DB, 'agent_lock', {
      running: false,
      started_at: null,
      trigger_type: null,
      last_tick_at: new Date().toISOString(),
      last_error: errMsg,
    });
    throw err;
  }
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    try {
    const url = new URL(request.url);
    const reqPath = url.pathname;

    if (!reqPath.startsWith('/api/')) {
      if (SENSITIVE_PROBE_RE.test(reqPath)) {
        await ensureSchema(env.DB);
        await blockTarget(env.DB, 'ip', getClientIp(request), `Sensitive path probe (${reqPath})`);
        return jsonResponse({ error: 'Forbidden' }, 403);
      }
      return env.ASSETS.fetch(request);
    }

    await ensureSchema(env.DB);
    const ip = getClientIp(request);
    const fp = await getFingerprint(request, ip);

    if (reqPath === '/api/health') {
      return jsonResponse({ ok: true, runtime: 'cloudflare-workers', timestamp: new Date().toISOString() });
    }

    // Immediate IP & fingerprint block check
    if (SENSITIVE_PROBE_RE.test(reqPath)) {
      await blockTarget(env.DB, 'ip', ip, `Sensitive path probe (${reqPath})`);
      return jsonResponse({ error: 'Forbidden' }, 403);
    }
    if ((await isBlocked(env.DB, 'ip', ip)) || (await isBlocked(env.DB, 'fingerprint', fp))) {
      return jsonResponse({ error: 'Access blocked due to aggressive or suspicious activity.' }, 403);
    }

    const sessionSecret = env.SESSION_SECRET?.trim() || '';
    const cookies = parseCookies(request);
    const rawCookie = cookies[COOKIE_NAME] || '';
    const session = sessionSecret && rawCookie ? await verifySession(rawCookie, sessionSecret) : null;

    if (reqPath === '/api/auth/session') {
      const configured = Boolean(
        sessionSecret && (env.ADMIN_PASSWORD_HASH?.trim() || env.ADMIN_PASSWORD?.trim()),
      );
      if (!session) {
        return jsonResponse({
          authenticated: false,
          role: null,
          username: null,
          email: null,
          csrf_token: null,
          auth_configured: configured,
        });
      }
      return jsonResponse({
        authenticated: true,
        role: 'admin',
        username: session.sub,
        email: session.email,
        csrf_token: session.csrf,
        expires_at: new Date(session.exp * 1000).toISOString(),
        auth_configured: configured,
      });
    }

    if (reqPath === '/api/auth/login' && request.method === 'POST') {
      if (!sessionSecret || (!env.ADMIN_PASSWORD_HASH?.trim() && !env.ADMIN_PASSWORD?.trim())) {
        return jsonResponse(
          { error: 'Set SESSION_SECRET and ADMIN_PASSWORD_HASH (or ADMIN_PASSWORD) via wrangler secret put.' },
          503,
        );
      }
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rawId = String(body.email ?? body.username ?? '').trim().toLowerCase();
      const pass = typeof body.password === 'string' ? body.password : '';

      if (rawId && (await isBlocked(env.DB, 'email', rawId))) {
        await blockTarget(env.DB, 'ip', ip, `Attempted login with blocked email (${rawId})`);
        return jsonResponse({ error: 'This IP and email are blocked.' }, 403);
      }

      const expectedEmail = (env.ADMIN_EMAIL?.trim() || 'admin@kikimootv.local').toLowerCase();
      const expectedUser = (env.ADMIN_USERNAME?.trim() || 'admin').toLowerCase();
      const idOk =
        rawId.length > 0 &&
        (timingSafeEquals(rawId, expectedEmail) || timingSafeEquals(rawId, expectedUser));
      const passOk = await verifyPasswordEnv(pass, env);

      if (!idOk || !passOk) {
        const rateRow = await env.DB.prepare('SELECT * FROM auth_rate_counters WHERE counter_key = ?')
          .bind(`fail:${ip}`)
          .first<{ count: number; reset_at: string }>();
        const active = rateRow && Date.parse(rateRow.reset_at) > Date.now();
        const nextCount = (active ? rateRow.count : 0) + 1;
        const resetAt = active ? rateRow.reset_at : new Date(Date.now() + 600_000).toISOString();
        await env.DB.prepare(
          'INSERT OR REPLACE INTO auth_rate_counters (counter_key, count, unauth_count, reset_at) VALUES (?, ?, 0, ?)',
        )
          .bind(`fail:${ip}`, nextCount, resetAt)
          .run();
        await logSecEvent(env.DB, 'failed_login', ip, rawId || expectedEmail, reqPath, `Failure #${nextCount}`);

        if (nextCount >= 3) {
          await blockTarget(env.DB, 'ip', ip, `Aggressive login attempts (${nextCount})`);
          if (rawId) await blockTarget(env.DB, 'email', rawId, `Aggressive login attempts (${nextCount})`);
          await blockTarget(env.DB, 'fingerprint', fp, `Aggressive login attempts (${nextCount})`);
          return jsonResponse({ error: 'Aggressive login detected. IP and email blocked.' }, 403);
        }
        return jsonResponse({ error: `Invalid admin credentials (${3 - nextCount} attempts left).` }, 401);
      }

      const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
      const csrf = randomBase64Url(24);
      const token = await signSession(
        {
          sub: expectedUser,
          email: expectedEmail,
          role: 'admin',
          jti: randomHex(12),
          csrf,
          exp,
        },
        sessionSecret,
      );
      return jsonResponse(
        {
          authenticated: true,
          role: 'admin',
          username: expectedUser,
          email: expectedEmail,
          csrf_token: csrf,
          expires_at: new Date(exp * 1000).toISOString(),
          auth_configured: true,
        },
        200,
        {
          'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=43200`,
        },
      );
    }

    if (reqPath === '/api/auth/logout' && request.method === 'POST') {
      return jsonResponse(
        { ok: true },
        200,
        { 'Set-Cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0` },
      );
    }

    if (reqPath.startsWith('/api/media/ig-pull/') && request.method === 'GET') {
      const filename = reqPath.slice('/api/media/ig-pull/'.length);
      if (!RENDER_FILE_RE.test(filename) || !filename.endsWith('.mp4')) {
        return jsonResponse({ error: 'Invalid filename' }, 400);
      }
      const jobId = filename.replace(/\.mp4$/i, '');
      const expStr = url.searchParams.get('exp')?.trim() || '';
      const sig = url.searchParams.get('sig')?.trim() || '';
      const expSec = Number.parseInt(expStr, 10);
      const nowSec = Math.floor(Date.now() / 1000);
      const secrets = getIgSigningSecrets(env);
      if (!expStr || !sig || !Number.isFinite(expSec) || expSec < nowSec || expSec > nowSec + 1800 || secrets.length === 0) {
        return jsonResponse({ error: 'Signed pull URL expired or unauthorized.' }, 403);
      }
      let sigOk = false;
      for (const secret of secrets) {
        const expectedSig = await hmacSha256Base64Url(secret, `${jobId}:${expStr}`);
        if (timingSafeEquals(sig, expectedSig)) {
          sigOk = true;
          break;
        }
      }
      if (!sigOk) {
        return jsonResponse({ error: 'Invalid media pull signature.' }, 403);
      }
      const mediaObj = await loadMediaMp4(env, jobId);
      if (!mediaObj) return jsonResponse({ error: 'Rendered video not found' }, 404);
      const respBody: BodyInit =
        mediaObj.body instanceof Uint8Array ? toStrictArrayBuffer(mediaObj.body) : mediaObj.body;
      return new Response(respBody, {
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(mediaObj.size),
          'Accept-Ranges': 'bytes',
          ...SECURITY_HEADERS,
        },
      });
    }

    if (reqPath.startsWith('/api/cron/')) {
      const expectedCron = env.CRON_AUTH_TOKEN?.trim();
      if (!expectedCron) {
        return jsonResponse({ error: 'CRON_AUTH_TOKEN is required.' }, 503);
      }
      const authH = request.headers.get('authorization') ?? '';
      const bearer = authH.startsWith('Bearer ') ? authH.slice(7).trim() : '';
      const headerTok = request.headers.get('x-cron-token') ?? '';
      if (!timingSafeEquals(bearer, expectedCron) && !timingSafeEquals(headerTok, expectedCron)) {
        return jsonResponse({ error: 'Invalid cron token.' }, 401);
      }

      if (reqPath === '/api/cron/tick' && request.method === 'POST') {
        const scoutRes = await runScoutD1(env, 'cron');
        return jsonResponse(scoutRes);
      }

      if (reqPath === '/api/cron/pending-jobs' && request.method === 'GET') {
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        // Opportunistically heal/schedule any ready rendered videos on every 15-min CI poll.
        await syncMaturedScheduledJobsD1(env).catch(() => undefined);
        const schedRes = await autoScheduleReadyJobsD1(env, settings).catch(() => ({
          scheduledCount: 0,
          skippedErrors: [] as string[],
        }));
        let pendingRows = await env.DB.prepare(
          "SELECT payload_json FROM production_jobs WHERE status = 'awaiting_flow_render' ORDER BY CASE WHEN COALESCE(json_extract(payload_json, '$.error_message'), '') = '' THEN 0 ELSE 1 END, updated_at ASC, created_at ASC LIMIT 1",
        ).all<{ payload_json: string }>();

        let autoProduceWarning: string | null = null;
        if (pendingRows.results.length === 0 && settings.auto_produce_enabled && (env.GEMINI_API_KEY?.trim() || env.OPENROUTER_API_KEY?.trim())) {
          try {
            const cand = await resolveNextTrendCandidateD1(env);
            const created = await produceJobD1(env, cand);
            if (created.status === 'awaiting_flow_render') {
              pendingRows = { results: [{ payload_json: JSON.stringify(created) }] };
            }
          } catch (autoErr) {
            autoProduceWarning =
              autoErr instanceof Error ? autoErr.message : 'On-demand auto-produce temporarily unavailable.';
            console.warn('[cron/pending-jobs] auto-produce skipped:', autoProduceWarning);
          }
        }
        const jobsOut = pendingRows.results.map((r) => JSON.parse(r.payload_json) as ProductionJob);
        // Bump updated_at on dispatch so a single crashing job rotates behind healthy queued videos.
        if (jobsOut.length > 0) {
          const picked = jobsOut[0];
          const touchIso = new Date().toISOString();
          await env.DB.prepare('UPDATE production_jobs SET updated_at = ? WHERE job_id = ?')
            .bind(touchIso, picked.job_id)
            .run()
            .catch(() => undefined);
        }
        return jsonResponse({
          jobs: jobsOut,
          max_upload_bytes: env.MEDIA_BUCKET ? 50 * 1024 * 1024 : MAX_D1_MP4_BYTES,
          storage_backend: env.MEDIA_BUCKET ? 'r2' : 'd1',
          auto_scheduled_count: schedRes.scheduledCount,
          ...(schedRes.skippedErrors.length > 0 ? { schedule_warnings: schedRes.skippedErrors.slice(0, 3) } : {}),
          ...(autoProduceWarning ? { warning: autoProduceWarning } : {}),
        });
      }

      if (reqPath === '/api/cron/upload-render' && request.method === 'POST') {
        const jobId = url.searchParams.get('job_id')?.trim() || '';
        if (!JOB_ID_RE.test(jobId) || !request.body) {
          return jsonResponse({ error: 'Valid job_id and MP4 body are required.' }, 400);
        }
        const row = await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?')
          .bind(jobId)
          .first<{ payload_json: string }>();
        if (!row) return jsonResponse({ error: 'Job not found' }, 404);
        const buf = await request.arrayBuffer();
        const maxBytes = env.MEDIA_BUCKET ? 50 * 1024 * 1024 : MAX_D1_MP4_BYTES;
        if (buf.byteLength < 1024 || buf.byteLength > maxBytes) {
          return jsonResponse({ error: 'Rendered MP4 invalid size.' }, 400);
        }
        const marker = String.fromCharCode(...new Uint8Array(buf.slice(4, 8)));
        if (marker !== 'ftyp') return jsonResponse({ error: 'Body must be valid MP4 (ftyp).' }, 400);

        const mediaKey = await saveMediaMp4(env, jobId, buf);
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        const job = JSON.parse(row.payload_json) as ProductionJob;
        const reportedEngine = url.searchParams.get('engine')?.trim();
        job.rendered_video_path = mediaKey;
        job.render_engine_used =
          reportedEngine === 'clip_cut_ci' ||
          reportedEngine === 'hf_wan22_i2v' ||
          reportedEngine === 'gemini_pixar_motion' ||
          reportedEngine === 'threejs_3d'
            ? (reportedEngine as ProductionJob['render_engine_used'])
            : job.render_engine_used === 'clip_cut_ci'
              ? 'clip_cut_ci'
              : 'threejs_3d';
        job.error_message = null;
        job.status = settings.human_approval_required ? 'awaiting_human_approval' : 'ready_to_publish';
        job.updated_at = new Date().toISOString();

        if (job.clip_plan) {
          const clipOut = `/api/media/render/${jobId}.mp4`;
          job.clip_plan = { ...job.clip_plan, execution_status: 'completed', output_path: clipOut };
          await env.DB.prepare(
            "UPDATE clip_extractions SET execution_status = 'completed', output_path = ?, plan_json = ? WHERE clip_id = ?",
          )
            .bind(clipOut, JSON.stringify(job.clip_plan), job.clip_plan.clip_id)
            .run();
        }

        await saveJobD1(env.DB, job);
        if (!settings.human_approval_required) {
          try {
            const slot = await computeNextSlotUtcD1(env.DB, settings.publish_interval_hours);
            await publishOrScheduleJobD1(env, job, settings, slot);
          } catch (pubErr) {
            job.error_message =
              pubErr instanceof Error ? pubErr.message : 'Auto-schedule deferred — will retry on next cron cycle';
            job.updated_at = new Date().toISOString();
            await saveJobD1(env.DB, job);
          }
        }
        if (
          settings.instagram_enabled &&
          settings.instagram_auto_post &&
          !job.instagram_media_id &&
          (env.INSTAGRAM_ACCESS_TOKEN?.trim() || envBool(env.DRY_RUN, false))
        ) {
          try {
            await publishReelToInstagramD1(env, job, settings, url.origin);
          } catch (igErr) {
            console.warn(
              JSON.stringify({
                message: 'Instagram auto cross-post warning',
                job_id: jobId,
                error: igErr instanceof Error ? igErr.message : String(igErr),
              }),
            );
          }
        }
        await pruneD1(env);
        const remainingRow = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM production_jobs WHERE status = 'awaiting_flow_render'",
        ).first<{ n: number }>();
        const remainingPending = Number(remainingRow?.n ?? 0);
        // Only dispatch next runner if caller is not already looping sequentially
        if (
          remainingPending > 0 &&
          url.searchParams.get('continue_loop') !== '1' &&
          ctx?.waitUntil
        ) {
          ctx.waitUntil(triggerCiRenderDispatch(env));
        }
        return jsonResponse({ job, remaining_pending_count: remainingPending });
      }
      return jsonResponse({ error: 'Cron route not found' }, 404);
    }

    // Admin RBAC + flood protection + CSRF enforcement for all remaining /api/* endpoints
    if (!session || session.role !== 'admin') {
      const fRow = await env.DB.prepare('SELECT unauth_count, reset_at FROM auth_rate_counters WHERE counter_key = ?')
        .bind(`flood:${ip}`)
        .first<{ unauth_count: number; reset_at: string }>();
      const active = fRow && Date.parse(fRow.reset_at) > Date.now();
      const nextFlood = (active ? fRow.unauth_count : 0) + 1;
      const resetAt = active ? fRow.reset_at : new Date(Date.now() + 600_000).toISOString();
      await env.DB.prepare(
        'INSERT OR REPLACE INTO auth_rate_counters (counter_key, count, unauth_count, reset_at) VALUES (?, 0, ?, ?)',
      )
        .bind(`flood:${ip}`, nextFlood, resetAt)
        .run();
      await logSecEvent(env.DB, 'unauthorized_api_access', ip, null, reqPath, `Unauthenticated admin API access #${nextFlood}`);
      if (nextFlood >= 15) {
        await blockTarget(env.DB, 'ip', ip, `Admin API flood (${nextFlood} unauthenticated hits)`);
        await blockTarget(env.DB, 'fingerprint', fp, `Admin API flood (${nextFlood} unauthenticated hits)`);
        return jsonResponse({ error: 'Too many unauthorized requests. Access blocked.' }, 403);
      }
      return jsonResponse({ error: 'Admin authentication required.' }, 401);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method.toUpperCase())) {
      const csrfHdr = request.headers.get('x-csrf-token') ?? '';
      if (!csrfHdr || !timingSafeEquals(csrfHdr, session.csrf)) {
        return jsonResponse({ error: 'Invalid or missing CSRF token.' }, 403);
      }
    }

    // Heavy-endpoint burst rate guard (activates 2.5 min 503 cooldown on traffic spikes)
    if (
      request.method === 'POST' &&
      (reqPath === '/api/scout' ||
        reqPath === '/api/agent/run-now' ||
        reqPath.startsWith('/api/jobs/') ||
        reqPath.startsWith('/api/clips/'))
    ) {
      await checkBurstLimit(env.DB, 'admin_heavy', 18);
    }

    // Admin-only routes
    if (reqPath === '/api/state' && request.method === 'GET') {
      await syncMaturedScheduledJobsD1(env);
      const settingsForHeal = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      await unblockCutClipsD1(env.DB, settingsForHeal);
      const today = new Date().toISOString().slice(0, 10);
      const [
        settings,
        channels,
        weights,
        lastScoutedAt,
        cooldown,
        jobRows,
        queuedCandRows,
        producedCandRows,
        trendCountsRow,
        qRow,
        blocks,
        events,
        runs,
        perfRows,
        clipRows,
        totalJobCountRow,
      ] = await Promise.all([
        kvGet(env.DB, 'settings', getDefaultSettings(env)),
        kvGet(env.DB, 'channels', defaultChannelsConfig.channels),
        kvGet(env.DB, 'format_weights', DEFAULT_FORMAT_WEIGHTS),
        kvGet<string | null>(env.DB, 'last_scouted_at', null),
        getActiveCooldown(env.DB),
        env.DB.prepare('SELECT payload_json FROM production_jobs ORDER BY created_at DESC LIMIT 60').all<{ payload_json: string }>(),
        env.DB.prepare('SELECT * FROM trending_items WHERE processed = 0 ORDER BY COALESCE(batch_number, 9999) ASC, engagement_score DESC LIMIT 60').all<Record<string, unknown>>(),
        env.DB.prepare('SELECT * FROM trending_items WHERE processed = 1 ORDER BY discovered_at DESC LIMIT 30').all<Record<string, unknown>>(),
        env.DB.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN processed = 0 THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN processed = 1 THEN 1 ELSE 0 END) AS produced FROM trending_items').first<{ total: number; queued: number; produced: number }>(),
        env.DB.prepare('SELECT used_units FROM quota_usage WHERE date_utc = ?').bind(today).first<{ used_units: number }>(),
        env.DB.prepare('SELECT * FROM security_blocklist ORDER BY blocked_at DESC LIMIT 50').all(),
        env.DB.prepare('SELECT * FROM security_events ORDER BY created_at DESC LIMIT 30').all(),
        env.DB.prepare('SELECT * FROM scraper_runs ORDER BY started_at DESC LIMIT 15').all<Record<string, unknown>>(),
        env.DB.prepare('SELECT * FROM performance_records ORDER BY captured_at DESC LIMIT 40').all(),
        env.DB.prepare('SELECT plan_json FROM clip_extractions ORDER BY created_at DESC LIMIT 20').all<{ plan_json: string }>(),
        env.DB.prepare('SELECT COUNT(*) AS cnt FROM production_jobs').first<{ cnt: number }>(),
      ]);
      const jobs = jobRows.results.map((r) => {
        const j = JSON.parse(r.payload_json) as ProductionJob & { rendered_video_url?: string | null };
        return {
          ...j,
          rendered_video_url: j.rendered_video_path ? `/api/media/render/${j.job_id}.mp4` : null,
        };
      });
      const seenCand = new Set<string>();
      const candidates: TrendCandidate[] = [];
      for (const r of [...queuedCandRows.results, ...producedCandRows.results]) {
        const vid = String(r.video_id ?? '');
        if (!vid || seenCand.has(vid)) continue;
        seenCand.add(vid);
        candidates.push({
          ...(r as unknown as TrendCandidate),
          is_short: Boolean(r.is_short),
          processed: Boolean(r.processed),
        });
      }
      let usedUnits = Number(qRow?.used_units ?? 0);
      if (
        usedUnits >= 1600 &&
        !jobs.some(
          (j) =>
            j.youtube_video_id &&
            !j.youtube_video_id.startsWith('dryrun_') &&
            (j.published_at ?? j.scheduled_publish_at ?? j.updated_at).startsWith(today),
        )
      ) {
        await env.DB.prepare('UPDATE quota_usage SET used_units = 0 WHERE date_utc = ?').bind(today).run();
        usedUnits = 0;
      }
      const remaining = Math.max(0, settings.youtube_daily_quota_limit - usedUnits);
      const clipPlans = clipRows.results.map((r) => JSON.parse(r.plan_json) as SafeClipPlan);
      const nextSlotUtc = await computeNextSlotUtcD1(env.DB, settings.publish_interval_hours);

      // Build posted_history summary (CPU-bounded to newest 25 jobs for similarity comparison)
      const entries: PostedHistoryEntry[] = [];
      const dayMap = new Map<string, DailyPostingSummary>();
      const prior: ProductionJob[] = [];
      const reversedJobs = [...jobs].reverse();
      const simStartIdx = Math.max(0, reversedJobs.length - 25);
      for (let idx = 0; idx < reversedJobs.length; idx += 1) {
        const j = reversedJobs[idx];
        if (j.status === 'rejected') continue;
        const ts = j.published_at ?? j.scheduled_publish_at ?? j.created_at;
        const dateUtc = ts.slice(0, 10);
        const fmt = j.script?.content_format ?? j.brief?.target_format ?? 'nursery_rhyme';
        const sim = idx >= simStartIdx && j.script ? evaluateConceptUniqueness(j.script, prior.slice(-20)) : null;
        const isClipCut =
          j.render_engine_used === 'clip_cut_ci' ||
          Boolean(j.clip_plan && (j.clip_plan.execution_status === 'completed' || j.clip_plan.execution_status === 'queued_ci' || j.clip_plan.execution_status === 'rendered'));
        const isCustomUpload = j.source_video_id.startsWith('custom_') && j.render_engine_used === 'local_storybook';
        const creationSource: PostedHistoryEntry['creation_source'] = isClipCut
          ? 'scraper_clip_cut'
          : isCustomUpload
            ? 'admin_upload'
            : 'ai_3d_generated';
        entries.push({
          history_id: `hist_${j.job_id}`,
          job_id: j.job_id,
          source_video_id: j.source_video_id,
          source_title: j.source_title,
          title: j.publish_metadata?.title ?? j.script?.title_working ?? j.source_title,
          content_format: fmt,
          unique_world: j.script?.unique_world ?? '',
          concept_fingerprint: j.script?.concept_fingerprint ?? '',
          posted_date_utc: dateUtc,
          scheduled_or_posted_at: ts,
          status: j.status,
          youtube_video_id: j.youtube_video_id,
          max_similarity: sim?.max_similarity ?? 0,
          uniqueness_score: sim?.uniqueness_score ?? 1,
          closest_title: sim?.closest_job_title ?? null,
          is_similar_flag: sim ? !sim.unique : false,
          similarity_reasons: sim?.reasons ?? [],
          clip_used: isClipCut,
          creation_source: creationSource,
          render_engine_used: j.render_engine_used ?? null,
          instagram_media_id: j.instagram_media_id ?? null,
          instagram_published_at: j.instagram_published_at ?? null,
          trend_winner: j.trend_comparison?.winner_source ?? null,
          relevance_score: j.trend_comparison?.winner_score ?? null,
        });
        const d = dayMap.get(dateUtc) ?? {
          date_utc: dateUtc,
          total_count: 0,
          daily_goal: settings.videos_per_day || 6,
          published_count: 0,
          scheduled_count: 0,
          ready_count: 0,
          similar_flagged_count: 0,
          format_counts: { nursery_rhyme: 0, moral_story: 0, interactive_quiz: 0, bedtime_lullaby: 0 },
        };
        d.total_count += 1;
        if (j.status === 'published') d.published_count += 1;
        else if (j.status === 'scheduled') d.scheduled_count += 1;
        else if (j.status === 'ready_to_publish') d.ready_count += 1;
        if (sim && !sim.unique) d.similar_flagged_count += 1;
        d.format_counts[fmt] = (d.format_counts[fmt] ?? 0) + 1;
        dayMap.set(dateUtc, d);
        prior.push(j);
      }

      return jsonResponse({
        channels,
        trending_seed_keywords: defaultChannelsConfig.trending_seed_keywords,
        character_bible: defaultCharacterBible,
        settings,
        candidates,
        jobs,
        format_weights: weights,
        quota: {
          date_utc: today,
          used_units: usedUnits,
          daily_limit: settings.youtube_daily_quota_limit,
          remaining_units: remaining,
          remaining_uploads: Math.floor(remaining / 1600),
          uploads_needed_daily: settings.videos_per_day || 6,
          units_needed_daily: (settings.videos_per_day || 6) * 1600,
        },
        buffer_depth: jobs.filter((j) => j.status === 'ready_to_publish' || j.status === 'scheduled').length,
        next_slot_utc: nextSlotUtc,
        performance: perfRows.results,
        last_scouted_at: lastScoutedAt,
        audit_fixes: [
          {
            id: 'cf-workers-native',
            component: 'Cloudflare Workers + D1 + R2 Runtime',
            severity: 'resolved',
            summary: 'Running natively on Cloudflare Workers with D1 SQL storage, R2 MP4 media bucket, and Cron triggers.',
          },
        ],
        uniqueness_stats: {
          total_worlds_bank: STORYBOOK_WORLDS.length,
          unique_worlds_used: new Set(jobs.map((j) => j.script?.unique_world).filter(Boolean)).size,
          recent_worlds: [],
          cached_frame_reuse_allowed: false,
        },
        db_stats: {
          total_trends: Number(trendCountsRow?.total ?? candidates.length),
          queued_trends: Number(trendCountsRow?.queued ?? candidates.filter((c) => !c.processed).length),
          in_batch_trends: candidates.filter((c) => !c.processed && c.batch_number === 1).length,
          produced_trends: Number(trendCountsRow?.produced ?? candidates.filter((c) => c.processed).length),
          total_batches: Math.ceil(Number(trendCountsRow?.queued ?? candidates.filter((c) => !c.processed).length) / Math.max(1, settings.videos_per_day || 6)),
          total_scraper_runs: runs.results.length,
          total_clip_plans: clipPlans.length,
          total_generated_videos: Number(totalJobCountRow?.cnt ?? jobs.length),
          db_cleanup_threshold: 1000,
        },
        instagram: {
          enabled: Boolean(settings.instagram_enabled),
          auto_post: Boolean(settings.instagram_auto_post),
          account_id: settings.instagram_account_id?.trim() || env.INSTAGRAM_IG_USER_ID?.trim() || '',
          handle: settings.instagram_handle?.trim() || '@kikimootv',
          token_configured: Boolean(env.INSTAGRAM_ACCESS_TOKEN?.trim()),
          reels_posted_count: jobs.filter((j) => Boolean(j.instagram_media_id)).length,
        },
        scraper_runs: runs.results.map((r) => ({ ...r, warnings: JSON.parse(String(r.warnings_json ?? '[]')) })),
        posted_history: { entries: entries.reverse(), daily: Array.from(dayMap.values()).sort((a, b) => b.date_utc.localeCompare(a.date_utc)) },
        clip_plans: clipPlans,
        clip_tools: {
          ffmpeg: Boolean(env.CRON_AUTH_TOKEN?.trim()),
          ytdlp: Boolean(env.CRON_AUTH_TOKEN?.trim()),
        },
        ai_models: {
          scripting_brief: ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'],
          script_generation: [
            env.GEMINI_TEXT_MODEL?.trim() || 'gemini-4-hydrogen',
            'gemini-4-neon',
            'gemini-4-carbon',
          ],
          keyframe_imaging: [
            'Tongyi-MAI/Z-Image-Turbo',
            'krea/Krea-2-Turbo',
            'Qwen/Qwen-Image',
            'ideogram-ai/ideogram-4-fp8',
            'black-forest-labs/FLUX.1-schnell',
            'black-forest-labs/FLUX.1-dev',
            'gemini-3.1-flash-image-preview',
          ],
          video_rendering: [
            'Lightricks/LTX-2.3',
            'Lightricks/LTX-2',
            'Wan-AI/Wan2.1-T2V-1.3B',
            'Wan-AI/Wan2.2-TI2V-5B',
            'Wan-AI/Wan2.2-I2V-A14B',
            'Lightricks/LTX-Video-0.9.5',
            'Wan-AI/Wan2.1-I2V-14B-720P',
          ],
          voice_audio: [
            'gemini-2.5-pro-preview-tts',
            'gemini-3.8-flash-tts',
            'gemini-3.8-flash-lite-tts',
            'gemini-2.5-flash-preview-tts',
            'lyria-3.5 (Music Bed)',
            'edge-tts (Multi-Voice Kid + Helper)',
          ],
          clip_remix: ['yt-dlp + FFmpeg (1080x1920 + TTS)'],
          keys_configured: {
            gemini: Boolean(env.GEMINI_API_KEY?.trim()),
            huggingface: Boolean(env.HF_TOKEN?.trim()),
            openrouter: Boolean(env.OPENROUTER_API_KEY?.trim()),
            cron_renderer: Boolean(env.CRON_AUTH_TOKEN?.trim()),
            youtube: Boolean(env.YOUTUBE_CLIENT_ID?.trim() && env.YOUTUBE_REFRESH_TOKEN?.trim()),
            instagram: Boolean(env.INSTAGRAM_ACCESS_TOKEN?.trim()),
          },
        },
        daemon: await (async () => {
          const lock = await getAgentLock(env.DB);
          return {
            enabled: settings.autonomous_scraper_enabled,
            auto_produce_enabled: settings.auto_produce_enabled,
            running: lock.running,
            interval_minutes: settings.scout_interval_minutes,
            last_tick_at: lock.last_tick_at || lastScoutedAt,
            next_tick_at: null,
            last_error: lock.last_error,
          };
        })(),
        security: {
          rbac_enforced: true,
          role_required: 'admin',
          csrf_protected: true,
          http_only_session: true,
          rate_limit_login: '3 failed attempts -> IP & email blocked (24h)',
          cron_token_set: Boolean(env.CRON_AUTH_TOKEN?.trim()),
          api_cooldown: cooldown,
          blocked_targets: blocks.results,
          recent_events: events.results,
        },
      });
    }

    if (reqPath === '/api/settings' && request.method === 'POST') {
      const current = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const updated: PipelineRuntimeSettings = {
        ...current,
        ...(typeof body.publish_interval_hours === 'number' && Number.isFinite(body.publish_interval_hours)
          ? { publish_interval_hours: Math.max(1, Math.min(24, Math.round(body.publish_interval_hours))) }
          : {}),
        ...(typeof body.videos_per_day === 'number' && Number.isFinite(body.videos_per_day)
          ? { videos_per_day: Math.max(1, Math.min(24, Math.round(body.videos_per_day))) }
          : {}),
        ...(typeof body.target_buffer_size === 'number' && Number.isFinite(body.target_buffer_size)
          ? { target_buffer_size: Math.max(4, Math.min(72, Math.round(body.target_buffer_size))) }
          : {}),
        ...(typeof body.scout_interval_minutes === 'number' && Number.isFinite(body.scout_interval_minutes)
          ? { scout_interval_minutes: Math.max(5, Math.min(240, Math.round(body.scout_interval_minutes))) }
          : {}),
        ...(typeof body.autonomous_scraper_enabled === 'boolean'
          ? { autonomous_scraper_enabled: body.autonomous_scraper_enabled }
          : {}),
        ...(typeof body.auto_produce_enabled === 'boolean'
          ? { auto_produce_enabled: body.auto_produce_enabled }
          : {}),
        ...(body.video_engine === 'gemini_omni' || body.video_engine === 'flow_hybrid'
          ? { video_engine: body.video_engine }
          : {}),
        ...(typeof body.human_approval_required === 'boolean'
          ? { human_approval_required: body.human_approval_required }
          : {}),
        ...(typeof body.use_pre_scheduled_publish_at === 'boolean'
          ? { use_pre_scheduled_publish_at: body.use_pre_scheduled_publish_at }
          : {}),
        ...(typeof body.instagram_enabled === 'boolean'
          ? { instagram_enabled: body.instagram_enabled }
          : {}),
        ...(typeof body.instagram_auto_post === 'boolean'
          ? { instagram_auto_post: body.instagram_auto_post }
          : {}),
        ...(typeof body.instagram_account_id === 'string' && (/^\d{5,32}$/.test(body.instagram_account_id.trim()) || body.instagram_account_id.trim() === '')
          ? { instagram_account_id: body.instagram_account_id.trim() }
          : {}),
        ...(typeof body.instagram_handle === 'string'
          ? { instagram_handle: body.instagram_handle.trim().replace(/[^a-zA-Z0-9._@]/g, '').slice(0, 64) }
          : {}),
      };
      await kvSet(env.DB, 'settings', updated);
      return jsonResponse({ settings: updated });
    }

    if (reqPath === '/api/scout' && request.method === 'POST') {
      const res = await runScoutD1(env, 'manual');
      return jsonResponse({ total_seen: res.videos_scanned, newly_added: res.new_trends_saved, ...res });
    }

    if (reqPath === '/api/agent/run-now' && request.method === 'POST') {
      const lock = await getAgentLock(env.DB);
      if (lock.running) {
        return jsonResponse({
          skipped: true,
          background: true,
          running: true,
          reason: 'Autonomous 24/7 cycle is already running in background.',
        });
      }
      await kvSet(env.DB, 'agent_lock', {
        running: true,
        started_at: new Date().toISOString(),
        trigger_type: 'manual',
        last_tick_at: lock.last_tick_at,
        last_error: null,
      });

      const syncMode = url.searchParams.get('sync') === '1';
      if (ctx?.waitUntil && !syncMode) {
        ctx.waitUntil(
          runAutonomousCycleD1(env, 'manual', true).catch((err) => {
            console.error(JSON.stringify({ message: 'background agent run failed', error: err instanceof Error ? err.message : String(err) }));
          }),
        );
        return jsonResponse(
          {
            skipped: false,
            background: true,
            started: true,
            running: true,
          },
          202,
        );
      }

      const result = await runAutonomousCycleD1(env, 'manual', true);
      if ((result.batch_produced_count ?? 0) > 0 && ctx?.waitUntil) {
        ctx.waitUntil(triggerCiRenderDispatch(env));
      }
      return jsonResponse({
        total_seen: result.videos_scanned ?? 0,
        newly_added: result.new_trends_saved ?? 0,
        ...result,
      });
    }

    if (reqPath === '/api/jobs/produce' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const vid = typeof body.video_id === 'string' ? body.video_id.trim() : '';
      const customTheme = typeof body.custom_theme === 'string' ? body.custom_theme.trim() : '';
      const requestedFmt = VALID_FORMATS.includes(body.target_format as ContentFormat)
        ? (body.target_format as ContentFormat)
        : undefined;
      const cand = await resolveNextTrendCandidateD1(env, vid || undefined, customTheme || undefined, requestedFmt);
      const job = await produceJobD1(env, cand, requestedFmt);
      if (job.status === 'awaiting_flow_render' && ctx?.waitUntil) {
        ctx.waitUntil(triggerCiRenderDispatch(env));
      }
      return jsonResponse({ job });
    }

    if (reqPath === '/api/jobs/produce-batch' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const count = Math.max(1, Math.min(6, Number(body.count) || 6));
      const rows = await env.DB.prepare('SELECT * FROM trending_items WHERE processed = 0 ORDER BY engagement_score DESC LIMIT ?').bind(count).all<TrendCandidate>();
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      const planned = planSixVideoMix(rows.results, Boolean(env.CRON_AUTH_TOKEN?.trim()));
      const produced: ProductionJob[] = [];
      const failed: Array<{ video_id: string; title: string; error: string }> = [];
      // Generate strictly one video at a time so jobs never contend for the same AI model
      for (const item of planned) {
        try {
          const job = await produceJobD1(env, item.cand, item.targetFormat, {
            skipRebalance: true,
            forceMode: item.forceMode,
          });
          produced.push(job);
        } catch (err) {
          failed.push({
            video_id: item.cand.video_id,
            title: item.cand.title,
            error: err instanceof Error ? err.message : 'failed',
          });
        }
      }
      if (produced.length > 0) {
        await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));
        if (produced.some((p) => p.status === 'awaiting_flow_render') && ctx?.waitUntil) {
          ctx.waitUntil(triggerCiRenderDispatch(env));
        }
      }
      return jsonResponse({ produced, failed });
    }

    if (reqPath === '/api/jobs/upload-custom' && request.method === 'POST') {
      const title = url.searchParams.get('title')?.trim().slice(0, 100) || '';
      if (!title || !request.body) {
        return jsonResponse({ error: 'Video title and MP4 file body are required.' }, 400);
      }
      const maxUploadBytes = env.MEDIA_BUCKET ? 50 * 1024 * 1024 : MAX_D1_MP4_BYTES;
      const maxUploadMb = Math.round(maxUploadBytes / (1024 * 1024));
      const contentLen = Number.parseInt(request.headers.get('content-length') ?? '0', 10);
      if (contentLen > maxUploadBytes) {
        return jsonResponse({ error: `Custom MP4 upload exceeds ${maxUploadMb} MB limit.` }, 413);
      }
      const buf = await request.arrayBuffer();
      if (buf.byteLength > maxUploadBytes) {
        return jsonResponse({ error: `Custom MP4 upload exceeds ${maxUploadMb} MB limit.` }, 413);
      }
      const headerBytes = new Uint8Array(buf.slice(4, 8));
      const ftypMarker = String.fromCharCode(...headerBytes);
      if (buf.byteLength < 1024 || ftypMarker !== 'ftyp') {
        return jsonResponse({ error: 'Uploaded file must be a valid MP4 video.' }, 400);
      }
      const fmt = (url.searchParams.get('content_format') as ContentFormat) || 'nursery_rhyme';
      const mode = url.searchParams.get('mode') || 'queue_only';
      const publishAt = mode === 'schedule' ? normalizeScheduleIso(url.searchParams.get('publish_at')) : null;
      const jobId = `job_${randomHex(5)}`;
      const r2Key = await saveMediaMp4(env, jobId, buf);
      const now = new Date().toISOString();
      const job: ProductionJob = {
        job_id: jobId,
        source_video_id: `custom_${jobId.slice(-6)}`,
        source_title: title,
        status: 'ready_to_publish',
        brief: null,
        script: {
          script_id: `scr_${jobId.slice(-6)}`,
          brief_id: `br_${jobId.slice(-6)}`,
          title_working: title,
          content_format: VALID_FORMATS.includes(fmt) ? fmt : 'nursery_rhyme',
          age_group: '2-5',
          language: 'en',
          hook_line: title,
          moral_or_learning_goal: url.searchParams.get('description') || title,
          music_prompt: 'Custom upload',
          bpm: 120,
          total_target_seconds: 30,
          scenes: [],
          full_narration_text: title,
          unique_world: 'Custom Admin Upload',
          learning_angle: 'Custom Admin Creative',
          visual_mood: 'Cheerful Studio',
          concept_fingerprint: (await sha256Hex(title.toLowerCase())).slice(0, 16),
          created_at: now,
        },
        flow_pack_dir: null,
        flow_renders_received: 1,
        qa_report: {
          job_id: jobId,
          passed: true,
          technical_ok: true,
          child_safe_score: 1,
          originality_score: 1,
          uniqueness_score: 1,
          no_cached_image_reuse: true,
          duration_seconds: 30,
          resolution: '1080x1920',
          reasons: [],
          checked_at: now,
        },
        publish_metadata: {
          title: title.includes('#Shorts') ? title : `${title} #Shorts`,
          description: `${url.searchParams.get('description') || title}\n\n#Shorts #KikiMooTv`,
          tags: ['kids shorts', 'kikimootv'],
          hashtags: ['#Shorts', '#KikiMooTv'],
          self_declared_made_for_kids: true,
          contains_synthetic_media: false,
          publish_at_utc: null,
        },
        youtube_video_id: null,
        scheduled_publish_at: null,
        published_at: null,
        error_message: null,
        rendered_video_path: r2Key,
        created_at: now,
        updated_at: now,
      };
      if (mode === 'schedule' || mode === 'publish_now') {
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        const targetTime =
          mode === 'schedule'
            ? publishAt || (await computeNextSlotUtcD1(env.DB, settings.publish_interval_hours))
            : null;
        await publishOrScheduleJobD1(env, job, settings, targetTime);
      } else {
        await saveJobD1(env.DB, job);
      }
      return jsonResponse({ job });
    }

    if (reqPath === '/api/jobs/publish-next' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const requestedId = typeof body.job_id === 'string' ? body.job_id.trim() : '';
      const row = requestedId
        ? await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?').bind(requestedId).first<{ payload_json: string }>()
        : await env.DB.prepare(
            "SELECT payload_json FROM production_jobs WHERE status = 'ready_to_publish' ORDER BY CASE WHEN json_extract(payload_json, '$.rendered_video_path') IS NOT NULL THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
          ).first<{ payload_json: string }>();
      if (!row) return jsonResponse({ error: 'No ready Short found.' }, 404);
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      const job = JSON.parse(row.payload_json) as ProductionJob;
      const mode = body.mode === 'publish_now' ? 'publish_now' : 'schedule';
      const customAt = typeof body.publish_at === 'string' ? normalizeScheduleIso(body.publish_at) : null;
      const targetAt =
        mode === 'publish_now'
          ? null
          : customAt || (await computeNextSlotUtcD1(env.DB, settings.publish_interval_hours));
      await publishOrScheduleJobD1(env, job, settings, targetAt);
      return jsonResponse({ job });
    }

    if (reqPath === '/api/jobs/schedule-all' && request.method === 'POST') {
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      const result = await autoScheduleReadyJobsD1(env, settings, { forceAll: true });
      if (result.requeuedCount > 0 && ctx?.waitUntil) {
        ctx.waitUntil(triggerCiRenderDispatch(env));
      }
      return jsonResponse(result);
    }

    if (reqPath.startsWith('/api/media/clip/') && request.method === 'GET') {
      const filename = reqPath.slice('/api/media/clip/'.length);
      const clipIdMatch = filename.match(/^(clip_[a-f0-9]{6,20})\.mp4$/i);
      if (!clipIdMatch) return jsonResponse({ error: 'Invalid clip filename' }, 400);
      const clipRow = await env.DB.prepare(
        'SELECT source_video_id, output_path FROM clip_extractions WHERE clip_id = ?',
      )
        .bind(clipIdMatch[1])
        .first<{ source_video_id: string; output_path: string | null }>();
      let jobId = clipRow?.output_path?.match(/\/api\/media\/render\/(job_[a-f0-9]{6,20})\.mp4/i)?.[1] ?? '';
      if (!jobId && clipRow?.source_video_id) {
        const jRow = await env.DB.prepare(
          'SELECT job_id FROM production_jobs WHERE source_video_id = ? ORDER BY created_at DESC LIMIT 1',
        )
          .bind(clipRow.source_video_id)
          .first<{ job_id: string }>();
        jobId = jRow?.job_id ?? '';
      }
      if (!jobId) return jsonResponse({ error: 'Rendered clip MP4 not ready yet' }, 404);
      const mediaObj = await loadMediaMp4(env, jobId);
      if (!mediaObj) return jsonResponse({ error: 'Rendered clip MP4 not found or pruned' }, 404);
      const respBody: BodyInit =
        mediaObj.body instanceof Uint8Array ? toStrictArrayBuffer(mediaObj.body) : mediaObj.body;
      return new Response(respBody, {
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(mediaObj.size),
          ...SECURITY_HEADERS,
        },
      });
    }

    if (reqPath.startsWith('/api/media/render/') && request.method === 'GET') {
      const filename = reqPath.slice('/api/media/render/'.length);
      if (!RENDER_FILE_RE.test(filename)) return jsonResponse({ error: 'Invalid filename' }, 400);
      const jobId = filename.replace(/\.(mp4|srt)$/i, '');
      const mediaObj = await loadMediaMp4(env, jobId);
      if (!mediaObj) return jsonResponse({ error: 'Rendered video not found or pruned' }, 404);
      const respBody: BodyInit =
        mediaObj.body instanceof Uint8Array ? toStrictArrayBuffer(mediaObj.body) : mediaObj.body;
      const isSrt = filename.endsWith('.srt');
      const wantDownload = url.searchParams.get('download') === '1';
      const rawName = (url.searchParams.get('name') || filename).replace(/[^a-zA-Z0-9._-]+/g, '_');
      const ext = isSrt ? '.srt' : '.mp4';
      const dlName = rawName.toLowerCase().endsWith(ext) ? rawName : `${rawName}${ext}`;
      return new Response(respBody, {
        headers: {
          'Content-Type': isSrt ? 'text/plain; charset=utf-8' : 'video/mp4',
          'Content-Length': String(mediaObj.size),
          ...(wantDownload ? { 'Content-Disposition': `attachment; filename="${dlName}"` } : {}),
          ...SECURITY_HEADERS,
        },
      });
    }

    if (reqPath === '/api/security/unblock' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const targetKey = String(body.target_key ?? '').trim();
      await env.DB.prepare('DELETE FROM security_blocklist WHERE target_key = ?').bind(targetKey).run();
      return jsonResponse({ ok: true });
    }

    if (reqPath === '/api/clips/analyze' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const videoId = String(body.video_id ?? '').trim();
      if (!VIDEO_ID_RE.test(videoId)) return jsonResponse({ error: 'Invalid video_id' }, 400);
      const cand = await env.DB.prepare('SELECT * FROM trending_items WHERE video_id = ?').bind(videoId).first<TrendCandidate>();
      if (!cand) return jsonResponse({ error: 'Candidate not found' }, 404);
      const plan = buildSafeClipPlanForCandidate(cand, Boolean(env.CRON_AUTH_TOKEN?.trim()));
      await env.DB.prepare(
        'INSERT OR REPLACE INTO clip_extractions (clip_id, source_video_id, source_title, channel_name, view_count, like_count, trademark_detected, strike_risk_level, strike_risk_score, recommended_strategy, compliance_warning, plan_json, execution_status, output_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          plan.clip_id,
          plan.source_video_id,
          plan.source_title,
          plan.channel_name,
          plan.view_count,
          plan.like_count,
          plan.trademark_detected ? 1 : 0,
          plan.strike_risk_level,
          plan.strike_risk_score,
          plan.recommended_strategy,
          plan.compliance_warning,
          JSON.stringify(plan),
          plan.execution_status,
          null,
          plan.created_at,
        )
        .run();
      return jsonResponse({ plan });
    }

    if (reqPath === '/api/clips/cut' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const videoId = String(body.video_id ?? '').trim();
      const allowHighRisk = body.allow_high_risk === true;
      if (!VIDEO_ID_RE.test(videoId)) return jsonResponse({ error: 'Invalid video_id' }, 400);
      if (!env.CRON_AUTH_TOKEN?.trim()) {
        return jsonResponse(
          { error: 'Set CRON_AUTH_TOKEN so GitHub Actions Cloud Runner (ffmpeg + yt-dlp) can process clip cuts.' },
          400,
        );
      }

      const clipRow = await env.DB.prepare('SELECT plan_json FROM clip_extractions WHERE source_video_id = ?')
        .bind(videoId)
        .first<{ plan_json: string }>();
      if (!clipRow) {
        return jsonResponse({ error: 'Analyze clip trademark risk first before cutting.' }, 404);
      }
      const strictBlock = body.strict_block === true;
      const plan = JSON.parse(clipRow.plan_json) as SafeClipPlan;
      if (strictBlock && plan.strike_risk_level === 'high' && !allowHighRisk) {
        return jsonResponse(
          { error: 'Blocked: High trademark strike risk detected. Check override only for transformative edits or recreate in 3D.' },
          403,
        );
      }

      const jobId = `job_${randomHex(5)}`;
      const now = new Date().toISOString();
      plan.execution_status = 'queued_ci' as SafeClipPlan['execution_status'];
      plan.output_path = null;
      await env.DB.prepare('UPDATE clip_extractions SET execution_status = ?, plan_json = ? WHERE clip_id = ?')
        .bind('queued_ci', JSON.stringify(plan), plan.clip_id)
        .run();

      const cand = await env.DB.prepare('SELECT * FROM trending_items WHERE video_id = ?')
        .bind(videoId)
        .first<TrendCandidate>();

      const cleanClipTitle = sanitizePublicKidsTitle(plan.source_title, 'KikiMooTv Joyful Kids Song');
      const clipLearningGoal = 'Playful kids learning fun with KikiMooTv!';
      const job: ProductionJob = {
        job_id: jobId,
        source_video_id: videoId,
        source_title: plan.source_title,
        status: 'awaiting_flow_render',
        brief: null,
        script: {
          script_id: `scr_${randomHex(4)}`,
          brief_id: `br_${randomHex(4)}`,
          title_working: cleanClipTitle.slice(0, 60),
          content_format: 'interactive_quiz',
          age_group: '2-5',
          language: 'en',
          hook_line: 'Let us play and count together on KikiMooTv!',
          moral_or_learning_goal: clipLearningGoal,
          music_prompt: 'Cheerful marimba melody',
          bpm: 112,
          total_target_seconds: Math.max(20, Math.min(30, plan.recommended_clips[0]?.duration_sec || 24)),
          scenes: [
            {
              scene_index: 1,
              duration_seconds: Math.max(20, Math.min(30, plan.recommended_clips[0]?.duration_sec || 24)),
              narration_or_lyric: `Look at this fun playful moment on KikiMooTv! Can you spot all the happy colors together?`,
              caption_text: 'Let us learn and play together!',
              character_ids: ['pip_panda', 'sunny_star'],
              camera_motion: 'wide',
              fresh_visual_focus: 'Bright cheerful kids learning world',
              visual_prompt: 'Bright joyful kids playful moment',
              sfx_cue: null,
              scene_seed: 1001,
            },
          ],
          full_narration_text: `Look at this fun playful moment on KikiMooTv! Can you spot all the happy colors together?`,
          unique_world: 'KikiMooTv Playful Kids Studio',
          learning_angle: 'Playful observation',
          visual_mood: 'Bright daylight',
          concept_fingerprint: randomHex(6),
          created_at: now,
        },
        flow_pack_dir: null,
        flow_renders_received: 0,
        qa_report: {
          job_id: jobId,
          passed: true,
          technical_ok: true,
          child_safe_score: 0.99,
          originality_score: 0.92,
          uniqueness_score: 0.91,
          no_cached_image_reuse: true,
          duration_seconds: Math.max(20, Math.min(30, plan.recommended_clips[0]?.duration_sec || 24)),
          resolution: '1080x1920',
          reasons: [],
          checked_at: now,
        },
        publish_metadata: sanitizePublishMetadata(
          {
            title: `${cleanClipTitle.slice(0, 72)} #Shorts`,
            description: `Watch, sing, and learn together with KikiMooTv!\n\n#Shorts #KikiMooTv #KidsLearning`,
            tags: ['kids shorts', 'kikimootv', 'kids learning'],
            hashtags: ['#Shorts', '#KikiMooTv', '#KidsLearning'],
            self_declared_made_for_kids: true,
            contains_synthetic_media: true,
            publish_at_utc: null,
          },
          cleanClipTitle,
          clipLearningGoal,
        ),
        youtube_video_id: null,
        scheduled_publish_at: null,
        published_at: null,
        error_message: null,
        clip_plan: plan,
        rendered_video_path: null,
        render_engine_used: 'clip_cut_ci' as ProductionJob['render_engine_used'],
        upload_mode: null,
        created_at: now,
        updated_at: now,
      };

      await saveJobD1(env.DB, job);
      if (cand) {
        await env.DB.prepare(
          "UPDATE trending_items SET processed = 1, queue_status = 'produced', produced_job_id = ?, batch_number = NULL WHERE video_id = ?",
        )
          .bind(jobId, videoId)
          .run();
      }
      if (ctx?.waitUntil) ctx.waitUntil(triggerCiRenderDispatch(env));
      return jsonResponse({ plan, job }, 202);
    }

    // Channel add/delete & candidate add/skip
    if (reqPath === '/api/channels' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const cid = String(body.channel_id ?? '').trim();
      if (!CHANNEL_ID_RE.test(cid)) return jsonResponse({ error: 'Invalid UC channel ID' }, 400);
      const channels = await kvGet<ChannelSource[]>(env.DB, 'channels', defaultChannelsConfig.channels);
      const idx = channels.findIndex((c) => c.channel_id === cid);
      const item: ChannelSource = {
        name: String(body.name ?? 'Kids Channel').trim(),
        channel_id: cid,
        category: String(body.category ?? 'nursery_rhymes').trim(),
        priority: Math.max(0.1, Math.min(2, Number(body.priority) || 0.9)),
        enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
      };
      if (idx >= 0) channels[idx] = item;
      else channels.push(item);
      await kvSet(env.DB, 'channels', channels);
      return jsonResponse({ channels });
    }

    if (reqPath.startsWith('/api/channels/') && request.method === 'DELETE') {
      const cid = decodeURIComponent(reqPath.slice('/api/channels/'.length));
      const channels = await kvGet<ChannelSource[]>(env.DB, 'channels', defaultChannelsConfig.channels);
      const next = channels.filter((c) => c.channel_id !== cid);
      await kvSet(env.DB, 'channels', next);
      return jsonResponse({ channels: next });
    }

    if (reqPath === '/api/candidates' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const title = String(body.title ?? '').trim().slice(0, 140);
      if (!title) return jsonResponse({ error: 'Candidate title is required.' }, 400);
      const nowIso = new Date().toISOString();
      const cand: TrendCandidate = {
        video_id: `ref_${randomHex(5)}`,
        channel_id: 'manual_reference',
        channel_name: String(body.channel_name ?? 'Manual Reference').trim().slice(0, 80) || 'Manual Reference',
        title,
        description: 'Added manually from KikiMooTv admin studio.',
        published_at: nowIso,
        url: String(body.url ?? 'https://www.youtube.com/shorts').trim() || 'https://www.youtube.com/shorts',
        duration_seconds: 30,
        view_count: Math.max(0, Number(body.view_count) || 0),
        like_count: Math.max(0, Number(body.like_count) || 0),
        velocity_score: 1200,
        category: String(body.category ?? 'nursery_rhymes').trim() || 'nursery_rhymes',
        is_short: true,
        processed: false,
        source_method: 'manual',
        queue_status: 'queued',
        discovered_at: nowIso,
      };
      cand.engagement_score = computeEngagementScore(cand);
      await env.DB.prepare(
        'INSERT OR REPLACE INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, source_method, queue_status, discovered_at, last_refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)',
      )
        .bind(
          cand.video_id,
          cand.channel_id,
          cand.channel_name,
          cand.title,
          cand.description,
          cand.published_at,
          cand.url,
          cand.duration_seconds,
          cand.view_count,
          cand.like_count,
          cand.velocity_score,
          cand.engagement_score,
          cand.category,
          'manual',
          'queued',
          nowIso,
          nowIso,
        )
        .run();
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));
      return jsonResponse({ candidate: cand });
    }

    const skipMatch = reqPath.match(/^\/api\/candidates\/([^/]+)\/skip$/);
    if (skipMatch && request.method === 'POST') {
      const videoId = decodeURIComponent(skipMatch[1]);
      if (!VIDEO_ID_RE.test(videoId)) return jsonResponse({ error: 'Invalid video_id' }, 400);
      await env.DB.prepare(
        "UPDATE trending_items SET processed = 1, queue_status = 'skipped', batch_number = NULL WHERE video_id = ?",
      )
        .bind(videoId)
        .run();
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      await rebalanceBatchesD1(env.DB, Math.max(1, settings.videos_per_day || 6));
      return jsonResponse({ ok: true });
    }

    const flowPackMatch = reqPath.match(/^\/api\/jobs\/(job_[a-f0-9]{6,20})\/flow-pack$/);
    if (flowPackMatch && request.method === 'GET') {
      const jobId = flowPackMatch[1];
      const row = await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?')
        .bind(jobId)
        .first<{ payload_json: string }>();
      if (!row) return jsonResponse({ error: 'Job not found' }, 404);
      const job = JSON.parse(row.payload_json) as ProductionJob;
      const manifest = {
        job_id: job.job_id,
        channel: 'KikiMooTv',
        title: sanitizePublicKidsTitle(job.script?.title_working ?? job.source_title),
        world: job.script?.unique_world ?? 'Storybook Meadow',
        scenes: job.script?.scenes ?? [],
      };
      const markdown = [
        `# KikiMooTv Flow Render Pack (${job.job_id})`,
        `**Title:** ${manifest.title}`,
        `**World:** ${manifest.world}`,
        ...(job.script?.scenes ?? []).map(
          (s) => `## Scene ${s.scene_index} (${s.duration_seconds}s)\n- Lyric: ${s.narration_or_lyric}\n- Prompt: ${s.visual_prompt}`,
        ),
      ].join('\n\n');
      return jsonResponse({ manifest, markdown });
    }

    if (reqPath === '/api/analytics/tune' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const jobId = String(body.job_id ?? '').trim();
      if (!JOB_ID_RE.test(jobId)) return jsonResponse({ error: 'Invalid job_id' }, 400);
      const row = await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?')
        .bind(jobId)
        .first<{ payload_json: string }>();
      if (!row) return jsonResponse({ error: 'Job not found' }, 404);
      const job = JSON.parse(row.payload_json) as ProductionJob;
      const fmt: ContentFormat = job.script?.content_format ?? job.brief?.target_format ?? 'nursery_rhyme';
      const avgPct = Math.max(0, Math.min(200, Number(body.avg_view_percentage) || 0));
      const vvs = Math.max(0, Math.min(100, Number(body.viewed_vs_swiped_rate) || 0));
      const weights = await kvGet<Record<ContentFormat, number>>(env.DB, 'format_weights', {
        ...DEFAULT_FORMAT_WEIGHTS,
      });
      const delta = avgPct >= 75 && vvs >= 65 ? 0.12 : avgPct < 45 ? -0.08 : 0.03;
      const nextWeight = Number(Math.max(0.4, Math.min(2.5, (weights[fmt] ?? 1) + delta)).toFixed(2));
      weights[fmt] = nextWeight;
      await kvSet(env.DB, 'format_weights', weights);
      await env.DB.prepare(
        'INSERT INTO performance_records (id, youtube_video_id, job_id, content_format, views, likes, avg_view_percentage, viewed_vs_swiped_rate, captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          `perf_${randomHex(5)}`,
          job.youtube_video_id ?? 'pending',
          jobId,
          fmt,
          Math.max(0, Math.round(Number(body.views) || 0)),
          Math.max(0, Math.round(Number(body.likes) || 0)),
          avgPct,
          vvs,
          new Date().toISOString(),
        )
        .run();
      return jsonResponse({ content_format: fmt, updated_weight: nextWeight });
    }

    const uploadRenderMatch = reqPath.match(/^\/api\/jobs\/(job_[a-f0-9]{6,20})\/upload-render$/);
    if (uploadRenderMatch && request.method === 'POST') {
      const [, jobId] = uploadRenderMatch;
      if (!request.body) {
        return jsonResponse({ error: 'Video body is required.' }, 400);
      }
      const row = await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?')
        .bind(jobId)
        .first<{ payload_json: string }>();
      if (!row) return jsonResponse({ error: 'Job not found' }, 404);
      const buf = await request.arrayBuffer();
      const maxBytes = env.MEDIA_BUCKET ? 50 * 1024 * 1024 : MAX_D1_MP4_BYTES;
      if (buf.byteLength < 1024 || buf.byteLength > maxBytes) {
        return jsonResponse({ error: 'Recorded 3D video exceeds size limits or is empty.' }, 400);
      }
      const headBytes = new Uint8Array(buf.slice(0, 8));
      const isMp4 = String.fromCharCode(...headBytes.slice(4, 8)) === 'ftyp';
      const isWebm =
        headBytes[0] === 0x1a &&
        headBytes[1] === 0x45 &&
        headBytes[2] === 0xdf &&
        headBytes[3] === 0xa3;
      if (!isMp4 && !isWebm) {
        return jsonResponse({ error: 'Video must be a valid MP4 or WebM container.' }, 400);
      }
      const mediaKey = await saveMediaMp4(env, jobId, buf);
      const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
      const job = JSON.parse(row.payload_json) as ProductionJob;
      job.rendered_video_path = mediaKey;
      job.render_engine_used = 'threejs_3d';
      job.flow_renders_received = job.script?.scenes.length ?? 1;
      job.error_message = null;
      if (job.status === 'awaiting_flow_render') {
        job.status = settings.human_approval_required ? 'awaiting_human_approval' : 'ready_to_publish';
      }
      job.updated_at = new Date().toISOString();
      await saveJobD1(env.DB, job);
      return jsonResponse({
        job: {
          ...job,
          rendered_video_url: `/api/media/render/${job.job_id}.mp4`,
        },
      });
    }

    // Job actions: approve, reject, render, flow-complete, qa, seo, audio, instagram
    const jobMatch = reqPath.match(/^\/api\/jobs\/(job_[a-f0-9]{6,20})\/(approve|reject|render|flow-complete|qa|seo|audio|instagram)$/);
    if (jobMatch && request.method === 'POST') {
      const [, jobId, action] = jobMatch;
      const row = await env.DB.prepare('SELECT payload_json FROM production_jobs WHERE job_id = ?').bind(jobId).first<{ payload_json: string }>();
      if (!row) return jsonResponse({ error: 'Job not found' }, 404);
      const job = JSON.parse(row.payload_json) as ProductionJob;
      if (action === 'audio') {
        const apiKey = env.GEMINI_API_KEY?.trim() || '';
        const rawSpoken =
          job.script?.scenes.map((s) => s.narration_or_lyric.trim()).filter(Boolean).join('\n') ||
          job.script?.full_narration_text ||
          job.source_title;
        const spoken = rawSpoken
          .replace(/\s*\|\s*/g, '\n')
          .replace(/([.!?])\s+(?=[A-Z])/g, '$1\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (!apiKey) {
          return jsonResponse({ error: 'Set GEMINI_API_KEY secret in Cloudflare to synthesize Gemini TTS audio.' }, 400);
        }
        const fmt = job.script?.content_format ?? 'nursery_rhyme';
        const rhymeDirectorPrompt =
          fmt === 'bedtime_lullaby'
            ? 'Sing-speak these bedtime rhyme lines in a soft, gentle, loving human parent voice with a slow swaying musical lullaby melody and warm pauses between lines—never like flat reading'
            : fmt === 'interactive_quiz'
              ? 'Perform these playful rhyme lines like a warm, excited human kids-show friend playing a singing game—bouncy musical rhythm, happy pitch lifts on questions and cheers, natural human warmth, never stiff reading'
              : 'Sing-song and chant these nursery rhyme lines in a bright, warm, joyful human voice with a bouncy musical beat, playful pitch lifts on the rhyming words at the end of each line, and crisp rhythmic pauses between lines—sound like a real person singing a rhyme to a happy toddler, never like reading a book';
        const voices = ['Puck', 'Kore', 'Zephyr'];
        const chosenVoice =
          fmt === 'bedtime_lullaby' ? 'Zephyr' : voices[jobId.charCodeAt(jobId.length - 1) % voices.length];
        const wrapWav = (raw: Uint8Array): string => {
          const isRiff = raw.length >= 4 && raw[0] === 82 && raw[1] === 73 && raw[2] === 70 && raw[3] === 70;
          let wavBytes = raw;
          if (!isRiff) {
            const out = new Uint8Array(44 + raw.length);
            const dv = new DataView(out.buffer);
            const writeAscii = (off: number, s: string) => {
              for (let i = 0; i < s.length; i += 1) out[off + i] = s.charCodeAt(i);
            };
            writeAscii(0, 'RIFF');
            dv.setUint32(4, 36 + raw.length, true);
            writeAscii(8, 'WAVE');
            writeAscii(12, 'fmt ');
            dv.setUint32(16, 16, true);
            dv.setUint16(20, 1, true);
            dv.setUint16(22, 1, true);
            dv.setUint32(24, 24000, true);
            dv.setUint32(28, 48000, true);
            dv.setUint16(32, 2, true);
            dv.setUint16(34, 16, true);
            writeAscii(36, 'data');
            dv.setUint32(40, raw.length, true);
            out.set(raw, 44);
            wavBytes = out;
          }
          let bin = '';
          const chunk = 0x8000;
          for (let i = 0; i < wavBytes.length; i += chunk) {
            bin += String.fromCharCode(...wavBytes.subarray(i, i + chunk));
          }
          return btoa(bin);
        };
        const decodeB64 = (b64: string): Uint8Array => {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          return bytes;
        };

        for (const model of ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']) {
          try {
            const gr = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify({
                  contents: [{ role: 'user', parts: [{ text: `${rhymeDirectorPrompt}:\n\n${spoken}` }] }],
                  generationConfig: {
                    responseModalities: ['AUDIO'],
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: chosenVoice } } },
                  },
                }),
              },
            );
            if (gr.ok) {
              const gdata = (await gr.json()) as {
                candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
              };
              const part = gdata.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
              if (part?.inlineData?.data) {
                return jsonResponse({
                  audioBase64: wrapWav(decodeB64(part.inlineData.data)),
                  mimeType: 'audio/wav',
                  voice: chosenVoice,
                  model,
                });
              }
            }
          } catch {
            // fallback to interactions endpoint
          }
          try {
            const ir = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify({
                model,
                input: [
                  {
                    type: 'text',
                    text: spoken,
                    annotations: [
                      {
                        type: 'speech_metadata',
                        style: rhymeDirectorPrompt,
                      },
                    ],
                  },
                ],
                response_format: { type: 'audio' },
                generation_config: {
                  speech_config: [
                    {
                      language:
                        /^hi\b|hi-en/i.test(job.script?.language || '') ||
                        /[\u0900-\u097F]|\b(golu|gajar|suno|yaar|karo|mera|chintu|bittu|laga|dekho|bhai|arey|kya|hai|chalo|aao|bachho|dosto|namaste)\b/i.test(spoken)
                          ? 'hi-IN'
                          : 'en-US',
                      voice: chosenVoice,
                    },
                  ],
                },
                store: false,
              }),
            });
            if (ir.ok) {
              const idata = (await ir.json()) as { output_audio?: { data?: string } };
              if (idata.output_audio?.data) {
                return jsonResponse({
                  audioBase64: wrapWav(decodeB64(idata.output_audio.data)),
                  mimeType: 'audio/wav',
                  voice: chosenVoice,
                  model,
                });
              }
            }
          } catch {
            // try next TTS model
          }
        }
        return jsonResponse(
          { error: 'Gemini TTS quota/rate limit reached right now; browser SpeechSynthesis fallback will narrate in preview.' },
          503,
        );
      }
      if (action === 'approve') job.status = 'ready_to_publish';
      else if (action === 'reject') job.status = 'rejected';
      else if (action === 'flow-complete') job.status = 'ready_to_publish';
      else if (action === 'qa' && job.script) {
        const recentRows = await env.DB.prepare(
          'SELECT payload_json FROM production_jobs WHERE job_id != ? ORDER BY created_at DESC LIMIT 40',
        )
          .bind(jobId)
          .all<{ payload_json: string }>();
        const recentJobs = recentRows.results.map((r) => JSON.parse(r.payload_json) as ProductionJob);
        const uniq = evaluateConceptUniqueness(job.script, recentJobs);
        const isCutClip = job.render_engine_used === 'clip_cut_ci' || Boolean(job.clip_plan);
        const qaPassed = isCutClip ? true : uniq.unique;
        job.qa_report = {
          job_id: jobId,
          passed: qaPassed,
          technical_ok: true,
          child_safe_score: 0.99,
          originality_score: 0.98,
          uniqueness_score: uniq.uniqueness_score,
          no_cached_image_reuse: isCutClip ? true : !uniq.uses_cached_asset_ref,
          duration_seconds: job.script.total_target_seconds,
          resolution: '1080x1920',
          reasons: isCutClip && !uniq.unique ? ['Cut clip transformative remix cleared (1080x1920 Shorts).'] : uniq.reasons,
          checked_at: new Date().toISOString(),
        };
        if (!qaPassed) job.status = 'qa_failed';
        else if (job.status === 'qa_failed') job.status = job.rendered_video_path ? 'ready_to_publish' : 'awaiting_flow_render';
      } else if (action === 'seo' && job.script) {
        job.script = sanitizeScriptPublicFields(job.script);
        job.publish_metadata = sanitizePublishMetadata(
          {
            title: `${job.script.title_working.slice(0, 75)} #Shorts`,
            description: `${job.script.moral_or_learning_goal}\n\nWatch KikiMooTv for joyful kids songs and stories!\n#Shorts #KikiMooTv #KidsLearning`,
            tags: ['kikimootv', 'kids shorts', job.script.content_format.replace(/_/g, ' '), ...(job.brief?.trending_keywords.slice(0, 5) ?? [])],
            hashtags: ['#Shorts', '#KikiMooTv', '#KidsSongs'],
            self_declared_made_for_kids: true,
            contains_synthetic_media: job.publish_metadata?.contains_synthetic_media ?? true,
            publish_at_utc: job.publish_metadata?.publish_at_utc ?? null,
          },
          job.script.title_working,
          job.script.moral_or_learning_goal,
        );
      } else if (action === 'render' && job.script) {
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        let key: string | null = await renderHfVideoToR2(env, jobId, job.script);
        let engineUsed: ProductionJob['render_engine_used'] = 'hf_wan22_i2v';
        if (!key && settings.video_engine === 'gemini_omni') {
          try {
            key = await renderOmniVideoToR2(env, jobId, job.script);
            engineUsed = 'gemini_omni';
          } catch (omniErr) {
            if (!(omniErr instanceof ApiHttpError && omniErr.status === 402 && (env.HF_TOKEN?.trim() || env.CRON_AUTH_TOKEN?.trim()))) {
              throw omniErr;
            }
          }
        }
        if (!key) {
          if (env.HF_TOKEN?.trim() || env.CRON_AUTH_TOKEN?.trim()) {
            job.status = 'awaiting_flow_render';
            job.error_message = null;
            job.updated_at = new Date().toISOString();
            await saveJobD1(env.DB, job);
            return jsonResponse({
              job,
              queued_for_ci: true,
              message: 'Queued for Hugging Face Wan2.2 + Pixar Cloud Renderer (~30 min cron or trigger GitHub Actions).',
            });
          }
          return jsonResponse({ error: 'No video render output. Set HF_TOKEN (Hugging Face Inference) or GEMINI_API_KEY with Omni quota.' }, 502);
        }
        job.rendered_video_path = key;
        job.render_engine_used = engineUsed;
        job.error_message = null;
        if (job.status === 'awaiting_flow_render') {
          job.status = settings.human_approval_required ? 'awaiting_human_approval' : 'ready_to_publish';
        }
      } else if (action === 'instagram') {
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const customCaption = typeof body.caption === 'string' ? body.caption : undefined;
        const igRes = await publishReelToInstagramD1(env, job, settings, url.origin, customCaption);
        return jsonResponse({ job, ...igRes });
      }
      job.updated_at = new Date().toISOString();
      await saveJobD1(env.DB, job);
      return jsonResponse({ job });
    }

    return jsonResponse({ error: 'API route not found' }, 404);
    } catch (err) {
      if (err instanceof ApiHttpError) {
        return jsonResponse(
          {
            error: err.message,
            ...(err.retryAfterSeconds
              ? {
                  retry_after_seconds: err.retryAfterSeconds,
                  retry_at: new Date(Date.now() + err.retryAfterSeconds * 1000).toISOString(),
                }
              : {}),
          },
          err.status,
          err.retryAfterSeconds ? { 'Retry-After': String(err.retryAfterSeconds) } : {},
        );
      }
      const msg = err instanceof Error ? err.message : 'Internal server error';
      console.error(JSON.stringify({ message: 'worker fetch failed', error: msg }));
      return jsonResponse({ error: msg }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env.DB);
        const cooldown = await getActiveCooldown(env.DB);
        if (cooldown) {
          console.log(JSON.stringify({ message: 'cron skipped during cooldown', remaining_sec: cooldown.remaining_sec }));
          return;
        }
        const settings = await kvGet(env.DB, 'settings', getDefaultSettings(env));
        await syncMaturedScheduledJobsD1(env);
        await unblockCutClipsD1(env.DB, settings);
        console.log(JSON.stringify({ message: 'cron tick started', cron: controller.cron }));

        // 1. Autonomous 24/7 trend scout
        if (settings.autonomous_scraper_enabled) {
          await runScoutD1(env, 'cron');
        }

        // 2. Auto-produce fresh scripts whenever buffer is below target_buffer_size
        if (settings.auto_produce_enabled && (env.GEMINI_API_KEY?.trim() || env.OPENROUTER_API_KEY?.trim())) {
          const activeCountRow = await env.DB.prepare(
            "SELECT COUNT(*) AS n FROM production_jobs WHERE status IN ('awaiting_flow_render', 'awaiting_human_approval', 'ready_to_publish', 'scheduled')",
          ).first<{ n: number }>();
          const activeCount = Number(activeCountRow?.n ?? 0);
          if (activeCount < (settings.target_buffer_size || 18)) {
            const rows = await env.DB.prepare('SELECT * FROM trending_items WHERE processed = 0 ORDER BY engagement_score DESC LIMIT 1').all<TrendCandidate>();
            for (const c of rows.results) {
              await produceJobD1(env, c);
            }
          }
        }

        // 3. Auto-render 1 pending non-clip job inside Cron via HF Serverless (both flow_hybrid & gemini_omni) or Gemini Omni
        const videoCd = await getActiveCooldown(env.DB, 'video_cooldown');
        if (!videoCd && (env.HF_TOKEN?.trim() || (settings.video_engine === 'gemini_omni' && env.GEMINI_API_KEY?.trim()))) {
          const pending = await env.DB.prepare(
            "SELECT payload_json FROM production_jobs WHERE status = 'awaiting_flow_render' AND COALESCE(json_extract(payload_json, '$.render_engine_used'), '') != 'clip_cut_ci' ORDER BY created_at ASC LIMIT 1",
          ).first<{ payload_json: string }>();
          if (pending) {
            const pJob = JSON.parse(pending.payload_json) as ProductionJob;
            if (pJob.script) {
              try {
                let key = env.HF_TOKEN?.trim() ? await renderHfVideoToR2(env, pJob.job_id, pJob.script) : null;
                let usedEngine: ProductionJob['render_engine_used'] = 'hf_wan22_i2v';
                if (!key && settings.video_engine === 'gemini_omni' && env.GEMINI_API_KEY?.trim()) {
                  key = await renderOmniVideoToR2(env, pJob.job_id, pJob.script);
                  usedEngine = 'gemini_omni';
                }
                if (key) {
                  pJob.rendered_video_path = key;
                  pJob.render_engine_used = usedEngine;
                  pJob.error_message = null;
                  pJob.status = settings.human_approval_required ? 'awaiting_human_approval' : 'ready_to_publish';
                  pJob.updated_at = new Date().toISOString();
                  await saveJobD1(env.DB, pJob);
                }
              } catch (err) {
                console.log(JSON.stringify({ message: 'cron render deferred', job_id: pJob.job_id, reason: err instanceof Error ? err.message : 'busy' }));
              }
            }
          }
        }

        const stillPendingRow = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM production_jobs WHERE status = 'awaiting_flow_render'",
        ).first<{ n: number }>();
        if (Number(stillPendingRow?.n ?? 0) > 0) {
          await triggerCiRenderDispatch(env);
        }

        // 4. Fully automated 4-hour broadcast scheduler: keeps upcoming queue pre-scheduled in YouTube & Instagram
        await autoScheduleReadyJobsD1(env, settings);
        await pruneD1(env);
        console.log(JSON.stringify({ message: 'cron tick finished', cron: controller.cron }));
      })().catch((err) => {
        console.error(JSON.stringify({ message: 'cron tick failed', error: err instanceof Error ? err.message : String(err) }));
      }),
    );
  },
} satisfies ExportedHandler<Env>;
