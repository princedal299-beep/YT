import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Cpu,
  Download,
  FileVideo2,
  Film,
  Loader2,
  RefreshCw,
  Scissors,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Volume2,
  XCircle,
} from 'lucide-react';
import { downloadMediaFile, fetchFlowPack } from '../api';
import { FORMAT_LABELS, STATUS_LABELS, type ContentFormat, type PipelineSnapshot, type ProductionJob } from '../types';
import { classifyJobOrigin, computeStudioPipelineProgress, type JobOriginKey } from '../utils/studioProgress';
import { ErrorBoundary } from './ErrorBoundary';
import { Stage3DPreview } from './Stage3DPreview';

interface StudioViewProps {
  data: PipelineSnapshot;
  selectedJobId: string | null;
  busyAction: string | null;
  onSelectJob: (jobId: string) => void;
  onMarkFlowComplete: (jobId: string) => void;
  onRenderVideo: (jobId: string) => void;
  onSaveRecordedVideo?: (jobId: string, blob: Blob) => Promise<void>;
  onSynthesizeAudio: (
    jobId: string,
    options?: {
      voice?: 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
      style?: 'rhyme' | 'lullaby' | 'story' | 'quiz';
    },
  ) => Promise<{ audioBase64: string; mimeType: string; voiceUsed?: string; styleUsed?: string } | null>;
  onRerunQA: (jobId: string) => void;
  onRefreshSeo: (jobId: string) => void;
  onApprove: (jobId: string) => void;
  onReject: (jobId: string) => void;
  onPublishJob: (
    jobId: string,
    options?: { mode?: 'schedule' | 'publish_now'; publish_at?: string },
  ) => void;
  onPublishInstagram?: (jobId: string) => void;
  onInspectQuality?: (jobId: string) => void;
}

export const StudioView: React.FC<StudioViewProps> = ({
  data,
  selectedJobId,
  busyAction,
  onSelectJob,
  onMarkFlowComplete,
  onRenderVideo,
  onSaveRecordedVideo,
  onSynthesizeAudio,
  onRerunQA,
  onRefreshSeo,
  onApprove,
  onReject,
  onPublishJob,
  onPublishInstagram,
  onInspectQuality,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'published'>('all');
  const [formatFilter, setFormatFilter] = useState<'all' | ContentFormat>('all');
  const [originFilter, setOriginFilter] = useState<'all' | JobOriginKey>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [audioUrls, setAudioUrls] = useState<Record<string, string>>({});
  const [uploadMode, setUploadMode] = useState<'schedule' | 'publish_now'>('schedule');
  const [customScheduleAt, setCustomScheduleAt] = useState('');

  const jobsList = Array.isArray(data?.jobs) ? data.jobs : [];
  const clipPlansList = Array.isArray(data?.clip_plans) ? data.clip_plans : [];
  const originCounts: Record<JobOriginKey, number> = {
    ai_from_scraped: 0,
    clip_cut: 0,
    our_ai: 0,
    admin_upload: 0,
  };
  for (const job of jobsList) {
    originCounts[classifyJobOrigin(job).key] += 1;
  }
  const filteredJobs = jobsList.filter((job) => {
    const jobFmt = job.script?.content_format ?? job.brief?.target_format;
    if (formatFilter !== 'all' && jobFmt !== formatFilter) {
      return false;
    }
    if (originFilter !== 'all' && classifyJobOrigin(job).key !== originFilter) {
      return false;
    }
    if (statusFilter === 'active') {
      return !['published', 'rejected'].includes(job.status);
    }
    if (statusFilter === 'published') {
      return job.status === 'scheduled' || job.status === 'published';
    }
    return true;
  });

  const activeJob: ProductionJob | null =
    jobsList.find((j) => j.job_id === selectedJobId) ?? filteredJobs[0] ?? jobsList[0] ?? null;
  const activeProgress = activeJob
    ? computeStudioPipelineProgress(activeJob, data.ai_models)
    : null;
  const aiModels = data.ai_models;

  useEffect(() => {
    return () => {
      Object.values(audioUrls).forEach((url) => {
        if (typeof url === 'string') URL.revokeObjectURL(url);
      });
    };
  }, [audioUrls]);

  const handleCopyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // Ignore clipboard failures in restricted iframes
    }
  };

  const handleDownloadFlowPack = async (jobId: string) => {
    const pack = await fetchFlowPack(jobId);
    const blob = new Blob([pack.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${jobId}_google_flow_prompts.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyFlowPack = async (jobId: string) => {
    const pack = await fetchFlowPack(jobId);
    await handleCopyText(pack.markdown, `pack-${jobId}`);
  };

  const handleDownloadSrt = (job: ProductionJob) => {
    if (!job.script) return;
    const fmt = (sec: number) => {
      const totalMs = Math.max(0, Math.round(sec * 1000));
      const ms = totalMs % 1000;
      const totalS = Math.floor(totalMs / 1000);
      const s = totalS % 60;
      const m = Math.floor(totalS / 60) % 60;
      const h = Math.floor(totalS / 3600);
      const pad = (n: number, len = 2) => String(n).padStart(len, '0');
      return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
    };
    const lines: string[] = [];
    let cursor = 0;
    job.script.scenes.forEach((sc, idx) => {
      const start = fmt(cursor);
      cursor += sc.duration_seconds;
      const end = fmt(cursor);
      lines.push(String(idx + 1), `${start} --> ${end}`, sc.caption_text.trim(), '');
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${job.job_id}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleGenerateVoice = async (jobId: string) => {
    const res = await onSynthesizeAudio(jobId);
    if (!res?.audioBase64) return;
    const binary = atob(res.audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
    const url = URL.createObjectURL(blob);
    setAudioUrls((prev) => {
      if (prev[jobId]) URL.revokeObjectURL(prev[jobId]);
      return { ...prev, [jobId]: url };
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Queue Column */}
      <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Production Jobs</h2>
          <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
            {(['all', 'active', 'published'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === tab
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab === 'all' ? 'All' : tab === 'active' ? 'In Progress' : 'Scheduled'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setFormatFilter('all')}
            className={`px-2 py-1 rounded text-[11px] font-medium ${
              formatFilter === 'all'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-600 hover:text-slate-900'
            }`}
          >
            All Formats
          </button>
          {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => setFormatFilter(fmt)}
              className={`px-2 py-1 rounded text-[11px] font-medium ${
                formatFilter === fmt
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {FORMAT_LABELS[fmt]}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setOriginFilter('all')}
            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
              originFilter === 'all' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            All Origins
          </button>
          {(
            [
              ['ai_from_scraped', `From Scraped (${originCounts.ai_from_scraped})`],
              ['clip_cut', `Cut Clips (${originCounts.clip_cut})`],
              ['our_ai', `Our AI (${originCounts.our_ai})`],
              ['admin_upload', `Uploads (${originCounts.admin_upload})`],
            ] as const
          ).map(([ok, olabel]) => (
            <button
              key={ok}
              type="button"
              onClick={() => setOriginFilter(ok)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                originFilter === ok ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {olabel}
            </button>
          ))}
        </div>

        {filteredJobs.length === 0 ? (
          <div className="py-10 text-center">
            <Film className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            <p className="text-xs font-medium text-slate-700">No jobs in this view</p>
            <p className="text-xs text-slate-500 mt-1">
              Produce an original Short from Overview or Trend Scout.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-[70vh] overflow-y-auto">
            {filteredJobs.map((job) => {
              const selected = activeJob?.job_id === job.job_id;
              const origin = classifyJobOrigin(job);
              return (
                <button
                  key={job.job_id}
                  type="button"
                  onClick={() => onSelectJob(job.job_id)}
                  className={`w-full py-3 px-2.5 text-left transition-colors rounded-lg ${
                    selected ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium truncate">
                      {job.script?.title_working ?? job.source_title}
                    </p>
                    <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${origin.badgeClass}`}>
                      {origin.shortLabel}
                    </span>
                  </div>
                  <div
                    className={`mt-1 flex items-center justify-between text-xs ${
                      selected ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    <span className="truncate">
                      {job.script ? FORMAT_LABELS[job.script.content_format] : 'Draft'}
                      {' · '}
                      {STATUS_LABELS[job.status]}
                    </span>
                    <span className="font-mono text-[11px] shrink-0 ml-2">
                      {job.script ? `${job.script.total_target_seconds}s` : '—'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </aside>

      {/* Right Inspector Column */}
      <section className="lg:col-span-8 space-y-6">
        {/* KikiMooTv Own AI Studio — Model Stack & Live Progress Graphic */}
        <div className="rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-white p-6 border border-slate-800 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/10">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300">
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>KikiMooTv AI Production Studio</span>
              </div>
              <h2 className="text-lg font-semibold text-white mt-1">
                {activeJob
                  ? activeJob.script?.title_working ?? activeJob.source_title
                  : 'AI Scripting, Diffusion Video & Expressive Voice Engine'}
              </h2>
              {activeProgress && (
                <p className="text-xs text-slate-300 mt-0.5">
                  Active Stage: <strong className="text-white">{activeProgress.activeStageLabel}</strong>
                  {' · '}
                  <span className="text-slate-400">{activeProgress.remainingSummary}</span>
                </p>
              )}
            </div>

            {activeProgress && (
              <div className="text-right shrink-0">
                <div className="text-2xl font-bold font-mono tabular-nums text-emerald-300">
                  {activeProgress.completedPct}%
                </div>
                <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {activeProgress.remainingPct}% remaining
                </div>
              </div>
            )}
          </div>

          {activeProgress && (
            <div className="mt-4">
              <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-sky-400 to-indigo-400 transition-all duration-500"
                  style={{ width: `${activeProgress.completedPct}%` }}
                />
              </div>

              <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
                {activeProgress.stages.map((st) => (
                  <div
                    key={st.id}
                    className={`rounded-xl p-3 border text-xs ${
                      st.state === 'completed'
                        ? 'bg-emerald-500/10 border-emerald-400/30'
                        : st.state === 'active'
                          ? 'bg-amber-500/15 border-amber-400/50'
                          : st.state === 'failed'
                            ? 'bg-red-500/15 border-red-400/40'
                            : 'bg-white/5 border-white/10 opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[10px] text-slate-400">{st.step}</span>
                      {st.state === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : st.state === 'active' ? (
                        <Loader2 className="w-3.5 h-3.5 text-amber-300 animate-spin" />
                      ) : st.state === 'failed' ? (
                        <XCircle className="w-3.5 h-3.5 text-red-400" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-slate-600" />
                      )}
                    </div>
                    <p className="font-semibold text-white mt-1.5 truncate">{st.label}</p>
                    <p className="text-[10px] text-indigo-200 font-mono truncate mt-0.5" title={st.modelLabel}>
                      {st.modelLabel}
                    </p>
                    <p className="text-[10px] text-slate-300 truncate mt-1" title={st.detail}>
                      {st.detail}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live AI Model Architecture Inventory */}
          <div className="mt-5 pt-4 border-t border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Cpu className="w-3.5 h-3.5 text-sky-400" />
                <span>Studio Rendering &amp; Scripting Model Pipeline</span>
              </div>
              <div className="flex flex-wrap gap-2 text-[10px] font-mono">
                <span className={aiModels?.keys_configured?.gemini ? 'text-emerald-300' : 'text-amber-300'}>
                  Gemini: {aiModels?.keys_configured?.gemini ? 'Connected' : 'Missing'}
                </span>
                <span className={aiModels?.keys_configured?.huggingface ? 'text-emerald-300' : 'text-amber-300'}>
                  HuggingFace: {aiModels?.keys_configured?.huggingface ? 'Connected' : 'Add HF_TOKEN'}
                </span>
                <span className={aiModels?.keys_configured?.cron_renderer ? 'text-emerald-300' : 'text-amber-300'}>
                  Cloud CI: {aiModels?.keys_configured?.cron_renderer ? 'Ready' : 'Needs Token'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 text-[11px]">
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-sky-300">1. Trend &amp; Brief Analysis</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  {(aiModels?.scripting_brief ?? ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash']).join(' -> ')}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-indigo-300">2. Scriptwriter &amp; Storyboard</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  {(aiModels?.script_generation ?? ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon']).join(' -> ')}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-emerald-300">3. Photoreal / Pixar Keyframes</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  {(aiModels?.keyframe_imaging ?? ['gemini-3.1-flash-image-preview', 'black-forest-labs/FLUX.1-schnell']).join(' -> ')}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-amber-300">4. AI Video Rendering Engine</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  {(aiModels?.video_rendering ?? ['Wan-AI/Wan2.2-I2V-A14B', 'Lightricks/LTX-2.3', 'Wan-AI/Wan2.2-TI2V-5B']).slice(0, 4).join(' -> ')}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-pink-300">5. Expressive Kids Voice &amp; Audio</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  {(aiModels?.voice_audio ?? ['gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts', 'edge-tts']).slice(0, 3).join(' -> ')}
                </p>
              </div>
              <div className="rounded-lg bg-white/5 border border-white/10 p-2.5">
                <p className="font-semibold text-purple-300">6. Cloud Clip Cut &amp; Fallback 3D</p>
                <p className="text-slate-300 font-mono mt-1 break-words">
                  yt-dlp + FFmpeg Crop + Three.js WebGL 3D Stage
                </p>
              </div>
            </div>
          </div>
        </div>

        {!activeJob ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
            <Film className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-slate-900">Select or Produce a Short</h2>
            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
              Each production job contains a dynamic trend comparison verdict, 9:16 scene prompts, voice narration preview, COPPA QA scores, and trending SEO metadata.
            </p>
          </div>
        ) : (
          <>
            {/* Job Header & Primary Gate Actions */}
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs text-slate-500 font-mono">
                    {activeJob.job_id}
                    {' · '}
                    {activeJob.script ? FORMAT_LABELS[activeJob.script.content_format] : 'Draft'}
                    {' · '}
                    {STATUS_LABELS[activeJob.status]}
                  </p>
                  <h2 className="text-xl font-semibold text-slate-900 mt-1">
                    {activeJob.script?.title_working ?? activeJob.source_title}
                  </h2>
                  <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                    {(() => {
                      const origin = classifyJobOrigin(activeJob);
                      return (
                        <>
                          <span className={`px-2 py-0.5 rounded font-semibold text-[11px] ${origin.badgeClass}`}>
                            {origin.label}
                          </span>
                          {origin.scrapedUrl ? (
                            <a
                              href={origin.scrapedUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="underline text-slate-700 hover:text-slate-900"
                            >
                              Scraped YT Source: {activeJob.source_title}
                            </a>
                          ) : (
                            <span>Topic / Source: {activeJob.source_title}</span>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  {activeJob.trend_comparison && (
                    <div className="mt-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-950">
                      <span className="font-semibold">
                        Winner:{' '}
                        {activeJob.trend_comparison.winner_source === 'scraped_yt_trend'
                          ? `Scraped YT Video (${activeJob.trend_comparison.winner_score}/100)`
                          : `Our AI Idea (${activeJob.trend_comparison.winner_score}/100)`}
                      </span>
                      <span className="text-emerald-800">
                        Scraped YT: {activeJob.trend_comparison.scraped_score}/100 vs Our AI:{' '}
                        {activeJob.trend_comparison.original_idea_score}/100
                      </span>
                      <span className="text-slate-600">— {activeJob.trend_comparison.reason}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activeJob.script && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onRenderVideo(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Film className="w-3.5 h-3.5" />
                      {busyAction === `render-${activeJob.job_id}`
                        ? 'Rendering 3D MP4...'
                        : activeJob.rendered_video_url
                          ? 'Re-render 3D MP4'
                          : 'Render 3D MP4'}
                    </button>
                  )}

                  {activeJob.rendered_video_url && onPublishInstagram && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onPublishInstagram(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-pink-200 bg-pink-50 text-xs font-medium text-pink-800 hover:bg-pink-100 disabled:opacity-50 whitespace-nowrap"
                    >
                      {busyAction === `ig-${activeJob.job_id}`
                        ? 'Posting Reel...'
                        : activeJob.instagram_media_id
                          ? 'Repost IG Reel'
                          : 'Post to IG Reels'}
                    </button>
                  )}

                  {activeJob.status === 'awaiting_flow_render' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onMarkFlowComplete(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Confirm Flow Renders Ready
                    </button>
                  )}

                  {activeJob.status === 'awaiting_human_approval' && (
                    <>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => onApprove(activeJob.job_id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve for Queue
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => onReject(activeJob.job_id)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </>
                  )}

                  {activeJob.status === 'ready_to_publish' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={uploadMode}
                        onChange={(e) =>
                          setUploadMode(e.target.value as 'schedule' | 'publish_now')
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800"
                      >
                        <option value="schedule">Schedule Slot / Time</option>
                        <option value="publish_now">Post Now</option>
                      </select>
                      {uploadMode === 'schedule' && (
                        <input
                          type="datetime-local"
                          value={customScheduleAt}
                          onChange={(e) => setCustomScheduleAt(e.target.value)}
                          title="Leave blank to use next automatic 4h UTC slot"
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                        />
                      )}
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          onPublishJob(activeJob.job_id, {
                            mode: uploadMode,
                            publish_at:
                              uploadMode === 'schedule' && customScheduleAt
                                ? new Date(customScheduleAt).toISOString()
                                : undefined,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        {uploadMode === 'publish_now'
                          ? 'Post Video Now'
                          : customScheduleAt
                            ? 'Schedule at Selected Time'
                            : `Schedule Next ${data.settings.publish_interval_hours}h Slot`}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Creative Brief Summary */}
              {activeJob.brief && (
                <div className="mt-5 pt-5 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div>
                    <p className="font-medium text-slate-500">0–3s Toddler Hook</p>
                    <p className="text-slate-800 mt-1 leading-relaxed">
                      {activeJob.brief.hook_pattern_0_3s}
                    </p>
                  </div>
                  <div>
                    <p className="font-medium text-slate-500">Learning / Moral Goal</p>
                    <p className="text-slate-800 mt-1 leading-relaxed">
                      {activeJob.brief.core_educational_theme}
                    </p>
                  </div>
                  <div>
                    <p className="font-medium text-slate-500">Originality Safeguard</p>
                    <p className="text-slate-800 mt-1 leading-relaxed">
                      {activeJob.brief.originality_notes}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {activeJob.clip_plan && (
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-950">
                    <Scissors className="w-4 h-4 text-amber-700" />
                    <span>Safe Cut Clip Extraction Plan (yt-dlp + FFmpeg Center Crop)</span>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[11px] font-semibold">
                    {activeJob.clip_plan.execution_status.replace(/_/g, ' ')}
                  </span>
                </div>
                <p className="text-xs text-amber-900">
                  Source: <span className="font-semibold">{activeJob.clip_plan.source_title}</span> ({activeJob.clip_plan.channel_name}) · Original audio stripped (<span className="font-mono">-an</span>) &amp; replaced with KikiMooTv voiceover.
                </p>
                {activeJob.clip_plan.recommended_clips[0] && (
                  <p className="text-[11px] font-mono text-amber-800">
                    Window: {activeJob.clip_plan.recommended_clips[0].start_sec}s-&gt;{activeJob.clip_plan.recommended_clips[0].end_sec}s ({activeJob.clip_plan.recommended_clips[0].duration_sec}s) · {activeJob.clip_plan.recommended_clips[0].crop_region}
                  </p>
                )}
              </div>
            )}

            {/* Rendered 9:16 Video Preview (shown FIRST when finished so it never looks stuck in render) */}
            {activeJob.rendered_video_url && (
              <div className="bg-white border border-emerald-200 rounded-xl p-6 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-slate-900">
                        {activeJob.render_engine_used === 'clip_cut_ci' || activeJob.clip_plan
                          ? 'Cut & Remixed YouTube Clip (1080×1920 MP4)'
                          : 'Finished 9:16 Kids Short MP4 (KikiMooTv)'}
                      </h3>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                        Ready to Watch &amp; Publish
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      1080×1920 H.264 MP4 + 48kHz stereo AAC audio
                      {activeJob.render_engine_used
                        ? ` · Engine: ${activeJob.render_engine_used.replace(/_/g, ' ')}`
                        : ''}
                      {activeJob.script?.language
                        ? ` · Voice: ${activeJob.script.language.toUpperCase()}`
                        : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onInspectQuality && (
                      <button
                        type="button"
                        onClick={() => onInspectQuality(activeJob.job_id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 whitespace-nowrap"
                      >
                        <FileVideo2 className="w-3.5 h-3.5" />
                        Inspect Quality &amp; Sound
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const rawTitle = activeJob.script?.title_working ?? activeJob.source_title ?? activeJob.job_id;
                        const safeBase = rawTitle.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || activeJob.job_id;
                        void downloadMediaFile(activeJob.rendered_video_url!, `${safeBase}.mp4`);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download MP4
                    </button>
                  </div>
                </div>
                <div className="mt-4 flex justify-center bg-slate-950 rounded-xl p-4">
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    src={activeJob.rendered_video_url}
                    className="max-h-[500px] w-auto rounded-lg border border-slate-800"
                  />
                </div>
              </div>
            )}

            {activeJob.script &&
              ((activeJob.render_engine_used === 'flow_hybrid' || activeJob.rendered_video_url) ? (
                <details className="bg-white border border-slate-200 rounded-xl px-5 py-3">
                  <summary className="cursor-pointer text-xs font-medium text-slate-600 hover:text-slate-900 select-none">
                    {activeJob.rendered_video_url
                      ? 'Optional Local 3D Layout Editor (Your finished MP4 is ready above)'
                      : 'Optional Local 3D Layout Preview (Best quality comes from auto-render or Pixar Hybrid Prompt Pack below)'}
                  </summary>
                  <div className="pt-4">
                    <ErrorBoundary
                      fallbackTitle="Interactive 3D Stage Fallback (AI MP4 Rendering Continues Normally)"
                      resetKey={activeJob.job_id}
                    >
                      <Stage3DPreview
                        job={activeJob}
                        onSynthesizeAudio={onSynthesizeAudio}
                        onSaveRecordedVideo={onSaveRecordedVideo}
                      />
                    </ErrorBoundary>
                  </div>
                </details>
              ) : (
                <ErrorBoundary
                  fallbackTitle="Interactive 3D Stage Fallback (AI MP4 Rendering Continues Normally)"
                  resetKey={activeJob.job_id}
                >
                  <Stage3DPreview
                    job={activeJob}
                    onSynthesizeAudio={onSynthesizeAudio}
                    onSaveRecordedVideo={onSaveRecordedVideo}
                  />
                </ErrorBoundary>
              ))}

            {/* Google Flow Studio Storyboard & Prompt Pack */}
            {activeJob.script && (
              <div className="bg-white border border-slate-200 rounded-xl p-6">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      KikiMooTv Studio 9:16 Storyboard
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {(activeJob.script.scenes || []).length} scenes · {activeJob.script.total_target_seconds}s total · {activeJob.script.bpm} BPM · Pack folder: <code className="text-slate-700">{activeJob.flow_pack_dir ?? 'data/flow_packs'}</code>
                    </p>
                    {(activeJob.script.unique_world || activeJob.script.visual_mood || activeJob.script.concept_fingerprint) && (
                      <p className="text-xs text-slate-600 mt-1">
                        {activeJob.script.unique_world && (
                          <>
                            <span className="font-medium text-slate-800">World:</span>{' '}
                            {activeJob.script.unique_world}
                          </>
                        )}
                        {activeJob.script.visual_mood && (
                          <>
                            {' · '}
                            <span className="font-medium text-slate-800">Mood:</span>{' '}
                            {activeJob.script.visual_mood}
                          </>
                        )}
                        {activeJob.script.concept_fingerprint && (
                          <>
                            {' · '}
                            <span className="font-mono text-[11px] text-slate-500">
                              ID {activeJob.script.concept_fingerprint}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyFlowPack(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      {copiedId === `pack-${activeJob.job_id}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <ClipboardCopy className="w-3.5 h-3.5" />
                      )}
                      {copiedId === `pack-${activeJob.job_id}` ? 'Copied Prompts' : 'Copy Flow Pack'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadFlowPack(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download PROMPTS.md
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadSrt(activeJob)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download .SRT
                    </button>
                  </div>
                </div>

                {/* Viral Pixar Hybrid Prompt Pack (Google Flow / Veo / Kling / Hailuo / PixVerse + Suno / Udio) */}
                {(activeJob.script.viral_archetype ||
                  activeJob.script.hero_character_anchor ||
                  activeJob.script.suno_style_prompt ||
                  activeJob.script.suno_lyrics ||
                  activeJob.script.negative_prompt) && (
                  <div className="mt-4 pb-5 border-b border-slate-100 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-800 text-[11px] font-semibold uppercase tracking-wide">
                          {(activeJob.script.viral_archetype ?? activeJob.script.content_format).replace(/_/g, ' ')}
                        </span>
                        <span className="text-xs font-medium text-slate-700 font-mono tabular-nums">
                          {activeJob.script.total_target_seconds}s · {activeJob.script.language === 'hi-en' ? 'Hinglish / Hindi' : activeJob.script.language.toUpperCase()}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500">
                        Paste into Google Flow / Kling / Hailuo / PixVerse + Suno/Udio → Upload MP4 above
                      </span>
                    </div>

                    {activeJob.script.hero_character_anchor && (
                      <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                            Master Pixar Character Anchor (Paste Into Every Shot)
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyText(
                                activeJob.script?.hero_character_anchor ?? '',
                                `anchor-${activeJob.job_id}`,
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap"
                          >
                            {copiedId === `anchor-${activeJob.job_id}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <ClipboardCopy className="w-3.5 h-3.5" />
                            )}
                            {copiedId === `anchor-${activeJob.job_id}` ? 'Copied' : 'Copy Anchor'}
                          </button>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          {activeJob.script.hero_character_anchor}
                        </p>
                      </div>
                    )}

                    {(activeJob.script.suno_style_prompt || activeJob.script.suno_lyrics) && (
                      <div className="rounded-lg bg-amber-50/70 border border-amber-200 p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                            Suno / Udio Real Sung Music Pack ({activeJob.script.bpm} BPM)
                          </span>
                          <div className="flex items-center gap-3">
                            {activeJob.script.suno_style_prompt && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyText(
                                    activeJob.script?.suno_style_prompt ?? '',
                                    `suno-style-${activeJob.job_id}`,
                                  )
                                }
                                className="inline-flex items-center gap-1 text-xs font-medium text-amber-900 hover:text-amber-950 whitespace-nowrap"
                              >
                                {copiedId === `suno-style-${activeJob.job_id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <ClipboardCopy className="w-3.5 h-3.5" />
                                )}
                                {copiedId === `suno-style-${activeJob.job_id}` ? 'Copied Style' : 'Copy Style'}
                              </button>
                            )}
                            {activeJob.script.suno_lyrics && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopyText(
                                    activeJob.script?.suno_lyrics ?? '',
                                    `suno-lyrics-${activeJob.job_id}`,
                                  )
                                }
                                className="inline-flex items-center gap-1 text-xs font-medium text-amber-900 hover:text-amber-950 whitespace-nowrap"
                              >
                                {copiedId === `suno-lyrics-${activeJob.job_id}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <ClipboardCopy className="w-3.5 h-3.5" />
                                )}
                                {copiedId === `suno-lyrics-${activeJob.job_id}` ? 'Copied Lyrics' : 'Copy Lyrics'}
                              </button>
                            )}
                          </div>
                        </div>
                        {activeJob.script.suno_style_prompt && (
                          <p className="text-xs text-amber-950">
                            <span className="font-semibold">Style:</span>{' '}
                            {activeJob.script.suno_style_prompt}
                          </p>
                        )}
                        {activeJob.script.suno_lyrics && (
                          <pre className="text-xs text-amber-950 whitespace-pre-wrap font-sans leading-relaxed bg-white/70 border border-amber-200/80 rounded-md p-2.5">
                            {activeJob.script.suno_lyrics}
                          </pre>
                        )}
                      </div>
                    )}

                    {activeJob.script.negative_prompt && (
                      <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex flex-wrap items-start justify-between gap-3">
                        <p className="text-xs text-slate-600 flex-1 min-w-[200px]">
                          <span className="font-semibold text-slate-800">Negative Prompt:</span>{' '}
                          {activeJob.script.negative_prompt}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(
                              activeJob.script?.negative_prompt ?? '',
                              `neg-${activeJob.job_id}`,
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap shrink-0"
                        >
                          {copiedId === `neg-${activeJob.job_id}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <ClipboardCopy className="w-3.5 h-3.5" />
                          )}
                          {copiedId === `neg-${activeJob.job_id}` ? 'Copied' : 'Copy Negative'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Audio Narration Preview (Agent 4) */}
                <div className="mt-4 pb-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-700">
                      Kids Voice Narration &amp; Music Bed ({activeJob.script.bpm} BPM)
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      {activeJob.script.music_prompt}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {audioUrls[activeJob.job_id] && (
                      <audio
                        controls
                        src={audioUrls[activeJob.job_id]}
                        className="h-8 max-w-[220px]"
                      />
                    )}
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleGenerateVoice(activeJob.job_id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      {busyAction === `audio-${activeJob.job_id}`
                        ? 'Synthesizing...'
                        : 'Preview Narration Audio'}
                    </button>
                  </div>
                </div>

                {/* Scene List */}
                <div className="divide-y divide-slate-100 mt-2">
                  {(activeJob.script.scenes || []).map((scene) => {
                    const copyKey = `${activeJob.job_id}-s${scene.scene_index}`;
                    return (
                      <div key={scene.scene_index} className="py-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-slate-500 font-mono tabular-nums">
                            <span className="font-semibold text-slate-900">
                              Scene {String(scene.scene_index).padStart(2, '0')}
                            </span>
                            {activeJob.script?.content_format === 'interactive_quiz' && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-sans text-[10px] font-semibold">
                                Quiz Round {scene.scene_index}
                              </span>
                            )}
                            {' · '}
                            {scene.duration_seconds}s
                            {' · '}
                            {scene.camera_motion}
                            {' · '}
                            {(scene.character_ids || []).join(', ')}
                            {scene.scene_seed ? ` · Seed ${scene.scene_seed}` : ''}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyText(scene.visual_prompt, copyKey)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                          >
                            {copiedId === copyKey ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <ClipboardCopy className="w-3.5 h-3.5" />
                            )}
                            {copiedId === copyKey ? 'Copied' : 'Copy Scene Prompt'}
                          </button>
                        </div>

                        <p className="text-sm text-slate-900 font-medium">
                          “{scene.narration_or_lyric}”
                        </p>
                        {scene.fresh_visual_focus && (
                          <p className="text-xs text-slate-600">
                            <span className="font-medium text-slate-800">Fresh Scene Concept:</span>{' '}
                            {scene.fresh_visual_focus}
                          </p>
                        )}
                        <p className="text-xs text-slate-600 leading-relaxed">
                          <span className="font-medium text-slate-800">Flow Prompt:</span>{' '}
                          {scene.visual_prompt}
                        </p>
                        <p className="text-xs text-slate-500">
                          Caption: {scene.caption_text}
                          {scene.sfx_cue ? ` · SFX: ${scene.sfx_cue}` : ''}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* COPPA QA & Trending SEO Split */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Agent 6: COPPA & IP QA */}
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <h3 className="text-sm font-semibold text-slate-900">
                      COPPA &amp; Originality QA Gate
                    </h3>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onRerunQA(activeJob.job_id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Re-run QA
                    </button>
                  </div>

                  {activeJob.qa_report ? (
                    <div className="mt-4 space-y-3">
                      <div className="flex items-center gap-2">
                        {activeJob.qa_report.passed ? (
                          <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                        ) : (
                          <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
                        )}
                        <span
                          className={`text-sm font-semibold ${
                            activeJob.qa_report.passed ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {activeJob.qa_report.passed
                            ? 'Passed All Safety & IP Checks'
                            : 'Blocked by QA Gatekeeper'}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-3 pt-2 text-xs">
                        <div>
                          <p className="text-slate-500">Child-Safe Score</p>
                          <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                            {(activeJob.qa_report.child_safe_score * 100).toFixed(1)}%
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">IP Originality</p>
                          <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                            {(activeJob.qa_report.originality_score * 100).toFixed(1)}%
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">Concept Uniqueness</p>
                          <p className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                            {typeof activeJob.qa_report.uniqueness_score === 'number'
                              ? `${(activeJob.qa_report.uniqueness_score * 100).toFixed(1)}%`
                              : '100.0%'}
                          </p>
                        </div>
                      </div>

                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        Format: {activeJob.qa_report.resolution} · {activeJob.qa_report.duration_seconds}s · Cached Frame Reuse:{' '}
                        <span
                          className={
                            activeJob.qa_report.no_cached_image_reuse === false
                              ? 'text-red-700 font-semibold'
                              : 'text-emerald-700 font-semibold'
                          }
                        >
                          {activeJob.qa_report.no_cached_image_reuse === false
                            ? 'Detected (Blocked)'
                            : 'Blocked (Fresh visuals only)'}
                        </span>
                      </p>

                      {(activeJob.qa_report.reasons || []).length > 0 && (
                        <ul className="pt-2 space-y-1 text-xs text-red-700 list-disc pl-4">
                          {(activeJob.qa_report.reasons || []).map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500 mt-4">No QA report recorded yet.</p>
                  )}
                </div>
              </div>

              {/* Agent 7: Trending Kids SEO */}
              <div className="bg-white border border-slate-200 rounded-xl p-6">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Trending Kids SEO Metadata
                  </h3>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => onRefreshSeo(activeJob.job_id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Refresh SEO
                  </button>
                </div>

                {activeJob.publish_metadata ? (
                  <div className="mt-4 space-y-3 text-xs">
                    <div>
                      <p className="text-slate-500 font-medium">YouTube Shorts Title</p>
                      <p className="text-sm font-semibold text-slate-900 mt-0.5">
                        {activeJob.publish_metadata.title}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 font-medium">Description</p>
                      <p className="text-slate-700 mt-0.5 whitespace-pre-line leading-relaxed max-h-36 overflow-y-auto">
                        {activeJob.publish_metadata.description}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 font-medium">Trending Hashtags</p>
                      <p className="text-slate-800 font-mono mt-0.5">
                        {(activeJob.publish_metadata.hashtags || []).join('  ')}
                      </p>
                    </div>
                    <p className="pt-2 border-t border-slate-100 text-slate-500">
                      Made for Kids: Declared · Synthetic Media Disclosure:{' '}
                      {activeJob.publish_metadata.contains_synthetic_media ? 'Enabled' : 'Off'}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 mt-4">
                    SEO metadata will be generated automatically before publishing.
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {/* Studio Cut Clips Gallery (from Scraped YouTube Trends) */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Scissors className="w-4 h-4 text-amber-700" />
                  <h3 className="text-base font-semibold text-slate-900">
                    Cut Clips in Studio ({clipPlansList.length})
                  </h3>
                </div>
                <span className="text-xs text-slate-500">
                  Safe center-cropped clips with original audio stripped &amp; KikiMooTv narration mixed
                </span>
              </div>

              {clipPlansList.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No cut clip extractions queued yet. Click <span className="font-semibold text-slate-700">Run 24/7 Agent Now</span> or <span className="font-semibold text-slate-700">Cut Safe Clip (FFmpeg)</span> in 24/7 Trend DB &amp; Clips to queue safe YouTube clip cuts into Studio.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {clipPlansList.slice(0, 8).map((plan) => {
                    const linkedJob = jobsList.find(
                      (j) => j.clip_plan?.clip_id === plan.clip_id || j.source_video_id === plan.source_video_id,
                    );
                    const clipMediaUrl =
                      linkedJob?.rendered_video_url ||
                      (plan.output_path && plan.output_path.startsWith('/api/')
                        ? plan.output_path
                        : plan.execution_status === 'rendered'
                          ? `/api/media/clip/${encodeURIComponent(plan.clip_id)}.mp4`
                          : null);
                    const seg = plan.recommended_clips[0];
                    return (
                      <div key={plan.clip_id} className="border border-slate-200 rounded-xl p-4 space-y-2.5 bg-slate-50/50">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate" title={plan.source_title}>
                              {plan.source_title}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {plan.channel_name} · {seg ? `${seg.start_sec}s–${seg.end_sec}s (${seg.duration_sec}s)` : '24s crop'}
                            </p>
                          </div>
                          <span className="shrink-0 px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-mono text-[10px] font-semibold">
                            {plan.execution_status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        {clipMediaUrl ? (
                          <video
                            controls
                            playsInline
                            preload="metadata"
                            src={clipMediaUrl}
                            className="w-full max-h-[220px] rounded-lg bg-slate-950 border border-slate-200"
                          />
                        ) : (
                          <p className="text-[11px] text-slate-500 italic">
                            Waiting for Cloud Runner (yt-dlp + FFmpeg) to finish cutting MP4.
                          </p>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <a
                            href={`https://www.youtube.com/watch?v=${encodeURIComponent(plan.source_video_id)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-600 underline hover:text-slate-900"
                          >
                            Scraped YT Source
                          </a>
                          {linkedJob && (
                            <div className="flex flex-wrap items-center gap-2">
                              {linkedJob.status === 'ready_to_publish' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => onPublishJob(linkedJob.job_id, { mode: 'schedule' })}
                                    className="px-2 py-0.5 rounded bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-50"
                                  >
                                    Schedule
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => onPublishJob(linkedJob.job_id, { mode: 'publish_now' })}
                                    className="px-2 py-0.5 rounded bg-emerald-700 text-white font-semibold hover:bg-emerald-800 disabled:opacity-50"
                                  >
                                    Post Now
                                  </button>
                                </>
                              )}
                              {linkedJob.rendered_video_url && onPublishInstagram && (
                                <button
                                  type="button"
                                  disabled={busyAction !== null}
                                  onClick={() => onPublishInstagram(linkedJob.job_id)}
                                  className="px-2 py-0.5 rounded border border-pink-200 bg-pink-50 text-pink-800 font-semibold hover:bg-pink-100 disabled:opacity-50"
                                >
                                  {linkedJob.instagram_media_id ? 'IG Posted' : 'Post IG'}
                                </button>
                              )}
                              {(linkedJob.status === 'scheduled' || linkedJob.status === 'published') && (
                                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">
                                  {STATUS_LABELS[linkedJob.status]}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => onSelectJob(linkedJob.job_id)}
                                className="font-semibold text-indigo-700 hover:underline"
                              >
                                Inspect -&gt;
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
        </div>
      </section>
    </div>
  );
};
