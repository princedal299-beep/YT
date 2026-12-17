import 'dotenv/config';
import crypto from 'node:crypto';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  getClipPlanByVideoId,
  getNextBatchCandidates,
  markTrendProduced,
  pruneDatabaseAndMedia,
  rebalanceTrendingBatches,
  syncPostedHistoryFromJobs,
  upsertTrendingCandidates,
} from './db.ts';
import {
  deconstructTrend,
  generateKidsScript,
  generateTrendingSeo,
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
  writeGoogleFlowPack,
} from './store.ts';
import type { ContentFormat, ProductionJob, TrendCandidate } from './types.ts';
import { buildFreshConceptSeed, evaluateConceptUniqueness } from './uniqueness.ts';
import { uploadShortToYouTube } from './youtube.ts';

const VALID_FORMATS: ContentFormat[] = [
  'nursery_rhyme',
  'moral_story',
  'interactive_quiz',
  'bedtime_lullaby',
];

export async function produceJobFromCandidate(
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

  const brief = await deconstructTrend(
    candidate,
    targetFormat,
    state.settings.default_age_group,
    conceptSeed,
  );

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

  const flowPack = writeGoogleFlowPack(jobId, script);
  const qaReport = await runCoppaAndOriginalityQA(jobId, script, state.jobs);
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

async function runCycleInWorkerThread(): Promise<void> {
  const triggerType = (workerData?.triggerType || 'manual') as 'daemon_24x7' | 'manual' | 'cron';
  const scoutRes = await runTrendingScoutCycle(triggerType);
  const state = loadState();
  let producedCount = 0;
  let publishedCount = 0;

  if (
    state.settings.auto_produce_enabled &&
    (process.env.GEMINI_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim())
  ) {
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
