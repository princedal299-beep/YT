import type { AiModelsInventory, ProductionJob } from '../types';

export interface StudioStageStatus {
  id: 'trend' | 'script' | 'qa' | 'render' | 'publish' | 'live';
  step: string;
  label: string;
  modelLabel: string;
  state: 'completed' | 'active' | 'pending' | 'failed';
  detail: string;
}

export interface StudioPipelineProgress {
  completedPct: number;
  remainingPct: number;
  activeStageLabel: string;
  remainingSummary: string;
  activeRenderModel: string;
  activeScriptModel: string;
  stages: StudioStageStatus[];
}

export type JobOriginKey = 'clip_cut' | 'ai_from_scraped' | 'our_ai' | 'admin_upload';

export interface JobOriginInfo {
  key: JobOriginKey;
  label: string;
  shortLabel: string;
  badgeClass: string;
  scrapedUrl: string | null;
}

export function classifyJobOrigin(
  job: Pick<ProductionJob, 'render_engine_used' | 'clip_plan' | 'source_video_id'>,
): JobOriginInfo {
  const srcId = job.source_video_id || '';
  if (job.render_engine_used === 'clip_cut_ci' || Boolean(job.clip_plan)) {
    return {
      key: 'clip_cut',
      label: 'Cut Clip (Scraped YT)',
      shortLabel: 'Cut Clip',
      badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
      scrapedUrl: srcId && !srcId.startsWith('custom_') && !srcId.startsWith('auto_')
        ? `https://www.youtube.com/shorts/${srcId}`
        : null,
    };
  }
  if (srcId.startsWith('custom_') && job.render_engine_used === 'local_storybook') {
    return {
      key: 'admin_upload',
      label: 'Admin Custom Upload',
      shortLabel: 'Custom',
      badgeClass: 'bg-purple-100 text-purple-800 border border-purple-200',
      scrapedUrl: null,
    };
  }
  if (srcId && !srcId.startsWith('custom_') && !srcId.startsWith('auto_')) {
    return {
      key: 'ai_from_scraped',
      label: 'AI Generated from Scraped YT',
      shortLabel: 'From Scraped',
      badgeClass: 'bg-teal-100 text-teal-800 border border-teal-200',
      scrapedUrl: `https://www.youtube.com/shorts/${srcId}`,
    };
  }
  return {
    key: 'our_ai',
    label: 'Our AI Original',
    shortLabel: 'Our AI',
    badgeClass: 'bg-indigo-100 text-indigo-800 border border-indigo-200',
    scrapedUrl: null,
  };
}

export function resolveRenderEngineLabel(
  job: Pick<ProductionJob, 'render_engine_used' | 'clip_plan' | 'source_video_id' | 'script' | 'source_title'>,
  aiModels?: AiModelsInventory,
): string {
  if (job.render_engine_used === 'hf_wan22_i2v') {
    return 'Hugging Face Multi-Model (LTX-2.3 / Wan2.2)';
  }
  if (job.render_engine_used === 'gemini_pixar_motion') {
    return 'Gemini 3.1 Image + Z-Image-Turbo / FLUX Motion';
  }
  if (job.render_engine_used === 'gemini_omni') {
    return 'Gemini Omni 1.2 Flash';
  }
  if (job.render_engine_used === 'clip_cut_ci' || Boolean(job.clip_plan)) {
    return 'yt-dlp + FFmpeg Transformative Cut + TTS';
  }
  if (job.render_engine_used === 'threejs_3d') {
    return 'KikiMooTv Three.js 3D Stage';
  }
  if (job.render_engine_used === 'local_storybook' && (job.source_video_id || '').startsWith('custom_')) {
    return 'Custom Admin MP4 Upload';
  }
  if (aiModels?.keys_configured?.huggingface) {
    const hay = `${job.source_title || ''} ${job.script?.title_working || ''} ${job.script?.visual_mood || ''}`.toLowerCase();
    if (/photoreal|toddler laugh|talking food|fruit|smoothie|prank/.test(hay)) {
      return 'Krea-2-Turbo + Wan-AI/Wan2.2-I2V-A14B';
    }
    if (/123|slide|humpty|grocery|eeny meeny|safari|litter|clean|habits|playground|nursery|rhyme/.test(hay)) {
      return 'FLUX.1-dev + Lightricks/LTX-2.3 (3D Nursery Musical)';
    }
    if (/story|adventure|moral|fairy|illustrated|lullaby|bedtime|pixar/.test(hay)) {
      return 'Qwen-Image + Lightricks/LTX-2';
    }
    return `${aiModels.video_rendering[0] || 'Lightricks/LTX-2.3'} + ${aiModels.keyframe_imaging[0] || 'Tongyi-MAI/Z-Image-Turbo'}`;
  }
  return 'KikiMooTv Cloud AI Pipeline (LTX-2.3 / Wan2.2 / Three.js)';
}

export function computeStudioPipelineProgress(
  job: ProductionJob,
  aiModels?: AiModelsInventory,
): StudioPipelineProgress {
  const hasTrendOrBrief = Boolean(job.brief || job.trend_comparison || job.source_video_id);
  const hasScript = Boolean(job.script && Array.isArray(job.script.scenes) && job.script.scenes.length > 0);
  const qaFailed = job.status === 'qa_failed' || job.qa_report?.passed === false;
  const qaPassed = Boolean(job.qa_report?.passed);
  const isRendered = Boolean(job.rendered_video_path || job.rendered_video_url);
  const isScheduledOrLive = Boolean(
    job.youtube_video_id || job.status === 'scheduled' || job.status === 'published',
  );
  const isPublished = job.status === 'published';

  const activeScriptModel = `${aiModels?.scripting_brief?.[0] ?? 'gemini-3.5-flash-lite'} -> ${aiModels?.script_generation?.[0] ?? 'gemini-4-hydrogen'}`;
  const activeRenderModel = resolveRenderEngineLabel(job, aiModels);
  const voiceModel = aiModels?.voice_audio?.[0] ?? 'gemini-2.5-pro-preview-tts';

  let completedPct = 0;
  if (hasTrendOrBrief) completedPct = 15;
  if (hasScript) completedPct = 35;
  if (qaPassed) completedPct = 50;
  if (isRendered) completedPct = 78;
  if (isScheduledOrLive) completedPct = 90;
  if (isPublished) completedPct = 100;
  if (job.status === 'rejected') completedPct = 100;

  const remainingPct = Math.max(0, 100 - completedPct);

  let activeStageLabel = 'Queued';
  let remainingSummary = 'All stages completed';

  if (job.status === 'rejected') {
    activeStageLabel = 'Archived / Rejected';
    remainingSummary = 'Excluded from schedule';
  } else if (qaFailed) {
    activeStageLabel = 'QA Blocked';
    remainingSummary = 'Fix originality/COPPA reasons & re-run QA';
  } else if (!hasScript) {
    activeStageLabel = 'Generating Storyboard & Script';
    remainingSummary = 'Script, QA, 9:16 Video Render, Voice & Publish remaining';
  } else if (!qaPassed) {
    activeStageLabel = 'Running COPPA & IP QA';
    remainingSummary = 'QA verification, Video Render, Voice & Publish remaining';
  } else if (!isRendered) {
    activeStageLabel = 'Rendering 9:16 Video & Expressive Voice';
    remainingSummary = `AI Video (${activeRenderModel}) + ${voiceModel} + Schedule remaining`;
  } else if (job.status === 'awaiting_human_approval') {
    activeStageLabel = 'Awaiting Admin Approval';
    remainingSummary = 'Admin approval & YouTube/IG publish remaining';
  } else if (!isScheduledOrLive) {
    activeStageLabel = 'Ready for 4h Broadcast Queue';
    remainingSummary = 'YouTube Shorts upload / Instagram Reels cross-post remaining';
  } else if (!isPublished) {
    activeStageLabel = 'Scheduled for Release Slot';
    remainingSummary = 'Waiting for scheduled YouTube premiere UTC slot';
  } else {
    activeStageLabel = job.instagram_media_id ? 'Live on YouTube & Instagram' : 'Live on YouTube Shorts';
    remainingSummary = job.instagram_media_id
      ? '0% remaining — Live on YouTube Shorts & Instagram Reels'
      : '0% remaining — Published live (optional IG Reel available)';
  }

  const stages: StudioStageStatus[] = [
    {
      id: 'trend',
      step: '01',
      label: 'Trend Compare',
      modelLabel: aiModels?.scripting_brief?.[0] ?? 'gemini-3.5-flash-lite',
      state: hasTrendOrBrief ? 'completed' : 'active',
      detail: job.trend_comparison
        ? `${job.trend_comparison.winner_source === 'scraped_yt_trend' ? 'YT Clip' : 'AI Idea'} (${job.trend_comparison.winner_score}/100)`
        : 'Scraped & scored trend',
    },
    {
      id: 'script',
      step: '02',
      label: 'Script & Scenes',
      modelLabel: aiModels?.script_generation?.[0] ?? 'gemini-4-hydrogen',
      state: hasScript ? 'completed' : hasTrendOrBrief ? 'active' : 'pending',
      detail: hasScript
        ? `${job.script?.scenes.length ?? 0} scenes · ${job.script?.total_target_seconds ?? 24}s`
        : 'Writing scenes & prompts',
    },
    {
      id: 'qa',
      step: '03',
      label: 'COPPA & IP QA',
      modelLabel: 'Safety + Uniqueness Gate',
      state: qaFailed ? 'failed' : qaPassed ? 'completed' : hasScript ? 'active' : 'pending',
      detail: qaPassed
        ? `COPPA ${Math.round((job.qa_report?.child_safe_score ?? 0.99) * 100)}%`
        : qaFailed
          ? 'Blocked — review QA'
          : 'Awaiting QA check',
    },
    {
      id: 'render',
      step: '04',
      label: 'AI Video + Voice',
      modelLabel: activeRenderModel,
      state: isRendered ? 'completed' : qaPassed ? 'active' : 'pending',
      detail: isRendered ? `MP4 ready (${voiceModel})` : `Generating MP4 via ${activeRenderModel}`,
    },
    {
      id: 'publish',
      step: '05',
      label: 'Schedule / Upload',
      modelLabel: 'YouTube Data API v3',
      state: isScheduledOrLive ? 'completed' : isRendered ? 'active' : 'pending',
      detail: job.scheduled_publish_at
        ? `Slot ${job.scheduled_publish_at.slice(11, 16)} UTC`
        : isRendered
          ? 'Ready for 4h slot'
          : 'Waiting for MP4',
    },
    {
      id: 'live',
      step: '06',
      label: 'Live & IG Reels',
      modelLabel: 'Meta Graph v21.0 + YT',
      state: isPublished ? 'completed' : isScheduledOrLive ? 'active' : 'pending',
      detail: isPublished
        ? job.instagram_media_id
          ? 'Live on YT + IG'
          : 'Live on YouTube'
        : 'Awaiting release time',
    },
  ];

  return {
    completedPct,
    remainingPct,
    activeStageLabel,
    remainingSummary,
    activeRenderModel,
    activeScriptModel,
    stages,
  };
}
