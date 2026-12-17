import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Database,
  ExternalLink,
  Layers,
  Play,
  Plus,
  Radio,
  Scissors,
  Search,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Trash2,
} from 'lucide-react';
import type { ChannelSource, PipelineSnapshot, SafeClipPlan, TrendCandidate } from '../types';

interface ScoutViewProps {
  data: PipelineSnapshot;
  busyAction: string | null;
  onScout: () => void;
  onRunAgentNow: () => void;
  onProduceBatch: () => void;
  onProduceFromCandidate: (videoId: string) => void;
  onSkipCandidate: (videoId: string) => void;
  onAnalyzeClip: (videoId: string) => Promise<SafeClipPlan | null>;
  onExecuteClip: (videoId: string, allowOverride?: boolean) => Promise<SafeClipPlan | null>;
  onSaveChannel: (channel: Partial<ChannelSource> & { channel_id: string }) => void;
  onDeleteChannel: (channelId: string) => void;
  onInspectJob?: (jobId: string) => void;
  onAddCandidate: (payload: {
    title: string;
    channel_name?: string;
    url?: string;
    category?: string;
    view_count?: number;
    like_count?: number;
  }) => void;
}

function formatCompactCount(n: number): string {
  if (!n || n <= 0) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const ScoutView: React.FC<ScoutViewProps> = ({
  data,
  busyAction,
  onScout,
  onRunAgentNow,
  onProduceBatch,
  onProduceFromCandidate,
  onSkipCandidate,
  onAnalyzeClip,
  onExecuteClip,
  onSaveChannel,
  onDeleteChannel,
  onInspectJob,
  onAddCandidate,
}) => {
  const [filterMode, setFilterMode] = useState<
    'all' | 'batch1' | 'batch_next' | 'shorts' | 'unprocessed' | 'produced'
  >('all');
  const [query, setQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newChannelId, setNewChannelId] = useState('');
  const [newCategory, setNewCategory] = useState('nursery_rhymes');
  const [showAddClip, setShowAddClip] = useState(false);
  const [clipTitle, setClipTitle] = useState('');
  const [clipChannel, setClipChannel] = useState('Kids Educational Hub');
  const [clipUrl, setClipUrl] = useState('');
  const [clipViews, setClipViews] = useState('250000');
  const [clipLikes, setClipLikes] = useState('12000');
  const [activeClipPlan, setActiveClipPlan] = useState<SafeClipPlan | null>(
    data.clip_plans?.[0] ?? null,
  );
  const [allowHighRiskOverride, setAllowHighRiskOverride] = useState(false);

  const handleAddClipSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clipTitle.trim()) return;
    onAddCandidate({
      title: clipTitle.trim(),
      channel_name: clipChannel.trim() || 'Reference Kids Channel',
      url: clipUrl.trim() || undefined,
      view_count: Number(clipViews) || 0,
      like_count: Number(clipLikes) || 0,
    });
    setClipTitle('');
    setClipUrl('');
    setShowAddClip(false);
  };

  const handleOpenClipGuard = async (cand: TrendCandidate) => {
    setAllowHighRiskOverride(false);
    const plan = await onAnalyzeClip(cand.video_id);
    if (plan) setActiveClipPlan(plan);
  };

  const handleCutClip = async (videoId: string) => {
    const updated = await onExecuteClip(videoId, allowHighRiskOverride);
    if (updated) setActiveClipPlan(updated);
  };

  const filteredCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.candidates.filter((c) => {
      if (filterMode === 'batch1' && c.batch_number !== 1) return false;
      if (filterMode === 'batch_next' && (!c.batch_number || c.batch_number < 2)) return false;
      if (filterMode === 'shorts' && !c.is_short) return false;
      if (filterMode === 'unprocessed' && c.processed) return false;
      if (filterMode === 'produced' && !c.processed) return false;
      if (q && !c.title.toLowerCase().includes(q) && !c.channel_name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data.candidates, filterMode, query]);

  const handleAddChannel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newChannelId.trim()) return;
    onSaveChannel({
      name: newName.trim(),
      channel_id: newChannelId.trim(),
      category: newCategory,
      priority: 0.9,
      enabled: true,
    });
    setNewName('');
    setNewChannelId('');
    setShowAddForm(false);
  };

  const dailyGoal = data.settings.videos_per_day || 6;

  return (
    <div className="space-y-6">
      {/* 24/7 Trend Agent & SQLite Queue Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-slate-700" />
              <h2 className="text-base font-semibold text-slate-900">
                24/7 Autonomous Trend Agent &amp; Trending DB Queue
              </h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  data.daemon?.running
                    ? 'bg-sky-50 text-sky-700 border border-sky-200'
                    : data.daemon?.enabled
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600'
                }`}
              >
                {data.daemon?.running
                  ? 'Running in Background Thread...'
                  : data.daemon?.enabled
                    ? `Active 24/7 · Every ${data.daemon.interval_minutes}m`
                    : 'Manual Mode'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Saves every trending YouTube Kids video into <span className="font-mono">data/trends.db</span> ranked by views, likes, and velocity. After generating {dailyGoal} videos, the next {dailyGoal} queued trending ideas are ready for the next cycle.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={Boolean(data.daemon?.running) || busyAction === 'agent'}
              onClick={onRunAgentNow}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Radio className="w-3.5 h-3.5" />
              {data.daemon?.running || busyAction === 'agent'
                ? 'Running in Background...'
                : 'Run 24/7 Agent Now'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null || (data.db_stats?.queued_trends ?? 0) === 0}
              onClick={onProduceBatch}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" />
              {busyAction === 'batch'
                ? `Generating Batch (${dailyGoal})...`
                : `Generate Next Batch (${dailyGoal} Videos)`}
            </button>
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <span className="text-slate-500 flex items-center gap-1">
              <Database className="w-3.5 h-3.5" /> Saved in Trending DB
            </span>
            <p className="text-base font-semibold font-mono text-slate-900 mt-0.5 tabular-nums">
              {data.db_stats?.total_trends ?? data.candidates.length} trends
            </p>
          </div>
          <div>
            <span className="text-slate-500">Queued Backlog</span>
            <p className="text-base font-semibold font-mono text-slate-900 mt-0.5 tabular-nums">
              {data.db_stats?.queued_trends ?? 0} ({data.db_stats?.total_batches ?? 0} batches)
            </p>
          </div>
          <div>
            <span className="text-slate-500">Produced from DB</span>
            <p className="text-base font-semibold font-mono text-emerald-700 mt-0.5 tabular-nums">
              {data.db_stats?.produced_trends ?? 0} videos
            </p>
          </div>
          <div>
            <span className="text-slate-500">Clip Cutter Tools (FFmpeg + yt-dlp)</span>
            <p
              className={`text-xs font-mono mt-1 ${
                data.clip_tools?.ffmpeg && data.clip_tools?.ytdlp ? 'text-emerald-700' : 'text-slate-700'
              }`}
            >
              ffmpeg: {data.clip_tools?.ffmpeg ? 'Ready' : 'Not installed'} · yt-dlp:{' '}
              {data.clip_tools?.ytdlp ? 'Ready' : 'Not installed'}
            </p>
          </div>
        </div>
      </section>

      {/* Safe Clip Cutter & Trademark Strike Guard Panel */}
      {activeClipPlan && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <Scissors className="w-4 h-4 text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Safe Clip Cutter &amp; Trademark Strike Guard
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    activeClipPlan.strike_risk_level === 'high'
                      ? 'bg-red-50 text-red-700 border border-red-200'
                      : activeClipPlan.strike_risk_level === 'medium'
                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  }`}
                >
                  {activeClipPlan.strike_risk_level === 'high' ? (
                    <ShieldAlert className="w-3 h-3" />
                  ) : (
                    <ShieldCheck className="w-3 h-3" />
                  )}
                  {activeClipPlan.strike_risk_level.toUpperCase()} RISK ({activeClipPlan.strike_risk_score}/100)
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Source: <span className="font-medium text-slate-900">{activeClipPlan.source_title}</span> ({activeClipPlan.channel_name} · {formatCompactCount(activeClipPlan.view_count)} views · {formatCompactCount(activeClipPlan.like_count)} likes)
              </p>
            </div>

            <button
              type="button"
              onClick={() => setActiveClipPlan(null)}
              className="text-xs text-slate-500 hover:text-slate-900 underline"
            >
              Close Panel
            </button>
          </div>

          <div
            className={`rounded-lg border p-3.5 text-xs flex items-start gap-2.5 ${
              activeClipPlan.strike_risk_level === 'high'
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">
                Strategy: {activeClipPlan.recommended_strategy === 'recreate_original_ai_only'
                  ? 'Recreate 100% Original AI Scene (Recommended for Commercial IP)'
                  : 'Safe Transformative Clip + Strip Audio'}
              </p>
              <p>{activeClipPlan.compliance_warning}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">
                Excluded Trademark &amp; Strike Hazard Zones
              </h4>
              <ul className="space-y-2 text-xs">
                {activeClipPlan.excluded_zones.map((zone, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-slate-700">
                    <span className="font-mono text-[11px] bg-red-50 text-red-700 px-1.5 py-0.5 rounded shrink-0">
                      {zone.start_sec}s–{zone.end_sec}s
                    </span>
                    <div>
                      <span className="font-medium text-slate-900">
                        {zone.hazard_type.replace(/_/g, ' ')}:
                      </span>{' '}
                      {zone.reason}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">
                Safe Mid-Clip Cut Windows (Audio Stripped)
              </h4>
              {activeClipPlan.recommended_clips.map((seg, idx) => (
                <div key={idx} className="text-xs space-y-1 bg-slate-50 rounded-lg p-3">
                  <div className="flex items-center justify-between font-mono font-semibold text-slate-900">
                    <span>
                      Window #{idx + 1}: {seg.start_sec}s → {seg.end_sec}s ({seg.duration_sec}s)
                    </span>
                    <span className="text-emerald-700">Audio: -an stripped</span>
                  </div>
                  <p className="text-slate-600">{seg.crop_region}</p>
                  <p className="text-slate-600">{seg.visual_transform}</p>
                  <p className="text-slate-500 italic">{seg.reason_safe}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-slate-900 text-slate-100 rounded-lg p-3 text-[11px] font-mono overflow-x-auto">
            {activeClipPlan.ffmpeg_command_preview}
          </div>

          {(activeClipPlan.execution_status === 'rendered' || activeClipPlan.execution_status === 'completed') && activeClipPlan.output_path && (() => {
            const clipSrc = activeClipPlan.output_path.startsWith('/api/')
              ? activeClipPlan.output_path
              : `/api/media/clip/${encodeURIComponent(activeClipPlan.clip_id)}.mp4`;
            return (
              <div className="rounded-xl bg-slate-950 p-4 flex flex-col items-center gap-3">
                <video
                  controls
                  playsInline
                  preload="metadata"
                  src={clipSrc}
                  className="max-h-[380px] w-auto rounded-lg border border-slate-800"
                />
                <a
                  href={clipSrc}
                  download
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300 underline"
                >
                  Download Safe Watermark-Free Clip (.mp4)
                </a>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="text-xs text-slate-600">
              Status:{' '}
              <span className="font-semibold text-slate-900">
                {activeClipPlan.execution_status.replace(/_/g, ' ')}
              </span>
              {activeClipPlan.output_path && (
                <span className="ml-2 font-mono text-emerald-700">
                  Saved: {activeClipPlan.output_path}
                </span>
              )}
              {activeClipPlan.execution_status === 'tools_missing' && (
                <span className="ml-2 text-amber-700">
                  Install <span className="font-mono">ffmpeg</span> &amp;{' '}
                  <span className="font-mono">yt-dlp</span> on your machine to render MP4 clips locally.
                </span>
              )}
              {activeClipPlan.execution_status === 'queued_ci' && (
                <span className="ml-2 text-sky-700">
                  Queued for Cloud Runner (yt-dlp + ffmpeg) — runs on next GitHub Actions cycle or manual Run workflow.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {activeClipPlan.strike_risk_level === 'high' && (
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={allowHighRiskOverride}
                    onChange={(e) => setAllowHighRiskOverride(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Override high-risk block (transformative edit only)
                </label>
              )}
              <button
                type="button"
                disabled={
                  busyAction !== null ||
                  (activeClipPlan.strike_risk_level === 'high' && !allowHighRiskOverride)
                }
                onClick={() => handleCutClip(activeClipPlan.source_video_id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
              >
                <Scissors className="w-3.5 h-3.5" />
                {busyAction === `clip-cut-${activeClipPlan.source_video_id}`
                  ? 'Cutting Clip...'
                  : 'Cut Safe Clip (FFmpeg)'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => onProduceFromCandidate(activeClipPlan.source_video_id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Recreate 100% Original AI Short Instead
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Reference Channels Panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Monitored Kids Reference Channels
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero-quota YouTube RSS feeds + trending keyword scraping + 1-unit stats enrichment for views &amp; likes.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Channel
            </button>
            <button
              type="button"
              onClick={onScout}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Radio className="w-3.5 h-3.5" />
              {busyAction === 'scout' ? 'Scraping...' : 'Scrape Trends Now'}
            </button>
          </div>
        </div>

        {showAddForm && (
          <form
            onSubmit={handleAddChannel}
            className="mt-4 pb-4 border-b border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          >
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-slate-700 mb-1">Channel Name</label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Little Angel Nursery Rhymes"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                YouTube Channel ID (UC...)
              </label>
              <input
                type="text"
                required
                value={newChannelId}
                onChange={(e) => setNewChannelId(e.target.value)}
                placeholder="UC..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              >
                <option value="nursery_rhymes">Nursery Rhymes</option>
                <option value="stories_and_rhymes">Stories &amp; Rhymes</option>
                <option value="interactive_quiz">Interactive Quiz</option>
                <option value="bedtime_lullaby">Bedtime Lullaby</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                className="w-full px-3 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 whitespace-nowrap"
              >
                Save Channel
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto mt-2">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4">Channel</th>
                <th className="py-2.5 px-4">Channel ID</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4 text-right">Priority</th>
                <th className="py-2.5 pl-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {data.channels.map((ch) => (
                <tr key={ch.channel_id} className="hover:bg-slate-50/70">
                  <td className="py-3 pr-4 font-medium text-slate-900">{ch.name}</td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-500">{ch.channel_id}</td>
                  <td className="py-3 px-4 text-xs text-slate-600">{ch.category.replace(/_/g, ' ')}</td>
                  <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                    {(Number(ch.priority) || 1).toFixed(2)}
                  </td>
                  <td className="py-3 pl-4 text-right">
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => onSaveChannel({ ...ch, enabled: !ch.enabled })}
                        className={`text-xs font-medium whitespace-nowrap ${
                          ch.enabled
                            ? 'text-emerald-700 hover:text-emerald-900'
                            : 'text-slate-400 hover:text-slate-700'
                        }`}
                      >
                        {ch.enabled ? 'Active' : 'Paused'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteChannel(ch.channel_id)}
                        aria-label={`Remove ${ch.name}`}
                        className="text-slate-400 hover:text-red-600 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Ranked Trending DB Table */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Trending Database &amp; Batch Queue ({filteredCandidates.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sorted by views, likes, and velocity. Batch #1 = next {dailyGoal} videos; Batch #2+ = following {dailyGoal}-video cycles.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setShowAddClip((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Clip URL
            </button>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter trends..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none w-44"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['all', 'All'],
                  ['batch1', `Batch #1 (${dailyGoal})`],
                  ['batch_next', 'Batch #2+'],
                  ['shorts', 'Shorts'],
                  ['unprocessed', 'Scraped Queue'],
                  ['produced', 'Generated Videos'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setFilterMode(mode)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    filterMode === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {showAddClip && (
          <form
            onSubmit={handleAddClipSubmit}
            className="mt-4 pb-4 border-b border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          >
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reference Short Title
              </label>
              <input
                type="text"
                required
                value={clipTitle}
                onChange={(e) => setClipTitle(e.target.value)}
                placeholder="e.g. Rainbow Animal Counting #Shorts"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Channel</label>
              <input
                type="text"
                value={clipChannel}
                onChange={(e) => setClipChannel(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                YouTube URL (optional)
              </label>
              <input
                type="url"
                value={clipUrl}
                onChange={(e) => setClipUrl(e.target.value)}
                placeholder="https://www.youtube.com/shorts/..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-1">
              <label className="block text-xs font-medium text-slate-700 mb-1">Views</label>
              <input
                type="number"
                min={0}
                value={clipViews}
                onChange={(e) => setClipViews(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-1">
              <label className="block text-xs font-medium text-slate-700 mb-1">Likes</label>
              <input
                type="number"
                min={0}
                value={clipLikes}
                onChange={(e) => setClipLikes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                className="w-full px-3 py-2 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 whitespace-nowrap"
              >
                Save to DB
              </button>
            </div>
          </form>
        )}

        {filteredCandidates.length === 0 ? (
          <div className="py-14 text-center">
            <p className="text-sm font-medium text-slate-900">No trend candidates loaded</p>
            <p className="text-xs text-slate-500 mt-1">
              Click &ldquo;Scrape Trends Now&rdquo; above to fetch live kids videos into the database.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4">Trending Video</th>
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4 text-right">Views / Likes</th>
                  <th className="py-2.5 px-4">DB Batch</th>
                  <th className="py-2.5 pl-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredCandidates.slice(0, 40).map((cand) => {
                  const scoreVal = Number(cand.engagement_score ?? cand.velocity_score ?? 0);
                  const safeScore = Number.isFinite(scoreVal) ? scoreVal : 0;
                  const linkedJob = data.jobs.find(
                    (j) =>
                      j.job_id === cand.produced_job_id ||
                      j.source_video_id === cand.video_id,
                  );
                  const isClipCut = linkedJob?.render_engine_used === 'clip_cut_ci' || Boolean(linkedJob?.clip_plan);
                  const sourceLabel =
                    cand.source_method === 'youtube_api'
                      ? 'YT API'
                      : cand.source_method === 'keyword_search'
                        ? 'YT Scrape'
                        : cand.source_method === 'manual'
                          ? 'Manual'
                          : 'RSS';
                  return (
                  <tr key={cand.video_id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-4 max-w-md">
                      <div className="font-medium text-slate-900 truncate">{cand.title || 'Untitled Video'}</div>
                      <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                        <span>{cand.is_short ? 'Short' : 'Video'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-medium">
                          {sourceLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {(cand.published_at || '').slice(0, 10) || '—'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px]">
                          Score {safeScore.toFixed(0)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <a
                          href={cand.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                        >
                          Source
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {cand.channel_name}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 tabular-nums whitespace-nowrap">
                      <span>{formatCompactCount(cand.view_count)} views</span>
                      <span className="block text-[11px] text-slate-500">
                        {formatCompactCount(cand.like_count)} likes
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {cand.processed || linkedJob ? (
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md font-semibold text-[11px] ${
                              isClipCut
                                ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                : 'bg-teal-100 text-teal-800 border border-teal-200'
                            }`}
                          >
                            {isClipCut ? 'Cut Clip (Scraped YT)' : 'AI Video from Scraped'}
                          </span>
                          {linkedJob && (
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-slate-700 truncate max-w-[180px]" title={linkedJob.script?.title_working ?? linkedJob.job_id}>
                                {linkedJob.script?.title_working ?? linkedJob.job_id}
                              </span>
                              {onInspectJob && (
                                <button
                                  type="button"
                                  onClick={() => onInspectJob(linkedJob.job_id)}
                                  className="text-[11px] font-semibold text-indigo-700 hover:underline whitespace-nowrap"
                                >
                                  Open -&gt;
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ) : cand.queue_status === 'skipped' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-400">
                          Skipped
                        </span>
                      ) : cand.batch_number === 1 ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200">
                          Batch #1 (Next {dailyGoal})
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 font-medium">
                          Batch #{cand.batch_number ?? 2}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pl-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleOpenClipGuard(cand)}
                          title="Analyze Trademark & Safe Clip Cut"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Scissors className="w-3 h-3" />
                          Safe Clip
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => onProduceFromCandidate(cand.video_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-900 hover:text-white hover:border-slate-900 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          <Play className="w-3 h-3" />
                          Produce
                        </button>
                        {!cand.processed && cand.queue_status !== 'skipped' && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => onSkipCandidate(cand.video_id)}
                            title="Skip this trend and pull next item into Batch #1"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                          >
                            <SkipForward className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent 24/7 Scraper Runs Log */}
      {(data.scraper_runs?.length ?? 0) > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="text-sm font-semibold text-slate-900 pb-3 border-b border-slate-100">
            Recent 24/7 Scraper &amp; Agent Runs
          </h3>
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500">
                  <th className="py-2 pr-4">Finished (UTC)</th>
                  <th className="py-2 px-4">Trigger</th>
                  <th className="py-2 px-4 text-right">Scanned</th>
                  <th className="py-2 px-4 text-right">New Saved</th>
                  <th className="py-2 px-4 text-right">Stats Enriched</th>
                  <th className="py-2 pl-4">Warnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.scraper_runs?.slice(0, 8).map((run) => {
                  const warns = Array.isArray(run.warnings) ? run.warnings : [];
                  return (
                  <tr key={run.run_id}>
                    <td className="py-2 pr-4 font-mono text-slate-700 tabular-nums">
                      {(run.finished_at || '').slice(0, 19).replace('T', ' ')}
                    </td>
                    <td className="py-2 px-4 font-medium text-slate-800">{run.trigger_type}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">{run.videos_scanned ?? 0}</td>
                    <td className="py-2 px-4 text-right font-mono text-emerald-700 tabular-nums">
                      +{run.new_trends_saved ?? 0}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">
                      {run.enriched_with_stats ?? 0}
                    </td>
                    <td className="py-2 pl-4 text-slate-500 truncate max-w-xs" title={warns.join(' | ')}>
                      {warns.length === 0 ? 'Clean' : warns[0]}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
