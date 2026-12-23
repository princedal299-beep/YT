import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProductionJob } from './types.ts';
import { getFfmpegExecutable } from './renderer.ts';
import { jobToStage3DProject } from '../src/engine3d/types.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const RENDERS_DIR = path.resolve(DATA_DIR, 'renders');
const SAFE_JOB_RE = /^job_[a-f0-9]{6,20}$/;

export interface MediaQualityCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'pending';
  measured: string;
  detail: string;
}

export interface MediaVideoStreamInfo {
  has_video: boolean;
  codec: string | null;
  profile: string | null;
  width: number | null;
  height: number | null;
  aspect_ratio: string | null;
  fps: number | null;
  pixel_format: string | null;
  bitrate_bps: number | null;
}

export interface MediaAudioStreamInfo {
  has_audio: boolean;
  codec: string | null;
  sample_rate_hz: number | null;
  channels: number | null;
  channel_layout: string | null;
  bitrate_bps: number | null;
}

export interface MediaInspectReport {
  job_id: string;
  exists: boolean;
  file_name: string | null;
  file_size_bytes: number | null;
  container_format: string | null;
  duration_sec: number | null;
  overall_bitrate_bps: number | null;
  quality_grade: string;
  quality_level: 'pass' | 'warn' | 'fail' | 'pending';
  video: MediaVideoStreamInfo;
  audio: MediaAudioStreamInfo;
  checks: MediaQualityCheck[];
  engine_used: ProductionJob['render_engine_used'] | null;
  render_warning: string | null;
  srt_exists: boolean;
  srt_url: string | null;
  video_url: string | null;
  music_bed_url: string;
  music_bed_preset: string;
  music_bed_bpm: number;
  gemini_key_configured: boolean;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  probed_at: string;
}

export function getFfprobeExecutable(): string {
  const configured = process.env.FFPROBE_PATH?.trim();
  if (configured) return configured;
  const ffmpeg = getFfmpegExecutable();
  if (ffmpeg !== 'ffmpeg' && ffmpeg.endsWith('ffmpeg')) {
    return `${ffmpeg.slice(0, -'ffmpeg'.length)}ffprobe`;
  }
  return 'ffprobe';
}

async function checkBinaryAvailable(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ['-version'], { timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function parseFrameRate(raw?: string): number | null {
  if (!raw || raw === '0/0') return null;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Number(parsed.toFixed(2)) : null;
}

function simplifyAspectRatio(width: number | null, height: number | null): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.025) return '9:16';
  if (Math.abs(ratio - 16 / 9) < 0.03) return '16:9';
  if (Math.abs(ratio - 1) < 0.02) return '1:1';
  if (Math.abs(ratio - 4 / 5) < 0.025) return '4:5';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(width, height);
  return `${Math.round(width / d)}:${Math.round(height / d)}`;
}

interface RawFfprobeStream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  bit_rate?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  duration?: string;
}

interface RawFfprobeJson {
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
  };
  streams?: RawFfprobeStream[];
}

export async function probeMediaFile(filePath: string): Promise<{
  format_name: string | null;
  duration_sec: number | null;
  overall_bitrate_bps: number | null;
  file_size_bytes: number | null;
  video: MediaVideoStreamInfo;
  audio: MediaAudioStreamInfo;
}> {
  const ffprobe = getFfprobeExecutable();
  const { stdout } = await execFileAsync(
    ffprobe,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout || '{}') as RawFfprobeJson;
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');

  const statSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : null;
  const formatDur = parsed.format?.duration ? Number(parsed.format.duration) : NaN;
  const streamDur = vStream?.duration ? Number(vStream.duration) : NaN;
  const durationSec = Number.isFinite(formatDur)
    ? Number(formatDur.toFixed(2))
    : Number.isFinite(streamDur)
      ? Number(streamDur.toFixed(2))
      : null;

  const overallBitrate = parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : NaN;
  const width = typeof vStream?.width === 'number' ? vStream.width : null;
  const height = typeof vStream?.height === 'number' ? vStream.height : null;

  return {
    format_name: parsed.format?.format_name ?? null,
    duration_sec: durationSec,
    overall_bitrate_bps: Number.isFinite(overallBitrate) ? Math.round(overallBitrate) : null,
    file_size_bytes: statSize ?? (parsed.format?.size ? Number(parsed.format.size) : null),
    video: {
      has_video: Boolean(vStream),
      codec: vStream?.codec_name ?? null,
      profile: vStream?.profile ?? null,
      width,
      height,
      aspect_ratio: simplifyAspectRatio(width, height),
      fps: parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate),
      pixel_format: vStream?.pix_fmt ?? null,
      bitrate_bps: vStream?.bit_rate && Number.isFinite(Number(vStream.bit_rate))
        ? Math.round(Number(vStream.bit_rate))
        : null,
    },
    audio: {
      has_audio: Boolean(aStream),
      codec: aStream?.codec_name ?? null,
      sample_rate_hz: aStream?.sample_rate && Number.isFinite(Number(aStream.sample_rate))
        ? Math.round(Number(aStream.sample_rate))
        : null,
      channels: typeof aStream?.channels === 'number' ? aStream.channels : null,
      channel_layout: aStream?.channel_layout ?? null,
      bitrate_bps: aStream?.bit_rate && Number.isFinite(Number(aStream.bit_rate))
        ? Math.round(Number(aStream.bit_rate))
        : null,
    },
  };
}

export function resolveJobRenderPath(jobId: string): { mp4Path: string; srtPath: string } {
  if (!SAFE_JOB_RE.test(jobId)) {
    throw new Error('Invalid job ID format.');
  }
  const mp4Path = path.resolve(RENDERS_DIR, `${jobId}.mp4`);
  const srtPath = path.resolve(RENDERS_DIR, `${jobId}.srt`);
  const mp4Rel = path.relative(RENDERS_DIR, mp4Path);
  const srtRel = path.relative(RENDERS_DIR, srtPath);
  if (
    !mp4Rel || mp4Rel.startsWith('..') || path.isAbsolute(mp4Rel) ||
    !srtRel || srtRel.startsWith('..') || path.isAbsolute(srtRel)
  ) {
    throw new Error('Resolved media path escapes renders directory.');
  }
  return { mp4Path, srtPath };
}

export function getJobMusicBedSpec(job: ProductionJob): { preset: string; bpm: number; durationSec: number } {
  if (job.script) {
    const project = jobToStage3DProject(job);
    const dur = Math.max(
      12,
      Math.min(
        45,
        Math.round(
          job.script.scenes.reduce((sum, sc) => sum + (sc.duration_seconds || 0), 0) ||
            job.script.total_target_seconds ||
            24,
        ),
      ),
    );
    return {
      preset: project.melodyPreset || 'twinkle',
      bpm: Math.max(82, Math.min(128, Math.round(project.tempoBpm || job.script.bpm || 104))),
      durationSec: dur,
    };
  }
  return { preset: 'twinkle', bpm: 100, durationSec: 24 };
}

export async function inspectJobMedia(job: ProductionJob): Promise<MediaInspectReport> {
  const { mp4Path, srtPath } = resolveJobRenderPath(job.job_id);
  const exists = fs.existsSync(mp4Path);
  const srtExists = fs.existsSync(srtPath);
  const musicSpec = getJobMusicBedSpec(job);

  const [ffmpegAvailable, ffprobeAvailable] = await Promise.all([
    checkBinaryAvailable(getFfmpegExecutable()),
    checkBinaryAvailable(getFfprobeExecutable()),
  ]);

  let containerFormat: string | null = null;
  let durationSec: number | null = null;
  let overallBitrateBps: number | null = null;
  let fileSizeBytes: number | null = exists ? fs.statSync(mp4Path).size : null;

  let video: MediaVideoStreamInfo = {
    has_video: false,
    codec: null,
    profile: null,
    width: null,
    height: null,
    aspect_ratio: null,
    fps: null,
    pixel_format: null,
    bitrate_bps: null,
  };
  let audio: MediaAudioStreamInfo = {
    has_audio: false,
    codec: null,
    sample_rate_hz: null,
    channels: null,
    channel_layout: null,
    bitrate_bps: null,
  };

  if (exists && ffprobeAvailable) {
    try {
      const probed = await probeMediaFile(mp4Path);
      containerFormat = probed.format_name;
      durationSec = probed.duration_sec;
      overallBitrateBps = probed.overall_bitrate_bps;
      fileSizeBytes = probed.file_size_bytes;
      video = probed.video;
      audio = probed.audio;
    } catch {
      // Leave probed fields null; checks below will report the issue explicitly.
    }
  }

  const checks: MediaQualityCheck[] = [];

  if (!exists) {
    checks.push({
      id: 'rendered_file',
      label: 'Rendered MP4 file',
      status: 'pending',
      measured: 'Not rendered',
      detail: 'Render via the 3D Stage Recorder or Render button to inspect real video and audio streams.',
    });
  } else if (!video.has_video) {
    checks.push({
      id: 'rendered_file',
      label: 'Video stream readable',
      status: 'fail',
      measured: ffprobeAvailable ? 'Unreadable' : 'ffprobe unavailable',
      detail: ffprobeAvailable
        ? 'No valid video stream was detected inside this MP4.'
        : 'Server could not run ffprobe to verify stream codecs.',
    });
  } else {
    const isPortrait916 = video.aspect_ratio === '9:16';
    const isFullHd = Boolean(video.width && video.height && video.width >= 1080 && video.height >= 1920);
    const isHd = Boolean(video.width && video.height && video.width >= 720 && video.height >= 1280);
    checks.push({
      id: 'framing',
      label: 'Portrait 9:16 framing',
      status: isPortrait916 ? 'pass' : 'warn',
      measured:
        video.width && video.height
          ? `${video.width}×${video.height} (${video.aspect_ratio ?? 'custom'})`
          : 'Unknown',
      detail: isPortrait916
        ? isFullHd
          ? 'Full HD vertical YouTube Shorts resolution.'
          : isHd
            ? 'HD vertical framing; 1080×1920 is preferred for sharper mobile playback.'
            : 'Vertical aspect ratio is correct but resolution is below HD.'
        : 'Non-9:16 framing may letterbox or crop on YouTube Shorts and Reels.',
    });

    const compatCodec = video.codec === 'h264' && video.pixel_format === 'yuv420p';
    checks.push({
      id: 'video_codec',
      label: 'Codec compatibility',
      status: compatCodec ? 'pass' : 'warn',
      measured: `${(video.codec ?? 'unknown').toUpperCase()}${video.pixel_format ? ` · ${video.pixel_format}` : ''}`,
      detail: compatCodec
        ? 'H.264 yuv420p plays cleanly across YouTube Shorts, Instagram Reels, iOS, and Android.'
        : 'Expected H.264 with yuv420p pixel format for universal mobile compatibility.',
    });

    const fpsOk = Boolean(video.fps && video.fps >= 24 && video.fps <= 60);
    checks.push({
      id: 'fps',
      label: 'Frame rate smoothness',
      status: fpsOk ? 'pass' : 'warn',
      measured: video.fps ? `${video.fps} fps` : 'Unknown',
      detail: fpsOk
        ? 'Smooth animation frame rate within 24–60 fps.'
        : 'Frame rate is outside typical 24–60 fps Shorts playback range.',
    });

    const durOk = Boolean(durationSec && durationSec >= 10 && durationSec <= 60);
    checks.push({
      id: 'duration',
      label: 'Shorts duration window',
      status: durOk ? 'pass' : 'warn',
      measured: durationSec ? `${durationSec.toFixed(1)}s` : 'Unknown',
      detail: durOk
        ? 'Fits cleanly inside the YouTube Shorts 60-second limit.'
        : 'Target 15–58 seconds for best kids Shorts retention and compatibility.',
    });

    if (!audio.has_audio) {
      checks.push({
        id: 'audio_track',
        label: 'Audio track present',
        status: 'fail',
        measured: 'Missing',
        detail: 'This MP4 has no embedded audio stream. Re-record with audio enabled or mix narration + music bed.',
      });
    } else {
      const rateOk = Boolean(audio.sample_rate_hz && audio.sample_rate_hz >= 44100);
      const stereoOk = Boolean(audio.channels && audio.channels >= 2);
      const bitrateKbps = audio.bitrate_bps ? Math.round(audio.bitrate_bps / 1000) : null;
      checks.push({
        id: 'audio_track',
        label: 'Audio track & quality',
        status: rateOk && stereoOk ? 'pass' : 'warn',
        measured: `${(audio.codec ?? 'unknown').toUpperCase()} · ${
          audio.sample_rate_hz ? `${(audio.sample_rate_hz / 1000).toFixed(1)} kHz` : '—'
        } · ${audio.channels === 2 ? 'Stereo' : audio.channels === 1 ? 'Mono' : `${audio.channels ?? '—'} ch`}${
          bitrateKbps ? ` · ${bitrateKbps} kbps` : ''
        }`,
        detail:
          rateOk && stereoOk
            ? 'Stereo audio at broadcast sample rate suitable for music-box and narration clarity.'
            : 'Expected stereo 44.1 kHz or 48 kHz AAC audio for rich nursery rhyme playback.',
      });
    }
  }

  checks.push({
    id: 'srt_captions',
    label: 'SRT captions file',
    status: srtExists ? 'pass' : 'pending',
    measured: srtExists ? 'Generated' : 'Not saved yet',
    detail: srtExists
      ? 'Timed subtitle file is available for accessibility and YouTube caption uploads.'
      : 'SRT captions are written automatically when running the server renderer.',
  });

  if (job.qa_report) {
    const q = job.qa_report;
    checks.push({
      id: 'coppa_qa',
      label: 'COPPA & originality gate',
      status: q.passed ? 'pass' : 'fail',
      measured: q.passed
        ? `Passed · Safety ${Math.round(q.child_safe_score * 100)}%`
        : `Blocked · ${q.reasons[0] ?? 'QA failed'}`,
      detail: q.passed
        ? `Originality ${Math.round(q.originality_score * 100)}%${
            typeof q.uniqueness_score === 'number'
              ? ` · Uniqueness ${Math.round(q.uniqueness_score * 100)}%`
              : ''
          }`
        : q.reasons.join('; ') || 'Resolve QA issues before publishing.',
    });
  } else {
    checks.push({
      id: 'coppa_qa',
      label: 'COPPA & originality gate',
      status: 'pending',
      measured: 'Not checked',
      detail: 'Run COPPA QA from the studio or script view to verify child safety and originality.',
    });
  }

  let qualityGrade = 'Not Rendered Yet';
  let qualityLevel: 'pass' | 'warn' | 'fail' | 'pending' = 'pending';

  if (exists) {
    if (!video.has_video) {
      qualityGrade = ffprobeAvailable ? 'Invalid Video Stream' : 'Rendered (Probe Unavailable)';
      qualityLevel = ffprobeAvailable ? 'fail' : 'warn';
    } else if (!audio.has_audio) {
      qualityGrade = 'Video Only (No Audio)';
      qualityLevel = 'fail';
    } else if (
      video.width &&
      video.height &&
      video.width >= 1080 &&
      video.height >= 1920 &&
      video.aspect_ratio === '9:16' &&
      video.codec === 'h264' &&
      (audio.sample_rate_hz ?? 0) >= 44100 &&
      (audio.channels ?? 0) >= 2
    ) {
      qualityGrade = 'Broadcast HD (9:16)';
      qualityLevel = 'pass';
    } else if (video.width && video.height && video.width >= 720 && video.height >= 1280) {
      qualityGrade = 'Standard HD (9:16)';
      qualityLevel = 'warn';
    } else {
      qualityGrade = 'Draft Quality';
      qualityLevel = 'warn';
    }
  }

  return {
    job_id: job.job_id,
    exists,
    file_name: exists ? `${job.job_id}.mp4` : null,
    file_size_bytes: fileSizeBytes,
    container_format: containerFormat,
    duration_sec: durationSec,
    overall_bitrate_bps: overallBitrateBps,
    quality_grade: qualityGrade,
    quality_level: qualityLevel,
    video,
    audio,
    checks,
    engine_used: job.render_engine_used ?? null,
    render_warning: job.error_message ?? null,
    srt_exists: srtExists,
    srt_url: srtExists ? `/api/media/render/${job.job_id}.srt` : null,
    video_url: exists ? `/api/media/render/${job.job_id}.mp4` : null,
    music_bed_url: `/api/jobs/${encodeURIComponent(job.job_id)}/music-bed`,
    music_bed_preset: musicSpec.preset,
    music_bed_bpm: musicSpec.bpm,
    gemini_key_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    ffmpeg_available: ffmpegAvailable,
    ffprobe_available: ffprobeAvailable,
    probed_at: new Date().toISOString(),
  };
}
