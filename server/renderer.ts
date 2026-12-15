import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { KidsScript } from './types.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const RENDERS_DIR = path.resolve(DATA_DIR, 'renders');
const RENDERS_TMP_DIR = path.resolve(DATA_DIR, 'renders_tmp');

const SAFE_JOB_RE = /^job_[a-f0-9]{6,20}$/;

export function getFfmpegExecutable(): string {
  const configured = process.env.FFMPEG_PATH?.trim();
  if (configured && configured !== 'ffmpeg') return configured;
  if (process.platform === 'win32' && process.env.APPDATA) {
    const binDir = path.join(
      process.env.APPDATA,
      'Python',
      'Python314',
      'site-packages',
      'imageio_ffmpeg',
      'binaries',
    );
    if (fs.existsSync(binDir)) {
      const exe = fs.readdirSync(binDir).find((f) => f.startsWith('ffmpeg') && f.endsWith('.exe'));
      if (exe) return path.join(binDir, exe);
    }
  }
  return configured || 'ffmpeg';
}

function formatSrtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function writeJobSrtFile(jobId: string, script: KidsScript): string {
  if (!SAFE_JOB_RE.test(jobId)) {
    throw new Error('Invalid job ID for SRT output.');
  }
  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  const lines: string[] = [];
  let cursor = 0;
  script.scenes.forEach((sc, idx) => {
    const start = formatSrtTimestamp(cursor);
    cursor += sc.duration_seconds;
    const end = formatSrtTimestamp(cursor);
    lines.push(String(idx + 1), `${start} --> ${end}`, sc.caption_text.trim(), '');
  });
  const srtPath = path.resolve(RENDERS_DIR, `${jobId}.srt`);
  fs.writeFileSync(srtPath, lines.join('\n'), 'utf-8');
  return path.relative(process.cwd(), srtPath);
}

function buildOmniTimecodePrompt(script: KidsScript): { prompt: string; durationSec: number } {
  const total = Math.max(8, Math.min(15, Math.round(script.total_target_seconds || 15)));
  const count = Math.max(1, script.scenes.length);
  const slice = total / count;
  const lines = [
    `3D CGI animated kids Short for KikiMooTv, 9:16 vertical, bright pastel storybook world (${script.unique_world ?? 'sunny meadow'}), smooth cheerful motion, NO text overlays baked into visuals.`,
    `Music & mood: ${script.music_prompt || 'Cheerful upbeat preschool marimba & bells'}.`,
  ];
  script.scenes.forEach((sc, idx) => {
    const s = Math.round(idx * slice);
    const e = idx === count - 1 ? total : Math.round((idx + 1) * slice);
    lines.push(`[${s}-${e}s] ${sc.visual_prompt}`);
  });
  return { prompt: lines.join('\n'), durationSec: total };
}

async function tryRenderWithGeminiOmni(
  jobId: string,
  script: KidsScript,
  rawOutPath: string,
): Promise<boolean> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return false;

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      timeout: 300_000,
      headers: { 'User-Agent': 'kikimootv-pipeline' },
    },
  });

  const { prompt, durationSec } = buildOmniTimecodePrompt(script);

  const interaction = await (ai.interactions as any).create({
    model: 'gemini-omni-1.2-flash',
    input: [{ type: 'text', text: prompt }],
    response_format: {
      type: 'video',
      delivery: 'uri',
      aspect_ratio: '9:16',
      duration: `${durationSec}s`,
      resolution: '720p',
    },
  });

  const outVideo = interaction?.output_video;
  if (!outVideo) return false;

  if (typeof outVideo.data === 'string' && outVideo.data.length > 0) {
    fs.writeFileSync(rawOutPath, Buffer.from(outVideo.data, 'base64'));
    return true;
  }

  if (typeof outVideo.uri === 'string' && outVideo.uri.startsWith('https://')) {
    const parsed = new URL(outVideo.uri);
    if (!parsed.hostname.endsWith('.googleapis.com') && !parsed.hostname.endsWith('.google.com')) {
      throw new Error('Blocked untrusted Gemini output video URI host.');
    }
    const resp = await fetch(outVideo.uri, {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(120_000),
    });
    if (!resp.ok) return false;
    const arr = await resp.arrayBuffer();
    if (arr.byteLength < 1024) return false;
    fs.writeFileSync(rawOutPath, Buffer.from(arr));
    return true;
  }

  return false;
}

function synthesizeSimpleKidsMelodyWav(wavPath: string, durationSec: number, bpm = 120): void {
  const sampleRate = 22050;
  const totalSamples = Math.max(sampleRate, Math.round(sampleRate * durationSec));
  const beatSec = 60 / Math.max(60, Math.min(160, bpm));
  const notes = [523.25, 587.33, 659.25, 783.99, 880.0, 783.99, 659.25, 523.25];
  const samples = new Float32Array(totalSamples);

  let t = 0;
  let idx = 0;
  while (t < durationSec) {
    const freq = notes[idx % notes.length];
    const startI = Math.floor(t * sampleRate);
    const noteLen = Math.floor(beatSec * 0.88 * sampleRate);
    for (let j = 0; j < noteLen; j += 1) {
      const pos = startI + j;
      if (pos >= totalSamples) break;
      const lt = j / sampleRate;
      const env = Math.exp(-lt * 4.5) * Math.min(1, lt / 0.015);
      const val =
        0.55 * Math.sin(2 * Math.PI * freq * lt) +
        0.22 * Math.sin(2 * Math.PI * freq * 2 * lt);
      samples[pos] += val * env * 0.35;
    }
    t += beatSec;
    idx += 1;
  }

  const pcmBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + pcmBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + pcmBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(pcmBytes, 40);

  for (let i = 0; i < totalSamples; i += 1) {
    const clamped = Math.max(-0.95, Math.min(0.95, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(wavPath, buf);
}

async function tryRenderLocalStorybookMp4(
  jobId: string,
  script: KidsScript,
  finalOutPath: string,
): Promise<void> {
  const ffmpeg = getFfmpegExecutable();
  const duration = Math.max(12, Math.min(36, Math.round(script.total_target_seconds || 16)));
  const wavPath = path.resolve(RENDERS_TMP_DIR, `${jobId}_melody.wav`);

  synthesizeSimpleKidsMelodyWav(wavPath, duration, script.bpm || 118);

  const safeTitle = (script.title_working || 'KikiMooTv Kids Short')
    .replace(/[^a-zA-Z0-9 !?,.-]/g, '')
    .slice(0, 42);
  const safeCaption = (script.hook_line || script.moral_or_learning_goal || 'Learn & Sing Along!')
    .replace(/[^a-zA-Z0-9 !?,.-]/g, '')
    .slice(0, 48);

  // Pure FFmpeg animated 9:16 pastel gradient + drawtext fallback (requires zero Python libs)
  const paletteByFormat: Record<string, string> = {
    nursery_rhyme: '#BAE6FD',
    moral_story: '#FDE68A',
    interactive_quiz: '#A7F3D0',
    bedtime_lullaby: '#DDD6FE',
  };
  const bgHex = paletteByFormat[script.content_format] ?? '#BAE6FD';

  const filter = [
    `color=c=${bgHex}:s=1080x1920:r=30:d=${duration}`,
    `drawbox=x=60:y=90:w=520:h=80:color=white@0.92:t=fill`,
    `drawbox=x=60:y=1480:w=960:h=260:color=white@0.92:t=fill`,
    `drawtext=text='KikiMooTv':x=95:y=114:fontsize=38:fontcolor=0x0f172a`,
    `drawtext=text='${safeTitle}':x=(w-text_w)/2:y=320:fontsize=52:fontcolor=0x0f172a`,
    `drawtext=text='${safeCaption}':x=(w-text_w)/2:y=1585:fontsize=40:fontcolor=0x0f172a`,
  ].join(',');

  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        filter,
        '-i',
        wavPath,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'fast',
        '-crf',
        '21',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        '-movflags',
        '+faststart',
        finalOutPath,
      ],
      { timeout: 120_000 },
    );
  } catch {
    // Minimal drawtext-free fallback in case ffmpeg build lacks libfreetype
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${bgHex}:s=1080x1920:r=30:d=${duration},drawbox=x=60:y=1480:w=960:h=260:color=white@0.92:t=fill`,
        '-i',
        wavPath,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'fast',
        '-crf',
        '21',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        '-movflags',
        '+faststart',
        finalOutPath,
      ],
      { timeout: 120_000 },
    );
  } finally {
    if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
  }
}

export function pruneOldRenders(maxKeep = 40): void {
  if (!fs.existsSync(RENDERS_DIR)) return;
  const mp4s = fs
    .readdirSync(RENDERS_DIR)
    .filter((f) => f.endsWith('.mp4'))
    .map((f) => ({
      name: f,
      full: path.join(RENDERS_DIR, f),
      mtime: fs.statSync(path.join(RENDERS_DIR, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of mp4s.slice(maxKeep)) {
    try {
      fs.unlinkSync(old.full);
      const srt = old.full.replace(/\.mp4$/, '.srt');
      if (fs.existsSync(srt)) fs.unlinkSync(srt);
    } catch {
      // ignore
    }
  }
}

export async function renderShortVideo(
  jobId: string,
  script: KidsScript,
): Promise<{
  videoPath: string;
  srtPath: string;
  engineUsed: 'gemini_omni' | 'local_storybook';
  warning?: string;
}> {
  if (!SAFE_JOB_RE.test(jobId)) {
    throw new Error('Invalid job ID for video render.');
  }

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  fs.mkdirSync(RENDERS_TMP_DIR, { recursive: true });

  const srtPath = writeJobSrtFile(jobId, script);
  const rawOmniPath = path.resolve(RENDERS_TMP_DIR, `${jobId}_omni_raw.mp4`);
  const finalOutPath = path.resolve(RENDERS_DIR, `${jobId}.mp4`);
  const ffmpeg = getFfmpegExecutable();

  let omniOk = false;
  let omniWarning: string | undefined;

  try {
    omniOk = await tryRenderWithGeminiOmni(jobId, script, rawOmniPath);
  } catch (err) {
    omniWarning = `Gemini Omni fallback to local renderer: ${
      err instanceof Error ? err.message : 'Omni request failed'
    }`;
  }

  try {
    if (omniOk && fs.existsSync(rawOmniPath)) {
      // Normalize Omni output to exact 1080x1920 30fps H.264 + AAC
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-i',
          rawOmniPath,
          '-vf',
          'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1',
          '-r',
          '30',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-preset',
          'fast',
          '-crf',
          '21',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          finalOutPath,
        ],
        { timeout: 120_000 },
      );

      pruneOldRenders(40);
      return {
        videoPath: path.relative(process.cwd(), finalOutPath),
        srtPath,
        engineUsed: 'gemini_omni',
      };
    }

    await tryRenderLocalStorybookMp4(jobId, script, finalOutPath);
    pruneOldRenders(40);
    return {
      videoPath: path.relative(process.cwd(), finalOutPath),
      srtPath,
      engineUsed: 'local_storybook',
      warning: omniWarning,
    };
  } finally {
    if (fs.existsSync(rawOmniPath)) {
      fs.unlinkSync(rawOmniPath);
    }
  }
}
