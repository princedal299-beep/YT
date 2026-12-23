import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  FileVideo2,
  Film,
  History,
  Instagram,
  LayoutDashboard,
  LogOut,
  Menu,
  PauseCircle,
  Play,
  PlayCircle,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  addReferenceCandidate,
  analyzeSafeClip,
  approveJob,
  deleteChannel,
  executeSafeClip,
  fetchAuthSession,
  fetchPipelineState,
  loginAdmin,
  logoutAdmin,
  markFlowComplete,
  produceShort,
  produceTrendingBatch,
  publishNextJob,
  scheduleAllReadyJobs,
  publishToInstagram,
  refreshJobSeo,
  rejectJob,
  renderJobVideo,
  rerunJobQA,
  runAutonomousAgentNow,
  runScoutCycle,
  saveChannel,
  setApiCooldownHandler,
  setUnauthorizedHandler,
  skipCandidate,
  synthesizeVoicePreview,
  tuneAnalytics,
  unblockSecurityTarget,
  updateRuntimeSettings,
  uploadCustomVideo,
  uploadRecorded3DRender,
} from './api';
import { AdminLoginView } from './components/AdminLoginView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HistoryView } from './components/HistoryView';
import { InstagramView } from './components/InstagramView';
import { MediaInspectorView } from './components/MediaInspectorView';
import { OverviewView } from './components/OverviewView';
import { ScheduleView } from './components/ScheduleView';
import { ScoutView } from './components/ScoutView';
import { SettingsView } from './components/SettingsView';
import { StudioView } from './components/StudioView';
import type {
  AuthSessionState,
  ChannelSource,
  ContentFormat,
  PipelineRuntimeSettings,
  PipelineSnapshot,
} from './types';

type TabKey =
  | 'overview'
  | 'scout'
  | 'studio'
  | 'inspector'
  | 'schedule'
  | 'instagram'
  | 'history'
  | 'settings';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'overview', label: 'Pipeline Overview', icon: LayoutDashboard },
  { key: 'scout', label: '24/7 Trend DB & Clips', icon: Radio },
  { key: 'studio', label: 'KikiMooTv Studio', icon: Film },
  { key: 'inspector', label: 'Video & Sound QA', icon: FileVideo2 },
  { key: 'schedule', label: '4-Hour Schedule', icon: CalendarClock },
  { key: 'instagram', label: 'Instagram Reels', icon: Instagram },
  { key: 'history', label: 'Posted History & Audit', icon: History },
  { key: 'settings', label: 'Cast & Settings', icon: SlidersHorizontal },
];

export default function App() {
  const [authSession, setAuthSession] = useState<AuthSessionState | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [data, setData] = useState<PipelineSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [cooldownInfo, setCooldownInfo] = useState<{ remainingSeconds: number; message: string } | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const daemonWasRunningRef = useRef(false);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const snapshot = await fetchPipelineState();
      setData(snapshot);
      if (snapshot.jobs.length > 0) {
        setSelectedJobId((prev) => prev ?? snapshot.jobs[0].job_id);
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to reach pipeline server.');
    } finally {
      setLoading(false);
    }
  }, [showNotice]);

  useEffect(() => {
    setApiCooldownHandler(setCooldownInfo);
    setUnauthorizedHandler(() => {
      setAuthSession((prev) => ({
        authenticated: false,
        role: null,
        username: null,
        csrf_token: null,
        auth_configured: prev?.auth_configured ?? true,
      }));
      setData(null);
    });
    return () => {
      setApiCooldownHandler(null);
      setUnauthorizedHandler(null);
    };
  }, []);

  useEffect(() => {
    const isRunning = Boolean(data?.daemon?.running);
    if (!isRunning) {
      if (daemonWasRunningRef.current) {
        daemonWasRunningRef.current = false;
        showNotice('success', '24/7 background agent cycle finished and updated the queue.');
      }
      return;
    }
    daemonWasRunningRef.current = true;
    const pollId = window.setInterval(() => {
      void refreshState();
    }, 3000);
    return () => window.clearInterval(pollId);
  }, [data?.daemon?.running, refreshState, showNotice]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const session = await fetchAuthSession();
        if (!active) return;
        setAuthSession(session);
        if (session.authenticated && session.role === 'admin') {
          await refreshState();
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (!active) return;
        setAuthSession({
          authenticated: false,
          role: null,
          username: null,
          csrf_token: null,
          auth_configured: true,
        });
        setAuthError(err instanceof Error ? err.message : 'Could not verify admin session.');
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshState]);

  const handleAdminLogin = async (username: string, password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const session = await loginAdmin(username, password);
      setAuthSession(session);
      setLoading(true);
      await refreshState();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Admin login failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setAuthBusy(true);
    try {
      await logoutAdmin();
    } finally {
      setAuthSession((prev) => ({
        authenticated: false,
        role: null,
        username: null,
        csrf_token: null,
        auth_configured: prev?.auth_configured ?? true,
      }));
      setData(null);
      setAuthBusy(false);
    }
  };

  const handleScout = async () => {
    setBusyAction('scout');
    try {
      const res = await runScoutCycle();
      await refreshState();
      if (res.total_seen === 0 && res.warnings.length > 0) {
        showNotice(
          'error',
          `Scraper returned 0 videos: ${res.warnings[0]}${res.warnings.length > 1 ? ` (+${res.warnings.length - 1} more)` : ''}`,
        );
      } else {
        const warnSuffix = res.warnings.length > 0 ? ` (${res.warnings.length} feed warning)` : '';
        showNotice(
          'success',
          `Scouted ${res.total_seen} videos across enabled channels & keywords — ${res.newly_added} new candidates added${warnSuffix}.`,
        );
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Scout failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleProduce = async (payload: {
    video_id?: string;
    custom_theme?: string;
    target_format?: ContentFormat;
  }) => {
    setBusyAction('produce');
    try {
      const res = await produceShort(payload);
      await refreshState();
      setSelectedJobId(res.job.job_id);
      setActiveTab('studio');
      showNotice(
        'success',
        `Created "${res.job.script?.title_working ?? res.job.job_id}" with Google Flow prompt pack and COPPA QA report.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Production failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkFlowComplete = async (jobId: string) => {
    setBusyAction(`flow-${jobId}`);
    try {
      await markFlowComplete(jobId);
      await refreshState();
      showNotice('success', 'Google Flow rendered scenes confirmed and advanced in pipeline.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not update Flow status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenderVideo = async (jobId: string) => {
    setBusyAction(`render-${jobId}`);
    try {
      const res = await renderJobVideo(jobId);
      await refreshState();
      showNotice(
        'success',
        res.queued_for_ci
          ? res.message || 'Queued for Hugging Face Wan2.2 + Pixar Cloud Renderer.'
          : `Rendered 9:16 3D MP4 video using ${res.job.render_engine_used ?? 'Three.js 3D Stage'}.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Video rendering failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveRecordedVideo = async (jobId: string, blob: Blob) => {
    setBusyAction(`render-${jobId}`);
    try {
      await uploadRecorded3DRender(jobId, blob);
      await refreshState();
      showNotice('success', 'Saved interactive 3D video render to job.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Failed to save 3D video.');
      throw err;
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublishToInstagram = async (jobId: string, caption?: string) => {
    setBusyAction(`ig-${jobId}`);
    try {
      const res = await publishToInstagram(jobId, caption);
      await refreshState();
      showNotice('success', `Published Reel to Instagram (ID: ${res.instagram_media_id}).`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Instagram Reels publish failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSynthesizeAudio = async (
    jobId: string,
    options?: {
      voice?: 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
      style?: 'rhyme' | 'lullaby' | 'story' | 'quiz';
    },
  ) => {
    setBusyAction(`audio-${jobId}`);
    try {
      const audio = await synthesizeVoicePreview(jobId, options);
      showNotice(
        'success',
        `Melodious voice ready (${audio.voiceUsed ?? options?.voice ?? 'Kore'} · ${audio.styleUsed ?? options?.style ?? 'rhyme'}).`,
      );
      return audio;
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Voice synthesis failed.');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleRerunQA = async (jobId: string) => {
    setBusyAction(`qa-${jobId}`);
    try {
      const res = await rerunJobQA(jobId);
      await refreshState();
      showNotice(
        res.job.qa_report?.passed ? 'success' : 'error',
        res.job.qa_report?.passed
          ? 'COPPA & Originality QA passed.'
          : 'QA gate flagged issues — check report details.',
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'QA check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSeo = async (jobId: string) => {
    setBusyAction(`seo-${jobId}`);
    try {
      await refreshJobSeo(jobId);
      await refreshState();
      showNotice('success', 'Trending kids SEO title, description, and hashtags refreshed.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'SEO refresh failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApprove = async (jobId: string) => {
    setBusyAction(`approve-${jobId}`);
    try {
      await approveJob(jobId);
      await refreshState();
      showNotice('success', 'Short approved and moved into READY_TO_PUBLISH buffer.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (jobId: string) => {
    setBusyAction(`reject-${jobId}`);
    try {
      await rejectJob(jobId);
      await refreshState();
      showNotice('success', 'Job rejected and archived.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Rejection failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublishNext = async (
    jobId?: string,
    options?: { mode?: 'schedule' | 'publish_now'; publish_at?: string },
  ) => {
    setBusyAction('publish');
    try {
      const res = await publishNextJob(jobId, options);
      await refreshState();
      showNotice(
        'success',
        `${res.job.status === 'scheduled' ? 'Scheduled' : 'Published'} "${
          res.job.publish_metadata?.title ?? res.job.job_id
        }" for ${
          res.job.scheduled_publish_at
            ? `${res.job.scheduled_publish_at.slice(0, 16).replace('T', ' ')} UTC`
            : 'immediate publish'
        }.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Scheduling failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleScheduleAllReady = async () => {
    setBusyAction('schedule_all');
    try {
      const res = await scheduleAllReadyJobs();
      await refreshState();
      const parts = [`Scheduled ${res.scheduledCount} video${res.scheduledCount === 1 ? '' : 's'}`];
      if (res.requeuedCount > 0) parts.push(`re-queued ${res.requeuedCount} missing MP4`);
      if (res.skippedErrors.length > 0) parts.push(`skipped ${res.skippedErrors.length}`);
      showNotice(
        res.scheduledCount > 0 || res.requeuedCount > 0 ? 'success' : 'error',
        res.skippedErrors.length > 0
          ? `${parts.join(' · ')}. First issue: ${res.skippedErrors[0]}`
          : `${parts.join(' · ')}.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Bulk scheduling failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadCustomVideo = async (payload: {
    file: File;
    title: string;
    description?: string;
    content_format: ContentFormat;
    mode: 'schedule' | 'publish_now' | 'queue_only';
    publish_at?: string;
  }) => {
    setBusyAction('custom-upload');
    try {
      const res = await uploadCustomVideo(payload);
      await refreshState();
      setSelectedJobId(res.job.job_id);
      showNotice(
        'success',
        `Uploaded custom video "${res.job.script?.title_working ?? res.job.job_id}" (${res.job.status.replace(/_/g, ' ')}).`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Custom video upload failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const pipelineActive = Boolean(
    data?.settings?.autonomous_scraper_enabled || data?.settings?.auto_produce_enabled,
  );

  const handleTogglePipeline = async () => {
    setBusyAction('settings');
    const nextEnabled = !pipelineActive;
    try {
      await updateRuntimeSettings({
        autonomous_scraper_enabled: nextEnabled,
        auto_produce_enabled: nextEnabled,
      });
      await refreshState();
      showNotice(
        'success',
        nextEnabled ? '24/7 Pipeline resumed.' : '24/7 Pipeline stopped by admin.',
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not toggle pipeline.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveChannel = async (channel: Partial<ChannelSource> & { channel_id: string }) => {
    setBusyAction('channel');
    try {
      await saveChannel(channel);
      await refreshState();
      showNotice('success', 'Monitored channel list updated.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not save channel.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    setBusyAction('channel');
    try {
      await deleteChannel(channelId);
      await refreshState();
      showNotice('success', 'Channel removed from scout list.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not remove channel.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddCandidate = async (payload: {
    title: string;
    channel_name?: string;
    url?: string;
    category?: string;
    view_count?: number;
    like_count?: number;
  }) => {
    setBusyAction('candidate');
    try {
      await addReferenceCandidate(payload);
      await refreshState();
      showNotice('success', 'Reference kids Short saved to the Trending DB queue.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not add reference clip.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunAgentNow = async () => {
    try {
      const res = await runAutonomousAgentNow();
      await refreshState();
      if (res.skipped) {
        showNotice('error', res.reason ?? '24/7 Agent cycle already running in background.');
      } else if (res.background || res.running) {
        daemonWasRunningRef.current = true;
        showNotice(
          'success',
          '24/7 Agent started in a background worker thread — you can continue using all tabs freely.',
        );
      } else {
        showNotice(
          'success',
          `24/7 Agent scanned ${res.videos_scanned ?? 0} videos, saved ${res.new_trends_saved ?? 0} new trends to DB${
            res.batch_produced_count ? `, and generated ${res.batch_produced_count} Shorts` : ''
          }.`,
        );
      }
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : '24/7 Agent run failed.');
    }
  };

  const handleProduceBatch = async () => {
    setBusyAction('batch');
    const dailyGoal = data?.settings.videos_per_day ?? 6;
    try {
      const res = await produceTrendingBatch(dailyGoal);
      await refreshState();
      if (res.produced.length > 0) {
        setSelectedJobId(res.produced[0].job_id);
      }
      showNotice(
        res.produced.length > 0 ? 'success' : 'error',
        `Generated ${res.produced.length} Shorts from next queued trending DB batch${
          res.failed.length > 0 ? ` (${res.failed.length} failed)` : ''
        }.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Batch generation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSkipCandidate = async (videoId: string) => {
    setBusyAction(`skip-${videoId}`);
    try {
      await skipCandidate(videoId);
      await refreshState();
      showNotice('success', 'Trend skipped and Batch #1 rebalanced from DB.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not skip trend.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAnalyzeClip = async (videoId: string) => {
    setBusyAction(`clip-analyze-${videoId}`);
    try {
      const res = await analyzeSafeClip(videoId);
      await refreshState();
      showNotice(
        res.plan.strike_risk_level === 'high' ? 'error' : 'success',
        `Safe Clip Guard analyzed "${res.plan.source_title}" — Strike Risk: ${res.plan.strike_risk_level.toUpperCase()}.`,
      );
      return res.plan;
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Safe clip analysis failed.');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteClip = async (videoId: string, allowOverride = false) => {
    setBusyAction(`clip-cut-${videoId}`);
    try {
      const res = await executeSafeClip(videoId, allowOverride);
      await refreshState();
      if (res.plan.execution_status === 'rendered') {
        showNotice('success', `Safe watermark-free clip rendered to ${res.plan.output_path}.`);
      } else if (res.plan.execution_status === 'tools_missing') {
        showNotice(
          'error',
          'Clip plan saved, but ffmpeg / yt-dlp are not installed on this host for local MP4 rendering.',
        );
      } else if (res.plan.execution_status === 'blocked_high_risk') {
        showNotice(
          'error',
          'Blocked by Trademark Strike Guard. Recreate with original AI visuals or acknowledge override.',
        );
      }
      return res.plan;
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Clip cut failed.');
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (patch: Partial<PipelineRuntimeSettings>) => {
    setBusyAction('settings');
    try {
      await updateRuntimeSettings(patch);
      await refreshState();
      showNotice('success', 'Pipeline cadence and engine settings saved.');
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnblockSecurityTarget = async (targetKey: string) => {
    setBusyAction('security');
    try {
      await unblockSecurityTarget(targetKey);
      await refreshState();
      showNotice('success', `Unblocked ${targetKey}.`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not unblock target.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTuneAnalytics = async (payload: {
    job_id: string;
    views: number;
    likes: number;
    avg_view_percentage: number;
    viewed_vs_swiped_rate: number;
  }) => {
    setBusyAction('analytics');
    try {
      const res = await tuneAnalytics(payload);
      await refreshState();
      showNotice(
        'success',
        `Updated ${res.content_format.replace(/_/g, ' ')} format weight to ${res.updated_weight.toFixed(2)}x.`,
      );
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Could not apply analytics update.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleNavigate = (tab: TabKey, jobId?: string) => {
    if (jobId) setSelectedJobId(jobId);
    setActiveTab(tab);
    setMobileMenuOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const activeNavLabel = NAV_ITEMS.find((n) => n.key === activeTab)?.label ?? 'Pipeline Overview';

  if (authSession === null) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Checking admin access...
      </div>
    );
  }

  if (!authSession.authenticated || authSession.role !== 'admin') {
    return (
      <AdminLoginView
        authConfigured={authSession.auth_configured}
        busy={authBusy}
        error={authError}
        onLogin={handleAdminLogin}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white border-r border-slate-200 px-4 py-6">
        <div className="px-2 pb-6 border-b border-slate-100">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            KikiMooTv Studio
          </span>
        </div>

        <nav className="mt-5 space-y-1 flex-1" aria-label="Workspace navigation">
          {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
            const isActive = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleNavigate(key)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="pt-4 border-t border-slate-100 px-2 text-xs text-slate-500 space-y-3">
          <div>
            <p className="font-medium text-slate-700">24/7 Kids Shorts Cadence</p>
            <p className="mt-1 font-mono tabular-nums">
              Every {data?.settings?.publish_interval_hours ?? 4}h (
              {data?.settings?.videos_per_day ??
                Math.floor(24 / Math.max(1, data?.settings?.publish_interval_hours ?? 4))}
              /day) · Made for Kids
            </p>
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-slate-100">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
              <ShieldCheck className="w-3.5 h-3.5" />
              {authSession.username} (admin)
            </span>
            <button
              type="button"
              onClick={handleAdminLogout}
              disabled={authBusy}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              <LogOut className="w-3 h-3" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <button
            type="button"
            aria-label="Close navigation menu"
            className="fixed inset-0 bg-slate-900/40 cursor-default"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-64 max-w-[80vw] bg-white h-full p-5 flex flex-col z-50">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <span className="text-base font-bold text-slate-900">KikiMooTv Studio</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="mt-4 space-y-1 flex-1">
              {NAV_ITEMS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleNavigate(key)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                    activeTab === key
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
            <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                <ShieldCheck className="w-3.5 h-3.5" />
                {authSession.username} (admin)
              </span>
              <button
                type="button"
                onClick={handleAdminLogout}
                disabled={authBusy}
                className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
              >
                <LogOut className="w-3 h-3" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-500 truncate">
              <span>KikiMooTv</span>
              <span className="mx-2 text-slate-300">/</span>
              <span className="font-semibold text-slate-900">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={busyAction === 'settings'}
              onClick={handleTogglePipeline}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0 ${
                pipelineActive
                  ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
              }`}
            >
              {pipelineActive ? (
                <PauseCircle className="w-3.5 h-3.5" />
              ) : (
                <PlayCircle className="w-3.5 h-3.5" />
              )}
              {pipelineActive ? 'Stop Pipeline' : 'Resume Pipeline'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleScout}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Radio className="w-3.5 h-3.5" />
              {busyAction === 'scout' ? 'Scouting...' : 'Scout Trends'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleProduce({})}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {busyAction === 'produce' ? 'Generating...' : 'Produce Short'}
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-8 py-6 max-w-7xl w-full mx-auto space-y-5">
          {cooldownInfo && (
            <div
              role="status"
              className="rounded-xl border bg-amber-50 border-amber-300 text-amber-950 px-4 py-3 text-sm flex items-center justify-between gap-4"
            >
              <span>
                <strong>API Cooldown Active:</strong> {cooldownInfo.message} — automatically retrying in{' '}
                <span className="font-mono font-semibold">
                  {Math.floor(cooldownInfo.remainingSeconds / 60)}:
                  {String(cooldownInfo.remainingSeconds % 60).padStart(2, '0')}
                </span>
              </span>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between gap-4 ${
                notice.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss notification"
                className="text-xs font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {loading || !data ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="bg-white border border-slate-200 rounded-xl p-5 h-28 animate-pulse"
                />
              ))}
            </div>
          ) : (
            <ErrorBoundary fallbackTitle="Tab Render Recovery" resetKey={activeTab}>
              {activeTab === 'overview' && (
                <OverviewView
                  data={data}
                  busyAction={busyAction}
                  onScout={handleScout}
                  onProduce={handleProduce}
                  onProduceBatch={handleProduceBatch}
                  onPublishNext={() => handlePublishNext()}
                  onNavigate={handleNavigate}
                />
              )}
              {activeTab === 'scout' && (
                <ScoutView
                  data={data}
                  busyAction={busyAction}
                  onScout={handleScout}
                  onRunAgentNow={handleRunAgentNow}
                  onProduceBatch={handleProduceBatch}
                  onProduceFromCandidate={(videoId) => handleProduce({ video_id: videoId })}
                  onSkipCandidate={handleSkipCandidate}
                  onAnalyzeClip={handleAnalyzeClip}
                  onExecuteClip={handleExecuteClip}
                  onSaveChannel={handleSaveChannel}
                  onDeleteChannel={handleDeleteChannel}
                  onInspectJob={(jobId) => handleNavigate('studio', jobId)}
                  onAddCandidate={handleAddCandidate}
                />
              )}
              {activeTab === 'studio' && (
                <StudioView
                  data={data}
                  selectedJobId={selectedJobId}
                  busyAction={busyAction}
                  onSelectJob={setSelectedJobId}
                  onMarkFlowComplete={handleMarkFlowComplete}
                  onRenderVideo={handleRenderVideo}
                  onSaveRecordedVideo={handleSaveRecordedVideo}
                  onSynthesizeAudio={handleSynthesizeAudio}
                  onRerunQA={handleRerunQA}
                  onRefreshSeo={handleRefreshSeo}
                  onApprove={handleApprove}
                  onReject={handleReject}
                  onPublishJob={(jobId, options) => handlePublishNext(jobId, options)}
                  onPublishInstagram={(jobId) => handlePublishToInstagram(jobId)}
                  onInspectQuality={(jobId) => handleNavigate('inspector', jobId)}
                />
              )}
              {activeTab === 'inspector' && (
                <MediaInspectorView
                  data={data}
                  selectedJobId={selectedJobId}
                  busyAction={busyAction}
                  onSelectJob={setSelectedJobId}
                  onRenderVideo={handleRenderVideo}
                  onOpenStudio={(jobId) => handleNavigate('studio', jobId)}
                  onSynthesizeAudio={handleSynthesizeAudio}
                />
              )}
              {activeTab === 'schedule' && (
                <ScheduleView
                  data={data}
                  busyAction={busyAction}
                  onPublishNext={(jobId, options) => handlePublishNext(jobId, options)}
                  onScheduleAllReady={handleScheduleAllReady}
                  onUploadCustomVideo={handleUploadCustomVideo}
                  onTuneAnalytics={handleTuneAnalytics}
                />
              )}
              {activeTab === 'instagram' && (
                <InstagramView
                  data={data}
                  busyAction={busyAction}
                  onSaveSettings={handleSaveSettings}
                  onPublishToInstagram={handlePublishToInstagram}
                  onInspectJob={(jobId) => handleNavigate('studio', jobId)}
                />
              )}
              {activeTab === 'history' && (
                <HistoryView
                  data={data}
                  onInspectJob={(jobId) => handleNavigate('studio', jobId)}
                />
              )}
              {activeTab === 'settings' && (
                <SettingsView
                  data={data}
                  busyAction={busyAction}
                  onSaveSettings={handleSaveSettings}
                  onUnblockSecurityTarget={handleUnblockSecurityTarget}
                />
              )}
            </ErrorBoundary>
          )}
        </main>
      </div>
    </div>
  );
}
