import React, { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Cpu,
  Film,
  Layers,
  Play,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { FORMAT_LABELS, STATUS_LABELS, type ContentFormat, type PipelineSnapshot } from '../types';
import { classifyJobOrigin, computeStudioPipelineProgress, type JobOriginKey } from '../utils/studioProgress';

interface OverviewViewProps {
  data: PipelineSnapshot;
  busyAction: string | null;
  onScout: () => void;
  onProduce: (payload: { custom_theme?: string; target_format?: ContentFormat }) => void;
  onProduceBatch: () => void;
  onPublishNext: () => void;
  onNavigate: (
    tab: 'overview' | 'scout' | 'studio' | 'schedule' | 'instagram' | 'history' | 'settings',
    jobId?: string,
  ) => void;
}

const AGENT_STEPS = [
  {
    index: '01',
    name: 'Channel & Trend Scout',
    detail: 'Polls curated kids channels via 0-quota RSS feeds and prioritizes Shorts velocity.',
  },
  {
    index: '02',
    name: 'Clip Deconstructor',
    detail: 'Abstracts 0-3s hooks, pacing beats, and learning themes without copying IP.',
  },
  {
    index: '03',
    name: 'Kids Scriptwriter',
    detail: 'Writes original 9:16 storyboards anchored to Pip, Milo, and Sunny.',
  },
  {
    index: '04',
    name: 'Audio Producer',
    detail: 'Synthesizes toddler-friendly TTS narration and Lyria 3 instrumental beds.',
  },
  {
    index: '05',
    name: 'Google Flow & Omni Visuals',
    detail: 'Exports scene-by-scene Google Flow Studio prompt packs or renders via Omni Flash.',
  },
  {
    index: '06',
    name: 'Assembler & COPPA QA',
    detail: 'Verifies vertical format, regex blocked-term safety, and Gemini Decisions originality.',
  },
  {
    index: '07',
    name: 'Trending SEO & 4h Publisher',
    detail: 'Generates compliant Made-for-Kids metadata, 3-5 hashtags, and clean 4-hour UTC slots (6 Shorts/day).',
  },
  {
    index: '08',
    name: 'Performance Analyst',
    detail: 'Tunes nursery rhyme, story, quiz, and lullaby weights from Shorts retention.',
  },
];

function formatUtcShort(iso: string | null): string {
  if (!iso) return 'Not scheduled';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(11, 16)} UTC · ${d.toISOString().slice(5, 10)}`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  data,
  busyAction,
  onScout,
  onProduce,
  onProduceBatch,
  onPublishNext,
  onNavigate,
}) => {
  const [customTheme, setCustomTheme] = useState('');
  const [targetFormat, setTargetFormat] = useState<ContentFormat>('nursery_rhyme');
  const [queueFormatFilter, setQueueFormatFilter] = useState<'all' | ContentFormat>('all');
  const [queueOriginFilter, setQueueOriginFilter] = useState<'all' | JobOriginKey>('all');

  const enabledChannels = data.channels.filter((c) => c.enabled).length;
  const readyCount = data.jobs.filter((j) => j.status === 'ready_to_publish').length;
  const awaitingFlowCount = data.jobs.filter((j) => j.status === 'awaiting_flow_render').length;
  const needsApprovalCount = data.jobs.filter((j) => j.status === 'awaiting_human_approval').length;
  const quotaSufficient = data.quota.daily_limit >= data.quota.units_needed_daily;
  const todayUtc = new Date().toISOString().slice(0, 10);
  const todaySummary = data.posted_history?.daily.find((d) => d.date_utc === todayUtc);
  const dailyGoal = data.settings.videos_per_day ?? 6;
  const spotlightJob =
    data.jobs.find((j) => j.status === 'awaiting_flow_render') ||
    data.jobs.find((j) => j.status === 'ready_to_publish') ||
    data.jobs[0] ||
    null;
  const spotlightProg = spotlightJob
    ? computeStudioPipelineProgress(spotlightJob, data.ai_models)
    : null;
  const aiModels = data.ai_models;
  const jobsList = Array.isArray(data?.jobs) ? data.jobs : [];
  const filteredQueueJobs = jobsList.filter((j) => {
    if (queueFormatFilter !== 'all' && (j.script?.content_format ?? j.brief?.target_format) !== queueFormatFilter) {
      return false;
    }
    if (queueOriginFilter !== 'all' && classifyJobOrigin(j).key !== queueOriginFilter) {
      return false;
    }
    return true;
  });

  const handleQuickProduce = (e: React.FormEvent) => {
    e.preventDefault();
    onProduce({
      custom_theme: customTheme.trim() || undefined,
      target_format: targetFormat,
    });
    setCustomTheme('');
  };

  return (
    <div className="space-y-8">
      {/* Primary KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Buffer Queue Depth</span>
            <Layers className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {data.buffer_depth}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              / {data.settings.target_buffer_size} target
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {readyCount} ready · {awaitingFlowCount} in Flow · {needsApprovalCount} pending review
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Next {data.settings.publish_interval_hours}-Hour Slot</span>
            <Clock className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
            {formatUtcShort(data.next_slot_utc)}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Today: {todaySummary?.total_count ?? 0} / {dailyGoal} goal ·{' '}
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="underline text-slate-700 hover:text-slate-900"
            >
              View History
            </button>
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>YouTube Quota Budget</span>
            <ShieldCheck className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {data.quota.used_units.toLocaleString()}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              / {data.quota.daily_limit.toLocaleString()}
            </span>
          </div>
          <p className={`mt-2 text-xs font-medium ${quotaSufficient ? 'text-emerald-700' : 'text-amber-700'}`}>
            {quotaSufficient
              ? `${data.quota.remaining_uploads} uploads left today`
              : `Need ${data.quota.units_needed_daily.toLocaleString()} units/day`}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>24/7 Trend DB &amp; Batches</span>
            <Radio className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {data.db_stats?.queued_trends ?? data.candidates.length}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              queued ({data.db_stats?.total_batches ?? 0} batches of {data.settings.videos_per_day ?? 6})
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {enabledChannels} channels · {data.daemon?.enabled ? '24/7 Scraper Active' : 'Manual Scout'}
            {data.last_scouted_at ? ` · ${formatUtcShort(data.last_scouted_at)}` : ''}
          </p>
        </div>
      </section>

      {/* Main Split: Quick Production Launchpad + Recent Jobs */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Generate Original Kids Short
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Runs Agents 2, 3, 5, 6, and 7 end-to-end: deconstructs the top trend (or your custom topic), writes a 9:16 storyboard with Pip, Milo, and Sunny, exports a Google Flow prompt pack, and runs COPPA QA.
            </p>

            <form onSubmit={handleQuickProduce} className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="custom-theme"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Topic or Reference Inspiration (optional)
                </label>
                <input
                  id="custom-theme"
                  type="text"
                  value={customTheme}
                  onChange={(e) => setCustomTheme(e.target.value)}
                  placeholder="Leave blank to use top scouted trend, or type a rhyme/story idea..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Target Kids Format
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setTargetFormat(fmt)}
                      className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors whitespace-nowrap truncate ${
                        targetFormat === fmt
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {FORMAT_LABELS[fmt]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-1 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="w-4 h-4" />
                  {busyAction === 'produce' ? 'Generating Short...' : 'Run Production Pipeline'}
                </button>
                <button
                  type="button"
                  onClick={onProduceBatch}
                  disabled={busyAction !== null || (data.db_stats?.queued_trends ?? 0) === 0}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Layers className="w-4 h-4" />
                  {busyAction === 'batch'
                    ? 'Generating Batch...'
                    : `Next ${data.settings.videos_per_day ?? 6}-Video Batch`}
                </button>
                <button
                  type="button"
                  onClick={onScout}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Radio className="w-4 h-4" />
                  {busyAction === 'scout' ? 'Scouting Feeds...' : 'Scout Channels'}
                </button>
              </div>
            </form>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              Engine: {data.settings.video_engine === 'flow_hybrid' ? 'Google Flow Hybrid Pack' : 'Automated Omni Flash'}
              {' · '}
              {data.uniqueness_stats?.total_worlds_bank ?? 16} rotating worlds · 0% cached frame reuse
            </span>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Configure
            </button>
          </div>
        </div>

        {/* Recent Pipeline Jobs */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Recent Production Queue</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Inspect storyboards, export Google Flow prompts, and approve Shorts for {data.settings.publish_interval_hours}-hour scheduling ({data.quota.uploads_needed_daily}/day).
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {readyCount > 0 && (
                <button
                  type="button"
                  onClick={onPublishNext}
                  disabled={busyAction !== null}
                  className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                >
                  Schedule Next
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('studio', spotlightJob?.job_id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                Open Studio
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Live AI Studio Models & Progress Spotlight */}
          <div className="mt-4 mb-3 rounded-xl bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 text-white p-4 border border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-200">
                <Cpu className="w-3.5 h-3.5 text-emerald-400" />
                <span>KikiMooTv Studio AI Stack</span>
              </div>
              <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                <span className="px-2 py-0.5 rounded bg-white/10 text-sky-200">
                  Script: {aiModels?.script_generation?.[0] ?? 'gemini-4-hydrogen'}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-amber-200">
                  Video: {aiModels?.video_rendering?.[0] ?? 'Wan-AI/Wan2.2-I2V-A14B'}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-emerald-200">
                  Image: {aiModels?.keyframe_imaging?.[3] ?? 'FLUX.1-schnell'}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-pink-200">
                  Voice: {aiModels?.voice_audio?.[0] ?? 'gemini-2.5-pro-preview-tts'}
                </span>
              </div>
            </div>

            {spotlightJob && spotlightProg ? (
              <div className="mt-3 pt-3 border-t border-white/10">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-white truncate">
                    {spotlightJob.script?.title_working ?? spotlightJob.source_title}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300 shrink-0 tabular-nums">
                    {spotlightProg.completedPct}% completed · {spotlightProg.remainingPct}% remaining
                  </span>
                </div>
                <div className="mt-2 h-2 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-sky-400 to-indigo-400 transition-all duration-500"
                    style={{ width: `${spotlightProg.completedPct}%` }}
                  />
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>
                    Stage: <strong className="text-white">{spotlightProg.activeStageLabel}</strong>
                  </span>
                  <span className="font-mono text-amber-200 truncate">
                    Model: {spotlightProg.activeRenderModel}
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-2.5 text-[11px] text-slate-300">
                All scripting, diffusion, Pixar keyframe, and expressive TTS models ready. Run the pipeline or click Open Studio.
              </p>
            )}
          </div>

          {jobsList.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-12 text-center">
              <Film className="w-8 h-8 text-slate-300 mb-3" />
              <p className="text-sm font-medium text-slate-900">No Shorts produced yet</p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm">
                Scout reference YouTube Shorts or click Run Production Pipeline to open your AI Studio storyboard.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-slate-100">
                <button
                  type="button"
                  onClick={() => setQueueFormatFilter('all')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    queueFormatFilter === 'all'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All ({jobsList.length})
                </button>
                {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => {
                  const cnt = jobsList.filter(
                    (j) => (j.script?.content_format ?? j.brief?.target_format) === fmt,
                  ).length;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setQueueFormatFilter(fmt)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                        queueFormatFilter === fmt
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {FORMAT_LABELS[fmt]} ({cnt})
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-slate-100">
                <button
                  type="button"
                  onClick={() => setQueueOriginFilter('all')}
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                    queueOriginFilter === 'all'
                      ? 'bg-slate-800 text-white'
                      : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Sources
                </button>
                {(
                  [
                    ['ai_from_scraped', 'AI from Scraped YT'],
                    ['clip_cut', 'Cut Clips'],
                    ['our_ai', 'Our AI Original'],
                    ['admin_upload', 'Custom Uploads'],
                  ] as const
                ).map(([ok, olabel]) => {
                  const ocnt = jobsList.filter((j) => classifyJobOrigin(j).key === ok).length;
                  return (
                    <button
                      key={ok}
                      type="button"
                      onClick={() => setQueueOriginFilter(ok)}
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        queueOriginFilter === ok
                          ? 'bg-teal-700 text-white'
                          : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {olabel} ({ocnt})
                    </button>
                  );
                })}
              </div>

              {filteredQueueJobs.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No videos match the selected format / source filter.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 mt-1">
                  {filteredQueueJobs.slice(0, 6).map((job) => {
                const prog = computeStudioPipelineProgress(job, data.ai_models);
                const origin = classifyJobOrigin(job);
                return (
                  <button
                    key={job.job_id}
                    type="button"
                    onClick={() => onNavigate('studio', job.job_id)}
                    className="w-full py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 px-2 -mx-2 rounded-lg transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">
                          {job.script?.title_working ?? job.source_title}
                        </p>
                        <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${origin.badgeClass}`}>
                          {origin.shortLabel}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        {job.script ? FORMAT_LABELS[job.script.content_format] : 'Draft'}
                        {' · '}
                        {job.script ? `${job.script.total_target_seconds}s` : '—'}
                        {' · '}
                        {prog.activeRenderModel}
                      </p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden max-w-[180px]">
                          <div
                            className={`h-full rounded-full ${
                              job.status === 'qa_failed' || job.status === 'rejected'
                                ? 'bg-red-500'
                                : prog.completedPct === 100
                                  ? 'bg-emerald-600'
                                  : 'bg-indigo-600'
                            }`}
                            style={{ width: `${prog.completedPct}%` }}
                          />
                        </div>
                        <span className="text-[10px] font-mono text-slate-500 tabular-nums">
                          {prog.completedPct}% / {prog.remainingPct}% left
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`text-xs font-medium ${
                          job.status === 'qa_failed' || job.status === 'rejected'
                            ? 'text-red-700'
                            : job.status === 'scheduled' || job.status === 'published' || job.status === 'ready_to_publish'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {STATUS_LABELS[job.status]}
                      </span>
                      <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                        {job.scheduled_publish_at
                          ? formatUtcShort(job.scheduled_publish_at)
                          : job.job_id}
                      </div>
                    </div>
                  </button>
                );
              })}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* 8-Agent Architecture Blueprint */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              8-Agent Autonomous Pipeline Architecture
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Continuous 24/7 scouting, original animation generation via Google Flow / Gemini, COPPA QA gating, and automated 4-hour posting (6 Shorts/day).
            </p>
          </div>
          <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
            8 active stages
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-5">
          {AGENT_STEPS.map((step) => (
            <div key={step.index} className="pt-3 border-t border-slate-100">
              <div className="flex items-baseline gap-2">
                <span className="text-xs font-mono font-semibold text-slate-400 tabular-nums">
                  {step.index}.
                </span>
                <h3 className="text-sm font-semibold text-slate-900">{step.name}</h3>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{step.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Verified Pipeline Code Review Fixes */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pipeline Code Review &amp; Applied Fixes
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Verified issues resolved across the Python 8-agent codebase and Express/React studio runtime.
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {data.audit_fixes.map((item) => (
            <div key={item.id} className="py-3 flex items-start justify-between gap-4">
              <div className="flex items-start gap-2.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-slate-900">{item.component}</p>
                  <p className="text-xs text-slate-600 mt-0.5">{item.summary}</p>
                </div>
              </div>
              <span className="text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                Verified
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
