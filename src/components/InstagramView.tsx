import React, { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Film, Instagram, Send, Sparkles } from 'lucide-react';
import type { PipelineRuntimeSettings, PipelineSnapshot, ProductionJob } from '../types';

interface InstagramViewProps {
  data: PipelineSnapshot;
  busyAction: string | null;
  onSaveSettings: (patch: Partial<PipelineRuntimeSettings>) => Promise<void>;
  onPublishToInstagram: (jobId: string, caption?: string) => Promise<void>;
  onInspectJob: (jobId: string) => void;
}

function defaultReelCaption(job: ProductionJob): string {
  const title = job.publish_metadata?.title || job.script?.title_working || job.source_title;
  const desc = job.publish_metadata?.description || job.script?.moral_or_learning_goal || '';
  const cleanTitle = title.replace(/#Shorts/gi, '').trim();
  const cleanDesc = desc.split('\n')[0]?.trim() || '';
  return `${cleanTitle}\n\n${cleanDesc}\n\n#Reels #InstagramReels #KidsLearning #KidsSongs #KikiMooTv`.trim();
}

export const InstagramView: React.FC<InstagramViewProps> = ({
  data,
  busyAction,
  onSaveSettings,
  onPublishToInstagram,
  onInspectJob,
}) => {
  const ig = data.instagram;
  const [enabled, setEnabled] = useState(Boolean(ig?.enabled ?? data.settings.instagram_enabled));
  const [autoPost, setAutoPost] = useState(Boolean(ig?.auto_post ?? data.settings.instagram_auto_post));
  const [accountId, setAccountId] = useState(ig?.account_id || data.settings.instagram_account_id || '');
  const [handle, setHandle] = useState(ig?.handle || data.settings.instagram_handle || '@kikimootv');
  const [captions, setCaptions] = useState<Record<string, string>>({});

  useEffect(() => {
    setEnabled(Boolean(data.instagram?.enabled ?? data.settings.instagram_enabled));
    setAutoPost(Boolean(data.instagram?.auto_post ?? data.settings.instagram_auto_post));
    setAccountId(data.instagram?.account_id || data.settings.instagram_account_id || '');
    setHandle(data.instagram?.handle || data.settings.instagram_handle || '@kikimootv');
  }, [data.instagram, data.settings]);

  const renderedJobs = data.jobs.filter((j) => Boolean(j.rendered_video_url) && j.status !== 'rejected');
  const readyForIg = renderedJobs.filter((j) => !j.instagram_media_id);
  const postedReels = data.jobs.filter((j) => Boolean(j.instagram_media_id));

  const totalDbVideos = data.db_stats?.total_generated_videos ?? data.jobs.length;
  const cleanupAt = data.db_stats?.db_cleanup_threshold ?? 1000;

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Reels Published</span>
            <Instagram className="w-4 h-4 text-pink-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1">
            {ig?.reels_posted_count ?? postedReels.length}
          </p>
          <p className="text-xs text-slate-500 mt-1">{handle || '@kikimootv'}</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Ready Rendered MP4s</span>
            <Film className="w-4 h-4 text-slate-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1">{readyForIg.length}</p>
          <p className="text-xs text-slate-500 mt-1">9:16 vertical videos ready for IG</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Auto Cross-Post</span>
            <Sparkles className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-lg font-bold text-slate-900 mt-1">
            {enabled && autoPost ? 'Active' : enabled ? 'Manual Only' : 'Paused'}
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {ig?.token_configured ? 'Token configured' : 'Needs INSTAGRAM_ACCESS_TOKEN'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Video DB Storage</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-lg font-bold text-slate-900 mt-1">
            {totalDbVideos} / {cleanupAt}
          </p>
          <p className="text-xs text-slate-500 mt-1">Auto-cleans old videos at {cleanupAt}</p>
        </div>
      </div>

      {/* Settings Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Instagram Reels Publishing Settings
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Connect an Instagram Business / Creator account via Meta Graph API v21.0 to cross-post rendered Shorts as Reels.
            </p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-medium ${
              ig?.token_configured && (accountId || ig?.account_id)
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-amber-50 text-amber-800 border border-amber-200'
            }`}
          >
            {ig?.token_configured ? 'Secret Configured' : 'Add INSTAGRAM_ACCESS_TOKEN Secret'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block text-xs">
            <span className="font-medium text-slate-700">Instagram Handle</span>
            <input
              type="text"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="@kikimootv"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>

          <label className="block text-xs">
            <span className="font-medium text-slate-700">Instagram Business Account ID (IG User ID)</span>
            <input
              type="text"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value.replace(/\D/g, ''))}
              placeholder="17841400000000000"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-6 text-sm">
          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Enable Instagram Reels</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
            <input
              type="checkbox"
              checked={autoPost}
              onChange={(e) => setAutoPost(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Auto cross-post new rendered Shorts as Reels</span>
          </label>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() =>
              void onSaveSettings({
                instagram_enabled: enabled,
                instagram_auto_post: autoPost,
                instagram_account_id: accountId.trim(),
                instagram_handle: handle.trim() || '@kikimootv',
              })
            }
            className="ml-auto inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
          >
            Save Instagram Settings
          </button>
        </div>

        <p className="mt-4 text-[11px] text-slate-500">
          Cloudflare Secrets required for live Meta posting: <code className="font-mono text-slate-700">INSTAGRAM_ACCESS_TOKEN</code> (with <code className="font-mono text-slate-700">instagram_content_publish</code> permission) and numeric <code className="font-mono text-slate-700">INSTAGRAM_IG_USER_ID</code>.
        </p>
      </div>

      {/* Ready Rendered Shorts Queue */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-slate-900">
          Rendered Shorts Ready for Instagram Reels ({readyForIg.length})
        </h3>
        {readyForIg.length === 0 ? (
          <p className="text-xs text-slate-500 mt-3">
            No unposted rendered MP4 videos right now. Produce/render a Short first, then publish or cross-post it directly here.
          </p>
        ) : (
          <div className="mt-4 space-y-4">
            {readyForIg.slice(0, 12).map((job) => {
              const captionVal = captions[job.job_id] ?? defaultReelCaption(job);
              return (
                <div
                  key={job.job_id}
                  className="border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row gap-4 justify-between"
                >
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onInspectJob(job.job_id)}
                        className="text-sm font-semibold text-slate-900 hover:underline text-left"
                      >
                        {job.script?.title_working ?? job.source_title}
                      </button>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px]">
                        {job.render_engine_used ?? 'mp4'}
                      </span>
                      {job.rendered_video_url && (
                        <a
                          href={job.rendered_video_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline"
                        >
                          Preview MP4 <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                    <textarea
                      rows={3}
                      value={captionVal}
                      onChange={(e) =>
                        setCaptions((prev) => ({ ...prev, [job.job_id]: e.target.value }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
                    />
                  </div>
                  <div className="flex items-end shrink-0">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void onPublishToInstagram(job.job_id, captionVal)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-pink-600 to-purple-600 text-white text-xs font-medium hover:opacity-95 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {busyAction === `ig-${job.job_id}`
                        ? 'Publishing Reel...'
                        : 'Post to Instagram Reels'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Published Instagram Reels Log */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-slate-900">
          Published Instagram Reels ({postedReels.length})
        </h3>
        {postedReels.length === 0 ? (
          <p className="text-xs text-slate-500 mt-3">No Reels published yet.</p>
        ) : (
          <div className="mt-4 divide-y divide-slate-100">
            {postedReels.map((job) => (
              <div
                key={job.job_id}
                className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 truncate">
                    {job.publish_metadata?.title || job.script?.title_working || job.source_title}
                  </p>
                  <p className="text-slate-500 mt-0.5 font-mono">
                    IG Media ID: {job.instagram_media_id} ·{' '}
                    {job.instagram_published_at
                      ? job.instagram_published_at.slice(0, 16).replace('T', ' ')
                      : ''}
                  </p>
                </div>
                {job.instagram_permalink && (
                  <a
                    href={job.instagram_permalink}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                  >
                    Open Reel <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
