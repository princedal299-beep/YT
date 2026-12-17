import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  enforceAdminRequestShield,
  getSecurityDashboardSnapshot,
  handleAdminLogin,
  handleAdminLogout,
  handleGetSession,
  requireAdmin,
  timingSafeEquals,
  unblockTargetByKey,
} from './server/auth.ts';
import {
  analyzeSafeClipPlan,
  executeSafeClipCut,
  getClipToolsAvailability,
} from './server/clipCutter.ts';
import {
  computeEngagementScore,
  getClipPlanByVideoId,
  getClipPlans,
  getDbStats,
  getNextBatchCandidates,
  getRecentScraperRuns,
  getTrendingBacklog,
  markTrendProduced,
  pruneDatabaseAndMedia,
  rebalanceTrendingBatches,
  skipTrendCandidate,
  syncPostedHistoryFromJobs,
  upsertTrendingCandidates,
} from './server/db.ts';
import {
  deconstructTrend,
  generateKidsScript,
  generateTrendingSeo,
  generateVoicePreviewWav,
  runCoppaAndOriginalityQA,
} from './server/gemini.ts';
import { renderShortVideo, transcodeUploadedVideoToMp4 } from './server/renderer.ts';
import { runTrendingScoutCycle } from './server/scraper.ts';
import { uploadShortToYouTube } from './server/youtube.ts';
import {
  assertSafeJobId,
  computeNextPublishSlotUtc,
  getBufferDepth,
  getQuotaStatus,
  getTodayUtc,
  loadChannelsConfig,
  loadCharacterBible,
  loadState,
  pickWeightedFormat,
  readGoogleFlowPack,
  saveChannelsConfig,
  saveState,
  writeGoogleFlowPack,
} from './server/store.ts';
import type {
  ChannelSource,
  ContentFormat,
  ProductionJob,
  TrendCandidate,
} from './server/types.ts';
import {
  buildFreshConceptSeed,
  evaluateConceptUniqueness,
  STORYBOOK_WORLDS,
} from './server/uniqueness.ts';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,26}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{4,32}$/;
const SAMPLE_FILENAME_RE = /^sample_[0-9]{2}_[a-z0-9_]+\.mp4$/;
const CLIP_FILENAME_RE = /^clip_[a-f0-9]{6,20}\.mp4$/;
const RENDER_FILENAME_RE = /^job_[a-f0-9]{6,20}\.(mp4|srt)$/;
const SAMPLE_VIDEOS_DIR = path.resolve(process.cwd(), 'data', 'sample_videos');
const CLIPS_VIDEOS_DIR = path.resolve(process.cwd(), 'data', 'clips');
const RENDERS_VIDEOS_DIR = path.resolve(process.cwd(), 'data', 'renders');
const VALID_FORMATS: ContentFormat[] = [
  'nursery_rhyme',
  'moral_story',
  'interactive_quiz',
  'bedtime_lullaby',
];

const PIPELINE_AUDIT_FIXES = [
  {
    id: 'fix-server-entry',
    component: 'Web Studio Server & Entrypoint',
    severity: 'resolved',
    summary: 'Created Express + Vite server (server.ts) and interactive React studio (src/main.tsx).',
  },
  {
    id: 'fix-lyria-tts-sdk',
    component: 'Audio Producer (Lyria & TTS)',
    severity: 'resolved',
    summary: 'Replaced invalid lyria-3.5 model with lyria-3-clip-preview streaming and v1beta TTS response_format.',
  },
  {
    id: 'fix-visual-omni',
    component: 'Visual Producer (Nano Banana 3 & Omni)',
    severity: 'resolved',
    summary: 'Removed deprecated response_modalities on v1 and added inline base64 + URI video output handling.',
  },
  {
    id: 'fix-qa-safety-srt',
    component: 'Assembler & COPPA QA Gatekeeper',
    severity: 'resolved',
    summary: 'Fixed punctuation bypass in blocked-term scan, SRT millisecond rollover, and Decisions null checks.',
  },
  {
    id: 'fix-oauth-scheduler',
    component: 'Publisher & 24/7 Orchestrator',
    severity: 'resolved',
    summary: 'Added OAuth token refresh persistence, SQLite WAL mode, MAX(COALESCE) slot SQL fix, and daemon error isolation.',
  },
  {
    id: 'fix-uniqueness-nocache',
    component: 'Concept Uniqueness & Fresh Visuals Engine',
    severity: 'resolved',
    summary: 'Rotates 16 storybook worlds + learning angles with automatic novelty retries and forbids reusing cached images across videos.',
  },
  {
    id: 'fix-trending-db-clips',
    component: '24/7 Trend DB, History Audit & Safe Clip Cutter',
    severity: 'resolved',
    summary: 'Added persistent SQLite trend batches (6/batch), daily posting & similarity audit, and watermark/trademark-guarded clip cutter.',
  },
];

let daemonInFlight = false;
let lastDaemonTickAt: string | null = null;
let lastDaemonError: string | null = null;

async function produceJobFromCandidate(
  candidate: TrendCandidate,
  requestedFormat?: ContentFormat,
): Promise<{
  job: ProductionJob;
  flowPack: { manifest: Record<string, unknown>; markdown: string };
}> {
  const state = loadState();
  const targetFormat: ContentFormat =
    requestedFormat && VALID_FORMATS.includes(requestedFormat)
      ? requestedFormat
      : pickWeightedFormat(state);

  const jobId = `job_${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();
  const bible = loadCharacterBible();
  const { trending_seed_keywords } = loadChannelsConfig();
  const castIds = bible.characters.map((c) => c.id);

  let conceptSeed = buildFreshConceptSeed(state.jobs, castIds);

  // Agent 2: Deconstruct trend into original brief anchored to fresh concept seed
  const brief = await deconstructTrend(
    candidate,
    targetFormat,
    state.settings.default_age_group,
    conceptSeed,
  );

  // Agent 3: Kids Scriptwriter with automatic novelty retry loop (max 3 attempts)
  let script = await generateKidsScript(
    brief,
    bible,
    state.settings.default_age_group,
    state.settings.default_language,
    conceptSeed,
  );

  let uniquenessCheck = evaluateConceptUniqueness(script, state.jobs);
  let attempt = 1;
  while (!uniquenessCheck.unique && attempt < 3) {
    attempt += 1;
    conceptSeed = buildFreshConceptSeed(state.jobs, castIds);
    script = await generateKidsScript(
      brief,
      bible,
      state.settings.default_age_group,
      state.settings.default_language,
      conceptSeed,
      uniquenessCheck.reasons,
    );
    uniquenessCheck = evaluateConceptUniqueness(script, state.jobs);
  }

  // Agent 5: Export Google Flow Studio Job Pack with per-scene fresh seeds
  const flowPack = writeGoogleFlowPack(jobId, script);

  // Agent 6: COPPA, Originality & Uniqueness QA Gatekeeper
  const qaReport = await runCoppaAndOriginalityQA(jobId, script, state.jobs);

  // Agent 7: Pre-generate Trending Kids SEO Metadata
  const publishMetadata = await generateTrendingSeo(
    script,
    brief.trending_keywords,
    trending_seed_keywords,
    state.settings.contains_synthetic_media,
    null,
  );

  let renderedVideoPath: string | null = null;
  let renderEngineUsed: ProductionJob['render_engine_used'] =
    state.settings.video_engine === 'flow_hybrid' ? 'flow_hybrid' : null;
  let renderWarning: string | undefined;

  if (qaReport.passed && state.settings.video_engine === 'gemini_omni') {
    const renderRes = await renderShortVideo(jobId, script);
    renderedVideoPath = renderRes.videoPath;
    renderEngineUsed = renderRes.engineUsed;
    renderWarning = renderRes.warning;
  }

  let status: ProductionJob['status'];
  if (!qaReport.passed) {
    status = 'qa_failed';
  } else if (state.settings.video_engine === 'flow_hybrid') {
    status = 'awaiting_flow_render';
  } else if (state.settings.human_approval_required) {
    status = 'awaiting_human_approval';
  } else {
    status = 'ready_to_publish';
  }

  const existingClipPlan = getClipPlanByVideoId(candidate.video_id);

  const job: ProductionJob = {
    job_id: jobId,
    source_video_id: candidate.video_id,
    source_title: candidate.title,
    status,
    brief,
    script,
    flow_pack_dir: flowPack.packDir,
    flow_renders_received:
      state.settings.video_engine === 'flow_hybrid' ? 0 : script.scenes.length,
    qa_report: qaReport,
    publish_metadata: publishMetadata,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: qaReport.passed ? renderWarning ?? null : qaReport.reasons.join('; '),
    clip_plan: existingClipPlan,
    rendered_video_path: renderedVideoPath,
    render_engine_used: renderEngineUsed,
    upload_mode: null,
    created_at: now,
    updated_at: new Date().toISOString(),
  };

  const storedCand = state.candidates.find((c) => c.video_id === candidate.video_id);
  if (storedCand) {
    storedCand.processed = true;
    storedCand.queue_status = 'produced';
    storedCand.produced_job_id = jobId;
  }

  state.jobs.unshift(job);
  state.jobs = state.jobs.slice(0, 150);
  saveState(state);

  markTrendProduced(candidate.video_id, jobId);
  rebalanceTrendingBatches(state.settings.videos_per_day || 6);
  syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);

  return {
    job,
    flowPack: { manifest: flowPack.manifest, markdown: flowPack.markdown },
  };
}

async function runBatchProduction(requestedCount?: number): Promise<{
  produced: ProductionJob[];
  failed: Array<{ video_id: string; title: string; error: string }>;
}> {
  const state = loadState();
  const dailyGoal = Math.max(1, Math.min(12, state.settings.videos_per_day || 6));
  const count = Math.max(1, Math.min(12, requestedCount ?? dailyGoal));

  if (state.candidates.length > 0) {
    upsertTrendingCandidates(state.candidates);
    rebalanceTrendingBatches(dailyGoal);
  }

  const batchCandidates = getNextBatchCandidates(count);
  const produced: ProductionJob[] = [];
  const failed: Array<{ video_id: string; title: string; error: string }> = [];

  for (const cand of batchCandidates) {
    try {
      const res = await produceJobFromCandidate(cand);
      produced.push(res.job);
    } catch (err) {
      failed.push({
        video_id: cand.video_id,
        title: cand.title,
        error: err instanceof Error ? err.message : 'Batch item production failed',
      });
    }
  }

  return { produced, failed };
}

async function publishReadyJob(
  requestedJobId?: string,
  options?: { mode?: 'schedule' | 'publish_now'; publishAt?: string },
): Promise<{
  job: ProductionJob;
  quota: ReturnType<typeof getQuotaStatus>;
  next_slot_utc: string;
}> {
  const state = loadState();
  const readyJobs = state.jobs
    .filter((j) => j.status === 'ready_to_publish')
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  const job = requestedJobId
    ? readyJobs.find((j) => j.job_id === requestedJobId)
    : readyJobs[0];

  if (!job) {
    const err = new Error('No READY_TO_PUBLISH Shorts in the buffer queue.');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const quota = getQuotaStatus(state);
  if (quota.remaining_units < 1600) {
    const err = new Error(
      `Daily YouTube API quota budget reached (${quota.used_units}/${quota.daily_limit} units).`,
    );
    (err as Error & { statusCode?: number }).statusCode = 429;
    throw err;
  }

  let publishAt: string | null = null;
  const resolvedMode =
    options?.mode ?? (state.settings.use_pre_scheduled_publish_at ? 'schedule' : 'publish_now');

  if (resolvedMode === 'schedule') {
    if (options?.publishAt) {
      const parsedMs = Date.parse(options.publishAt);
      if (Number.isNaN(parsedMs) || parsedMs <= Date.now() + 60_000) {
        const err = new Error('Scheduled time must be a valid date/time at least 1 minute in the future.');
        (err as Error & { statusCode?: number }).statusCode = 400;
        throw err;
      }
      publishAt = new Date(parsedMs).toISOString();
    } else {
      publishAt = computeNextPublishSlotUtc(state);
    }
  }

  // Ensure a rendered MP4 exists before attempting live upload
  if (!job.rendered_video_path && job.script) {
    const renderRes = await renderShortVideo(job.job_id, job.script);
    job.rendered_video_path = renderRes.videoPath;
    job.render_engine_used = renderRes.engineUsed;
  }

  const uploadRes = await uploadShortToYouTube(
    job,
    publishAt,
    state.settings.default_language || 'en',
  );

  job.youtube_video_id = uploadRes.youtubeVideoId;
  job.upload_mode = uploadRes.uploadMode;
  if (publishAt) {
    job.scheduled_publish_at = publishAt;
    job.status = 'scheduled';
  } else {
    job.published_at = new Date().toISOString();
    job.status = 'published';
  }
  if (job.publish_metadata) {
    job.publish_metadata.publish_at_utc = publishAt;
  }
  job.updated_at = new Date().toISOString();

  const today = getTodayUtc();
  state.quota_by_date[today] = (state.quota_by_date[today] ?? 0) + 1600;
  saveState(state);
  syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);

  return {
    job,
    quota: getQuotaStatus(state),
    next_slot_utc: computeNextPublishSlotUtc(state),
  };
}

async function runAutonomousTick(
  triggerType: 'daemon_24x7' | 'manual' | 'cron',
): Promise<{
  skipped: boolean;
  reason?: string;
  videos_scanned?: number;
  new_trends_saved?: number;
  batch_produced_count?: number;
  auto_published_count?: number;
}> {
  if (daemonInFlight) {
    return { skipped: true, reason: 'Autonomous cycle already running.' };
  }
  daemonInFlight = true;
  try {
    const scoutRes = await runTrendingScoutCycle(triggerType);
    const state = loadState();
    let producedCount = 0;
    let publishedCount = 0;

    if (state.settings.auto_produce_enabled && process.env.GEMINI_API_KEY?.trim()) {
      const todayUtc = getTodayUtc();
      const todayCount = state.jobs.filter(
        (j) =>
          j.status !== 'rejected' &&
          (j.scheduled_publish_at ?? j.published_at ?? j.created_at).startsWith(todayUtc),
      ).length;
      const dailyGoal = Math.max(1, state.settings.videos_per_day || 6);
      const bufferDepth = getBufferDepth(state);
      const neededToday = Math.max(0, dailyGoal - todayCount);
      const bufferRoom = Math.max(0, state.settings.target_buffer_size - bufferDepth);
      const toProduce = Math.min(neededToday > 0 ? neededToday : bufferRoom, dailyGoal);

      if (toProduce > 0) {
        const batchRes = await runBatchProduction(toProduce);
        producedCount = batchRes.produced.length;
      }
    }

    // Auto-schedule / upload ready Shorts when human approval gate is disabled
    const latestState = loadState();
    if (!latestState.settings.human_approval_required) {
      const dailyGoal = Math.max(1, latestState.settings.videos_per_day || 6);
      const readyList = latestState.jobs.filter((j) => j.status === 'ready_to_publish');
      for (const rj of readyList.slice(0, dailyGoal)) {
        try {
          await publishReadyJob(rj.job_id);
          publishedCount += 1;
        } catch {
          break;
        }
      }
    }

    lastDaemonTickAt = new Date().toISOString();
    lastDaemonError = null;
    pruneDatabaseAndMedia();
    return {
      skipped: false,
      videos_scanned: scoutRes.run.videos_scanned,
      new_trends_saved: scoutRes.run.new_trends_saved,
      batch_produced_count: producedCount,
      auto_published_count: publishedCount,
    };
  } catch (err) {
    lastDaemonTickAt = new Date().toISOString();
    lastDaemonError = err instanceof Error ? err.message : 'Autonomous cycle error';
    throw err;
  } finally {
    daemonInFlight = false;
  }
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    next();
  });

  // Immediate IP, email & fingerprint shield against aggressive login & admin-panel floods
  app.use(enforceAdminRequestShield);

  // Strict Admin RBAC + CSRF Guardrails on all API endpoints
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const publicPaths = new Set(['/health', '/auth/session', '/auth/login', '/auth/logout', '/cron/tick']);
    if (publicPaths.has(req.path)) {
      next();
      return;
    }
    requireAdmin(req, res, next);
  });

  // Seed SQLite DB from existing studio_state.json once & prune bounded retention on boot
  const bootState = loadState();
  if (bootState.candidates.length > 0) {
    upsertTrendingCandidates(bootState.candidates);
    rebalanceTrendingBatches(bootState.settings.videos_per_day || 6);
  }
  syncPostedHistoryFromJobs(bootState.jobs, bootState.settings.videos_per_day || 6);
  pruneDatabaseAndMedia();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.get('/api/auth/session', handleGetSession);
  app.post('/api/auth/login', handleAdminLogin);
  app.post('/api/auth/logout', handleAdminLogout);

  app.post('/api/security/unblock', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const targetKey = typeof body.target_key === 'string' ? body.target_key.trim() : '';
    if (!/^(ip|email|fingerprint):[^\s]{1,200}$/.test(targetKey)) {
      res.status(400).json({ error: 'Invalid target_key format.' });
      return;
    }
    unblockTargetByKey(targetKey);
    res.json({ ok: true, ...getSecurityDashboardSnapshot() });
  });

  app.get('/api/media/sample/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename ?? '').trim();
    if (!SAMPLE_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid sample video filename.' });
      return;
    }
    const target = path.resolve(SAMPLE_VIDEOS_DIR, filename);
    const rel = path.relative(SAMPLE_VIDEOS_DIR, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Sample video not found.' });
      return;
    }
    res.type('video/mp4');
    res.sendFile(target);
  });

  app.get('/api/media/clip/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename ?? '').trim();
    if (!CLIP_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid clip video filename.' });
      return;
    }
    const target = path.resolve(CLIPS_VIDEOS_DIR, filename);
    const rel = path.relative(CLIPS_VIDEOS_DIR, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Cut clip video not found.' });
      return;
    }
    res.type('video/mp4');
    res.sendFile(target);
  });

  app.get('/api/media/render/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename ?? '').trim();
    if (!RENDER_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid rendered media filename.' });
      return;
    }
    const target = path.resolve(RENDERS_VIDEOS_DIR, filename);
    const rel = path.relative(RENDERS_VIDEOS_DIR, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Rendered media file not found.' });
      return;
    }
    res.type(filename.endsWith('.srt') ? 'text/plain; charset=utf-8' : 'video/mp4');
    res.sendFile(target);
  });

  app.get('/api/state', async (_req: Request, res: Response) => {
    try {
      const state = loadState();
      const { channels, trending_seed_keywords } = loadChannelsConfig();
      const characterBible = loadCharacterBible();
      const quota = getQuotaStatus(state);
      const bufferDepth = getBufferDepth(state);
      const nextSlotUtc = computeNextPublishSlotUtc(state);
      const dailyGoal = Math.max(1, state.settings.videos_per_day || 6);

      const usedWorlds = Array.from(
        new Set(state.jobs.map((j) => j.script?.unique_world).filter((w): w is string => Boolean(w))),
      );
      const postedHistory = syncPostedHistoryFromJobs(state.jobs, dailyGoal);
      const trendingBacklog = getTrendingBacklog(120);
      const dbStats = getDbStats();
      const scraperRuns = getRecentScraperRuns(15);
      const clipPlans = getClipPlans(20);
      const clipTools = await getClipToolsAvailability();

      const intervalMs = Math.max(5, state.settings.scout_interval_minutes) * 60_000;
      const nextTickAt =
        state.settings.autonomous_scraper_enabled && lastDaemonTickAt
          ? new Date(Date.parse(lastDaemonTickAt) + intervalMs).toISOString()
          : null;

      const enrichedJobs = [...state.jobs]
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .map((j) => {
          const renderMp4 = `${j.job_id}.mp4`;
          const hasRender =
            RENDER_FILENAME_RE.test(renderMp4) &&
            fs.existsSync(path.resolve(RENDERS_VIDEOS_DIR, renderMp4));
          return {
            ...j,
            rendered_video_url: hasRender ? `/api/media/render/${renderMp4}` : null,
            sample_video_url: null,
          };
        });

      res.json({
        channels,
        trending_seed_keywords,
        character_bible: characterBible,
        settings: state.settings,
        candidates: trendingBacklog.length > 0 ? trendingBacklog : state.candidates,
        jobs: enrichedJobs,
        format_weights: state.format_weights,
        quota,
        buffer_depth: bufferDepth,
        next_slot_utc: nextSlotUtc,
        performance: state.performance.slice(-20).reverse(),
        last_scouted_at: state.last_scouted_at,
        audit_fixes: PIPELINE_AUDIT_FIXES,
        uniqueness_stats: {
          total_worlds_bank: STORYBOOK_WORLDS.length,
          unique_worlds_used: usedWorlds.length,
          recent_worlds: usedWorlds.slice(0, 8),
          cached_frame_reuse_allowed: false,
        },
        db_stats: dbStats,
        scraper_runs: scraperRuns,
        posted_history: postedHistory,
        clip_plans: clipPlans,
        clip_tools: clipTools,
        daemon: {
          enabled: state.settings.autonomous_scraper_enabled,
          auto_produce_enabled: state.settings.auto_produce_enabled,
          running: daemonInFlight,
          interval_minutes: state.settings.scout_interval_minutes,
          last_tick_at: lastDaemonTickAt,
          next_tick_at: nextTickAt,
          last_error: lastDaemonError,
        },
        security: {
          rbac_enforced: true,
          role_required: 'admin',
          csrf_protected: true,
          http_only_session: true,
          rate_limit_login: '3 failed attempts -> IP & email blocked (24h)',
          panel_flood_guard: '25 req/min or 5 denials -> immediate IP & email block',
          cron_token_set: Boolean(process.env.CRON_AUTH_TOKEN?.trim()),
          ...getSecurityDashboardSnapshot(),
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load pipeline state.',
      });
    }
  });

  app.post('/api/settings', (req: Request, res: Response) => {
    try {
      const state = loadState();
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      if (typeof body.publish_interval_hours === 'number' && Number.isFinite(body.publish_interval_hours)) {
        state.settings.publish_interval_hours = Math.max(
          1,
          Math.min(24, Math.round(body.publish_interval_hours)),
        );
        state.settings.videos_per_day = Math.floor(24 / state.settings.publish_interval_hours);
      }
      if (typeof body.videos_per_day === 'number' && Number.isFinite(body.videos_per_day)) {
        state.settings.videos_per_day = Math.max(1, Math.min(24, Math.round(body.videos_per_day)));
      }
      if (typeof body.target_buffer_size === 'number' && Number.isFinite(body.target_buffer_size)) {
        state.settings.target_buffer_size = Math.max(
          4,
          Math.min(72, Math.round(body.target_buffer_size)),
        );
      }
      if (typeof body.scout_interval_minutes === 'number' && Number.isFinite(body.scout_interval_minutes)) {
        state.settings.scout_interval_minutes = Math.max(
          5,
          Math.min(240, Math.round(body.scout_interval_minutes)),
        );
      }
      if (typeof body.autonomous_scraper_enabled === 'boolean') {
        state.settings.autonomous_scraper_enabled = body.autonomous_scraper_enabled;
      }
      if (typeof body.auto_produce_enabled === 'boolean') {
        state.settings.auto_produce_enabled = body.auto_produce_enabled;
      }
      if (body.video_engine === 'gemini_omni' || body.video_engine === 'flow_hybrid') {
        state.settings.video_engine = body.video_engine;
      }
      if (typeof body.human_approval_required === 'boolean') {
        state.settings.human_approval_required = body.human_approval_required;
      }
      if (typeof body.use_pre_scheduled_publish_at === 'boolean') {
        state.settings.use_pre_scheduled_publish_at = body.use_pre_scheduled_publish_at;
      }
      if (typeof body.youtube_daily_quota_limit === 'number' && Number.isFinite(body.youtube_daily_quota_limit)) {
        state.settings.youtube_daily_quota_limit = Math.max(
          1600,
          Math.min(200000, Math.round(body.youtube_daily_quota_limit)),
        );
      }
      saveState(state);
      rebalanceTrendingBatches(state.settings.videos_per_day || 6);
      res.json({ settings: state.settings, quota: getQuotaStatus(state) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid settings payload.' });
    }
  });

  app.post('/api/channels', (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const channelId = String(body.channel_id ?? '').trim();
      const name = String(body.name ?? '').trim();
      const category = String(body.category ?? 'nursery_rhymes').trim();
      const priority = Math.max(0.1, Math.min(2.0, Number(body.priority) || 0.9));
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

      if (!CHANNEL_ID_RE.test(channelId)) {
        res.status(400).json({
          error: 'Channel ID must be a valid YouTube UC channel identifier (e.g. UCbCmjCuTUZos6Inko4u57UQ).',
        });
        return;
      }

      const { channels, trending_seed_keywords } = loadChannelsConfig();
      const existing = channels.find((c) => c.channel_id === channelId);
      if (existing) {
        if (name) existing.name = name;
        if (category) existing.category = category;
        existing.priority = priority;
        existing.enabled = enabled;
      } else {
        if (!name) {
          res.status(400).json({ error: 'Channel name is required.' });
          return;
        }
        channels.push({ name, channel_id: channelId, category, priority, enabled });
      }
      saveChannelsConfig(channels, trending_seed_keywords);
      res.json({ channels });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save channel.' });
    }
  });

  app.delete('/api/channels/:channelId', (req: Request, res: Response) => {
    try {
      const channelId = String(req.params.channelId ?? '').trim();
      if (!CHANNEL_ID_RE.test(channelId)) {
        res.status(400).json({ error: 'Invalid channel ID.' });
        return;
      }
      const { channels, trending_seed_keywords } = loadChannelsConfig();
      const next = channels.filter((c) => c.channel_id !== channelId);
      saveChannelsConfig(next, trending_seed_keywords);
      res.json({ channels: next });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to remove channel.' });
    }
  });

  app.post('/api/scout', async (_req: Request, res: Response) => {
    try {
      const result = await runTrendingScoutCycle('manual');
      lastDaemonTickAt = new Date().toISOString();
      res.json({
        total_seen: result.run.videos_scanned,
        newly_added: result.run.new_trends_saved,
        enriched_with_stats: result.run.enriched_with_stats,
        warnings: result.run.warnings,
        candidates: result.candidates,
        last_scouted_at: result.run.finished_at,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scout cycle failed.' });
    }
  });

  app.post('/api/agent/run-now', async (_req: Request, res: Response) => {
    try {
      const result = await runAutonomousTick('manual');
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Autonomous agent run failed.',
      });
    }
  });

  app.post('/api/cron/tick', async (req: Request, res: Response) => {
    const expectedToken = process.env.CRON_AUTH_TOKEN?.trim();
    if (!expectedToken && process.env.NODE_ENV === 'production') {
      res.status(503).json({ error: 'CRON_AUTH_TOKEN is required in production.' });
      return;
    }
    if (expectedToken) {
      const authHeader = String(req.headers.authorization ?? '');
      const headerToken = String(req.headers['x-cron-token'] ?? '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (
        !timingSafeEquals(bearer, expectedToken) &&
        !timingSafeEquals(headerToken, expectedToken)
      ) {
        res.status(401).json({ error: 'Invalid cron authorization token.' });
        return;
      }
    }
    try {
      const result = await runAutonomousTick('cron');
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Cron tick failed.' });
    }
  });

  app.post('/api/candidates', (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const title = String(body.title ?? '').trim();
      const channelName = String(body.channel_name ?? 'Reference Kids Channel').trim();
      const rawUrl = String(body.url ?? '').trim();
      const category = String(body.category ?? 'nursery_rhymes').trim();
      const viewCount = Math.max(0, Math.round(Number(body.view_count) || 0));
      const likeCount = Math.max(0, Math.round(Number(body.like_count) || 0));

      if (!title) {
        res.status(400).json({ error: 'Reference clip title is required.' });
        return;
      }

      let safeUrl = 'https://www.youtube.com/shorts';
      let extractedId = `ref_${crypto.randomBytes(4).toString('hex')}`;
      if (rawUrl) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          res.status(400).json({ error: 'Please enter a valid YouTube URL.' });
          return;
        }
        const host = parsedUrl.hostname.toLowerCase();
        if (
          parsedUrl.protocol !== 'https:' ||
          (host !== 'www.youtube.com' &&
            host !== 'youtube.com' &&
            host !== 'm.youtube.com' &&
            host !== 'youtu.be')
        ) {
          res.status(400).json({ error: 'Only https:// YouTube URLs are permitted.' });
          return;
        }
        safeUrl = parsedUrl.toString();
        const match = rawUrl.match(/(?:shorts\/|v=|youtu\.be\/)([A-Za-z0-9_-]{6,20})/);
        if (match) extractedId = match[1];
      }

      const state = loadState();
      const candidate: TrendCandidate = {
        video_id: extractedId,
        channel_id: 'manual_reference',
        channel_name: channelName,
        title: title.slice(0, 140),
        description: String(body.description ?? '').trim().slice(0, 600),
        published_at: new Date().toISOString(),
        url: safeUrl,
        duration_seconds: 35,
        view_count: viewCount,
        like_count: likeCount,
        velocity_score: 950,
        engagement_score: computeEngagementScore({
          view_count: viewCount,
          like_count: likeCount,
          velocity_score: 950,
          is_short: true,
        }),
        category,
        is_short: true,
        processed: false,
        discovered_at: new Date().toISOString(),
        source_method: 'manual',
        queue_status: 'queued',
      };

      upsertTrendingCandidates([candidate]);
      rebalanceTrendingBatches(state.settings.videos_per_day || 6);
      state.candidates = getTrendingBacklog(80);
      saveState(state);
      res.json({ candidate, candidates: state.candidates });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add reference clip.' });
    }
  });

  app.post('/api/candidates/:videoId/skip', (req: Request, res: Response) => {
    try {
      const videoId = String(req.params.videoId ?? '').trim();
      if (!/^[A-Za-z0-9_-]{4,32}$/.test(videoId)) {
        res.status(400).json({ error: 'Invalid video ID.' });
        return;
      }
      const state = loadState();
      skipTrendCandidate(videoId);
      rebalanceTrendingBatches(state.settings.videos_per_day || 6);
      state.candidates = getTrendingBacklog(80);
      saveState(state);
      res.json({ ok: true, candidates: state.candidates });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to skip trend.' });
    }
  });

  app.post('/api/clips/analyze', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const videoId = String(body.video_id ?? '').trim();
      if (!VIDEO_ID_RE.test(videoId)) {
        res.status(400).json({ error: 'Invalid video_id format.' });
        return;
      }
      const backlog = getTrendingBacklog(120);
      const state = loadState();
      const candidate =
        backlog.find((c) => c.video_id === videoId) ??
        state.candidates.find((c) => c.video_id === videoId);
      if (!candidate) {
        res.status(404).json({ error: 'Trending video candidate not found.' });
        return;
      }
      const plan = await analyzeSafeClipPlan(candidate);
      res.json({ plan });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Safe clip analysis failed.',
      });
    }
  });

  app.post('/api/clips/cut', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const videoId = String(body.video_id ?? '').trim();
      if (!VIDEO_ID_RE.test(videoId)) {
        res.status(400).json({ error: 'Invalid video_id format.' });
        return;
      }
      const allowOverride = Boolean(body.allow_high_risk_override);
      const backlog = getTrendingBacklog(120);
      const state = loadState();
      const candidate =
        backlog.find((c) => c.video_id === videoId) ??
        state.candidates.find((c) => c.video_id === videoId);
      if (!candidate) {
        res.status(404).json({ error: 'Trending video candidate not found.' });
        return;
      }
      let plan = getClipPlanByVideoId(videoId);
      if (!plan) {
        plan = await analyzeSafeClipPlan(candidate);
      }
      const updated = await executeSafeClipCut(plan, candidate.url, allowOverride);
      res.json({ plan: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Safe clip cut execution failed.',
      });
    }
  });

  app.post('/api/jobs/produce', async (req: Request, res: Response) => {
    try {
      const state = loadState();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const requestedVideoId = typeof body.video_id === 'string' ? body.video_id.trim() : '';
      const customTheme = typeof body.custom_theme === 'string' ? body.custom_theme.trim() : '';
      const requestedFormat = body.target_format as ContentFormat | undefined;

      const backlog = getTrendingBacklog(120);
      const pool = backlog.length > 0 ? backlog : state.candidates;

      let candidate: TrendCandidate | undefined;
      if (requestedVideoId) {
        candidate = pool.find((c) => c.video_id === requestedVideoId);
      } else if (!customTheme) {
        candidate = pool.find((c) => !c.processed && c.queue_status !== 'skipped') ?? pool[0];
      }

      if (!candidate) {
        const themeTitle = customTheme || 'Rainbow Fruit Counting & Sharing Rhyme';
        candidate = {
          video_id: `custom_${crypto.randomBytes(4).toString('hex')}`,
          channel_id: 'custom_studio',
          channel_name: 'Studio Creative Brief',
          title: themeTitle,
          description: `Original kids short concept: ${themeTitle}`,
          published_at: new Date().toISOString(),
          url: 'https://www.youtube.com/shorts',
          duration_seconds: 30,
          view_count: 0,
          like_count: 0,
          velocity_score: 100,
          engagement_score: 100,
          category: requestedFormat ?? 'nursery_rhyme',
          is_short: true,
          processed: false,
          discovered_at: new Date().toISOString(),
          source_method: 'manual',
          queue_status: 'queued',
        };
        upsertTrendingCandidates([candidate]);
      }

      const result = await produceJobFromCandidate(candidate, requestedFormat);
      res.json({ job: result.job, flow_pack: result.flowPack });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Production pipeline failed.',
      });
    }
  });

  app.post('/api/jobs/produce-batch', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const count = typeof body.count === 'number' ? body.count : undefined;
      const result = await runBatchProduction(count);
      if (result.produced.length === 0 && result.failed.length === 0) {
        res.status(400).json({
          error: 'No queued trending ideas left in the database. Run the Trend Scraper first.',
        });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Batch production failed.',
      });
    }
  });

  app.get('/api/jobs/:jobId/flow-pack', (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job or storyboard script not found.' });
        return;
      }
      let pack = readGoogleFlowPack(jobId);
      if (!pack) {
        const created = writeGoogleFlowPack(jobId, job.script);
        pack = { manifest: created.manifest, markdown: created.markdown };
      }
      res.json(pack);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load Flow pack.' });
    }
  });

  app.post('/api/jobs/:jobId/flow-complete', (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      job.flow_renders_received = job.script.scenes.length;
      if (job.qa_report && !job.qa_report.passed) {
        job.status = 'qa_failed';
      } else if (state.settings.human_approval_required) {
        job.status = 'awaiting_human_approval';
      } else {
        job.status = 'ready_to_publish';
      }
      job.updated_at = new Date().toISOString();
      saveState(state);
      syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to mark Flow renders ready.' });
    }
  });

  app.post('/api/jobs/:jobId/audio', async (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job script not found.' });
        return;
      }
      const audio = await generateVoicePreviewWav(job.script);
      res.json(audio);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to synthesize voice narration.',
      });
    }
  });

  app.post('/api/jobs/:jobId/qa', async (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job script not found.' });
        return;
      }
      const otherJobs = state.jobs.filter((j) => j.job_id !== job.job_id);
      const qaReport = await runCoppaAndOriginalityQA(jobId, job.script, otherJobs);
      job.qa_report = qaReport;
      job.error_message = qaReport.passed ? null : qaReport.reasons.join('; ');
      if (!qaReport.passed) {
        job.status = 'qa_failed';
      } else if (job.status === 'qa_failed') {
        job.status = state.settings.human_approval_required
          ? 'awaiting_human_approval'
          : 'ready_to_publish';
      }
      job.updated_at = new Date().toISOString();
      saveState(state);
      syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);
      res.json({ job, qa_report: qaReport });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run COPPA QA check.',
      });
    }
  });

  app.post('/api/jobs/:jobId/seo', async (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job script not found.' });
        return;
      }
      const { trending_seed_keywords } = loadChannelsConfig();
      const metadata = await generateTrendingSeo(
        job.script,
        job.brief?.trending_keywords ?? [],
        trending_seed_keywords,
        state.settings.contains_synthetic_media,
        job.scheduled_publish_at,
      );
      job.publish_metadata = metadata;
      job.updated_at = new Date().toISOString();
      saveState(state);
      res.json({ job, publish_metadata: metadata });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to refresh SEO metadata.',
      });
    }
  });

  app.post('/api/jobs/:jobId/approve', (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      if (job.qa_report && !job.qa_report.passed) {
        res.status(400).json({ error: 'Cannot approve a job that failed COPPA/Originality QA.' });
        return;
      }
      job.status = 'ready_to_publish';
      job.updated_at = new Date().toISOString();
      saveState(state);
      syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Approval failed.' });
    }
  });

  app.post('/api/jobs/:jobId/reject', (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      job.status = 'rejected';
      job.updated_at = new Date().toISOString();
      saveState(state);
      syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);
      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rejection failed.' });
    }
  });

  app.post('/api/jobs/:jobId/render', async (req: Request, res: Response) => {
    try {
      const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
      const state = loadState();
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job script not found.' });
        return;
      }
      const renderRes = await renderShortVideo(jobId, job.script, job);
      job.rendered_video_path = renderRes.videoPath;
      job.render_engine_used = renderRes.engineUsed;
      job.flow_renders_received = job.script.scenes.length;
      if (job.status === 'awaiting_flow_render') {
        job.status = state.settings.human_approval_required
          ? 'awaiting_human_approval'
          : 'ready_to_publish';
      }
      if (renderRes.warning) {
        job.error_message = renderRes.warning;
      } else {
        job.error_message = null;
      }
      job.updated_at = new Date().toISOString();
      saveState(state);
      res.json({ job, render: renderRes });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Video render failed.',
      });
    }
  });

  app.post(
    '/api/jobs/:jobId/upload-render',
    express.raw({ type: ['video/mp4', 'video/webm', 'application/octet-stream'], limit: '120mb' }),
    async (req: Request, res: Response) => {
      try {
        const jobId = assertSafeJobId(String(req.params.jobId ?? ''));
        const videoBuf = req.body;
        if (!Buffer.isBuffer(videoBuf) || videoBuf.byteLength < 1024) {
          res.status(400).json({ error: 'Uploaded 3D video payload is empty or invalid.' });
          return;
        }
        const isMp4 = videoBuf.subarray(4, 8).toString('ascii') === 'ftyp';
        const isWebm =
          videoBuf[0] === 0x1a &&
          videoBuf[1] === 0x45 &&
          videoBuf[2] === 0xdf &&
          videoBuf[3] === 0xa3;
        if (!isMp4 && !isWebm) {
          res.status(400).json({ error: 'Uploaded render must be a valid MP4 or WebM video.' });
          return;
        }

        const state = loadState();
        const job = state.jobs.find((j) => j.job_id === jobId);
        if (!job) {
          res.status(404).json({ error: 'Job not found.' });
          return;
        }

        const videoPath = await transcodeUploadedVideoToMp4(jobId, videoBuf, isWebm);
        job.rendered_video_path = videoPath;
        job.render_engine_used = 'threejs_3d';
        job.flow_renders_received = job.script?.scenes.length ?? 1;
        if (job.status === 'awaiting_flow_render') {
          job.status = state.settings.human_approval_required
            ? 'awaiting_human_approval'
            : 'ready_to_publish';
        }
        job.error_message = null;
        job.updated_at = new Date().toISOString();
        saveState(state);

        res.json({
          job: {
            ...job,
            rendered_video_url: `/api/media/render/${job.job_id}.mp4`,
          },
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to save 3D render.',
        });
      }
    },
  );

  app.post('/api/jobs/publish-next', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const requestedJobId = typeof body.job_id === 'string' ? body.job_id.trim() : undefined;
      const mode =
        body.mode === 'schedule' || body.mode === 'publish_now' ? body.mode : undefined;
      const publishAt = typeof body.publish_at === 'string' ? body.publish_at.trim() : undefined;
      const result = await publishReadyJob(requestedJobId, { mode, publishAt });
      res.json(result);
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || 500;
      res.status(code).json({ error: err instanceof Error ? err.message : 'Publishing failed.' });
    }
  });

  app.post(
    '/api/jobs/upload-custom',
    express.raw({ type: ['video/mp4', 'application/octet-stream'], limit: '120mb' }),
    async (req: Request, res: Response) => {
      try {
        const videoBuf = req.body;
        if (!Buffer.isBuffer(videoBuf) || videoBuf.byteLength < 1024) {
          res.status(400).json({ error: 'Please upload a valid MP4 video file.' });
          return;
        }
        if (videoBuf.subarray(4, 8).toString('ascii') !== 'ftyp') {
          res.status(400).json({ error: 'Uploaded file is not a valid MP4 container (missing ftyp).' });
          return;
        }

        const title = String(req.query.title ?? '').trim().slice(0, 100);
        if (!title) {
          res.status(400).json({ error: 'Video title is required.' });
          return;
        }

        const description = String(req.query.description ?? '').trim().slice(0, 2000);
        const rawFmt = String(req.query.content_format ?? 'nursery_rhyme') as ContentFormat;
        const contentFormat = VALID_FORMATS.includes(rawFmt) ? rawFmt : 'nursery_rhyme';
        const mode =
          req.query.mode === 'schedule' || req.query.mode === 'publish_now'
            ? req.query.mode
            : 'queue_only';
        const publishAt =
          typeof req.query.publish_at === 'string' ? req.query.publish_at.trim() : undefined;

        const jobId = `job_${crypto.randomBytes(5).toString('hex')}`;
        const now = new Date().toISOString();
        fs.mkdirSync(RENDERS_VIDEOS_DIR, { recursive: true });
        const mp4Path = path.resolve(RENDERS_VIDEOS_DIR, `${jobId}.mp4`);
        fs.writeFileSync(mp4Path, videoBuf);
        const relPath = path.relative(process.cwd(), mp4Path);

        const state = loadState();
        const hashtags = ['#Shorts', '#KikiMooTv', '#KidsSongs'];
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
            content_format: contentFormat,
            age_group: state.settings.default_age_group,
            language: state.settings.default_language,
            hook_line: title,
            moral_or_learning_goal: description || title,
            music_prompt: 'Custom admin-uploaded audio',
            bpm: 120,
            total_target_seconds: 30,
            scenes: [],
            full_narration_text: description || title,
            unique_world: 'Custom Admin Upload',
            learning_angle: contentFormat.replace(/_/g, ' '),
            visual_mood: 'Admin uploaded MP4',
            concept_fingerprint: crypto.createHash('sha256').update(videoBuf).digest('hex').slice(0, 16),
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
            title: title.includes('#Shorts') ? title : `${title} #Shorts`.slice(0, 100),
            description: `${description || title}\n\n${hashtags.join(' ')}`,
            tags: ['kids shorts', 'kikimootv', contentFormat.replace(/_/g, ' ')],
            hashtags,
            self_declared_made_for_kids: true,
            contains_synthetic_media: false,
            publish_at_utc: null,
          },
          youtube_video_id: null,
          scheduled_publish_at: null,
          published_at: null,
          error_message: null,
          rendered_video_path: relPath,
          render_engine_used: null,
          upload_mode: null,
          created_at: now,
          updated_at: now,
        };

        state.jobs.unshift(job);
        state.jobs = state.jobs.slice(0, 150);
        saveState(state);
        syncPostedHistoryFromJobs(state.jobs, state.settings.videos_per_day || 6);

        if (mode === 'schedule' || mode === 'publish_now') {
          const pubRes = await publishReadyJob(jobId, { mode, publishAt });
          res.json(pubRes);
          return;
        }

        res.json({ job });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode || 500;
        res.status(code).json({ error: err instanceof Error ? err.message : 'Custom upload failed.' });
      }
    },
  );

  app.post('/api/analytics/tune', (req: Request, res: Response) => {
    try {
      const state = loadState();
      const body = req.body as Record<string, unknown>;
      const jobId = assertSafeJobId(String(body.job_id ?? ''));
      const job = state.jobs.find((j) => j.job_id === jobId);
      if (!job || !job.script) {
        res.status(404).json({ error: 'Job not found for analytics tuning.' });
        return;
      }

      const views = Math.max(0, Math.round(Number(body.views) || 0));
      const likes = Math.max(0, Math.round(Number(body.likes) || 0));
      const avgViewPct = Math.max(0, Math.min(200, Number(body.avg_view_percentage) || 85));
      const viewedRate = Math.max(0, Math.min(100, Number(body.viewed_vs_swiped_rate) || 60));

      const fmt = job.script.content_format;
      const currentWeight = state.format_weights[fmt] ?? 1.0;
      const retentionSignal = (avgViewPct - 85) / 100;
      const swipeSignal = (viewedRate - 60) / 100;
      const updatedWeight = Math.max(
        0.2,
        Math.min(5.0, Number((currentWeight + (retentionSignal + swipeSignal) * 0.25).toFixed(3))),
      );

      state.format_weights[fmt] = updatedWeight;
      state.performance.push({
        id: `perf_${crypto.randomBytes(4).toString('hex')}`,
        youtube_video_id: job.youtube_video_id ?? `draft_${job.job_id.slice(-6)}`,
        job_id: job.job_id,
        content_format: fmt,
        views,
        likes,
        avg_view_percentage: avgViewPct,
        viewed_vs_swiped_rate: viewedRate,
        captured_at: new Date().toISOString(),
      });
      saveState(state);

      res.json({
        content_format: fmt,
        updated_weight: updatedWeight,
        format_weights: state.format_weights,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Analytics tuning failed.' });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  // 24/7 Autonomous Scraper & Batch Scheduler Loop
  const checkAutonomousDaemon = async () => {
    const state = loadState();
    if (!state.settings.autonomous_scraper_enabled) return;
    const intervalMs = Math.max(5, state.settings.scout_interval_minutes || 30) * 60_000;
    const lastMs = lastDaemonTickAt ? Date.parse(lastDaemonTickAt) : 0;
    if (!lastMs || Date.now() - lastMs >= intervalMs) {
      try {
        await runAutonomousTick('daemon_24x7');
      } catch (err) {
        console.error('[24/7 Daemon] Cycle warning:', err instanceof Error ? err.message : err);
      }
    }
  };

  setTimeout(() => {
    void checkAutonomousDaemon();
  }, 8000);
  setInterval(() => {
    void checkAutonomousDaemon();
  }, 60_000);

  const port = Number(process.env.PORT) || 3000;
  const host =
    process.env.HOST?.trim() || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  app.listen(port, host, () => {
    console.log(`KikiMooTv Kids Pipeline Studio listening on http://${host}:${port}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start KikiMooTv Kids Pipeline server:', err);
  process.exit(1);
});
