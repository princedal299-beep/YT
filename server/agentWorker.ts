import 'dotenv/config';
import crypto from 'node:crypto';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  analyzeSafeClipPlan,
  scoreCandidateForBestClip,
} from './clipCutter.ts';
import {
  getClipPlanByVideoId,
  getNextBatchCandidates,
  getTrendingBacklog,
  markTrendProduced,
  pruneDatabaseAndMedia,
  rebalanceTrendingBatches,
  syncPostedHistoryFromJobs,
  upsertTrendingCandidates,
} from './db.ts';
import {
  generateKidsScript,
  generateUnifiedShortPack,
  runCoppaAndOriginalityQA,
} from './gemini.ts';
import { renderShortVideo } from './renderer.ts';
import { runTrendingScoutCycle } from './scraper.ts';
import {
  computeNextPublishSlotUtc,
  getBufferDepth,
  getQuotaStatus,
  getTodayUtc,
  loadChannelsConfig,
  loadCharacterBible,
  loadState,
  pickWeightedFormat,
  saveState,
  syncDueScheduledJobs,
  writeGoogleFlowPack,
} from './store.ts';
import type {
  ContentFormat,
  DailyMixStatus,
  ProductionJob,
  SafeClipPlan,
  StudioState,
  TrendCandidate,
  ViralArchetype,
} from './types.ts';
import { buildFreshConceptSeed, evaluateConceptUniqueness } from './uniqueness.ts';
import { uploadShortToYouTube } from './youtube.ts';

const VALID_FORMATS: ContentFormat[] = [
  'nursery_rhyme',
  'moral_story',
  'interactive_quiz',
  'bedtime_lullaby',
];

export function getDailyMixStatus(state: StudioState): DailyMixStatus {
  const dateUtc = getTodayUtc();
  const dailyGoal = Math.max(1, Math.min(24, state.settings.videos_per_day || 6));
  const intervalHours = Math.max(1, Math.min(24, state.settings.publish_interval_hours || 4));
  const clipTarget = Math.max(
    0,
    Math.min(dailyGoal, state.settings.daily_clip_count ?? 2),
  );
  const originalTarget = Math.max(
    0,
    Math.min(dailyGoal - clipTarget, state.settings.daily_original_count ?? (dailyGoal - clipTarget)),
  );

  const todayJobs = state.jobs.filter(
    (j) =>
      j.status !== 'rejected' &&
      (j.scheduled_publish_at ?? j.published_at ?? j.created_at).startsWith(dateUtc),
  );

  const clipCountToday = todayJobs.filter((j) => Boolean(j.clip_plan)).length;
  const originalCountToday = Math.max(0, todayJobs.length - clipCountToday);
  const remainingOriginal = Math.max(0, originalTarget - originalCountToday);
  const remainingClip = Math.max(0, clipTarget - clipCountToday);

  let nextSlotKind: DailyMixStatus['next_slot_kind'] = 'complete';
  if (todayJobs.length < dailyGoal) {
    // Interleave 2 original -> 1 clip-trend -> 2 original -> 1 clip-trend across the 6 daily slots
    if (remainingClip > 0 && (originalCountToday >= 2 || remainingOriginal === 0)) {
      nextSlotKind = 'clip_trend';
    } else if (remainingOriginal > 0) {
      nextSlotKind = 'original';
    } else if (remainingClip > 0) {
      nextSlotKind = 'clip_trend';
    }
  }

  return {
    date_utc: dateUtc,
    videos_per_day: dailyGoal,
    publish_interval_hours: intervalHours,
    original_target: originalTarget,
    clip_target: clipTarget,
    original_count_today: originalCountToday,
    clip_count_today: clipCountToday,
    total_count_today: todayJobs.length,
    remaining_original_today: remainingOriginal,
    remaining_clip_today: remainingClip,
    next_slot_kind: nextSlotKind,
    next_slot_utc: computeNextPublishSlotUtc(state),
    loop_enabled: Boolean(state.settings.publish_triggered_loop_enabled ?? true),
    last_loop_triggered_at: state.settings.last_loop_triggered_at ?? null,
  };
}

export async function produceJobFromCandidate(
  candidate: TrendCandidate,
  requestedFormat?: ContentFormat,
  options: {
    clipPlanOverride?: SafeClipPlan | null;
    renderNow?: boolean;
    viralArchetype?: ViralArchetype;
    preferredHeroId?: string;
    language?: string;
  } = {},
): Promise<{
  job: ProductionJob;
  flowPack: { manifest: Record<string, unknown>; markdown: string };
}> {
  const state = loadState();
  const targetFormat: ContentFormat =
    requestedFormat && VALID_FORMATS.includes(requestedFormat)
      ? requestedFormat
      : pickWeightedFormat(state);

  const isHybridFlow = state.settings.video_engine === 'flow_hybrid';
  const effectiveLanguage = options.language ?? state.settings.default_language;

  const jobId = `job_${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();
  const bible = loadCharacterBible();
  const { trending_seed_keywords } = loadChannelsConfig();
  const castIds = bible.characters.map((c) => c.id);

  let conceptSeed = buildFreshConceptSeed(state.jobs, castIds, {
    viralArchetype: options.viralArchetype,
    preferredHeroId: options.preferredHeroId,
    useViralHeroCast: isHybridFlow,
  });

  // 1-call consolidated pack: Brief + Script + SEO + Hybrid Pixar Pack in ONE request
  const unified = await generateUnifiedShortPack({
    candidate,
    targetFormat,
    bible,
    ageGroup: state.settings.default_age_group,
    language: effectiveLanguage,
    conceptSeed,
    seedKeywords: trending_seed_keywords,
    containsSyntheticMedia: state.settings.contains_synthetic_media,
    viralArchetype: conceptSeed.viral_archetype,
    heroCharacter: conceptSeed.hero_character,
    hybridFlowMode: isHybridFlow,
  });

  const brief = unified.brief;
  let script = unified.script;
  const publishMetadata = unified.publishMetadata;

  let uniquenessCheck = evaluateConceptUniqueness(script, state.jobs);
  let attempt = 1;
  while (!uniquenessCheck.unique && attempt < 2) {
    attempt += 1;
    conceptSeed = buildFreshConceptSeed(state.jobs, castIds, {
      viralArchetype: options.viralArchetype ?? conceptSeed.viral_archetype,
      preferredHeroId: options.preferredHeroId,
      useViralHeroCast: isHybridFlow,
    });
    if (isHybridFlow) {
      const retryUnified = await generateUnifiedShortPack({
        candidate,
        targetFormat,
        bible,
        ageGroup: state.settings.default_age_group,
        language: effectiveLanguage,
        conceptSeed,
        seedKeywords: trending_seed_keywords,
        containsSyntheticMedia: state.settings.contains_synthetic_media,
        extraAvoidReasons: uniquenessCheck.reasons,
        viralArchetype: conceptSeed.viral_archetype,
        heroCharacter: conceptSeed.hero_character,
        hybridFlowMode: true,
      });
      script = retryUnified.script;
    } else {
      script = await generateKidsScript(
        brief,
        bible,
        state.settings.default_age_group,
        effectiveLanguage,
        conceptSeed,
        uniquenessCheck.reasons,
      );
    }
    uniquenessCheck = evaluateConceptUniqueness(script, state.jobs);
  }

  const flowPack = writeGoogleFlowPack(jobId, script);
  const qaReport = await runCoppaAndOriginalityQA(jobId, script, state.jobs);

  let renderedVideoPath: string | null = null;
  let renderEngineUsed: ProductionJob['render_engine_used'] =
    state.settings.video_engine === 'flow_hybrid' ? 'flow_hybrid' : null;
  let renderWarning: string | undefined;

  const existingClipPlan = options.clipPlanOverride ?? getClipPlanByVideoId(candidate.video_id);
  const shouldRenderNow =
    qaReport.passed &&
    (options.renderNow ?? state.settings.video_engine !== 'flow_hybrid');

  if (shouldRenderNow) {
    const draftJobContext: ProductionJob = {
      job_id: jobId,
      source_video_id: candidate.video_id,
      source_title: candidate.title,
      status: 'awaiting_flow_render',
      brief,
      script,
      flow_pack_dir: flowPack.packDir,
      flow_renders_received: script.scenes.length,
      qa_report: qaReport,
      publish_metadata: publishMetadata,
      youtube_video_id: null,
      scheduled_publish_at: null,
      published_at: null,
      error_message: null,
      clip_plan: existingClipPlan,
      created_at: now,
      updated_at: now,
    };
    const renderRes = await renderShortVideo(jobId, script, draftJobContext, {
      freeTierMode: state.settings.free_tier_mode ?? true,
    });
    renderedVideoPath = renderRes.videoPath;
    renderEngineUsed = renderRes.engineUsed;
    renderWarning = renderRes.warning;
  }

  let status: ProductionJob['status'];
  if (!qaReport.passed) {
    status = 'qa_failed';
  } else if (state.settings.video_engine === 'flow_hybrid' && !renderedVideoPath) {
    status = 'awaiting_flow_render';
  } else if (state.settings.human_approval_required) {
    status = 'awaiting_human_approval';
  } else {
    status = 'ready_to_publish';
  }

  const job: ProductionJob = {
    job_id: jobId,
    source_video_id: candidate.video_id,
    source_title: candidate.title,
    status,
    brief,
    script,
    flow_pack_dir: flowPack.packDir,
    flow_renders_received:
      state.settings.video_engine === 'flow_hybrid' && !renderedVideoPath
        ? 0
        : script.scenes.length,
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

  const latest = loadState();
  const storedCand = latest.candidates.find((c) => c.video_id === candidate.video_id);
  if (storedCand) {
    storedCand.processed = true;
    storedCand.queue_status = 'produced';
    storedCand.produced_job_id = jobId;
  }

  latest.jobs.unshift(job);
  latest.jobs = latest.jobs.slice(0, 150);
  saveState(latest);

  markTrendProduced(candidate.video_id, jobId);
  rebalanceTrendingBatches(latest.settings.videos_per_day || 6);
  syncPostedHistoryFromJobs(latest.jobs, latest.settings.videos_per_day || 6);

  return {
    job,
    flowPack: { manifest: flowPack.manifest, markdown: flowPack.markdown },
  };
}

/**
 * Generates EXACTLY 1 next video aligned to the 4-hour upload gap and the
 * 4 original + 2 top-trend best-clip daily mix. Called whenever a video publishes.
 */
export async function runPublishTriggeredNextGeneration(
  reason: 'published' | 'slot_elapsed' | 'manual' = 'published',
): Promise<{
  triggered: boolean;
  slot_kind: DailyMixStatus['next_slot_kind'];
  job?: ProductionJob;
  skipped_reason?: string;
}> {
  const state = loadState();
  if (reason !== 'manual' && !(state.settings.publish_triggered_loop_enabled ?? true)) {
    return { triggered: false, slot_kind: 'complete', skipped_reason: 'Publish-triggered loop is disabled.' };
  }

  const mix = getDailyMixStatus(state);
  if (mix.next_slot_kind === 'complete') {
    return {
      triggered: false,
      slot_kind: 'complete',
      skipped_reason: `Daily goal reached (${mix.total_count_today}/${mix.videos_per_day}).`,
    };
  }

  // Keep a lean 1-slot buffer so we don't burn free quota when a video is already ready
  const readyCount = state.jobs.filter((j) => j.status === 'ready_to_publish').length;
  if (reason !== 'manual' && readyCount >= 2) {
    return {
      triggered: false,
      slot_kind: mix.next_slot_kind,
      skipped_reason: `${readyCount} Shorts already ready in queue — waiting for next publish.`,
    };
  }

  const backlog = getTrendingBacklog(120);
  const pool = (backlog.length > 0 ? backlog : state.candidates).filter(
    (c) => !c.processed && c.queue_status !== 'skipped',
  );
  if (pool.length === 0) {
    return {
      triggered: false,
      slot_kind: mix.next_slot_kind,
      skipped_reason: 'No unproduced trending candidates left — run Trend Scraper first.',
    };
  }

  let candidate: TrendCandidate;
  let clipPlanOverride: SafeClipPlan | null = null;

  if (mix.next_slot_kind === 'clip_trend') {
    // Pick the single highest-viewed & highest-liked trending video automatically
    candidate = [...pool].sort(
      (a, b) => scoreCandidateForBestClip(b) - scoreCandidateForBestClip(a),
    )[0];
    clipPlanOverride = await analyzeSafeClipPlan(candidate);
  } else {
    // Pick next original queued trend
    candidate = pool[0];
  }

  const res = await produceJobFromCandidate(candidate, undefined, {
    clipPlanOverride,
    renderNow: true,
  });

  const latest = loadState();
  latest.settings.last_loop_triggered_at = new Date().toISOString();
  saveState(latest);

  return {
    triggered: true,
    slot_kind: mix.next_slot_kind,
    job: res.job,
  };
}

export async function runBatchProduction(requestedCount?: number): Promise<{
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

export async function publishReadyJob(
  requestedJobId?: string,
  options?: { mode?: 'schedule' | 'publish_now'; publishAt?: string },
): Promise<{
  job: ProductionJob;
  quota: ReturnType<typeof getQuotaStatus>;
  next_slot_utc: string;
  daily_mix: DailyMixStatus;
  loop_next?: { triggered: boolean; job_id?: string; slot_kind?: string; skipped_reason?: string };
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

  if (!job.rendered_video_path && job.script) {
    const renderRes = await renderShortVideo(job.job_id, job.script, job, {
      freeTierMode: state.settings.free_tier_mode ?? true,
    });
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

  // Publish-triggered 4h gap loop: kick off 1 next video after publishing
  let loopNext: { triggered: boolean; job_id?: string; slot_kind?: string; skipped_reason?: string } | undefined;
  if (state.settings.publish_triggered_loop_enabled ?? true) {
    try {
      const nextRes = await runPublishTriggeredNextGeneration('published');
      loopNext = {
        triggered: nextRes.triggered,
        job_id: nextRes.job?.job_id,
        slot_kind: nextRes.slot_kind,
        skipped_reason: nextRes.skipped_reason,
      };
    } catch (err) {
      loopNext = {
        triggered: false,
        skipped_reason: err instanceof Error ? err.message : 'Next-slot generation skipped.',
      };
    }
  }

  const refreshed = loadState();
  return {
    job,
    quota: getQuotaStatus(refreshed),
    next_slot_utc: computeNextPublishSlotUtc(refreshed),
    daily_mix: getDailyMixStatus(refreshed),
    loop_next: loopNext,
  };
}

async function runCycleInWorkerThread(): Promise<void> {
  const triggerType = (workerData?.triggerType || 'manual') as 'daemon_24x7' | 'manual' | 'cron';
  const scoutRes = await runTrendingScoutCycle(triggerType);
  const state = loadState();
  const newlyPublishedFromSchedule = syncDueScheduledJobs(state);
  let producedCount = 0;
  let publishedCount = newlyPublishedFromSchedule;

  const hasAnyTextKey = Boolean(
    process.env.GEMINI_API_KEY?.trim() ||
      process.env.OPENROUTER_API_KEY?.trim() ||
      process.env.HF_TOKEN?.trim() ||
      process.env.HF_READ_TOKEN?.trim(),
  );

  // Only run bulk auto-produce if explicitly re-enabled by admin
  if (state.settings.auto_produce_enabled && hasAnyTextKey) {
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
  } else if (
    newlyPublishedFromSchedule > 0 &&
    (state.settings.publish_triggered_loop_enabled ?? true) &&
    hasAnyTextKey
  ) {
    // Publish-triggered 4h gap loop: generate EXACTLY 1 next video after a scheduled Short publishes
    const nextRes = await runPublishTriggeredNextGeneration('slot_elapsed');
    if (nextRes.triggered) producedCount += 1;
  }

  const latestState = loadState();
  if (!latestState.settings.human_approval_required && newlyPublishedFromSchedule === 0) {
    const readyList = latestState.jobs.filter((j) => j.status === 'ready_to_publish');
    if (readyList.length > 0 && (latestState.settings.publish_triggered_loop_enabled ?? true)) {
      // Respect the 4-hour upload gap: only auto-publish if last publish/schedule is >= interval ago
      const intervalMs = Math.max(1, latestState.settings.publish_interval_hours || 4) * 3_600_000;
      const latestPubMs = latestState.jobs
        .filter((j) => j.status === 'published' || j.status === 'scheduled')
        .reduce((max, j) => {
          const ts = Date.parse(j.published_at ?? j.scheduled_publish_at ?? '');
          return Number.isNaN(ts) ? max : Math.max(max, ts);
        }, 0);
      if (!latestPubMs || Date.now() - latestPubMs >= intervalMs) {
        try {
          await publishReadyJob(readyList[0].job_id);
          publishedCount += 1;
        } catch {
          // leave ready in queue
        }
      }
    }
  }

  pruneDatabaseAndMedia();
  parentPort?.postMessage({
    ok: true,
    videos_scanned: scoutRes.run.videos_scanned,
    new_trends_saved: scoutRes.run.new_trends_saved,
    batch_produced_count: producedCount,
    auto_published_count: publishedCount,
  });
}

if (!isMainThread) {
  runCycleInWorkerThread().catch((err) => {
    parentPort?.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : 'Autonomous worker cycle error',
    });
    process.exit(1);
  });
}
