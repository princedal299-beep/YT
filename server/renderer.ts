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
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      const wingetFfmpeg = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe');
      if (fs.existsSync(wingetFfmpeg)) return wingetFfmpeg;
    }
    if (process.env.APPDATA) {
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
      headers: { 'User-Agent': 'kikimootv-pipeline' },
    },
  });

  const { prompt, durationSec } = buildOmniTimecodePrompt(script);

  const interaction = await (ai.interactions as unknown as {
    create: (arg: Record<string, unknown>) => Promise<{ output_video?: { data?: string; uri?: string } }>;
  }).create({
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

function synthesizeMarimbaMelodyWav(
  wavPath: string,
  durationSec: number,
  preset = 'twinkle',
  bpm = 110,
): void {
  const sampleRate = 24000;
  const totalSamples = Math.max(sampleRate * 2, Math.floor(sampleRate * durationSec));
  const samples = new Float32Array(totalSamples);
  const melody = NURSERY_MELODIES[preset] || NURSERY_MELODIES.twinkle;
  const secPerBeat = 60 / Math.max(84, Math.min(130, bpm));

  let t = 0.04;
  let noteIdx = 0;
  while (t < durationSec) {
    const note = melody[noteIdx % melody.length];
    const dur = note.beats * secPerBeat;

    if (note.midi > 0) {
      const freq = midiToFreq(note.midi);
      const maxDur = Math.min(dur * 1.15, 0.85);
      const startSample = Math.floor(t * sampleRate);
      const endSample = Math.min(totalSamples, startSample + Math.floor(maxDur * sampleRate));
      for (let s = startSample; s < endSample; s += 1) {
        const dt = (s - startSample) / sampleRate;
        const attack = Math.min(1, dt / 0.015);
        const decay1 = Math.exp((-dt * 5.2) / maxDur);
        const decay2 = Math.exp(-dt * 18);
        const fund = Math.sin(2 * Math.PI * freq * dt) * 0.3 * attack * decay1;
        const triPhase = (dt * freq * 2) % 1;
        const tri = (4 * Math.abs(triPhase - 0.5) - 1) * 0.09 * attack * decay2;
        samples[s] += fund + tri;
      }
    }

    if (note.bass) {
      const bFreq = midiToFreq(note.bass);
      const bMax = Math.min(dur * 1.35, 1.1);
      const startSample = Math.floor(t * sampleRate);
      const endSample = Math.min(totalSamples, startSample + Math.floor(bMax * sampleRate));
      for (let s = startSample; s < endSample; s += 1) {
        const dt = (s - startSample) / sampleRate;
        const attack = Math.min(1, dt / 0.03);
        const decay = Math.exp((-dt * 3.8) / bMax);
        const triPhase = (dt * bFreq) % 1;
        const tri = (4 * Math.abs(triPhase - 0.5) - 1) * 0.22 * attack * decay;
        samples[s] += tri;
      }
    }

    t += dur;
    noteIdx += 1;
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
    const clamped = Math.max(-0.92, Math.min(0.92, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(wavPath, buf);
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
      '--enable-webgl',
      '--ignore-gpu-blocklist',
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
    const timeout = setTimeout(() => reject(new Error('Timed out starting headless 3D browser.')), 15_000);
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
  while (Date.now() - startedAt < 25_000) {
    const ready = await cdp.eval<boolean>('Boolean(window.__KIKIMOOTV_STAGE__ && window.__KIKIMOOTV_STAGE__.ready)');
    if (ready) break;
    await new Promise((r) => setTimeout(r, 150));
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
      cdp.close();
      proc.kill();
      closeServer();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function tryRenderThreeJs3DMp4(
  jobId: string,
  script: KidsScript,
  finalOutPath: string,
  jobContext?: ProductionJob,
): Promise<void> {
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
  let cursor = 0;
  const verseTimings = project.verses.map((v) => {
    const startSec = cursor;
    cursor += v.durationSec;
    return { ...v, startSec, endSec: cursor, actualDur: v.durationSec };
  });
  const totalDur = Math.max(4, cursor);

  const bgmWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_3d_bgm.wav`);
  const voiceWav = path.resolve(RENDERS_TMP_DIR, `${jobId}_3d_voice.wav`);
  synthesizeMarimbaMelodyWav(bgmWav, totalDur + 0.3, project.melodyPreset, project.tempoBpm);

  let hasVoice = false;
  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      const voiceRes = await generateVoicePreviewWav(script);
      if (voiceRes?.audioBase64) {
        fs.writeFileSync(voiceWav, Buffer.from(voiceRes.audioBase64, 'base64'));
        hasVoice = true;
      }
    } catch {
      hasVoice = false;
    }
  }

  const driver = await openHeadlessStageDriver();
  try {
    await driver.evalFn(`window.__KIKIMOOTV_STAGE__.loadProject(${JSON.stringify(project)})`);

    const ffArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-r', String(FPS),
      '-i', 'pipe:0',
      '-i', bgmWav,
      ...(hasVoice ? ['-i', voiceWav] : []),
      '-filter_complex',
      hasVoice
        ? '[2:a]apad,highpass=f=80,dynaudnorm=f=150:g=7,volume=1.55[v];[1:a]volume=0.22[m];[v][m]amix=inputs=2:duration=shortest:normalize=0[aout]'
        : '[1:a]volume=0.85[aout]',
      '-map', '0:v',
      '-map', '[aout]',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'medium',
      '-crf', '21',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-t', totalDur.toFixed(3),
      '-movflags', '+faststart',
      finalOutPath,
    ];
    const ff = spawn(ffmpeg, ffArgs);

    let ffStderr = '';
    ff.stderr?.on('data', (c) => {
      ffStderr += c.toString();
    });

    const ffDone = new Promise<void>((resolve, reject) => {
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg 3D pipe exited ${code}: ${ffStderr.slice(-500)}`));
      });
      ff.on('error', reject);
    });

    const dt = 1 / FPS;
    const totalFrames = Math.ceil(totalDur * FPS);
    for (let f = 0; f < totalFrames; f += 1) {
      const elapsedSec = f * dt;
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
      });
      const overlayArg = JSON.stringify({
        title: project.title,
        lyric: activeVerse.lyric,
        showSubtitles: true,
        elapsedSec,
        verseProgress,
      });

      const dataUrl = await driver.evalFn<string>(
        `window.__KIKIMOOTV_STAGE__.renderFrame(${dt}, ${stateArg}, ${overlayArg})`,
      );
      const base64 = dataUrl.split(',')[1];
      const frameBuf = Buffer.from(base64, 'base64');
      if (!ff.stdin!.write(frameBuf)) {
        await new Promise<void>((r) => ff.stdin!.once('drain', () => r()));
      }
    }
    ff.stdin!.end();
    await ffDone;
  } finally {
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

export async function renderShortVideo(
  jobId: string,
  script: KidsScript,
  jobContext?: ProductionJob,
): Promise<{
  videoPath: string;
  srtPath: string;
  engineUsed: 'gemini_omni' | 'threejs_3d';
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

  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      omniOk = await tryRenderWithGeminiOmni(jobId, script, rawOmniPath);
    } catch (err) {
      omniWarning = `Gemini Omni fallback to Three.js 3D Stage renderer: ${
        err instanceof Error ? err.message : 'Omni request failed'
      }`;
    }
  }

  try {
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

    await tryRenderThreeJs3DMp4(jobId, script, finalOutPath, jobContext);
    pruneOldRenders(40);
    return {
      videoPath: path.relative(process.cwd(), finalOutPath),
      srtPath,
      engineUsed: 'threejs_3d',
      warning: omniWarning,
    };
  } finally {
    if (fs.existsSync(rawOmniPath)) {
      fs.unlinkSync(rawOmniPath);
    }
  }
}
