import React, { useState } from 'react';
import { CalendarClock, Send, TrendingUp, Upload } from 'lucide-react';
import { FORMAT_LABELS, STATUS_LABELS, type ContentFormat, type PipelineSnapshot } from '../types';

interface ScheduleViewProps {
  data: PipelineSnapshot;
  busyAction: string | null;
  onPublishNext: (
    jobId?: string,
    options?: { mode?: 'schedule' | 'publish_now'; publish_at?: string },
  ) => void;
  onScheduleAllReady?: () => void;
  onUploadCustomVideo: (payload: {
    file: File;
    title: string;
    description?: string;
    content_format: ContentFormat;
    mode: 'schedule' | 'publish_now' | 'queue_only';
    publish_at?: string;
  }) => void;
  onTuneAnalytics: (payload: {
    job_id: string;
    views: number;
    likes: number;
    avg_view_percentage: number;
    viewed_vs_swiped_rate: number;
  }) => void;
}

export const ScheduleView: React.FC<ScheduleViewProps> = ({
  data,
  busyAction,
  onPublishNext,
  onScheduleAllReady,
  onUploadCustomVideo,
  onTuneAnalytics,
}) => {
  const scheduledAndPublished = data.jobs
    .filter((j) => j.status === 'scheduled' || j.status === 'published')
    .sort((a, b) => {
      const ta = Date.parse(a.scheduled_publish_at ?? a.published_at ?? a.created_at);
      const tb = Date.parse(b.scheduled_publish_at ?? b.published_at ?? b.created_at);
      return ta - tb;
    });

  const readyJobs = data.jobs.filter((j) => j.status === 'ready_to_publish');
  const tunableJobs = data.jobs.filter((j) => j.script !== null);

  const [publishJobId, setPublishJobId] = useState('');
  const [publishMode, setPublishMode] = useState<'schedule' | 'publish_now'>('schedule');
  const [publishAtLocal, setPublishAtLocal] = useState('');

  const [customFile, setCustomFile] = useState<File | null>(null);
  const [customTitle, setCustomTitle] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customFormat, setCustomFormat] = useState<ContentFormat>('nursery_rhyme');
  const [customMode, setCustomMode] = useState<'schedule' | 'publish_now' | 'queue_only'>('schedule');
  const [customPublishAt, setCustomPublishAt] = useState('');

  const [selectedJobId, setSelectedJobId] = useState(tunableJobs[0]?.job_id ?? '');
  const [views, setViews] = useState('4200');
  const [likes, setLikes] = useState('290');
  const [retention, setRetention] = useState('104');
  const [swipeRate, setSwipeRate] = useState('76');

  const interval = Math.max(1, data.settings.publish_interval_hours);
  const dailySlots: string[] = [];
  for (let h = 0; h < 24; h += interval) {
    dailySlots.push(`${String(h).padStart(2, '0')}:00 UTC`);
  }

  const handlePublishSelected = () => {
    const targetId = publishJobId || readyJobs[0]?.job_id;
    if (!targetId) return;
    onPublishNext(targetId, {
      mode: publishMode,
      publish_at:
        publishMode === 'schedule' && publishAtLocal
          ? new Date(publishAtLocal).toISOString()
          : undefined,
    });
  };

  const handleCustomUploadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customFile || !customTitle.trim()) return;
    onUploadCustomVideo({
      file: customFile,
      title: customTitle.trim(),
      description: customDesc.trim() || undefined,
      content_format: customFormat,
      mode: customMode,
      publish_at:
        customMode === 'schedule' && customPublishAt
          ? new Date(customPublishAt).toISOString()
          : undefined,
    });
    setCustomFile(null);
    setCustomTitle('');
    setCustomDesc('');
    setCustomPublishAt('');
  };

  const handleSubmitMetrics = (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedJobId || tunableJobs[0]?.job_id;
    if (!targetId) return;
    onTuneAnalytics({
      job_id: targetId,
      views: Number(views) || 0,
      likes: Number(likes) || 0,
      avg_view_percentage: Number(retention) || 85,
      viewed_vs_swiped_rate: Number(swipeRate) || 60,
    });
  };

  return (
    <div className="space-y-6">
      {/* Automated Broadcast Cadence Panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              24/7 Broadcast Schedule ({interval}-Hour Cadence · {data.quota.uploads_needed_daily} Shorts/day)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Non-colliding UTC release slots · Next available slot:{' '}
              <span className="font-mono text-slate-800">{data.next_slot_utc.slice(0, 16).replace('T', ' ')} UTC</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={publishJobId || readyJobs[0]?.job_id || ''}
              onChange={(e) => setPublishJobId(e.target.value)}
              disabled={readyJobs.length === 0}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 max-w-[200px]"
            >
              {readyJobs.length === 0 ? (
                <option value="">No ready Shorts</option>
              ) : (
                readyJobs.map((rj) => (
                  <option key={rj.job_id} value={rj.job_id}>
                    {rj.script?.title_working ?? rj.source_title}
                  </option>
                ))
              )}
            </select>
            <select
              value={publishMode}
              onChange={(e) => setPublishMode(e.target.value as 'schedule' | 'publish_now')}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800"
            >
              <option value="schedule">Schedule Time / Slot</option>
              <option value="publish_now">Post Now</option>
            </select>
            {publishMode === 'schedule' && (
              <input
                type="datetime-local"
                value={publishAtLocal}
                onChange={(e) => setPublishAtLocal(e.target.value)}
                title="Leave blank to use next 4h UTC slot"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              />
            )}
            <button
              type="button"
              disabled={busyAction !== null || readyJobs.length === 0}
              onClick={handlePublishSelected}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              {busyAction === 'publish'
                ? 'Uploading...'
                : publishMode === 'publish_now'
                  ? `Post Selected Now (${readyJobs.length})`
                  : publishAtLocal
                    ? 'Schedule at Selected Time'
                    : `Schedule Next Slot (${readyJobs.length})`}
            </button>
            {onScheduleAllReady && readyJobs.length > 1 && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={onScheduleAllReady}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
              >
                <CalendarClock className="w-3.5 h-3.5" />
                {busyAction === 'schedule_all'
                  ? 'Scheduling All...'
                  : `Schedule All Ready (${readyJobs.length})`}
              </button>
            )}
          </div>
        </div>

        {/* Daily Slot Grid (Today UTC) */}
        <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
          {dailySlots.map((slotLabel) => {
            const hourStr = slotLabel.slice(0, 2);
            const todayUtc = new Date().toISOString().slice(0, 10);
            const assigned = scheduledAndPublished.find((j) => {
              const ts = j.scheduled_publish_at ?? j.published_at;
              return ts && ts.slice(0, 10) === todayUtc && ts.slice(11, 13) === hourStr;
            });
            return (
              <div
                key={slotLabel}
                className={`rounded-lg border p-3 ${
                  assigned
                    ? 'border-slate-300 bg-slate-50'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-mono text-slate-500 tabular-nums">
                  <span>{slotLabel}</span>
                  <CalendarClock className="w-3.5 h-3.5 text-slate-400" />
                </div>
                {assigned ? (
                  <div className="mt-2">
                    <p className="text-xs font-semibold text-slate-900 truncate">
                      {assigned.script?.title_working ?? assigned.source_title}
                    </p>
                    <p className="text-[11px] text-emerald-700 mt-0.5">
                      {STATUS_LABELS[assigned.status]}
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-400">Open slot</p>
                )}
              </div>
            );
          })}
        </div>

        {/* Scheduled & Published Table */}
        {scheduledAndPublished.length > 0 && (
          <div className="mt-6 pt-5 border-t border-slate-100 overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="py-2 pr-4">Short Title</th>
                  <th className="py-2 px-4">Format</th>
                  <th className="py-2 px-4">Publish Slot (UTC)</th>
                  <th className="py-2 px-4">YouTube ID</th>
                  <th className="py-2 pl-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scheduledAndPublished.map((job) => (
                  <tr key={job.job_id}>
                    <td className="py-2.5 pr-4 font-medium text-slate-900">
                      {job.publish_metadata?.title ?? job.script?.title_working ?? job.source_title}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">
                      {job.script ? FORMAT_LABELS[job.script.content_format] : '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums">
                      {(job.scheduled_publish_at ?? job.published_at ?? '').slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500">
                      {job.youtube_video_id ?? '—'}
                    </td>
                    <td className="py-2.5 pl-4 text-right text-xs font-medium text-emerald-700">
                      {STATUS_LABELS[job.status]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Upload & Post Custom Video From Admin Side */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Upload className="w-4 h-4 text-slate-700" />
            Post Your Own Video (.mp4)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Upload a custom MP4 video from your device to post immediately, schedule for a chosen time, or save to the Ready queue.
          </p>
        </div>

        <form onSubmit={handleCustomUploadSubmit} className="mt-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">MP4 Video File</label>
            <input
              type="file"
              accept="video/mp4"
              required
              onChange={(e) => setCustomFile(e.target.files?.[0] ?? null)}
              className="w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200"
            />
          </div>

          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Video Title</label>
            <input
              type="text"
              required
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="e.g. KikiMooTv ABC Phonics #Shorts"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Content Type</label>
            <select
              value={customFormat}
              onChange={(e) => setCustomFormat(e.target.value as ContentFormat)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {FORMAT_LABELS[fmt]}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Description (optional)
            </label>
            <input
              type="text"
              value={customDesc}
              onChange={(e) => setCustomDesc(e.target.value)}
              placeholder="Short description for YouTube..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-700 mb-1">Upload Mode</label>
            <select
              value={customMode}
              onChange={(e) =>
                setCustomMode(e.target.value as 'schedule' | 'publish_now' | 'queue_only')
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="schedule">Schedule (Slot or Custom Time)</option>
              <option value="publish_now">Post Now</option>
              <option value="queue_only">Save to Ready Queue Only</option>
            </select>
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Schedule Date &amp; Time (optional)
            </label>
            <input
              type="datetime-local"
              disabled={customMode !== 'schedule'}
              value={customPublishAt}
              onChange={(e) => setCustomPublishAt(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 disabled:bg-slate-100"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={busyAction !== null || !customFile || !customTitle.trim()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              {busyAction === 'custom-upload' ? 'Uploading...' : 'Upload Video'}
            </button>
          </div>
        </form>
      </section>

      {/* Agent 8: Performance Analyst & Format Weight Optimization */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h3 className="text-sm font-semibold text-slate-900">
              Format Rotation Weights (Agent 8)
            </h3>
            <TrendingUp className="w-4 h-4 text-slate-400" />
          </div>
          <p className="text-xs text-slate-500 mt-2">
            High Shorts retention (&ge; 90%) and swipe-stay rates (&ge; 65%) automatically boost winning formats.
          </p>

          <div className="mt-4 space-y-3.5">
            {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => {
              const weight = data.format_weights[fmt] ?? 1.0;
              const pct = Math.min(100, Math.round((weight / 2.5) * 100));
              return (
                <div key={fmt}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">{FORMAT_LABELS[fmt]}</span>
                    <span className="font-mono text-slate-600 tabular-nums">{weight.toFixed(2)}x</span>
                  </div>
                  <div className="mt-1.5 h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-slate-900 rounded-full transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="text-sm font-semibold text-slate-900 pb-3 border-b border-slate-100">
            Record Shorts Retention Feedback
          </h3>

          {tunableJobs.length === 0 ? (
            <p className="text-xs text-slate-500 mt-4">
              Produce at least one Short to record performance feedback and tune format selection weights.
            </p>
          ) : (
            <form onSubmit={handleSubmitMetrics} className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Production Job
                </label>
                <select
                  value={selectedJobId || tunableJobs[0]?.job_id || ''}
                  onChange={(e) => setSelectedJobId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                >
                  {tunableJobs.map((j) => (
                    <option key={j.job_id} value={j.job_id}>
                      {j.script?.title_working} ({j.script ? FORMAT_LABELS[j.script.content_format] : ''})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Views</label>
                <input
                  type="number"
                  min={0}
                  value={views}
                  onChange={(e) => setViews(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Likes</label>
                <input
                  type="number"
                  min={0}
                  value={likes}
                  onChange={(e) => setLikes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Avg View Percentage (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  step="0.5"
                  value={retention}
                  onChange={(e) => setRetention(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Viewed vs Swiped Rate (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={swipeRate}
                  onChange={(e) => setSwipeRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2 pt-1">
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  Apply Performance Weight Update
                </button>
              </div>
            </form>
          )}
        </div>
      </section>
    </div>
  );
};
