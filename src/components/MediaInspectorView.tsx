import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Film,
  Loader2,
  Music,
  RefreshCw,
  Search,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { downloadMediaFile, fetchMediaInspect, getMusicBedUrl } from '../api';
import {
  FORMAT_LABELS,
  STATUS_LABELS,
  type MediaInspectReport,
  type MediaQualityCheck,
  type PipelineSnapshot,
} from '../types';

type VoiceChoice = 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
type TimbreChoice = 'marimba' | 'musicbox' | 'kalimba';
type StyleChoice = 'rhyme' | 'lullaby' | 'story' | 'quiz';
type AudioSourceKey = 'idle' | 'video' | 'music' | 'voice';

interface MediaInspectorViewProps {
  data: PipelineSnapshot;
  selectedJobId: string | null;
  busyAction: string | null;
  onSelectJob: (jobId: string) => void;
  onRenderVideo: (jobId: string) => void;
  onOpenStudio: (jobId: string) => void;
  onSynthesizeAudio: (
    jobId: string,
    options?: { voice?: VoiceChoice; style?: StyleChoice },
  ) => Promise<{
    audioBase64: string;
    mimeType: string;
    voiceUsed?: string;
    styleUsed?: string;
  } | null>;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatBitrate(bps: number | null | undefined): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

function formatSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${s.toFixed(1)}s`;
}

function StatusGlyph({ status }: { status: MediaQualityCheck['status'] }) {
  if (status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Pass
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        Warn
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        Fail
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
      <Clock className="w-3.5 h-3.5 shrink-0" />
      Pending
    </span>
  );
}

const SOURCE_LABELS: Record<AudioSourceKey, string> = {
  idle: 'No audio playing',
  video: 'Rendered Video Audio',
  music: 'StoryBox Music-Box Bed',
  voice: 'Melodic Voice Preview',
};

export const MediaInspectorView: React.FC<MediaInspectorViewProps> = ({
  data,
  selectedJobId,
  busyAction,
  onSelectJob,
  onRenderVideo,
  onOpenStudio,
  onSynthesizeAudio,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'rendered' | 'pending'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [report, setReport] = useState<MediaInspectReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const [voiceChoice, setVoiceChoice] = useState<VoiceChoice>('Kore');
  const [styleChoice, setStyleChoice] = useState<StyleChoice>('rhyme');
  const [timbreChoice, setTimbreChoice] = useState<TimbreChoice>('marimba');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceUrls, setVoiceUrls] = useState<
    Record<string, { url: string; voice: string; style: string }>
  >({});

  const [activeAudioSource, setActiveAudioSource] = useState<AudioSourceKey>('idle');
  const [meterDb, setMeterDb] = useState<number | null>(null);
  const [videoTime, setVideoTime] = useState(0);
  const [videoMuted, setVideoMuted] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const musicRef = useRef<HTMLAudioElement | null>(null);
  const voiceRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const connectedElsRef = useRef<WeakSet<HTMLMediaElement>>(new WeakSet());
  const rafRef = useRef<number | null>(null);
  const lastDbPushRef = useRef<number>(0);

  const jobs = useMemo(() => (Array.isArray(data?.jobs) ? data.jobs : []), [data?.jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      const hasRender = Boolean(job.rendered_video_url);
      if (filterMode === 'rendered' && !hasRender) return false;
      if (filterMode === 'pending' && hasRender) return false;
      if (!q) return true;
      const title = (job.script?.title_working ?? job.source_title ?? '').toLowerCase();
      return title.includes(q) || job.job_id.toLowerCase().includes(q);
    });
  }, [jobs, filterMode, searchQuery]);

  const activeJob = useMemo(() => {
    if (selectedJobId) {
      const found = jobs.find((j) => j.job_id === selectedJobId);
      if (found) return found;
    }
    return filteredJobs[0] ?? jobs[0] ?? null;
  }, [jobs, filteredJobs, selectedJobId]);

  const loadReport = useCallback(async (jobId: string) => {
    setLoadingReport(true);
    setReportError(null);
    try {
      const res = await fetchMediaInspect(jobId);
      setReport(res);
    } catch (err) {
      setReport(null);
      setReportError(err instanceof Error ? err.message : 'Unable to inspect media file.');
    } finally {
      setLoadingReport(false);
    }
  }, []);

  const activeJobId = activeJob?.job_id ?? null;
  const activeJobRenderedUrl = activeJob?.rendered_video_url ?? null;
  const activeJobUpdatedAt = activeJob?.updated_at ?? null;

  useEffect(() => {
    if (!activeJobId) {
      setReport(null);
      return;
    }
    setActiveAudioSource('idle');
    setMeterDb(null);
    setVideoTime(0);
    setVoiceError(null);
    void loadReport(activeJobId);
  }, [activeJobId, activeJobRenderedUrl, activeJobUpdatedAt, loadReport]);

  const ensureAnalyser = useCallback((el: HTMLMediaElement | null) => {
    if (!el || typeof window === 'undefined') return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new Ctx();
      }
      const ctx = audioCtxRef.current;
      if (!analyserRef.current) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.8;
        analyser.connect(ctx.destination);
        analyserRef.current = analyser;
      }
      if (!connectedElsRef.current.has(el)) {
        const src = ctx.createMediaElementSource(el);
        src.connect(analyserRef.current);
        connectedElsRef.current.add(el);
      }
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
    } catch {
      // If the browser blocks Web Audio capture on this element, playback continues normally.
    }
  }, []);

  const stopOtherAudio = useCallback((keep: AudioSourceKey) => {
    if (keep !== 'video' && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
    if (keep !== 'music' && musicRef.current && !musicRef.current.paused) {
      musicRef.current.pause();
    }
    if (keep !== 'voice' && voiceRef.current && !voiceRef.current.paused) {
      voiceRef.current.pause();
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const drawIdleBars = () => {
      const { width, height } = canvas;
      ctx2d.clearRect(0, 0, width, height);
      ctx2d.fillStyle = '#0f172a';
      ctx2d.fillRect(0, 0, width, height);
      const bars = 40;
      const gap = 4;
      const barW = (width - gap * (bars + 1)) / bars;
      ctx2d.fillStyle = '#334155';
      for (let i = 0; i < bars; i += 1) {
        const x = gap + i * (barW + gap);
        ctx2d.fillRect(x, height / 2 - 2, barW, 4);
      }
    };

    const draw = () => {
      const analyser = analyserRef.current;
      if (!analyser || activeAudioSource === 'idle') {
        drawIdleBars();
        return;
      }

      const bins = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(bins);

      const { width, height } = canvas;
      ctx2d.fillStyle = '#0f172a';
      ctx2d.fillRect(0, 0, width, height);

      const bars = 40;
      const gap = 4;
      const barW = (width - gap * (bars + 1)) / bars;
      let sumSq = 0;

      for (let i = 0; i < bars; i += 1) {
        const binIdx = Math.min(bins.length - 1, Math.floor((i / bars) * (bins.length * 0.85)));
        const val = bins[binIdx] / 255;
        sumSq += val * val;
        const barH = Math.max(4, val * (height - 20));
        const x = gap + i * (barW + gap);
        const y = height - barH - 8;

        ctx2d.fillStyle = val > 0.82 ? '#f59e0b' : val > 0.52 ? '#10b981' : '#38bdf8';
        ctx2d.fillRect(x, y, barW, barH);
      }

      const now = performance.now();
      if (now - lastDbPushRef.current > 120) {
        lastDbPushRef.current = now;
        const rms = Math.sqrt(sumSq / bars);
        const db = rms > 0.001 ? Math.max(-60, 20 * Math.log10(rms)) : -60;
        setMeterDb(Number(db.toFixed(1)));
      }

      rafRef.current = requestAnimationFrame(draw);
    };

    if (activeAudioSource === 'idle') {
      drawIdleBars();
    } else {
      rafRef.current = requestAnimationFrame(draw);
    }

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [activeAudioSource]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  const handleSynthesizeVoice = async () => {
    if (!activeJob) return;
    setVoiceError(null);
    const res = await onSynthesizeAudio(activeJob.job_id, {
      voice: voiceChoice,
      style: styleChoice,
    });
    if (!res) {
      setVoiceError(
        data.ai_models?.keys_configured?.gemini === false
          ? 'GEMINI_API_KEY is not configured on the server. Add it to your environment to generate live melodic voice narration.'
          : 'Voice synthesis did not return audio. Check server logs or API quota.',
      );
      return;
    }
    const mime = res.mimeType || 'audio/wav';
    const url = `data:${mime};base64,${res.audioBase64}`;
    setVoiceUrls((prev) => ({
      ...prev,
      [activeJob.job_id]: {
        url,
        voice: res.voiceUsed ?? voiceChoice,
        style: res.styleUsed ?? styleChoice,
      },
    }));
  };

  const renderedCount = jobs.filter((j) => Boolean(j.rendered_video_url)).length;
  const activeVoice = activeJob ? voiceUrls[activeJob.job_id] : undefined;
  const musicBedSrc = activeJob ? getMusicBedUrl(activeJob.job_id, timbreChoice) : '';

  const sceneRows = useMemo(() => {
    const scenes = activeJob?.script?.scenes ?? [];
    let cursor = 0;
    return scenes.map((sc) => {
      const start = cursor;
      cursor += sc.duration_seconds || 0;
      return { ...sc, startSec: start, endSec: cursor };
    });
  }, [activeJob?.script?.scenes]);

  const activeSceneIndex = useMemo(() => {
    if (videoTime <= 0 || sceneRows.length === 0) return -1;
    const hit = sceneRows.find((s) => videoTime >= s.startSec && videoTime < s.endSec);
    return hit ? hit.scene_index : -1;
  }, [videoTime, sceneRows]);

  const qualityTextClass =
    report?.quality_level === 'pass'
      ? 'text-emerald-700'
      : report?.quality_level === 'fail'
        ? 'text-red-700'
        : report?.quality_level === 'warn'
          ? 'text-amber-700'
          : 'text-slate-700';

  if (jobs.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <Film className="w-8 h-8 text-slate-400 mx-auto" />
        <h2 className="mt-3 text-base font-semibold text-slate-900">
          No generated shorts to inspect yet
        </h2>
        <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
          Produce a short from the Studio or header bar first. Once generated, you can watch the video, audition the music bed and voice, and verify codec quality here.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Job Selector Rail */}
      <aside className="lg:col-span-3 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-100 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Shorts Queue</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {renderedCount}/{jobs.length} MP4
            </span>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search title or job ID"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
            />
          </div>

          <div className="grid grid-cols-3 gap-1 bg-slate-100 p-0.5 rounded-lg text-xs">
            {(
              [
                ['all', 'All'],
                ['rendered', 'Rendered'],
                ['pending', 'Draft'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                  filterMode === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="max-h-[680px] overflow-y-auto divide-y divide-slate-100">
          {filteredJobs.length === 0 ? (
            <p className="p-4 text-xs text-slate-500">No jobs match this filter.</p>
          ) : (
            filteredJobs.map((job) => {
              const isSelected = activeJob?.job_id === job.job_id;
              const fmt = job.script?.content_format ?? job.brief?.target_format;
              const title = job.script?.title_working ?? job.source_title;
              return (
                <button
                  key={job.job_id}
                  type="button"
                  onClick={() => onSelectJob(job.job_id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    isSelected ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-900'
                  }`}
                >
                  <div className="text-sm font-medium leading-snug line-clamp-2">{title}</div>
                  <div
                    className={`mt-1 text-xs font-mono tabular-nums truncate ${
                      isSelected ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    {job.rendered_video_url ? 'MP4 ready' : 'No MP4'} ·{' '}
                    {job.script ? `${job.script.total_target_seconds}s` : '—'}
                    {fmt ? ` · ${FORMAT_LABELS[fmt]}` : ''}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Inspector Workspace */}
      <section className="lg:col-span-9 space-y-5 min-w-0">
        {activeJob && (
          <>
            {/* Header & Actions */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <h1 className="text-lg font-semibold text-slate-900 leading-snug">
                  {activeJob.script?.title_working ?? activeJob.source_title}
                </h1>
                <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums break-words">
                  {activeJob.job_id} · {STATUS_LABELS[activeJob.status]}
                  {activeJob.script?.content_format
                    ? ` · ${FORMAT_LABELS[activeJob.script.content_format]}`
                    : ''}
                  {report?.engine_used
                    ? ` · Engine: ${report.engine_used.replace(/_/g, ' ')}`
                    : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void loadReport(activeJob.job_id)}
                  disabled={loadingReport}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingReport ? 'animate-spin' : ''}`} />
                  Re-check Specs
                </button>
                <button
                  type="button"
                  onClick={() => onOpenStudio(activeJob.job_id)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  3D Stage
                </button>
                <button
                  type="button"
                  onClick={() => onRenderVideo(activeJob.job_id)}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {busyAction === 'render' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Film className="w-3.5 h-3.5" />
                  )}
                  {report?.exists ? 'Re-render MP4' : 'Render MP4'}
                </button>
              </div>
            </div>

            {reportError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                {reportError}
              </div>
            )}

            {report?.render_warning && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <div>
                  <strong className="font-semibold">Render note:</strong> {report.render_warning}
                </div>
              </div>
            )}

            {/* 4-Cell Real FFprobe Technical Summary Strip */}
            <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-200">
              <div className="p-4">
                <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                  Output Quality
                </div>
                <div className={`mt-1.5 text-sm font-semibold ${qualityTextClass}`}>
                  {loadingReport ? 'Inspecting…' : report?.quality_grade ?? '—'}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                  {report?.container_format ? report.container_format.split(',')[0].toUpperCase() : 'No file'}
                  {report?.video.codec ? ` · ${report.video.codec.toUpperCase()}` : ''}
                </div>
              </div>

              <div className="p-4">
                <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                  Resolution &amp; FPS
                </div>
                <div className="mt-1.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                  {report?.video.width && report?.video.height
                    ? `${report.video.width}×${report.video.height}`
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                  {report?.video.aspect_ratio ?? '—'} ·{' '}
                  {report?.video.fps ? `${report.video.fps} fps` : '—'} ·{' '}
                  {report?.video.pixel_format ?? '—'}
                </div>
              </div>

              <div className="p-4">
                <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                  Audio Stream
                </div>
                <div
                  className={`mt-1.5 text-sm font-semibold font-mono tabular-nums ${
                    report?.exists && !report.audio.has_audio ? 'text-red-700' : 'text-slate-900'
                  }`}
                >
                  {report?.audio.has_audio
                    ? `${(report.audio.codec ?? 'audio').toUpperCase()} · ${
                        report.audio.sample_rate_hz
                          ? `${(report.audio.sample_rate_hz / 1000).toFixed(1)} kHz`
                          : '—'
                      }`
                    : report?.exists
                      ? 'Missing'
                      : '—'}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                  {report?.audio.channels === 2
                    ? 'Stereo'
                    : report?.audio.channels === 1
                      ? 'Mono'
                      : '—'}{' '}
                  · {formatBitrate(report?.audio.bitrate_bps)}
                </div>
              </div>

              <div className="p-4">
                <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                  Size &amp; Duration
                </div>
                <div className="mt-1.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                  {formatBytes(report?.file_size_bytes)}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                  {formatSeconds(report?.duration_sec)} · {formatBitrate(report?.overall_bitrate_bps)}
                </div>
              </div>
            </div>

            {/* Split Video & Sound Inspection Stage */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
              {/* Video Player Panel */}
              <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h2 className="text-sm font-semibold text-slate-900">Generated Video</h2>
                  {report?.video_url && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVideoMuted((m) => !m)}
                        aria-label={videoMuted ? 'Unmute video' : 'Mute video'}
                        className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                      >
                        {videoMuted ? (
                          <VolumeX className="w-3.5 h-3.5" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void downloadMediaFile(report.video_url!, `${activeJob.job_id}.mp4`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Download className="w-3 h-3" />
                        MP4
                      </button>
                    </div>
                  )}
                </div>

                {report?.video_url ? (
                  <>
                    <div className="mt-4 flex-1 flex items-center justify-center bg-slate-950 rounded-lg p-3">
                      <video
                        ref={videoRef}
                        controls
                        playsInline
                        muted={videoMuted}
                        preload="metadata"
                        src={`${report.video_url}?t=${encodeURIComponent(activeJob.updated_at)}`}
                        onPlay={() => {
                          stopOtherAudio('video');
                          ensureAnalyser(videoRef.current);
                          setActiveAudioSource('video');
                        }}
                        onPause={() => {
                          if (activeAudioSource === 'video') {
                            setActiveAudioSource('idle');
                            setMeterDb(null);
                          }
                        }}
                        onEnded={() => {
                          if (activeAudioSource === 'video') {
                            setActiveAudioSource('idle');
                            setMeterDb(null);
                          }
                        }}
                        onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                        className="max-h-[440px] w-auto aspect-[9/16] rounded bg-black"
                      />
                    </div>
                    <div className="mt-3 flex items-center justify-between text-xs font-mono tabular-nums text-slate-500">
                      <span>Playhead {formatSeconds(videoTime)}</span>
                      {report.srt_url ? (
                        <button
                          type="button"
                          onClick={() => void downloadMediaFile(report.srt_url!, `${activeJob.job_id}.srt`)}
                          className="inline-flex items-center gap-1 font-sans font-medium text-slate-700 hover:text-slate-900 underline"
                        >
                          <FileText className="w-3 h-3" />
                          Download .SRT
                        </button>
                      ) : (
                        <span>No .SRT file</span>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="mt-4 flex-1 min-h-[340px] flex flex-col items-center justify-center text-center bg-slate-50 rounded-lg border border-dashed border-slate-300 p-6">
                    <Film className="w-8 h-8 text-slate-400" />
                    <p className="mt-3 text-sm font-medium text-slate-800">
                      No MP4 file saved for this short yet
                    </p>
                    <p className="mt-1 text-xs text-slate-500 max-w-xs">
                      Record directly from the interactive 3D Stage in your browser, or run the server render to create a 1080×1920 MP4.
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenStudio(activeJob.job_id)}
                      className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open 3D Stage Recorder
                    </button>
                  </div>
                )}
              </div>

              {/* Audio Studio & Live Level Meter */}
              <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Sound Check &amp; Live Level Meter
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {SOURCE_LABELS[activeAudioSource]}
                    {meterDb !== null ? ` · ${meterDb.toFixed(1)} dB` : ''}
                  </span>
                </div>

                {/* Real Web Audio AnalyserNode Spectrum Canvas */}
                <div className="mt-4 rounded-lg overflow-hidden border border-slate-900 bg-slate-950">
                  <canvas
                    ref={canvasRef}
                    width={640}
                    height={108}
                    aria-label="Live audio frequency level meter"
                    className="w-full h-[108px] block"
                  />
                </div>

                <div className="mt-4 divide-y divide-slate-100 flex-1">
                  {/* Track 1: Embedded Video Audio */}
                  <div className="py-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-xs font-semibold text-slate-900">
                        1. Embedded Video Track
                      </div>
                      <StatusGlyph
                        status={
                          !report?.exists
                            ? 'pending'
                            : report.audio.has_audio
                              ? (report.audio.sample_rate_hz ?? 0) >= 44100 &&
                                (report.audio.channels ?? 0) >= 2
                                ? 'pass'
                                : 'warn'
                              : 'fail'
                        }
                      />
                    </div>
                    <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                      {!report?.exists
                        ? 'Render an MP4 to probe the final mixed soundtrack.'
                        : report.audio.has_audio
                          ? `${(report.audio.codec ?? 'unknown').toUpperCase()} · ${
                              report.audio.sample_rate_hz
                                ? `${(report.audio.sample_rate_hz / 1000).toFixed(1)} kHz`
                                : '—'
                            } · ${
                              report.audio.channels === 2
                                ? 'Stereo'
                                : report.audio.channels === 1
                                  ? 'Mono'
                                  : `${report.audio.channels ?? '—'} ch`
                            } · ${formatBitrate(report.audio.bitrate_bps)}`
                          : 'No audio stream found inside the rendered MP4.'}
                    </p>
                  </div>

                  {/* Track 2: StoryBox Music-Box Bed */}
                  <div className="py-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        <Music className="w-3.5 h-3.5 text-slate-500" />
                        2. StoryBox Music-Box Bed
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500">
                        Preset: {report?.music_bed_preset ?? 'twinkle'} ·{' '}
                        {report?.music_bed_bpm ?? 104} BPM · 44.1 kHz Stereo WAV
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-slate-500">
                        StoryBox stereo instrument bed with warm pad, ukulele arpeggio, upright bass, and room reverb.
                      </p>
                      <select
                        value={timbreChoice}
                        onChange={(e) => {
                          setTimbreChoice(e.target.value as TimbreChoice);
                          if (musicRef.current && !musicRef.current.paused) {
                            musicRef.current.pause();
                          }
                        }}
                        aria-label="Music instrument timbre"
                        className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 shrink-0"
                      >
                        <option value="marimba">Marimba (Warm Wood)</option>
                        <option value="musicbox">Music Box (Celesta)</option>
                        <option value="kalimba">Kalimba (Plucked)</option>
                      </select>
                    </div>
                    <audio
                      ref={musicRef}
                      controls
                      preload="none"
                      src={musicBedSrc}
                      onPlay={() => {
                        stopOtherAudio('music');
                        ensureAnalyser(musicRef.current);
                        setActiveAudioSource('music');
                      }}
                      onPause={() => {
                        if (activeAudioSource === 'music') {
                          setActiveAudioSource('idle');
                          setMeterDb(null);
                        }
                      }}
                      onEnded={() => {
                        if (activeAudioSource === 'music') {
                          setActiveAudioSource('idle');
                          setMeterDb(null);
                        }
                      }}
                      className="w-full h-9"
                    />
                  </div>

                  {/* Track 3: Melodic Voice Preview (gemini-3.8-flash-tts) */}
                  <div className="py-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        <Volume2 className="w-3.5 h-3.5 text-slate-500" />
                        3. Melodic Narration Preview
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">
                        gemini-3.8-flash-tts
                        {report?.gemini_key_configured === false ? ' · Key missing' : ''}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={voiceChoice}
                        onChange={(e) => setVoiceChoice(e.target.value as VoiceChoice)}
                        aria-label="Narrator voice"
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="Kore">Kore (Warm Female)</option>
                        <option value="Puck">Puck (Playful Kid-Friendly)</option>
                        <option value="Zephyr">Zephyr (Gentle Airy)</option>
                        <option value="Charon">Charon (Gentle Storyteller)</option>
                        <option value="Fenrir">Fenrir (Cozy Deep)</option>
                      </select>

                      <select
                        value={styleChoice}
                        onChange={(e) => setStyleChoice(e.target.value as StyleChoice)}
                        aria-label="Delivery style"
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="rhyme">Nursery Rhyme</option>
                        <option value="lullaby">Lullaby</option>
                        <option value="story">Storybook Tale</option>
                        <option value="quiz">Interactive Quiz</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => void handleSynthesizeVoice()}
                        disabled={busyAction !== null}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {busyAction === 'audio' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        {activeVoice ? 'Regenerate Voice' : 'Generate Voice Preview'}
                      </button>
                    </div>

                    {voiceError && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        {voiceError}
                      </div>
                    )}

                    {activeVoice ? (
                      <div className="space-y-1.5">
                        <audio
                          ref={voiceRef}
                          controls
                          src={activeVoice.url}
                          onPlay={() => {
                            stopOtherAudio('voice');
                            ensureAnalyser(voiceRef.current);
                            setActiveAudioSource('voice');
                          }}
                          onPause={() => {
                            if (activeAudioSource === 'voice') {
                              setActiveAudioSource('idle');
                              setMeterDb(null);
                            }
                          }}
                          onEnded={() => {
                            if (activeAudioSource === 'voice') {
                              setActiveAudioSource('idle');
                              setMeterDb(null);
                            }
                          }}
                          className="w-full h-9"
                        />
                        <p className="text-[11px] font-mono text-slate-500">
                          Voice: {activeVoice.voice} · Style: {activeVoice.style}
                        </p>
                      </div>
                    ) : (
                      !voiceError && (
                        <p className="text-xs text-slate-500">
                          {report?.gemini_key_configured === false
                            ? 'Server GEMINI_API_KEY is not set yet, so live AI narration cannot run. You can still audition the local StoryBox Music-Box Bed above.'
                            : 'Generate a voice preview to hear how the nursery rhyme sounds before mixing it into the final MP4.'}
                        </p>
                      )
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Real Technical Verification Checklist */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Quality Verification Checklist
                </h2>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  ffmpeg: {report?.ffmpeg_available ? 'ready' : 'missing'} · ffprobe:{' '}
                  {report?.ffprobe_available ? 'ready' : 'missing'}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 text-[11px] font-medium uppercase tracking-wide text-slate-500 bg-slate-50/70">
                      <th className="py-2.5 px-5">Check</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Measured</th>
                      <th className="py-2.5 px-5">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {(report?.checks ?? []).map((chk) => (
                      <tr key={chk.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-5 font-medium text-slate-900 whitespace-nowrap">
                          {chk.label}
                        </td>
                        <td className="py-2.5 px-4">
                          <StatusGlyph status={chk.status} />
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {chk.measured}
                        </td>
                        <td className="py-2.5 px-5 text-slate-500">{chk.detail}</td>
                      </tr>
                    ))}
                    {!loadingReport && (!report || report.checks.length === 0) && (
                      <tr>
                        <td colSpan={4} className="py-6 px-5 text-center text-slate-500">
                          No probe data available yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Scene & Lyric Alignment Table */}
            {sceneRows.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Scene &amp; Lyric Alignment
                  </h2>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {sceneRows.length} scenes ·{' '}
                    {sceneRows.reduce((s, r) => s + (r.duration_seconds || 0), 0).toFixed(1)}s script
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] font-medium uppercase tracking-wide text-slate-500 bg-slate-50/70">
                        <th className="py-2.5 px-5">Time</th>
                        <th className="py-2.5 px-4">Lyric / Narration</th>
                        <th className="py-2.5 px-4">Caption</th>
                        <th className="py-2.5 px-5">Camera</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {sceneRows.map((sc) => {
                        const isPlayingNow = sc.scene_index === activeSceneIndex;
                        return (
                          <tr
                            key={sc.scene_index}
                            className={isPlayingNow ? 'bg-emerald-50/70' : 'hover:bg-slate-50/70'}
                          >
                            <td className="py-2.5 px-5 font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                              <span className="font-semibold text-slate-900">S{sc.scene_index}</span>
                              <div className="text-[11px] text-slate-500">
                                {sc.startSec.toFixed(1)}–{sc.endSec.toFixed(1)}s
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-slate-800 align-top">
                              {sc.narration_or_lyric}
                            </td>
                            <td className="py-2.5 px-4 font-medium text-slate-700 align-top">
                              {sc.caption_text}
                            </td>
                            <td className="py-2.5 px-5 text-slate-500 align-top">
                              {sc.camera_motion}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
