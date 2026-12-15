/**
 * Automated Free-Tier KikiMooTv Video Renderer (GitHub Actions / Local Node)
 * Fetches awaiting_flow_render scripts from Cloudflare Worker -> renders 1080x1920 MP4 via FFmpeg
 * -> uploads MP4 back to Worker, which immediately schedules the next 4-hour YouTube slot.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WORKER_URL = (process.env.CLOUDFLARE_WORKER_URL || '').replace(/\/+$/, '');
const CRON_TOKEN = (process.env.CRON_AUTH_TOKEN || '').trim();

if (!WORKER_URL || !CRON_TOKEN) {
  console.error('Missing CLOUDFLARE_WORKER_URL or CRON_AUTH_TOKEN environment variables.');
  process.exit(1);
}

function synthesizeKidsMelodyWav(wavPath, durationSec, bpm = 120) {
  const sampleRate = 22050;
  const totalSamples = Math.max(sampleRate * 4, Math.floor(sampleRate * durationSec));
  const beatDur = 60 / Math.max(80, Math.min(160, bpm));
  const notes = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 392.0, 329.63];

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
    const t = i / sampleRate;
    const beatIdx = Math.floor(t / beatDur);
    const beatPos = (t % beatDur) / beatDur;
    const freq = notes[beatIdx % notes.length];
    const env = Math.sin(Math.PI * Math.min(1, beatPos * 1.15)) * Math.exp(-beatPos * 1.6);
    const val = (Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(4 * Math.PI * freq * t)) * 0.25 * env;
    buf.writeInt16LE(Math.max(-30000, Math.min(30000, Math.round(val * 32767))), 44 + i * 2);
  }
  fs.writeFileSync(wavPath, buf);
}

function cleanDrawText(str, maxLen = 42) {
  return String(str || '')
    .replace(/[^a-zA-Z0-9 !?.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, maxLen)
    .trim() || 'KikiMooTv Kids';
}

async function renderJobMp4(job, outDir) {
  const script = job.script || {};
  const scenes = Array.isArray(script.scenes) && script.scenes.length > 0
    ? script.scenes
    : [{ duration_seconds: 16, caption_text: job.source_title || 'KikiMooTv Kids Short' }];
  const duration = Math.max(12, Math.min(24, scenes.reduce((a, s) => a + (Number(s.duration_seconds) || 4), 0)));
  const wavPath = path.join(outDir, `${job.job_id}.wav`);
  const mp4Path = path.join(outDir, `${job.job_id}.mp4`);

  synthesizeKidsMelodyWav(wavPath, duration, Number(script.bpm) || 120);

  const palettes = {
    nursery_rhyme: ['#BAE6FD', '#FEF08A', '#FBCFE8', '#BBF7D0'],
    moral_story: ['#FDE68A', '#FED7AA', '#DDD6FE', '#A7F3D0'],
    interactive_quiz: ['#A7F3D0', '#BAE6FD', '#FDE68A', '#FBCFE8'],
    bedtime_lullaby: ['#C4B5FD', '#DDD6FE', '#E0E7FF', '#F5D0FE'],
  };
  const colors = palettes[script.content_format] || palettes.nursery_rhyme;
  const titleText = cleanDrawText(script.title_working || job.source_title || 'KikiMooTv', 38);

  const bgBoxes = [];
  const textDraws = [];
  let tCursor = 0;
  for (let i = 0; i < scenes.length; i += 1) {
    const s = scenes[i];
    const d = Math.max(3, Number(s.duration_seconds) || 4);
    const tEnd = Math.min(duration, tCursor + d);
    const cap = cleanDrawText(s.caption_text || s.narration_or_lyric || 'Sing and Learn!', 42);
    const col = colors[i % colors.length];
    bgBoxes.push(
      `drawbox=x=0:y=0:w=1080:h=1920:color=${col}@0.95:t=fill:enable='between(t,${tCursor},${tEnd})'`,
      `drawbox=x=80:y=560:w=920:h=520:color=white@0.85:t=fill:enable='between(t,${tCursor},${tEnd})'`,
    );
    textDraws.push(
      `drawtext=text='${cap}':x=(w-text_w)/2:y=1585:fontsize=42:fontcolor=0x0f172a:enable='between(t,${tCursor},${tEnd})'`,
    );
    tCursor = tEnd;
  }

  const fullFilter = [
    `color=c=${colors[0]}:s=1080x1920:r=30:d=${duration}`,
    ...bgBoxes,
    `drawbox=x=60:y=90:w=520:h=82:color=white@0.94:t=fill`,
    `drawbox=x=60:y=1480:w=960:h=260:color=white@0.94:t=fill`,
    `drawtext=text='KikiMooTv Kids':x=95:y=114:fontsize=38:fontcolor=0x0f172a`,
    `drawtext=text='${titleText}':x=(w-text_w)/2:y=320:fontsize=50:fontcolor=0x0f172a`,
    ...textDraws,
  ].join(',');

  const baseArgs = (vf) => [
    '-y',
    '-f', 'lavfi', '-i', vf,
    '-i', wavPath,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    mp4Path,
  ];

  try {
    await execFileAsync('ffmpeg', baseArgs(fullFilter), { timeout: 120_000 });
  } catch {
    const simpleFilter = `color=c=${colors[0]}:s=1080x1920:r=30:d=${duration},drawbox=x=60:y=1480:w=960:h=260:color=white@0.92:t=fill`;
    await execFileAsync('ffmpeg', baseArgs(simpleFilter), { timeout: 120_000 });
  } finally {
    if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
  }
  return mp4Path;
}

async function main() {
  if (!WORKER_URL.startsWith('https://') && !WORKER_URL.startsWith('http://')) {
    throw new Error(`Invalid CLOUDFLARE_WORKER_URL "${WORKER_URL}". Must start with https://`);
  }
  const commonHeaders = {
    'X-Cron-Token': CRON_TOKEN,
    'User-Agent': 'KikiMooTv-CI-Renderer/1.0',
  };
  const pendingRes = await fetch(`${WORKER_URL}/api/cron/pending-jobs`, {
    headers: commonHeaders,
  });
  if (!pendingRes.ok) {
    throw new Error(`pending-jobs HTTP ${pendingRes.status}: ${await pendingRes.text()}`);
  }
  const { jobs = [] } = await pendingRes.json();
  console.log(`Found ${jobs.length} pending job(s) to render.`);

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kikimootv-render-'));
  try {
    for (const job of jobs) {
      const mp4Path = await renderJobMp4(job, outDir);
      const mp4Buf = fs.readFileSync(mp4Path);
      const upRes = await fetch(`${WORKER_URL}/api/cron/upload-render?job_id=${encodeURIComponent(job.job_id)}`, {
        method: 'POST',
        headers: {
          ...commonHeaders,
          'Content-Type': 'video/mp4',
        },
        body: mp4Buf,
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok) {
        console.error(`Failed upload for ${job.job_id} (${upRes.status}):`, upData);
      } else {
        console.log(`Rendered & scheduled ${job.job_id} -> status=${upData.job?.status}, yt=${upData.job?.youtube_video_id}`);
      }
      if (fs.existsSync(mp4Path)) fs.unlinkSync(mp4Path);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
