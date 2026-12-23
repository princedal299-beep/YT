import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { KidsScript, ProductionJob } from './types.ts';
import { jobToStage3DProject } from '../src/engine3d/types.ts';
import { generateVoicePreviewWav } from './gemini.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const RENDERS_DIR = path.resolve(DATA_DIR, 'renders');
const RENDERS_TMP_DIR = path.resolve(DATA_DIR, 'renders_tmp');

const SAFE_JOB_RE = /^job_[a-f0-9]{6,20}$/;
const FPS = 30;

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
    `StoryBox 3D CGI animated kids Short for KikiMooTv, 9:16 vertical, warm Pixar-style pastel storybook world (${script.unique_world ?? 'sunny meadow'}), soft plush textures, golden global illumination, expressive gentle character acting, NO text overlays baked into visuals.`,
    `Music & mood: ${script.music_prompt || 'Warm melodious music-box celesta, ukulele & gentle bells'}.`,
  ];
  script.scenes.forEach((sc, idx) => {
    const s = Math.round(idx * slice);
    const e = idx === count - 1 ? total : Math.round((idx + 1) * slice);
    lines.push(`[${s}-${e}s] ${sc.visual_prompt}`);
  });
  return { prompt: lines.join('\n'), durationSec: total };
}

async function tryRenderWithGeminiOmni(
  _jobId: string,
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
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  const { prompt, durationSec } = buildOmniTimecodePrompt(script);

  const interaction = await (ai.interactions as unknown as {
    create: (
      arg: Record<string, unknown>,
      opts?: Record<string, unknown>,
    ) => Promise<{ output_video?: { data?: string; uri?: string } }>;
  }).create(
    {
      model: 'gemini-omni-1.2-flash',
      input: prompt,
      store: false,
      background: false,
      stream: false,
      response_format: {
        type: 'video',
        aspect_ratio: '9:16',
        duration: `${durationSec}s`,
        resolution: '720p',
      },
    },
    { timeout: 300_000 },
  );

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

const NURSERY_MELODIES: Record<string, Array<{ midi: number; beats: number; bass?: number }>> = {
  twinkle: [
    { midi: 60, beats: 1, bass: 48 },
    { midi: 60, beats: 1 },
    { midi: 67, beats: 1, bass: 55 },
    { midi: 67, beats: 1 },
    { midi: 69, beats: 1, bass: 53 },
    { midi: 69, beats: 1 },
    { midi: 67, beats: 2, bass: 48 },
    { midi: 65, beats: 1, bass: 53 },
    { midi: 65, beats: 1 },
    { midi: 64, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 62, beats: 1, bass: 55 },
    { midi: 62, beats: 1 },
    { midi: 60, beats: 2, bass: 48 },
  ],
  bus: [
    { midi: 60, beats: 0.5, bass: 48 },
    { midi: 65, beats: 1, bass: 53 },
    { midi: 65, beats: 0.5 },
    { midi: 65, beats: 0.5 },
    { midi: 65, beats: 1 },
    { midi: 69, beats: 1, bass: 53 },
    { midi: 72, beats: 1 },
    { midi: 69, beats: 1 },
    { midi: 65, beats: 1.5, bass: 53 },
    { midi: 67, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 60, beats: 1.5 },
  ],
  farm: [
    { midi: 67, beats: 1, bass: 55 },
    { midi: 67, beats: 1 },
    { midi: 67, beats: 1 },
    { midi: 62, beats: 1, bass: 50 },
    { midi: 64, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 62, beats: 2, bass: 55 },
    { midi: 71, beats: 1, bass: 55 },
    { midi: 71, beats: 1 },
    { midi: 69, beats: 1, bass: 50 },
    { midi: 69, beats: 1 },
    { midi: 67, beats: 2, bass: 55 },
  ],
  boat: [
    { midi: 60, beats: 1.5, bass: 48 },
    { midi: 60, beats: 1.5 },
    { midi: 60, beats: 1, bass: 48 },
    { midi: 62, beats: 0.5 },
    { midi: 64, beats: 1.5 },
    { midi: 64, beats: 1, bass: 55 },
    { midi: 62, beats: 0.5 },
    { midi: 64, beats: 1 },
    { midi: 65, beats: 0.5 },
    { midi: 67, beats: 3, bass: 48 },
  ],
};

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const CHORD_VOICINGS: Record<number, number[]> = {
  48: [60, 64, 67], // C
  50: [62, 66, 69], // D
  53: [60, 65, 69], // F
  55: [59, 62, 67], // G
};

export type StoryboxTimbre = 'marimba' | 'musicbox' | 'kalimba';

function triangleWave(phase: number): number {
  const frac = phase - Math.floor(phase);
  return 4 * Math.abs(frac - 0.5) - 1;
}

/**
 * Synthesizes a warm, gentle 44.1kHz stereo WAV nursery rhyme backing track
 * matching storybox-3d (marimba / musicbox / kalimba + alternating stereo pan +
 * warm chord pad, plucked ukulele arpeggio, upright bass & soft room reverb).
 */
export function synthesizeStoryboxMusicWav(
  wavPath: string,
  durationSec: number,
  preset = 'twinkle',
  bpm = 104,
  options: { timbre?: StoryboxTimbre; transposeSemitones?: number } = {},
): void {
  const sampleRate = 44100;
  const totalSamples = Math.max(sampleRate * 2, Math.floor(sampleRate * durationSec));
  const dryL = new Float32Array(totalSamples);
  const dryR = new Float32Array(totalSamples);
  const melody = NURSERY_MELODIES[preset] || NURSERY_MELODIES.twinkle;
  const secPerBeat = 60 / Math.max(78, Math.min(132, bpm));
  const isCalm = preset === 'twinkle' || preset === 'lullaby' || bpm <= 94;
  const timbre: StoryboxTimbre =
    options.timbre === 'musicbox' || options.timbre === 'kalimba' || options.timbre === 'marimba'
      ? options.timbre
      : isCalm
        ? 'musicbox'
        : 'marimba';
  const transpose = Math.max(-3, Math.min(4, Math.round(options.transposeSemitones ?? 0)));
  const twoPi = Math.PI * 2;

  let t = 0.06;
  let noteIdx = 0;
  let activeBass = 48;

  while (t < durationSec) {
    const note = melody[noteIdx % melody.length];
    const dur = note.beats * secPerBeat;
    if (note.bass) {
      activeBass = note.bass;
      const chord = CHORD_VOICINGS[activeBass] || CHORD_VOICINGS[48];
      // Warm sustained pad with gentle stereo spread
      const padDur = Math.min(durationSec - t, dur * 2.4);
      const pStart = Math.floor(t * sampleRate);
      const pEnd = Math.min(totalSamples, pStart + Math.floor(padDur * sampleRate));
      for (let s = pStart; s < pEnd; s += 1) {
        const dt = (s - pStart) / sampleRate;
        const env = Math.min(1, dt / 0.14) * Math.exp((-dt * 1.4) / Math.max(0.5, padDur));
        let padL = 0;
        let padR = 0;
        chord.forEach((cm, ci) => {
          const v = Math.sin(twoPi * midiToFreq(cm + transpose) * dt) * 0.028;
          padL += v * (ci === 2 ? 0.65 : 1.0);
          padR += v * (ci === 0 ? 0.65 : 1.0);
        });
        dryL[s] += padL * env;
        dryR[s] += padR * env;
      }

      // Plucked ukulele arpeggio
      chord.forEach((cm, ci) => {
        const aStart = Math.floor((t + ci * 0.09) * sampleRate);
        const aMax = Math.min(dur * 1.4, 0.72);
        const aEnd = Math.min(totalSamples, aStart + Math.floor(aMax * sampleRate));
        const cf = midiToFreq(cm + transpose);
        const pan = (ci - 1) * 0.25;
        const gL = Math.cos(((pan + 1) * Math.PI) / 4);
        const gR = Math.sin(((pan + 1) * Math.PI) / 4);
        for (let s = aStart; s < aEnd; s += 1) {
          const dt = (s - aStart) / sampleRate;
          const atk = Math.min(1, dt / 0.008);
          const dec = Math.exp(-dt * 6.5);
          const pluck =
            (Math.sin(twoPi * cf * dt) * 0.068 +
              Math.sin(twoPi * cf * 2 * dt) * 0.02 * Math.exp(-dt * 14)) *
            atk *
            dec;
          dryL[s] += pluck * gL;
          dryR[s] += pluck * gR;
        }
      });

      // Soft warm woody upright bass centered
      const bFreq = midiToFreq(activeBass + transpose);
      const bMax = Math.min(dur * 1.55, 1.25);
      const bStart = Math.floor(t * sampleRate);
      const bEnd = Math.min(totalSamples, bStart + Math.floor(bMax * sampleRate));
      for (let s = bStart; s < bEnd; s += 1) {
        const dt = (s - bStart) / sampleRate;
        const atk = Math.min(1, dt / 0.03);
        const dec = Math.exp((-dt * 2.8) / Math.max(0.4, bMax));
        const bassSample =
          (Math.sin(twoPi * bFreq * dt) * 0.16 +
            Math.sin(twoPi * bFreq * 2 * dt) * 0.03 * Math.exp(-dt * 7)) *
          atk *
          dec;
        dryL[s] += bassSample;
        dryR[s] += bassSample;
      }
    }

    // StoryBox 3D lead timbre (marimba / musicbox / kalimba) + alternating stereo pan
    if (note.midi > 0) {
      const freq = midiToFreq(note.midi + transpose);
      const maxDur = Math.min(dur * 1.3, isCalm ? 1.15 : 0.98);
      const startSample = Math.floor(t * sampleRate);
      const endSample = Math.min(totalSamples, startSample + Math.floor(maxDur * sampleRate));
      const pan = noteIdx % 2 === 0 ? -0.16 : 0.16;
      const gainL = Math.cos(((pan + 1) * Math.PI) / 4);
      const gainR = Math.sin(((pan + 1) * Math.PI) / 4);

      for (let s = startSample; s < endSample; s += 1) {
        const dt = (s - startSample) / sampleRate;
        const attack = Math.min(1, dt / 0.014);
        const env1 = attack * Math.exp(-dt * (timbre === 'musicbox' ? 4.4 : 3.6));
        const env2 = Math.min(1, dt / 0.01) * Math.exp(-dt * 14.0);
        const vibrato = 1 + Math.sin(twoPi * 4.8 * dt) * 0.002;
        let sample = 0;
        if (timbre === 'musicbox') {
          sample =
            Math.sin(twoPi * freq * 2 * vibrato * dt) * env1 * 0.22 +
            Math.sin(twoPi * freq * 4 * dt) * env2 * 0.07;
        } else if (timbre === 'kalimba') {
          sample =
            triangleWave(freq * vibrato * dt) * env1 * 0.27 +
            Math.sin(twoPi * freq * 3 * dt) * env2 * 0.08;
        } else {
          // Warm wooden marimba + subtle celesta shimmer
          sample =
            Math.sin(twoPi * freq * vibrato * dt) * env1 * 0.28 +
            triangleWave(freq * 2 * dt) * env2 * 0.075 +
            Math.sin(twoPi * freq * 2 * vibrato * dt) * Math.exp(-dt * 7.2) * attack * 0.04;
        }
        dryL[s] += sample * gainL;
        dryR[s] += sample * gainR;
      }
    }

    t += dur;
    noteIdx += 1;
  }

  // Gentle stereo room reverb (slightly offset L/R Schroeder taps) + fade in/out + tanh soft limiter
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const tapsL = [
    { delay: Math.floor(sampleRate * 0.073), gain: 0.19 },
    { delay: Math.floor(sampleRate * 0.143), gain: 0.13 },
    { delay: Math.floor(sampleRate * 0.231), gain: 0.09 },
  ];
  const tapsR = [
    { delay: Math.floor(sampleRate * 0.079), gain: 0.19 },
    { delay: Math.floor(sampleRate * 0.151), gain: 0.13 },
    { delay: Math.floor(sampleRate * 0.241), gain: 0.09 },
  ];
  const fadeInSamples = Math.floor(0.25 * sampleRate);
  const fadeOutSamples = Math.floor(0.8 * sampleRate);

  const dataBytes = totalSamples * 2 * 2; // stereo 16-bit PCM
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < totalSamples; i += 1) {
    let vl = dryL[i];
    let vr = dryR[i];
    for (const tap of tapsL) {
      if (i >= tap.delay) vl += outL[i - tap.delay] * tap.gain;
    }
    for (const tap of tapsR) {
      if (i >= tap.delay) vr += outR[i - tap.delay] * tap.gain;
    }
    outL[i] = vl;
    outR[i] = vr;

    let env = 1;
    if (i < fadeInSamples) env = i / Math.max(1, fadeInSamples);
    if (i > totalSamples - fadeOutSamples) {
      env = Math.min(env, (totalSamples - i) / Math.max(1, fadeOutSamples));
    }
    const l = Math.tanh(vl * env) * 0.92;
    const r = Math.tanh(vr * env) * 0.92;
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(l * 32767))), offset);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(r * 32767))), offset + 2);
    offset += 4;
  }
  fs.writeFileSync(wavPath, buf);
}

function extractSpeechEnvelopePerFrame(wavPath: string, fps: number, totalFrames: number): number[] {
  try {
    const raw = fs.readFileSync(wavPath);
    if (raw.length < 44) return [];
    let offset = 12;
    let sampleRate = 24000;
    let bitsPerSample = 16;
    let numChannels = 1;
    let dataOffset = -1;
    let dataLen = 0;
    while (offset + 8 <= raw.length) {
      const id = raw.toString('ascii', offset, offset + 4);
      const size = raw.readUInt32LE(offset + 4);
      if (id === 'fmt ' && size >= 16) {
        numChannels = raw.readUInt16LE(offset + 10) || 1;
        sampleRate = raw.readUInt32LE(offset + 12) || 24000;
        bitsPerSample = raw.readUInt16LE(offset + 22) || 16;
      } else if (id === 'data') {
        dataOffset = offset + 8;
        dataLen = Math.min(size, raw.length - dataOffset);
        break;
      }
      offset += 8 + size + (size % 2);
    }
    if (dataOffset < 0 || bitsPerSample !== 16) return [];
    const bytesPerFrame = numChannels * 2;
    const samplesPerVideoFrame = Math.max(1, Math.floor(sampleRate / fps));
    const totalPcmFrames = Math.floor(dataLen / bytesPerFrame);
    const env: number[] = [];
    let maxRms = 0.001;
    for (let f = 0; f < totalFrames; f += 1) {
      const s0 = f * samplesPerVideoFrame;
      const s1 = Math.min(totalPcmFrames, s0 + samplesPerVideoFrame);
      if (s0 >= totalPcmFrames) {
        env.push(0);
        continue;
      }
      let sum = 0;
      let count = 0;
      for (let s = s0; s < s1; s += 1) {
        const sample = raw.readInt16LE(dataOffset + s * bytesPerFrame) / 32768;
        sum += sample * sample;
        count += 1;
      }
      const rms = count > 0 ? Math.sqrt(sum / count) : 0;
      if (rms > maxRms) maxRms = rms;
      env.push(rms);
    }
    return env.map((v) => Math.min(1, Math.max(0, (v / maxRms) * 1.4)));
  } catch {
    return [];
  }
}

function getWavDurationSec(wavPath: string): number {
  try {
    const buf = fs.readFileSync(wavPath);
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return 0;
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const size = buf.readUInt32LE(offset + 4);
      if (id === 'fmt ' && size >= 16) {
        byteRate = buf.readUInt32LE(offset + 16);
      } else if (id === 'data') {
        dataSize = size;
        break;
      }
      offset += 8 + size + (size % 2);
    }
    if (byteRate > 0 && dataSize > 0) {
      return dataSize / byteRate;
    }
  } catch {
    // ignore malformed wav
  }
  return 0;
}

function findPlaywrightChromiumCandidates(): string[] {
  const roots = [
    '/ms-playwright',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ];
  const found: string[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root).sort().reverse();
      // Prefer full Chromium binary for reliable WebGL + SwiftShader compositing
      for (const name of entries) {
        if (/^chromium-\d+$/i.test(name)) {
          const p = path.join(root, name, 'chrome-linux64', 'chrome');
          if (fs.existsSync(p)) found.push(p);
        }
      }
      for (const name of entries) {
        if (/^chromium_headless_shell-\d+$/i.test(name)) {
          const p = path.join(root, name, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
          if (fs.existsSync(p)) found.push(p);
        }
      }
    } catch {
      // ignore unreadable cache dirs
    }
  }
  return found;
}

function findChromiumExecutable(): string | null {
  const fromEnv = process.env.CHROME_PATH?.trim() || process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
            ...findPlaywrightChromiumCandidates(),
          ];

  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function startStaticDistServer(distDir: string): Promise<{ server: http.Server; port: number }> {
  const mime: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.json': 'application/json',
  };
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      let filePath = path.join(distDir, rel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, port: addr.port });
    });
  });
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
          else entry.resolve(msg.result);
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('Failed to connect CDP WebSocket.')), { once: true });
    });
    return new CdpSession(ws);
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Browser evaluation failed',
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function resolveStageUrl(): Promise<{ url: string; closeServer: () => void }> {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    const srv = await startStaticDistServer(distDir);
    return {
      url: `http://127.0.0.1:${srv.port}/?render3d=1`,
      closeServer: () => srv.server.close(),
    };
  }

  const localPort = Number(process.env.PORT || 3000);
  const localUrl = `http://127.0.0.1:${localPort}/?render3d=1`;
  return {
    url: localUrl,
    closeServer: () => {},
  };
}

async function openHeadlessStageDriver(): Promise<{
  evalFn: <T = unknown>(expr: string) => Promise<T>;
  close: () => Promise<void>;
}> {
  const { url, closeServer } = await resolveStageUrl();

  const chromeExe = findChromiumExecutable();
  if (!chromeExe) {
    closeServer();
    throw new Error(
      'No Chromium/Chrome/Edge browser found for 3D WebGL rendering. Use the Interactive 3D Stage in Studio and click "Save 3D Video to Job", or set CHROME_PATH.',
    );
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kikimoo-cdp-'));
  const proc = spawn(
    chromeExe,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1080,1920',
      '--no-sandbox',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  let wsEndpoint = '';
  const stderrChunks: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out starting headless 3D browser.')), 30_000);
    proc.stderr?.on('data', (chunk) => {
      const txt = chunk.toString();
      stderrChunks.push(txt);
      const match = txt.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        wsEndpoint = match[1];
        clearTimeout(timeout);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timeout);
      if (!wsEndpoint) {
        reject(new Error(`Headless 3D browser exited (${code}): ${stderrChunks.join('').slice(-400)}`));
      }
    });
  });

  const parsedEp = new URL(wsEndpoint);
  const targetsRes = await fetch(`http://127.0.0.1:${parsedEp.port}/json/list`);
  const targets = (await targetsRes.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill();
    closeServer();
    throw new Error('Could not find CDP page target.');
  }

  const cdp = await CdpSession.connect(pageTarget.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url });

  const startedAt = Date.now();
  while (Date.now() - startedAt < 45_000) {
    try {
      const ready = await cdp.eval<boolean>('Boolean(window.__KIKIMOOTV_STAGE__ && window.__KIKIMOOTV_STAGE__.ready)');
      if (ready) break;
    } catch {
      // page still navigating / executing bundle
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const isReady = await cdp.eval<boolean>('Boolean(window.__KIKIMOOTV_STAGE__ && window.__KIKIMOOTV_STAGE__.ready)');
  if (!isReady) {
    cdp.close();
    proc.kill();
    closeServer();
    throw new Error('Three.js 3D Stage did not initialize in headless browser (run `npm run build` first).');
  }

  return {
    evalFn: <T = unknown>(expr: string) => cdp.eval<T>(expr),
    close: async () => {
      try { cdp.close(); } catch { /* ignore */ }
      try {
        if (proc.exitCode === null && !proc.killed) {
          proc.kill('SIGTERM');
          setTimeout(() => {
            try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch { /* ignore */ }
          }, 1500);
        }
      } catch { /* ignore */ }
      try { closeServer(); } catch { /* ignore */ }
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function tryRenderThreeJs3DMp4(
  jobId: string,
  script: KidsScript,
  finalOutPath: string,
  jobContext?: ProductionJob,
): Promise<{ warning?: string }> {
  const ffmpeg = getFfmpegExecutable();
  const fakeJob: ProductionJob = jobContext ?? {
    job_id: jobId,
    source_video_id: jobId,
    source_title: script.title_working,
    status: 'awaiting_flow_render',
    brief: null,
    script,
    flow_pack_dir: null,
    flow_renders_received: 0,
    qa_report: null,
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const project = jobToStage3DProject(fakeJob);
  const rawBaseDur = Math.max(
    4,
    project.verses.reduce((sum, v) => sum + v.durationSec, 0),
  );

  const bgmWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_3d_bgm.wav`);
  const voiceWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_3d_voice.wav`);

  let hasVoice = false;
  let voiceDurSec = 0;
  let voiceWarning: string | undefined;
  let speechEnv: number[] = [];

  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      const tts = await generateVoicePreviewWav(script, { voice: project.voice });
      fs.writeFileSync(voiceWav, Buffer.from(tts.audioBase64, 'base64'));
      hasVoice = fs.existsSync(voiceWav) && fs.statSync(voiceWav).size > 256;
      if (hasVoice) {
        voiceDurSec = getWavDurationSec(voiceWav);
      }
    } catch (err) {
      voiceWarning = `Voice narration skipped (${err instanceof Error ? err.message : 'TTS failed'}).`;
    }
  } else {
    voiceWarning = 'GEMINI_API_KEY not set — rendered with StoryBox musical bed only (no vocal narration).';
  }

  // Sync total video length & karaoke verse timings to real rhyming voice duration (+0.8s musical outro)
  const totalDur = hasVoice && voiceDurSec > 4
    ? Math.min(48, Math.max(rawBaseDur, voiceDurSec + 0.8))
    : Math.max(12, rawBaseDur);
  const timeScale = totalDur / rawBaseDur;
  let cursor = 0;
  const verseTimings = project.verses.map((v) => {
    const startSec = cursor;
    const actualDur = Math.max(2.5, v.durationSec * timeScale);
    cursor += actualDur;
    return { ...v, startSec, endSec: cursor, actualDur };
  });
  // Capture 3D WebGL frames at 15 fps in SwiftShader (dramatically faster & lower CPU load),
  // then convert smoothly to 30 fps 1080x1920 H.264 in FFmpeg with crisp subtitles & synced audio.
  const captureFps = 15;
  const totalFrames = Math.ceil(totalDur * captureFps);
  const envFrames = Math.ceil(totalDur * FPS);

  if (hasVoice) {
    speechEnv = extractSpeechEnvelopePerFrame(voiceWav, FPS, envFrames);
  }

  const timbres: StoryboxTimbre[] = ['marimba', 'kalimba', 'musicbox'];
  const pickedTimbre: StoryboxTimbre =
    project.timeOfDay === 'night'
      ? 'musicbox'
      : timbres[Math.abs(computeSeedTranspose(jobId)) % timbres.length];

  synthesizeStoryboxMusicWav(bgmWav, totalDur + 0.6, project.melodyPreset, project.tempoBpm, {
    timbre: pickedTimbre,
    transposeSemitones: computeSeedTranspose(jobId),
  });

  const driver = await openHeadlessStageDriver();
  let ff: ReturnType<typeof spawn> | null = null;
  const renderDeadline = Date.now() + 360_000; // 6-minute hard safety cap
  try {
    await driver.evalFn(`window.__KIKIMOOTV_STAGE__.loadProject(${JSON.stringify(project)})`);

    const ffArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-r', String(captureFps),
      '-i', 'pipe:0',
      '-i', bgmWav,
    ];
    const trimEnd = (totalDur + 0.15).toFixed(3);
    if (hasVoice) {
      ffArgs.push(
        '-i', voiceWav,
        '-filter_complex',
        `[1:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.25[bg];[2:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,loudnorm=I=-15:TP=-1.5:LRA=10,aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${trimEnd},atrim=0:${trimEnd},asetpts=PTS-STARTPTS,asplit=2[vc1][vc2];[bg][vc1]sidechaincompress=threshold=0.03:ratio=4.5:attack=25:release=380[ducked];[ducked][vc2]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,alimiter=limit=0.95[aout]`,
        '-map', '0:v',
        '-map', '[aout]',
      );
    } else {
      ffArgs.push(
        '-filter_complex',
        `[1:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.88,alimiter=limit=0.95[aout]`,
        '-map', '0:v',
        '-map', '[aout]',
      );
    }
    ffArgs.push(
      '-vf', `fps=${FPS},scale=1080:1920:flags=lanczos,setsar=1`,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'medium',
      '-crf', '18',
      '-c:a', 'aac',
      '-ar', '44100',
      '-b:a', '192k',
      '-t', totalDur.toFixed(3),
      '-movflags', '+faststart',
      finalOutPath,
    );

    ff = spawn(ffmpeg, ffArgs);

    let ffStderr = '';
    ff.stderr?.on('data', (c) => {
      ffStderr += c.toString();
    });

    const ffDone = new Promise<void>((resolve, reject) => {
      ff!.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg 3D pipe exited ${code}: ${ffStderr.slice(-500)}`));
      });
      ff!.on('error', reject);
    });

    const dt = 1 / captureFps;
    for (let f = 0; f < totalFrames; f += 1) {
      if (Date.now() > renderDeadline) {
        throw new Error('Three.js 3D render timed out after 6 minutes.');
      }
      const elapsedSec = f * dt;
      const envIdx = Math.min(Math.max(0, speechEnv.length - 1), Math.round(elapsedSec * FPS));
      const activeVerse =
        verseTimings.find((v) => elapsedSec >= v.startSec && elapsedSec < v.endSec) ||
        verseTimings[verseTimings.length - 1];
      const verseProgress = Math.min(
        1,
        Math.max(0, (elapsedSec - activeVerse.startSec) / activeVerse.actualDur),
      );

      const stateArg = JSON.stringify({
        isPlaying: true,
        choreography: activeVerse.choreography,
        cameraPreset: 'auto',
        verseCameraPreset: activeVerse.cameraPreset,
        tempoBpm: project.tempoBpm,
        speechEnergy: hasVoice ? (speechEnv[envIdx] ?? 0) : 0.45 * Math.abs(Math.sin(elapsedSec * 7.5)),
      });
      const overlayArg = JSON.stringify({
        title: project.title,
        lyric: activeVerse.lyric,
        showSubtitles: true,
        elapsedSec,
        verseProgress,
        totalDurSec: totalDur,
      });

      const dataUrl = await driver.evalFn<string>(
        `window.__KIKIMOOTV_STAGE__.renderFrame(${dt}, ${stateArg}, ${overlayArg})`,
      );
      const base64 = dataUrl.split(',')[1];
      const frameBuf = Buffer.from(base64, 'base64');
      if (!ff.stdin!.write(frameBuf)) {
        await new Promise<void>((r) => ff!.stdin!.once('drain', () => r()));
      }
    }
    ff.stdin!.end();
    await ffDone;
    return { warning: voiceWarning };
  } finally {
    if (ff && ff.exitCode === null) {
      try { ff.stdin?.destroy(); } catch { /* ignore */ }
      try { ff.kill('SIGKILL'); } catch { /* ignore */ }
    }
    await driver.close();
    if (fs.existsSync(bgmWav)) fs.unlinkSync(bgmWav);
    if (fs.existsSync(voiceWav)) fs.unlinkSync(voiceWav);
  }
}

export async function transcodeUploadedVideoToMp4(
  jobId: string,
  inputBuffer: Buffer,
  isWebm: boolean,
): Promise<string> {
  if (!SAFE_JOB_RE.test(jobId)) {
    throw new Error('Invalid job ID for video save.');
  }
  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  fs.mkdirSync(RENDERS_TMP_DIR, { recursive: true });

  const finalOutPath = path.resolve(RENDERS_DIR, `${jobId}.mp4`);
  if (!isWebm) {
    fs.writeFileSync(finalOutPath, inputBuffer);
    pruneOldRenders(40);
    return path.relative(process.cwd(), finalOutPath);
  }

  const tmpWebm = path.resolve(RENDERS_TMP_DIR, `${jobId}_upload.webm`);
  fs.writeFileSync(tmpWebm, inputBuffer);
  const ffmpeg = getFfmpegExecutable();
  try {
    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-i',
        tmpWebm,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        'scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1',
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'slow',
        '-crf',
        '18',
        '-c:a',
        'aac',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        finalOutPath,
      ],
      { timeout: 120_000 },
    );
    pruneOldRenders(40);
    return path.relative(process.cwd(), finalOutPath);
  } finally {
    if (fs.existsSync(tmpWebm)) fs.unlinkSync(tmpWebm);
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

const HF_MOTION_VIDEO_MODELS = [
  'Wan-AI/Wan2.1-T2V-1.3B',
  'Lightricks/LTX-Video-0.9.5',
  'Wan-AI/Wan2.2-TI2V-5B',
] as const;

async function tryRenderWithHuggingFaceVideo(
  script: KidsScript,
  rawOutPath: string,
): Promise<{ ok: boolean; modelUsed?: string; warning?: string }> {
  const hfToken = process.env.HF_TOKEN?.trim() || process.env.HF_READ_TOKEN?.trim();
  if (!hfToken) return { ok: false };

  const firstScene = script.scenes[0]?.visual_prompt || script.title_working;
  const prompt = [
    `3D CGI Pixar-style vertical 9:16 animated kids video in lively smooth motion, CoComelon and ChuChu TV inspired vibrant pastel storybook aesthetic.`,
    `Scene: ${firstScene}.`,
    `World: ${script.unique_world || 'sunny preschool playground'}.`,
    `Characters happily bouncing, waving, dancing with warm golden lighting, expressive eyes, smooth camera dolly motion, NO text overlays.`,
  ].join(' ');

  const errs: string[] = [];
  for (const model of HF_MOTION_VIDEO_MODELS) {
    try {
      const resp = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': 'application/json',
          Accept: 'video/mp4',
        },
        body: JSON.stringify({
          inputs: prompt,
          parameters: {
            width: 576,
            height: 1024,
          },
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!resp.ok) {
        errs.push(`${model}: HTTP ${resp.status}`);
        continue;
      }
      const ctype = resp.headers.get('content-type') || '';
      if (!ctype.includes('video') && !ctype.includes('octet-stream')) {
        errs.push(`${model}: non-video response (${ctype})`);
        continue;
      }
      const arr = await resp.arrayBuffer();
      if (arr.byteLength < 8192) {
        errs.push(`${model}: video too small`);
        continue;
      }
      fs.writeFileSync(rawOutPath, Buffer.from(arr));
      return { ok: true, modelUsed: model };
    } catch (err) {
      errs.push(`${model}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { ok: false, warning: `Hugging Face video fallback: ${errs.slice(0, 2).join(' | ')}` };
}

function resolveMotionFramesForJob(jobId: string): { frames: string[]; usedFallbackArt: boolean } {
  // Prefer dedicated per-job scene frames generated into data/scene_frames/<jobId>/
  const jobFramesDir = path.resolve(DATA_DIR, 'scene_frames', jobId);
  if (fs.existsSync(jobFramesDir)) {
    const files = fs
      .readdirSync(jobFramesDir)
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .sort()
      .map((f) => path.join(jobFramesDir, f));
    if (files.length >= 2) {
      return { frames: files, usedFallbackArt: false };
    }
  }

  // Fallback to bundled 9:16 StoryBox 3D scene frames when no HF_TOKEN / Chromium is available
  const imgDir = path.resolve(process.cwd(), 'src', 'assets', 'images');
  if (fs.existsSync(imgDir)) {
    const slideFiles = fs
      .readdirSync(imgDir)
      .filter((f) => /^slide_scene_.*\.(jpe?g|png)$/i.test(f))
      .sort()
      .map((f) => path.join(imgDir, f));
    if (slideFiles.length > 0) {
      return { frames: slideFiles, usedFallbackArt: true };
    }
    const anyImages = fs
      .readdirSync(imgDir)
      .filter((f) => /\.(jpe?g|png)$/i.test(f))
      .sort()
      .map((f) => path.join(imgDir, f));
    if (anyImages.length > 0) {
      return { frames: anyImages, usedFallbackArt: true };
    }
  }
  return { frames: [], usedFallbackArt: false };
}

function computeSeedTranspose(jobId: string): number {
  let hash = 0;
  for (let i = 0; i < jobId.length; i += 1) {
    hash = (hash * 31 + jobId.charCodeAt(i)) | 0;
  }
  const shifts = [0, 2, -2, 3, -1, 1];
  return shifts[Math.abs(hash) % shifts.length];
}

async function renderMotionStorybookMp4(
  jobId: string,
  script: KidsScript,
  finalOutPath: string,
  jobContext?: ProductionJob,
): Promise<{ warning?: string }> {
  const ffmpeg = getFfmpegExecutable();
  const { frames, usedFallbackArt } = resolveMotionFramesForJob(jobId);
  if (frames.length === 0) {
    throw new Error(
      'No scene frames available for local StoryBox Motion render. Add scene images or configure HF_TOKEN.',
    );
  }

  const fakeJob: ProductionJob = jobContext ?? {
    job_id: jobId,
    source_video_id: jobId,
    source_title: script.title_working,
    status: 'awaiting_flow_render',
    brief: null,
    script,
    flow_pack_dir: null,
    flow_renders_received: 0,
    qa_report: null,
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const project = jobToStage3DProject(fakeJob);
  const sceneCount = Math.min(Math.max(3, script.scenes.length || 3), 5);
  const sceneDur = Math.max(
    4.5,
    Math.min(7.5, (script.total_target_seconds || 22) / sceneCount),
  );
  const xfadeDur = 0.65;
  const totalDur = Math.max(
    12,
    sceneCount * sceneDur - Math.max(0, sceneCount - 1) * xfadeDur,
  );

  const bgmWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_motion_bgm.wav`);
  const voiceWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_motion_voice.wav`);
  const segPaths: string[] = [];

  synthesizeStoryboxMusicWav(bgmWav, totalDur + 0.6, project.melodyPreset, project.tempoBpm, {
    transposeSemitones: computeSeedTranspose(jobId),
  });

  let hasVoice = false;
  const warnings: string[] = [];
  if (usedFallbackArt) {
    const hasHf = Boolean(process.env.HF_TOKEN?.trim() || process.env.HF_READ_TOKEN?.trim());
    warnings.push(
      hasHf
        ? 'Rendered with StoryBox Motion fallback artwork (HF video router unavailable; record Three.js 3D Stage in Studio or use GitHub Actions CI for full 3D motion).'
        : 'Rendered with StoryBox Motion fallback artwork (add HF_TOKEN for AI video or record Three.js 3D Stage in Studio).',
    );
  }

  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      const tts = await generateVoicePreviewWav(script, { voice: project.voice });
      fs.writeFileSync(voiceWav, Buffer.from(tts.audioBase64, 'base64'));
      hasVoice = fs.existsSync(voiceWav) && fs.statSync(voiceWav).size > 256;
    } catch (err) {
      warnings.push(
        `Voice skipped (${err instanceof Error ? err.message : 'TTS unavailable'}).`,
      );
    }
  }

  try {
    // 1. Render smooth motion segments (diverse Ken Burns dolly, pan & bounce zoom)
    const motionExprs = [
      (n: number) =>
        `zoompan=z='min(1.16,1.0+0.12*(on/${n})+0.012*sin(on*0.26))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)-18*(on/${n})':d=${n}:s=1080x1920:fps=${FPS}`,
      (n: number) =>
        `zoompan=z='1.12+0.015*sin(on*0.28)':x='(iw-iw/zoom)*(0.2+0.6*(on/${n}))':y='(ih-ih/zoom)*0.45':d=${n}:s=1080x1920:fps=${FPS}`,
      (n: number) =>
        `zoompan=z='max(1.02,1.16-0.12*(on/${n})+0.010*sin(on*0.24))':x='iw/2-(iw/zoom/2)+16*sin(on*0.08)':y='ih/2-(ih/zoom/2)':d=${n}:s=1080x1920:fps=${FPS}`,
      (n: number) =>
        `zoompan=z='1.10+0.016*sin(on*0.30)':x='(iw-iw/zoom)*(0.8-0.6*(on/${n}))':y='(ih-ih/zoom)*0.35':d=${n}:s=1080x1920:fps=${FPS}`,
    ];

    const segFrames = Math.max(FPS * 3, Math.round(sceneDur * FPS));
    for (let i = 0; i < sceneCount; i += 1) {
      const frameImg = frames[i % frames.length];
      const segPath = path.resolve(RENDERS_TMP_DIR, `${jobId}_seg_${i}.mp4`);
      segPaths.push(segPath);
      const zp = motionExprs[i % motionExprs.length](segFrames);

      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-loop',
          '1',
          '-i',
          frameImg,
          '-vf',
          `scale=1200:2134:force_original_aspect_ratio=increase,crop=1200:2134,${zp},eq=saturation=1.08:contrast=1.03,format=yuv420p,setsar=1`,
          '-t',
          sceneDur.toFixed(3),
          '-r',
          String(FPS),
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '19',
          '-an',
          segPath,
        ],
        { timeout: 120_000 },
      );
    }

    // 2. Chain segments with smooth xfade transitions + mix mastered 44.1kHz stereo audio
    const transitions = ['fade', 'smoothleft', 'smoothright', 'circleopen'];
    const ffArgs: string[] = ['-y'];
    segPaths.forEach((sp) => ffArgs.push('-i', sp));
    ffArgs.push('-i', bgmWav);
    const voiceInputIdx = segPaths.length + 1;
    if (hasVoice) ffArgs.push('-i', voiceWav);

    const filterParts: string[] = [];
    let prevLabel = '[0:v]';
    for (let i = 1; i < segPaths.length; i += 1) {
      const outLabel = i === segPaths.length - 1 ? '[vout]' : `[vx${i}]`;
      const offset = Math.max(0.5, i * (sceneDur - xfadeDur));
      const tr = transitions[(i - 1) % transitions.length];
      filterParts.push(
        `${prevLabel}[${i}:v]xfade=transition=${tr}:duration=${xfadeDur.toFixed(2)}:offset=${offset.toFixed(2)}${outLabel}`,
      );
      prevLabel = outLabel;
    }
    if (segPaths.length === 1) {
      filterParts.push('[0:v]copy[vout]');
    }

    const bgIdx = segPaths.length;
    const trimEnd = (totalDur + 0.2).toFixed(3);
    if (hasVoice) {
      filterParts.push(
        `[${bgIdx}:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.30[bg]`,
        `[${voiceInputIdx}:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=11,aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${trimEnd},atrim=0:${trimEnd},asetpts=PTS-STARTPTS,asplit=2[vc1][vc2]`,
        '[bg][vc1]sidechaincompress=threshold=0.04:ratio=4:attack=30:release=350[ducked]',
        `[ducked][vc2]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,alimiter=limit=0.95[aout]`,
      );
    } else {
      filterParts.push(
        `[${bgIdx}:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.88,alimiter=limit=0.95[aout]`,
      );
    }

    ffArgs.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-r',
      String(FPS),
      '-c:a',
      'aac',
      '-ar',
      '44100',
      '-b:a',
      '192k',
      '-t',
      totalDur.toFixed(3),
      '-movflags',
      '+faststart',
      finalOutPath,
    );

    await execFileAsync(ffmpeg, ffArgs, { timeout: 180_000 });
    return { warning: warnings.length > 0 ? warnings.join(' | ') : undefined };
  } finally {
    for (const sp of segPaths) {
      if (fs.existsSync(sp)) fs.unlinkSync(sp);
    }
    if (fs.existsSync(bgmWav)) fs.unlinkSync(bgmWav);
    if (fs.existsSync(voiceWav)) fs.unlinkSync(voiceWav);
  }
}

export async function renderShortVideo(
  jobId: string,
  script: KidsScript,
  jobContext?: ProductionJob,
  options: { freeTierMode?: boolean } = {},
): Promise<{
  videoPath: string;
  srtPath: string;
  engineUsed: 'gemini_omni' | 'hf_wan22_i2v' | 'threejs_3d' | 'storybox_motion';
  warning?: string;
}> {
  if (!SAFE_JOB_RE.test(jobId)) {
    throw new Error('Invalid job ID for video render.');
  }

  fs.mkdirSync(RENDERS_DIR, { recursive: true });
  fs.mkdirSync(RENDERS_TMP_DIR, { recursive: true });

  const srtPath = writeJobSrtFile(jobId, script);
  const rawOmniPath = path.resolve(RENDERS_TMP_DIR, `${jobId}_omni_raw.mp4`);
  const rawHfPath = path.resolve(RENDERS_TMP_DIR, `${jobId}_hf_raw.mp4`);
  const finalOutPath = path.resolve(RENDERS_DIR, `${jobId}.mp4`);
  const ffmpeg = getFfmpegExecutable();
  const freeTierMode = options.freeTierMode ?? true;
  const warnings: string[] = [];

  try {
    // 1. Only attempt paid Gemini Omni cloud video when NOT in Free-Tier mode
    let omniOk = false;
    if (!freeTierMode && process.env.GEMINI_API_KEY?.trim()) {
      try {
        omniOk = await tryRenderWithGeminiOmni(jobId, script, rawOmniPath);
      } catch (err) {
        warnings.push(
          `Gemini Omni skipped: ${err instanceof Error ? err.message : 'Omni request failed'}`,
        );
      }
    }

    if (omniOk && fs.existsSync(rawOmniPath)) {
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
          'slow',
          '-crf',
          '18',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-b:a',
          '192k',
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

    // 2. Prefer Headless Three.js 3D WebGL Stage for real 30fps moving characters at $0
    if (findChromiumExecutable()) {
      try {
        const threeRes = await tryRenderThreeJs3DMp4(jobId, script, finalOutPath, jobContext);
        pruneOldRenders(40);
        if (threeRes.warning) warnings.push(threeRes.warning);
        return {
          videoPath: path.relative(process.cwd(), finalOutPath),
          srtPath,
          engineUsed: 'threejs_3d',
          warning: warnings.length > 0 ? warnings.join(' | ') : undefined,
        };
      } catch (err) {
        warnings.push(
          `Three.js 3D headless render failed (${err instanceof Error ? err.message : 'unknown error'}); falling back.`,
        );
      }
    }

    // 3. Try Hugging Face Inference motion video (only if Chromium unavailable or failed)
    const hfRes = await tryRenderWithHuggingFaceVideo(script, rawHfPath);
    if (hfRes.ok && fs.existsSync(rawHfPath)) {
      const bgmWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_hf_bgm.wav`);
      const voiceWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_hf_voice.wav`);
      const targetDur = Math.max(8, Math.min(28, script.total_target_seconds || 18));
      synthesizeStoryboxMusicWav(bgmWav, targetDur + 0.5, 'marimba', script.bpm || 110, {
        transposeSemitones: computeSeedTranspose(jobId),
      });
      let hasVoice = false;
      if (process.env.GEMINI_API_KEY?.trim()) {
        try {
          const tts = await generateVoicePreviewWav(script);
          fs.writeFileSync(voiceWav, Buffer.from(tts.audioBase64, 'base64'));
          hasVoice = fs.existsSync(voiceWav) && fs.statSync(voiceWav).size > 256;
        } catch {
          // continue with stereo music bed
        }
      }
      try {
        const ffArgs = ['-y', '-stream_loop', '-1', '-i', rawHfPath, '-i', bgmWav];
        const trimEnd = (targetDur + 0.15).toFixed(3);
        if (hasVoice) {
          ffArgs.push(
            '-i',
            voiceWav,
            '-filter_complex',
            `[1:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.25[bg];[2:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,loudnorm=I=-15:TP=-1.5:LRA=10,aformat=sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${trimEnd},atrim=0:${trimEnd},asetpts=PTS-STARTPTS,asplit=2[vc1][vc2];[bg][vc1]sidechaincompress=threshold=0.03:ratio=4.5:attack=25:release=380[ducked];[ducked][vc2]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,alimiter=limit=0.95[aout]`,
          );
        } else {
          ffArgs.push(
            '-filter_complex',
            `[1:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${trimEnd},asetpts=PTS-STARTPTS,volume=0.88,alimiter=limit=0.95[aout]`,
          );
        }
        ffArgs.push(
          '-map',
          '0:v:0',
          '-map',
          '[aout]',
          '-vf',
          'scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1',
          '-r',
          '30',
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-preset',
          'medium',
          '-crf',
          '18',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-b:a',
          '192k',
          '-t',
          targetDur.toFixed(3),
          '-movflags',
          '+faststart',
          finalOutPath,
        );
        await execFileAsync(ffmpeg, ffArgs, { timeout: 180_000 });
      } finally {
        if (fs.existsSync(bgmWav)) fs.unlinkSync(bgmWav);
        if (fs.existsSync(voiceWav)) fs.unlinkSync(voiceWav);
      }

      pruneOldRenders(40);
      return {
        videoPath: path.relative(process.cwd(), finalOutPath),
        srtPath,
        engineUsed: 'hf_wan22_i2v',
        warning: warnings.length > 0 ? warnings.join(' | ') : undefined,
      };
    }
    if (hfRes.warning) warnings.push(hfRes.warning);

    // 4. Local zero-billing StoryBox Motion FFmpeg Engine (1080x1920 30fps + xfade + TTS + 44.1kHz stereo)
    const motionRes = await renderMotionStorybookMp4(jobId, script, finalOutPath, jobContext);
    pruneOldRenders(40);
    if (motionRes.warning) warnings.push(motionRes.warning);
    return {
      videoPath: path.relative(process.cwd(), finalOutPath),
      srtPath,
      engineUsed: 'storybox_motion',
      warning: warnings.length > 0 ? warnings.join(' | ') : undefined,
    };
  } finally {
    if (fs.existsSync(rawOmniPath)) {
      fs.unlinkSync(rawOmniPath);
    }
    if (fs.existsSync(rawHfPath)) {
      fs.unlinkSync(rawHfPath);
    }
  }
}
