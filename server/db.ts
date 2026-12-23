import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ContentFormat,
  DailyPostingSummary,
  PerformanceRecord,
  PostedHistoryEntry,
  ProductionJob,
  SafeClipPlan,
  ScraperRunRecord,
  StudioState,
  TrendCandidate,
  TrendQueueStatus,
  TrendSourceMethod,
} from './types.ts';
import { evaluateConceptUniqueness } from './uniqueness.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'trends.db');

let dbInstance: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA cache_size = -8000;');
  db.exec(`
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
  `);

  dbInstance = db;
  return db;
}

export function computeEngagementScore(candidate: {
  view_count: number;
  like_count: number;
  velocity_score: number;
  is_short: boolean;
}): number {
  const viewsComponent = Math.log10(Math.max(1, candidate.view_count) + 1) * 140;
  const likesComponent = Math.log10(Math.max(1, candidate.like_count) + 1) * 180;
  const likeRatioBonus =
    candidate.view_count > 100
      ? Math.min(250, (candidate.like_count / candidate.view_count) * 5000)
      : 0;
  const shortBonus = candidate.is_short ? 120 : 0;
  return Number(
    (candidate.velocity_score + viewsComponent + likesComponent + likeRatioBonus + shortBonus).toFixed(
      2,
    ),
  );
}

function rowToCandidate(row: Record<string, unknown>): TrendCandidate {
  return {
    video_id: String(row.video_id),
    channel_id: String(row.channel_id),
    channel_name: String(row.channel_name),
    title: String(row.title),
    description: String(row.description ?? ''),
    published_at: String(row.published_at),
    url: String(row.url),
    duration_seconds:
      typeof row.duration_seconds === 'number' ? row.duration_seconds : null,
    view_count: Number(row.view_count ?? 0),
    like_count: Number(row.like_count ?? 0),
    velocity_score: Number(row.velocity_score ?? 0),
    engagement_score: Number(row.engagement_score ?? 0),
    category: String(row.category ?? 'nursery_rhymes'),
    is_short: Boolean(row.is_short),
    processed: Boolean(row.processed),
    discovered_at: String(row.discovered_at),
    source_method: (row.source_method as TrendSourceMethod) || 'rss',
    queue_status: (row.queue_status as TrendQueueStatus) || 'queued',
    batch_number: typeof row.batch_number === 'number' ? row.batch_number : null,
    produced_job_id: row.produced_job_id ? String(row.produced_job_id) : null,
    last_refreshed_at: row.last_refreshed_at ? String(row.last_refreshed_at) : null,
  };
}

export function upsertTrendingCandidates(
  candidates: TrendCandidate[],
): { inserted: number; updated: number } {
  const db = getDb();
  const findStmt = db.prepare(
    'SELECT video_id, processed, queue_status, produced_job_id, view_count, like_count, discovered_at FROM trending_items WHERE video_id = ?',
  );
  const insertStmt = db.prepare(`
    INSERT INTO trending_items (
      video_id, channel_id, channel_name, title, description, published_at, url,
      duration_seconds, view_count, like_count, velocity_score, engagement_score,
      category, is_short, processed, source_method, queue_status, batch_number,
      produced_job_id, discovered_at, last_refreshed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateStmt = db.prepare(`
    UPDATE trending_items
    SET title = ?,
        description = CASE WHEN length(?) > length(description) THEN ? ELSE description END,
        duration_seconds = COALESCE(?, duration_seconds),
        view_count = MAX(view_count, ?),
        like_count = MAX(like_count, ?),
        velocity_score = ?,
        engagement_score = ?,
        is_short = ?,
        source_method = CASE WHEN ? != 'rss' THEN ? ELSE source_method END,
        processed = MAX(processed, ?),
        queue_status = CASE WHEN ? = 'produced' THEN 'produced' ELSE queue_status END,
        produced_job_id = COALESCE(?, produced_job_id),
        last_refreshed_at = ?
    WHERE video_id = ?
  `);

  let inserted = 0;
  let updated = 0;
  const nowIso = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const cand of candidates) {
      const engagement =
        cand.engagement_score ??
        computeEngagementScore({
          view_count: cand.view_count,
          like_count: cand.like_count,
          velocity_score: cand.velocity_score,
          is_short: cand.is_short,
        });
      const existing = findStmt.get(cand.video_id) as Record<string, unknown> | undefined;
      if (!existing) {
        const queueStatus: TrendQueueStatus = cand.processed
          ? 'produced'
          : cand.queue_status ?? 'queued';
        insertStmt.run(
          cand.video_id,
          cand.channel_id,
          cand.channel_name,
          cand.title,
          cand.description ?? '',
          cand.published_at,
          cand.url,
          cand.duration_seconds,
          cand.view_count ?? 0,
          cand.like_count ?? 0,
          cand.velocity_score ?? 0,
          engagement,
          cand.category ?? 'nursery_rhymes',
          cand.is_short ? 1 : 0,
          cand.processed ? 1 : 0,
          cand.source_method ?? 'rss',
          queueStatus,
          cand.batch_number ?? null,
          cand.produced_job_id ?? null,
          cand.discovered_at || nowIso,
          nowIso,
        );
        inserted += 1;
      } else {
        const mergedViews = Math.max(Number(existing.view_count ?? 0), cand.view_count ?? 0);
        const mergedLikes = Math.max(Number(existing.like_count ?? 0), cand.like_count ?? 0);
        const recomputedEngagement = computeEngagementScore({
          view_count: mergedViews,
          like_count: mergedLikes,
          velocity_score: cand.velocity_score,
          is_short: cand.is_short,
        });
        const targetQueueStatus = cand.processed ? 'produced' : String(existing.queue_status);
        updateStmt.run(
          cand.title,
          cand.description ?? '',
          cand.description ?? '',
          cand.duration_seconds,
          mergedViews,
          mergedLikes,
          cand.velocity_score,
          recomputedEngagement,
          cand.is_short ? 1 : 0,
          cand.source_method ?? 'rss',
          cand.source_method ?? 'rss',
          cand.processed ? 1 : 0,
          targetQueueStatus,
          cand.produced_job_id ?? null,
          nowIso,
          cand.video_id,
        );
        updated += 1;
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return { inserted, updated };
}

export function rebalanceTrendingBatches(batchSize = 6): void {
  const db = getDb();
  const safeBatchSize = Math.max(1, Math.min(24, batchSize));
  const queuedRows = db
    .prepare(
      `SELECT video_id FROM trending_items
       WHERE processed = 0 AND queue_status IN ('queued', 'in_batch')
       ORDER BY engagement_score DESC, view_count DESC, velocity_score DESC, discovered_at DESC`,
    )
    .all() as Array<{ video_id: string }>;

  const updateBatchStmt = db.prepare(
    `UPDATE trending_items SET batch_number = ?, queue_status = ? WHERE video_id = ?`,
  );

  db.exec('BEGIN IMMEDIATE;');
  try {
    for (let i = 0; i < queuedRows.length; i += 1) {
      const batchNum = Math.floor(i / safeBatchSize) + 1;
      const status: TrendQueueStatus = batchNum === 1 ? 'in_batch' : 'queued';
      updateBatchStmt.run(batchNum, status, queuedRows[i].video_id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function getTrendingBacklog(limit = 120): TrendCandidate[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM trending_items
       ORDER BY
         CASE WHEN processed = 0 AND queue_status != 'skipped' THEN 0 ELSE 1 END ASC,
         COALESCE(batch_number, 9999) ASC,
         engagement_score DESC,
         velocity_score DESC
       LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map(rowToCandidate);
}

export function getNextBatchCandidates(count = 6): TrendCandidate[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM trending_items
       WHERE processed = 0 AND queue_status IN ('in_batch', 'queued')
       ORDER BY COALESCE(batch_number, 9999) ASC, engagement_score DESC, velocity_score DESC
       LIMIT ?`,
    )
    .all(count) as Array<Record<string, unknown>>;
  return rows.map(rowToCandidate);
}

export function markTrendProduced(videoId: string, jobId: string): void {
  const db = getDb();
  db.prepare(
    `UPDATE trending_items
     SET processed = 1, queue_status = 'produced', produced_job_id = ?, batch_number = NULL, last_refreshed_at = ?
     WHERE video_id = ?`,
  ).run(jobId, new Date().toISOString(), videoId);
}

export function skipTrendCandidate(videoId: string): void {
  const db = getDb();
  db.prepare(
    `UPDATE trending_items
     SET queue_status = 'skipped', batch_number = NULL, last_refreshed_at = ?
     WHERE video_id = ?`,
  ).run(new Date().toISOString(), videoId);
}

export function recordScraperRun(run: ScraperRunRecord): void {
  const db = getDb();
  db.prepare(`
    INSERT OR REPLACE INTO scraper_runs (
      run_id, trigger_type, started_at, finished_at, videos_scanned,
      new_trends_saved, enriched_with_stats, batch_produced_count, warnings_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    run.run_id,
    run.trigger_type,
    run.started_at,
    run.finished_at,
    run.videos_scanned,
    run.new_trends_saved,
    run.enriched_with_stats,
    run.batch_produced_count,
    JSON.stringify(run.warnings ?? []),
  );
}

export function getRecentScraperRuns(limit = 20): ScraperRunRecord[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM scraper_runs ORDER BY started_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    run_id: String(r.run_id),
    trigger_type: (r.trigger_type as ScraperRunRecord['trigger_type']) || 'manual',
    started_at: String(r.started_at),
    finished_at: String(r.finished_at),
    videos_scanned: Number(r.videos_scanned ?? 0),
    new_trends_saved: Number(r.new_trends_saved ?? 0),
    enriched_with_stats: Number(r.enriched_with_stats ?? 0),
    batch_produced_count: Number(r.batch_produced_count ?? 0),
    warnings: JSON.parse(String(r.warnings_json ?? '[]')) as string[],
  }));
}

export function syncPostedHistoryFromJobs(
  jobs: ProductionJob[],
  dailyGoal = 6,
): { entries: PostedHistoryEntry[]; daily: DailyPostingSummary[] } {
  const db = getDb();
  const rejectedIds = jobs.filter((j) => j.status === 'rejected').map((j) => j.job_id);
  if (rejectedIds.length > 0) {
    const delStmt = db.prepare('DELETE FROM posted_history WHERE job_id = ?');
    for (const rId of rejectedIds) {
      delStmt.run(rId);
    }
  }

  const ordered = [...jobs]
    .filter((j) => j.status !== 'rejected')
    .sort((a, b) => {
      const ta = Date.parse(a.published_at ?? a.scheduled_publish_at ?? a.created_at);
      const tb = Date.parse(b.published_at ?? b.scheduled_publish_at ?? b.created_at);
      return ta - tb;
    });

  const upsertStmt = db.prepare(`
    INSERT OR REPLACE INTO posted_history (
      history_id, job_id, source_video_id, source_title, title, content_format,
      unique_world, concept_fingerprint, posted_date_utc, scheduled_or_posted_at,
      status, youtube_video_id, max_similarity, uniqueness_score, closest_title,
      is_similar_flag, similarity_reasons_json, clip_used
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const entries: PostedHistoryEntry[] = [];
  const priorJobs: ProductionJob[] = [];

  for (const job of ordered) {
    const timestamp = job.published_at ?? job.scheduled_publish_at ?? job.created_at;
    const dateUtc = timestamp.slice(0, 10);
    const title = job.publish_metadata?.title ?? job.script?.title_working ?? job.source_title;
    const format: ContentFormat =
      job.script?.content_format ?? job.brief?.target_format ?? 'nursery_rhyme';

    let maxSim = 0;
    let uniquenessScore = 1;
    let closestTitle: string | null = null;
    let isSimilarFlag = false;
    let reasons: string[] = [];

    if (job.script) {
      const simEval = evaluateConceptUniqueness(job.script, priorJobs, 0.35);
      maxSim = simEval.max_similarity;
      uniquenessScore = simEval.uniqueness_score;
      closestTitle = simEval.closest_job_title;
      isSimilarFlag = !simEval.unique || simEval.max_similarity > 0.35;
      reasons = simEval.reasons;
    }

    const entry: PostedHistoryEntry = {
      history_id: `hist_${job.job_id}`,
      job_id: job.job_id,
      source_video_id: job.source_video_id,
      source_title: job.source_title,
      title,
      content_format: format,
      unique_world: job.script?.unique_world ?? '',
      concept_fingerprint: job.script?.concept_fingerprint ?? '',
      posted_date_utc: dateUtc,
      scheduled_or_posted_at: timestamp,
      status: job.status,
      youtube_video_id: job.youtube_video_id,
      max_similarity: maxSim,
      uniqueness_score: uniquenessScore,
      closest_title: closestTitle,
      is_similar_flag: isSimilarFlag,
      similarity_reasons: reasons,
      clip_used: Boolean(job.clip_plan?.output_path),
    };

    upsertStmt.run(
      entry.history_id,
      entry.job_id,
      entry.source_video_id,
      entry.source_title,
      entry.title,
      entry.content_format,
      entry.unique_world,
      entry.concept_fingerprint,
      entry.posted_date_utc,
      entry.scheduled_or_posted_at,
      entry.status,
      entry.youtube_video_id,
      entry.max_similarity,
      entry.uniqueness_score,
      entry.closest_title,
      entry.is_similar_flag ? 1 : 0,
      JSON.stringify(entry.similarity_reasons),
      entry.clip_used ? 1 : 0,
    );

    entries.push(entry);
    priorJobs.push(job);
  }

  // Group into daily posting summaries (only counting scheduled, published, or ready_to_publish for posting cadence, plus tracking total created)
  const dayMap = new Map<string, DailyPostingSummary>();
  for (const entry of entries) {
    const existing = dayMap.get(entry.posted_date_utc) ?? {
      date_utc: entry.posted_date_utc,
      total_count: 0,
      daily_goal: dailyGoal,
      published_count: 0,
      scheduled_count: 0,
      ready_count: 0,
      similar_flagged_count: 0,
      format_counts: {
        nursery_rhyme: 0,
        moral_story: 0,
        interactive_quiz: 0,
        bedtime_lullaby: 0,
      },
    };
    existing.total_count += 1;
    if (entry.status === 'published') existing.published_count += 1;
    else if (entry.status === 'scheduled') existing.scheduled_count += 1;
    else if (entry.status === 'ready_to_publish') existing.ready_count += 1;
    if (entry.is_similar_flag) existing.similar_flagged_count += 1;
    existing.format_counts[entry.content_format] =
      (existing.format_counts[entry.content_format] ?? 0) + 1;
    dayMap.set(entry.posted_date_utc, existing);
  }

  const daily = Array.from(dayMap.values()).sort((a, b) =>
    b.date_utc.localeCompare(a.date_utc),
  );

  return {
    entries: entries.reverse(),
    daily,
  };
}

export function saveClipPlan(plan: SafeClipPlan): void {
  const db = getDb();
  db.prepare(`
    INSERT OR REPLACE INTO clip_extractions (
      clip_id, source_video_id, source_title, channel_name, view_count, like_count,
      trademark_detected, strike_risk_level, strike_risk_score, recommended_strategy,
      compliance_warning, plan_json, execution_status, output_path, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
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
    plan.output_path,
    plan.created_at,
  );
}

export function getClipPlans(limit = 30): SafeClipPlan[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT plan_json FROM clip_extractions ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<{ plan_json: string }>;
  return rows.map((r) => JSON.parse(r.plan_json) as SafeClipPlan);
}

export function getClipPlanByVideoId(videoId: string): SafeClipPlan | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT plan_json FROM clip_extractions WHERE source_video_id = ? ORDER BY created_at DESC LIMIT 1',
    )
    .get(videoId) as { plan_json: string } | undefined;
  return row ? (JSON.parse(row.plan_json) as SafeClipPlan) : null;
}

export function getDbStats(): {
  total_trends: number;
  queued_trends: number;
  in_batch_trends: number;
  produced_trends: number;
  total_batches: number;
  total_scraper_runs: number;
  total_clip_plans: number;
} {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) AS total_trends,
        SUM(CASE WHEN processed = 0 AND queue_status IN ('queued', 'in_batch') THEN 1 ELSE 0 END) AS queued_trends,
        SUM(CASE WHEN processed = 0 AND queue_status = 'in_batch' THEN 1 ELSE 0 END) AS in_batch_trends,
        SUM(CASE WHEN processed = 1 THEN 1 ELSE 0 END) AS produced_trends,
        COALESCE(MAX(batch_number), 0) AS total_batches
      FROM trending_items`,
    )
    .get() as Record<string, unknown>;
  const runs = db.prepare('SELECT COUNT(*) AS cnt FROM scraper_runs').get() as { cnt: number };
  const clips = db.prepare('SELECT COUNT(*) AS cnt FROM clip_extractions').get() as { cnt: number };
  return {
    total_trends: Number(counts.total_trends ?? 0),
    queued_trends: Number(counts.queued_trends ?? 0),
    in_batch_trends: Number(counts.in_batch_trends ?? 0),
    produced_trends: Number(counts.produced_trends ?? 0),
    total_batches: Number(counts.total_batches ?? 0),
    total_scraper_runs: Number(runs.cnt ?? 0),
    total_clip_plans: Number(clips.cnt ?? 0),
  };
}

export interface SecurityBlockEntry {
  target_key: string;
  target_type: 'ip' | 'email' | 'fingerprint';
  target_value: string;
  reason: string;
  blocked_at: string;
  expires_at: string | null;
}

export interface SecurityEventEntry {
  event_id: string;
  event_type: string;
  ip_address: string;
  email: string | null;
  path: string | null;
  detail: string;
  created_at: string;
}

export function blockSecurityTarget(
  targetType: 'ip' | 'email' | 'fingerprint',
  targetValue: string,
  reason: string,
  durationHours: number | null = 24,
): void {
  const norm = targetValue.trim().toLowerCase();
  if (!norm) return;
  const db = getDb();
  const now = new Date();
  const expiresAt =
    durationHours && durationHours > 0
      ? new Date(now.getTime() + durationHours * 3_600_000).toISOString()
      : null;
  const key = `${targetType}:${norm}`;
  db.prepare(`
    INSERT OR REPLACE INTO security_blocklist (
      target_key, target_type, target_value, reason, blocked_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(key, targetType, norm, reason.slice(0, 300), now.toISOString(), expiresAt);
}

export function isSecurityTargetBlocked(
  targetType: 'ip' | 'email' | 'fingerprint',
  targetValue: string,
): SecurityBlockEntry | null {
  const norm = targetValue.trim().toLowerCase();
  if (!norm) return null;
  const db = getDb();
  const key = `${targetType}:${norm}`;
  const row = db
    .prepare('SELECT * FROM security_blocklist WHERE target_key = ?')
    .get(key) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.expires_at && Date.parse(String(row.expires_at)) <= Date.now()) {
    db.prepare('DELETE FROM security_blocklist WHERE target_key = ?').run(key);
    return null;
  }
  return {
    target_key: String(row.target_key),
    target_type: row.target_type as SecurityBlockEntry['target_type'],
    target_value: String(row.target_value),
    reason: String(row.reason),
    blocked_at: String(row.blocked_at),
    expires_at: row.expires_at ? String(row.expires_at) : null,
  };
}

export function unblockSecurityTarget(targetKey: string): void {
  const db = getDb();
  db.prepare('DELETE FROM security_blocklist WHERE target_key = ?').run(targetKey);
}

export function getSecurityBlocklist(): SecurityBlockEntry[] {
  const db = getDb();
  const nowIso = new Date().toISOString();
  db.prepare('DELETE FROM security_blocklist WHERE expires_at IS NOT NULL AND expires_at <= ?').run(
    nowIso,
  );
  const rows = db
    .prepare('SELECT * FROM security_blocklist ORDER BY blocked_at DESC LIMIT 200')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    target_key: String(r.target_key),
    target_type: r.target_type as SecurityBlockEntry['target_type'],
    target_value: String(r.target_value),
    reason: String(r.reason),
    blocked_at: String(r.blocked_at),
    expires_at: r.expires_at ? String(r.expires_at) : null,
  }));
}

export function recordSecurityEvent(entry: Omit<SecurityEventEntry, 'event_id' | 'created_at'>): void {
  const db = getDb();
  const id = `sec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  db.prepare(`
    INSERT INTO security_events (
      event_id, event_type, ip_address, email, path, detail, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    entry.event_type,
    entry.ip_address,
    entry.email ?? null,
    entry.path ?? null,
    entry.detail.slice(0, 400),
    new Date().toISOString(),
  );
}

export function getSecurityEvents(limit = 40): SecurityEventEntry[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM security_events ORDER BY created_at DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    event_id: String(r.event_id),
    event_type: String(r.event_type),
    ip_address: String(r.ip_address),
    email: r.email ? String(r.email) : null,
    path: r.path ? String(r.path) : null,
    detail: String(r.detail),
    created_at: String(r.created_at),
  }));
}

export function hasSqlStudioState(): boolean {
  const db = getDb();
  const row = db
    .prepare("SELECT key FROM studio_kv WHERE key = 'settings'")
    .get() as { key: string } | undefined;
  return Boolean(row);
}

export function readStudioStateFromSql(base: StudioState): StudioState {
  const db = getDb();
  const kvRows = db.prepare('SELECT key, value_json FROM studio_kv').all() as Array<{
    key: string;
    value_json: string;
  }>;
  const kv = new Map(kvRows.map((r) => [r.key, JSON.parse(r.value_json)]));

  const jobRows = db
    .prepare('SELECT payload_json FROM production_jobs ORDER BY created_at DESC LIMIT 150')
    .all() as Array<{ payload_json: string }>;
  const jobs = jobRows.map((r) => JSON.parse(r.payload_json) as ProductionJob);

  const quotaRows = db
    .prepare('SELECT date_utc, used_units FROM quota_usage ORDER BY date_utc DESC LIMIT 60')
    .all() as Array<{ date_utc: string; used_units: number }>;
  const quota_by_date: Record<string, number> = {};
  for (const q of quotaRows) {
    quota_by_date[q.date_utc] = Number(q.used_units ?? 0);
  }

  const perfRows = db
    .prepare('SELECT * FROM performance_records ORDER BY captured_at ASC LIMIT 300')
    .all() as Array<Record<string, unknown>>;
  const performance: PerformanceRecord[] = perfRows.map((p) => ({
    id: String(p.id),
    youtube_video_id: String(p.youtube_video_id),
    job_id: String(p.job_id),
    content_format: p.content_format as ContentFormat,
    views: Number(p.views ?? 0),
    likes: Number(p.likes ?? 0),
    avg_view_percentage: Number(p.avg_view_percentage ?? 0),
    viewed_vs_swiped_rate: Number(p.viewed_vs_swiped_rate ?? 0),
    captured_at: String(p.captured_at),
  }));

  const candidates = getTrendingBacklog(80);

  return {
    settings: { ...base.settings, ...(kv.get('settings') ?? {}) },
    candidates,
    jobs,
    format_weights: { ...base.format_weights, ...(kv.get('format_weights') ?? {}) },
    quota_by_date,
    performance,
    last_scouted_at: (kv.get('last_scouted_at') as string | null) ?? null,
  };
}

export function writeStudioStateToSql(state: StudioState): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const upsertKv = db.prepare(
    'INSERT OR REPLACE INTO studio_kv (key, value_json, updated_at) VALUES (?, ?, ?)',
  );
  const upsertQuota = db.prepare(
    'INSERT OR REPLACE INTO quota_usage (date_utc, used_units) VALUES (?, ?)',
  );
  const upsertJob = db.prepare(`
    INSERT OR REPLACE INTO production_jobs (
      job_id, source_video_id, source_title, status, content_format,
      youtube_video_id, scheduled_publish_at, published_at, payload_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const upsertPerf = db.prepare(`
    INSERT OR REPLACE INTO performance_records (
      id, youtube_video_id, job_id, content_format, views, likes,
      avg_view_percentage, viewed_vs_swiped_rate, captured_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    upsertKv.run('settings', JSON.stringify(state.settings), nowIso);
    upsertKv.run('format_weights', JSON.stringify(state.format_weights), nowIso);
    upsertKv.run('last_scouted_at', JSON.stringify(state.last_scouted_at ?? null), nowIso);

    for (const [dateUtc, units] of Object.entries(state.quota_by_date)) {
      upsertQuota.run(dateUtc, Math.max(0, Math.round(units)));
    }

    const activeJobs = state.jobs.slice(0, 150);
    for (const job of activeJobs) {
      upsertJob.run(
        job.job_id,
        job.source_video_id,
        job.source_title,
        job.status,
        job.script?.content_format ?? job.brief?.target_format ?? null,
        job.youtube_video_id,
        job.scheduled_publish_at,
        job.published_at,
        JSON.stringify(job),
        job.created_at,
        job.updated_at,
      );
    }

    for (const perf of state.performance.slice(-300)) {
      upsertPerf.run(
        perf.id,
        perf.youtube_video_id,
        perf.job_id,
        perf.content_format,
        perf.views,
        perf.likes,
        perf.avg_view_percentage,
        perf.viewed_vs_swiped_rate,
        perf.captured_at,
      );
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function pruneDatabaseAndMedia(): {
  pruned_trends: number;
  pruned_runs: number;
  pruned_events: number;
  pruned_perf: number;
  db_bytes: number;
} {
  const db = getDb();
  const nowIso = new Date().toISOString();

  db.prepare('DELETE FROM security_blocklist WHERE expires_at IS NOT NULL AND expires_at <= ?').run(
    nowIso,
  );

  // Keep max 300 trending items (protect unproduced queued/in_batch first, prune oldest produced/skipped)
  const resTrends = db
    .prepare(
      `DELETE FROM trending_items WHERE video_id NOT IN (
         SELECT video_id FROM trending_items
         ORDER BY
           CASE WHEN processed = 0 AND queue_status IN ('in_batch', 'queued') THEN 0 ELSE 1 END ASC,
           engagement_score DESC,
           discovered_at DESC
         LIMIT 300
       )`,
    )
    .run();

  const resRuns = db
    .prepare(
      `DELETE FROM scraper_runs WHERE run_id NOT IN (
         SELECT run_id FROM scraper_runs ORDER BY started_at DESC LIMIT 100
       )`,
    )
    .run();

  const resEvents = db
    .prepare(
      `DELETE FROM security_events WHERE event_id NOT IN (
         SELECT event_id FROM security_events ORDER BY created_at DESC LIMIT 500
       )`,
    )
    .run();

  const resPerf = db
    .prepare(
      `DELETE FROM performance_records WHERE id NOT IN (
         SELECT id FROM performance_records ORDER BY captured_at DESC LIMIT 300
       )`,
    )
    .run();

  db.prepare(
    `DELETE FROM quota_usage WHERE date_utc NOT IN (
       SELECT date_utc FROM quota_usage ORDER BY date_utc DESC LIMIT 60
     )`,
  ).run();

  const clipRes = db.prepare(
    `DELETE FROM clip_extractions WHERE clip_id NOT IN (
       SELECT clip_id FROM clip_extractions ORDER BY created_at DESC LIMIT 100
     )`,
  ).run();

  const totalJobsRow = db.prepare('SELECT COUNT(*) AS cnt FROM production_jobs').get() as { cnt?: number } | undefined;
  const totalJobs = Number(totalJobsRow?.cnt ?? 0);
  if (totalJobs >= 1000) {
    const pruneLimit = Math.max(1, totalJobs - 500);
    const oldJobs = db
      .prepare(
        `SELECT job_id, payload_json FROM production_jobs
         WHERE job_id NOT IN (SELECT job_id FROM production_jobs ORDER BY created_at DESC LIMIT 500)
         ORDER BY CASE WHEN status IN ('published', 'rejected', 'qa_failed') THEN 0 ELSE 1 END ASC, created_at ASC
         LIMIT ?`,
      )
      .all(pruneLimit) as Array<{ job_id: string; payload_json: string }>;
    const delJob = db.prepare('DELETE FROM production_jobs WHERE job_id = ?');
    for (const row of oldJobs) {
      delJob.run(row.job_id);
      try {
        const parsed = JSON.parse(row.payload_json) as { rendered_video_path?: string | null };
        const renderedPath = parsed?.rendered_video_path;
        if (renderedPath && fs.existsSync(renderedPath)) {
          fs.unlinkSync(renderedPath);
        }
      } catch {
        // ignore invalid json or unlink error
      }
    }
    db.prepare('DELETE FROM posted_history WHERE job_id NOT IN (SELECT job_id FROM production_jobs)').run();
  }
  void clipRes;

  // Clean up stale temp downloads in data/clips_tmp older than 1 hour
  const tmpClipsDir = path.resolve(DATA_DIR, 'clips_tmp');
  if (fs.existsSync(tmpClipsDir)) {
    const cutoff = Date.now() - 3_600_000;
    for (const file of fs.readdirSync(tmpClipsDir)) {
      const full = path.join(tmpClipsDir, file);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {
        // ignore
      }
    }
  }

  db.exec('PRAGMA incremental_vacuum(200);');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec('PRAGMA optimize;');

  const dbBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;

  return {
    pruned_trends: Number(resTrends.changes ?? 0),
    pruned_runs: Number(resRuns.changes ?? 0),
    pruned_events: Number(resEvents.changes ?? 0),
    pruned_perf: Number(resPerf.changes ?? 0),
    db_bytes: dbBytes,
  };
}
