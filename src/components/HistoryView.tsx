import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  History,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import {
  FORMAT_LABELS,
  STATUS_LABELS,
  type ContentFormat,
  type PipelineSnapshot,
} from '../types';

interface HistoryViewProps {
  data: PipelineSnapshot;
  onInspectJob: (jobId: string) => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ data, onInspectJob }) => {
  const [selectedDate, setSelectedDate] = useState<string>('all');
  const [selectedFormat, setSelectedFormat] = useState<'all' | ContentFormat>('all');
  const [sourceFilter, setSourceFilter] = useState<
    'all' | 'scraper_clip_cut' | 'ai_3d_generated' | 'admin_upload'
  >('all');
  const [similarityFilter, setSimilarityFilter] = useState<'all' | 'unique' | 'similar'>('all');

  const entries = data.posted_history?.entries ?? [];
  const dailySummaries = data.posted_history?.daily ?? [];
  const dailyGoal = data.settings.videos_per_day || 6;

  const todayUtc = new Date().toISOString().slice(0, 10);
  const todaySummary = dailySummaries.find((d) => d.date_utc === todayUtc);
  const totalSimilarFlagged = entries.filter((e) => e.is_similar_flag).length;
  const clipCutCount = entries.filter(
    (e) => e.creation_source === 'scraper_clip_cut' || e.clip_used,
  ).length;
  const ai3dCount = entries.filter(
    (e) => e.creation_source !== 'scraper_clip_cut' && !e.clip_used && e.creation_source !== 'admin_upload',
  ).length;
  const publishedOrScheduledCount = entries.filter(
    (e) => e.status === 'published' || e.status === 'scheduled',
  ).length;

  const filteredEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (selectedDate !== 'all' && entry.posted_date_utc !== selectedDate) return false;
      if (selectedFormat !== 'all' && entry.content_format !== selectedFormat) return false;
      const entrySource =
        entry.creation_source ?? (entry.clip_used ? 'scraper_clip_cut' : 'ai_3d_generated');
      if (sourceFilter !== 'all' && entrySource !== sourceFilter) return false;
      if (similarityFilter === 'unique' && entry.is_similar_flag) return false;
      if (similarityFilter === 'similar' && !entry.is_similar_flag) return false;
      return true;
    });
  }, [entries, selectedDate, selectedFormat, sourceFilter, similarityFilter]);

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Today&apos;s Videos ({todayUtc})</span>
            <CalendarDays className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {todaySummary?.total_count ?? 0}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              / {dailyGoal} daily goal
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {todaySummary
              ? `${todaySummary.published_count} live · ${todaySummary.scheduled_count} scheduled · ${todaySummary.ready_count} ready`
              : 'No videos generated for today yet'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Posted &amp; Scheduled Total</span>
            <History className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {publishedOrScheduledCount}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {clipCutCount} Cut Clips · {ai3dCount} AI 3D · {dailySummaries.length} active day{dailySummaries.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Similarity Audit</span>
            <ShieldCheck className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-semibold font-mono tabular-nums ${
                totalSimilarFlagged === 0 ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {totalSimilarFlagged === 0 ? '100% Unique' : `${totalSimilarFlagged} Similar`}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Checked against all prior Shorts (&le; 35% concept overlap gate)
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Trending DB Backlog</span>
            <Layers className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {data.db_stats?.queued_trends ?? 0}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              ({data.db_stats?.total_batches ?? 0} batches of {dailyGoal})
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Queued trending ideas ready after today&apos;s {dailyGoal} videos
          </p>
        </div>
      </section>

      {/* Daily Date-by-Date Posting & Similarity Breakdown */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Daily Posting Calendar &amp; Format Breakdown
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tracks how many videos were produced/posted per date, their content types, and whether any concepts overlapped.
            </p>
          </div>
          {selectedDate !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedDate('all')}
              className="text-xs font-medium text-slate-700 underline hover:text-slate-900"
            >
              Show All Dates
            </button>
          )}
        </div>

        {dailySummaries.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No posted or produced videos logged yet. Produce a Short or batch of 6 to start tracking daily history.
          </div>
        ) : (
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4">Date (UTC)</th>
                  <th className="py-2.5 px-4">Videos Count</th>
                  <th className="py-2.5 px-4">Video Types Posted</th>
                  <th className="py-2.5 px-4">Status Mix</th>
                  <th className="py-2.5 pl-4 text-right">Similarity Check</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dailySummaries.map((day) => {
                  const isSelected = selectedDate === day.date_utc;
                  const pct = Math.min(100, Math.round((day.total_count / day.daily_goal) * 100));
                  return (
                    <tr
                      key={day.date_utc}
                      onClick={() => setSelectedDate(isSelected ? 'all' : day.date_utc)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-3 pr-4 font-mono text-xs font-semibold text-slate-900">
                        {day.date_utc}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {day.total_count} / {day.daily_goal}
                          </span>
                          <div className="w-20 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-slate-900 rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => {
                            const cnt = day.format_counts[fmt] ?? 0;
                            if (cnt === 0) return null;
                            return (
                              <span
                                key={fmt}
                                className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium"
                              >
                                {FORMAT_LABELS[fmt]}: {cnt}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 font-mono">
                        {day.published_count} live · {day.scheduled_count} sched · {day.ready_count} ready
                      </td>
                      <td className="py-3 pl-4 text-right text-xs">
                        {day.similar_flagged_count === 0 ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            All Unique
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            {day.similar_flagged_count} Similar Flagged
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Detailed Video History & Similarity Audit Table */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Posted &amp; Produced Content Log ({filteredEntries.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every video&apos;s date, content type, trending inspiration source, and concept similarity score against prior uploads.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={sourceFilter}
              onChange={(e) =>
                setSourceFilter(
                  e.target.value as 'all' | 'scraper_clip_cut' | 'ai_3d_generated' | 'admin_upload',
                )
              }
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              <option value="all">All Sources ({entries.length})</option>
              <option value="scraper_clip_cut">Cut from Scraper ({clipCutCount})</option>
              <option value="ai_3d_generated">AI 3D Generated ({ai3dCount})</option>
              <option value="admin_upload">Custom Upload</option>
            </select>

            <select
              value={selectedFormat}
              onChange={(e) => setSelectedFormat(e.target.value as 'all' | ContentFormat)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              <option value="all">All Types</option>
              {(Object.keys(FORMAT_LABELS) as ContentFormat[]).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {FORMAT_LABELS[fmt]}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'unique', 'similar'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSimilarityFilter(mode)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    similarityFilter === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode === 'all' ? 'All' : mode === 'unique' ? 'Unique Only' : 'Similar Flagged'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredEntries.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No videos match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pr-4">Date &amp; Time (UTC)</th>
                  <th className="py-2.5 px-4">Posted Video &amp; World</th>
                  <th className="py-2.5 px-4">Creation Source</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Similarity Audit</th>
                  <th className="py-2.5 pl-4 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredEntries.map((entry) => {
                  const overlapPct = Math.round(entry.max_similarity * 100);
                  const srcKind =
                    entry.creation_source ?? (entry.clip_used ? 'scraper_clip_cut' : 'ai_3d_generated');
                  return (
                    <tr key={entry.history_id} className="hover:bg-slate-50/70">
                      <td className="py-3 pr-4 font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">
                        {entry.scheduled_or_posted_at.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="py-3 px-4 max-w-sm">
                        <p className="font-medium text-slate-900 truncate">{entry.title}</p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {entry.unique_world ? `World: ${entry.unique_world} · ` : ''}
                          {entry.source_video_id && !entry.source_video_id.startsWith('custom_') ? (
                            <a
                              href={`https://www.youtube.com/shorts/${entry.source_video_id}`}
                              target="_blank"
                              rel="noreferrer"
                              className="underline hover:text-slate-800"
                            >
                              Source: {entry.source_title}
                            </a>
                          ) : (
                            <>Trend: {entry.source_title}</>
                          )}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            srcKind === 'scraper_clip_cut'
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : srcKind === 'admin_upload'
                                ? 'bg-purple-50 text-purple-800 border border-purple-200'
                                : 'bg-sky-50 text-sky-800 border border-sky-200'
                          }`}
                        >
                          {srcKind === 'scraper_clip_cut'
                            ? 'Cut from Scraper'
                            : srcKind === 'admin_upload'
                              ? 'Custom Upload'
                              : 'AI 3D Generated'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 font-medium">
                          {FORMAT_LABELS[entry.content_format]}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            entry.status === 'published' || entry.status === 'scheduled'
                              ? 'text-emerald-700'
                              : entry.status === 'qa_failed'
                                ? 'text-red-700'
                                : 'text-slate-600'
                          }`}
                        >
                          {STATUS_LABELS[entry.status]}
                        </span>
                        {entry.youtube_video_id && (
                          <span className="block font-mono text-[10px] text-slate-400">
                            {entry.youtube_video_id}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs max-w-xs">
                        {entry.is_similar_flag ? (
                          <div className="text-amber-700">
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              Similar ({overlapPct}% overlap)
                            </span>
                            {entry.closest_title && (
                              <p className="text-[11px] text-amber-800/80 truncate mt-0.5">
                                Closest: &ldquo;{entry.closest_title}&rdquo;
                              </p>
                            )}
                          </div>
                        ) : (
                          <div className="text-emerald-700">
                            <span className="inline-flex items-center gap-1 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              Unique ({overlapPct}% overlap)
                            </span>
                            {entry.closest_title && (
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                Closest: {entry.closest_title}
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pl-4 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectJob(entry.job_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                        >
                          Open
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
