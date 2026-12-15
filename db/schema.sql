-- ==============================================================================
-- KikiMooTv Relational SQL Schema (SQLite / Cloudflare D1 / PostgreSQL)
-- Normalized schema with bounded retention to prevent database bloat.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS studio_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_usage (
  date_utc TEXT PRIMARY KEY,
  used_units INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS production_jobs (
  job_id TEXT PRIMARY KEY,
  source_video_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  status TEXT NOT NULL,
  content_format TEXT,
  youtube_video_id TEXT,
  scheduled_publish_at TEXT,
  published_at TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_created
  ON production_jobs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS performance_records (
  id TEXT PRIMARY KEY,
  youtube_video_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  content_format TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  avg_view_percentage REAL NOT NULL DEFAULT 0,
  viewed_vs_swiped_rate REAL NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_perf_captured
  ON performance_records(captured_at DESC);

CREATE TABLE IF NOT EXISTS trending_items (
  video_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  url TEXT NOT NULL,
  duration_seconds INTEGER,
  view_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  velocity_score REAL NOT NULL DEFAULT 0,
  engagement_score REAL NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT 'nursery_rhymes',
  is_short INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  source_method TEXT NOT NULL DEFAULT 'rss',
  queue_status TEXT NOT NULL DEFAULT 'queued',
  batch_number INTEGER,
  produced_job_id TEXT,
  discovered_at TEXT NOT NULL,
  last_refreshed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_trending_queue_rank
  ON trending_items(queue_status, engagement_score DESC, velocity_score DESC);

CREATE TABLE IF NOT EXISTS scraper_runs (
  run_id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  videos_scanned INTEGER NOT NULL DEFAULT 0,
  new_trends_saved INTEGER NOT NULL DEFAULT 0,
  enriched_with_stats INTEGER NOT NULL DEFAULT 0,
  batch_produced_count INTEGER NOT NULL DEFAULT 0,
  warnings_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS posted_history (
  history_id TEXT PRIMARY KEY,
  job_id TEXT UNIQUE NOT NULL,
  source_video_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  title TEXT NOT NULL,
  content_format TEXT NOT NULL,
  unique_world TEXT NOT NULL DEFAULT '',
  concept_fingerprint TEXT NOT NULL DEFAULT '',
  posted_date_utc TEXT NOT NULL,
  scheduled_or_posted_at TEXT NOT NULL,
  status TEXT NOT NULL,
  youtube_video_id TEXT,
  max_similarity REAL NOT NULL DEFAULT 0,
  uniqueness_score REAL NOT NULL DEFAULT 1,
  closest_title TEXT,
  is_similar_flag INTEGER NOT NULL DEFAULT 0,
  similarity_reasons_json TEXT NOT NULL DEFAULT '[]',
  clip_used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_posted_history_date
  ON posted_history(posted_date_utc DESC, scheduled_or_posted_at DESC);

CREATE TABLE IF NOT EXISTS clip_extractions (
  clip_id TEXT PRIMARY KEY,
  source_video_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  view_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  trademark_detected INTEGER NOT NULL DEFAULT 0,
  strike_risk_level TEXT NOT NULL,
  strike_risk_score INTEGER NOT NULL DEFAULT 50,
  recommended_strategy TEXT NOT NULL,
  compliance_warning TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  execution_status TEXT NOT NULL DEFAULT 'planned',
  output_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_blocklist (
  target_key TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_value TEXT NOT NULL,
  reason TEXT NOT NULL,
  blocked_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS security_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  email TEXT,
  path TEXT,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_rate_counters (
  counter_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  unauth_count INTEGER NOT NULL DEFAULT 0,
  reset_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_chunks (
  job_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  total_bytes INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (job_id, chunk_index)
);
