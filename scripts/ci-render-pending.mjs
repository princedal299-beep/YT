/**
 * Automated Free-Tier KikiMooTv Real 3D Stage + Expressive Voice Renderer
 * 1. Fetches awaiting_flow_render jobs from Cloudflare Worker
 * 2. Generates warm, expressive kids storytelling voice (Gemini 3.8 TTS -> edge-tts en-US-AnaNeural)
 * 3. Synthesizes polyphonic marimba & bass nursery melody matching storybox-3d audioEngine
 * 4. Drives real Three.js 3D WebGL stage (9:16 1080x1920) via headless Chromium at exact 30fps
 *    with automatic fallback to Gemini 3D Scene Image + zoompan if WebGL is unavailable
 * 5. Pipes synced 3D frames + voice + marimba music into FFmpeg MP4 (<= 11.5 MB) and uploads to Worker
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const execFileAsync = promisify(execFile);

const WORKER_URL = (process.env.CLOUDFLARE_WORKER_URL || '').replace(/\/+$/, '');
const CRON_TOKEN = (process.env.CRON_AUTH_TOKEN || '').trim();
const GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
const HF_TOKEN = (process.env.HF_TOKEN || process.env.HF_READ_TOKEN || '').trim();
const ENABLE_HF_SPACES = process.env.ENABLE_HF_SPACES !== 'false';
const ACE_MUSIC_SPACE = (process.env.ACE_MUSIC_SPACE || 'ACE-Music/ACE-Music-V1-Flash').trim();
const DIFFRHYTHM_SPACE = (process.env.DIFFRHYTHM_SPACE || 'ASLP-lab/DiffRhythm2').trim();
const QWEN_TTS_SPACE = (process.env.QWEN_TTS_SPACE || 'Qwen/Qwen3-TTS').trim();
const CHATTERBOX_SPACE = (process.env.CHATTERBOX_SPACE || 'ResembleAI/chatterbox').trim();
const FLUX_IMAGE_SPACE = (process.env.FLUX_IMAGE_SPACE || 'black-forest-labs/FLUX.1-schnell').trim();
const WAN_VIDEO_SPACE = (process.env.WAN_VIDEO_SPACE || 'MultimodalArt/wan2-1-fast').trim();
const LTX_VIDEO_SPACE = (process.env.LTX_VIDEO_SPACE || 'Lightricks/LTX-Video-Distilled').trim();
const VIDEO_QUALITY_MODE = (process.env.VIDEO_QUALITY_MODE || 'ultra').trim().toLowerCase();
const FPS = 30;
const MASTER_AUDIO_RATE = 48000;
const DEFAULT_MAX_UPLOAD_BYTES = Math.round(11.4 * 1024 * 1024);
// Strict budget so every 15-minute GitHub Actions cycle finishes cleanly with ~4.5 min headroom
const MAX_RUN_MS = Math.max(240_000, Math.min(720_000, (Number(process.env.MAX_RUN_SECONDS) || 570) * 1000));
const RUN_STARTED_AT = Date.now();
const RUN_DEADLINE_MS = RUN_STARTED_AT + MAX_RUN_MS;

function getQualityProfile(maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES) {
  const isR2Large = Number(maxUploadBytes) > 20 * 1024 * 1024;
  const isUltra = VIDEO_QUALITY_MODE !== 'fast';
  if (isR2Large && isUltra) {
    return {
      isR2Large: true,
      videoPreset: 'medium',
      videoCrf: '17',
      videoMaxrate: '7500k',
      videoBufsize: '15000k',
      audioBitrate: '256k',
      compactCrf: '21',
      compactAudioBitrate: '192k',
      captureFps: 24,
      targetMaxBytes: Math.min(Number(maxUploadBytes) - 1024 * 1024, 38 * 1024 * 1024),
    };
  }
  return {
    isR2Large: false,
    videoPreset: 'medium',
    videoCrf: isUltra ? '20' : '22',
    // Sized cleanly so full 30-40s HD 1080x1920 Shorts fit inside 12 MB D1 without harsh re-encoding
    videoMaxrate: '2200k',
    videoBufsize: '4400k',
    audioBitrate: '192k',
    compactCrf: '23',
    compactAudioBitrate: '160k',
    captureFps: isUltra ? 20 : 15,
    targetMaxBytes: Math.min(Number(maxUploadBytes) || DEFAULT_MAX_UPLOAD_BYTES, DEFAULT_MAX_UPLOAD_BYTES),
  };
}

function resolveSubtitleFontArg() {
  const candidates = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  ];
  const hit = candidates.find((p) => fs.existsSync(p));
  return hit ? `fontfile='${hit}':` : '';
}

function buildMasterAudioFilter(usedSungTrack, totalDurSec) {
  const fadeStart = Math.max(0, totalDurSec - 0.85).toFixed(3);
  if (usedSungTrack) {
    return `[2:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,highpass=f=45,equalizer=f=3200:t=q:w=1.4:g=1.4,loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.18,afade=t=out:st=${fadeStart}:d=0.8[aout]`;
  }
  return [
    `[1:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,highpass=f=75,equalizer=f=240:t=q:w=1.2:g=1.8,equalizer=f=3400:t=q:w=1.4:g=2.4,acompressor=threshold=-18dB:ratio=3:attack=8:release=120,dynaudnorm=f=150:g=7,asplit=2[v_mix][v_sc]`,
    `[2:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,volume=0.30[m_raw]`,
    `[m_raw][v_sc]sidechaincompress=threshold=0.04:ratio=6:attack=15:release=260:makeup=1.0[m_duck]`,
    `[v_mix][m_duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=out:st=${fadeStart}:d=0.8[aout]`,
  ].join(';');
}

function buildSimpleAudioFilter(usedSungTrack) {
  if (usedSungTrack) {
    return `[2:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;
  }
  return `[1:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,highpass=f=75,dynaudnorm=f=150:g=7,volume=1.55[v];[2:a]aresample=${MASTER_AUDIO_RATE},aformat=channel_layouts=stereo,volume=0.18[m];[v][m]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;
}

async function runMasterMuxFfmpeg(videoOnly, voiceFullWav, bgmWav, finalMp4, totalDur, usedSungTrack, qProfile, timeoutMs = 90_000) {
  const attempts = [buildMasterAudioFilter(usedSungTrack, totalDur), buildSimpleAudioFilter(usedSungTrack)];
  let lastErr;
  for (const filterComplex of attempts) {
    try {
      await execFileAsync(
        BIN_FFMPEG,
        [
          '-y', '-i', videoOnly, '-i', voiceFullWav, '-i', bgmWav,
          '-filter_complex', filterComplex,
          '-map', '0:v', '-map', '[aout]',
          '-c:v', 'copy',
          '-c:a', 'aac', '-b:a', qProfile.audioBitrate, '-ar', String(MASTER_AUDIO_RATE), '-ac', '2',
          '-t', totalDur.toFixed(3), '-movflags', '+faststart', finalMp4,
        ],
        { timeout: timeoutMs },
      );
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function ensureUnderUploadLimit(mp4Path, outDir, label, qProfile) {
  if (!fs.existsSync(mp4Path) || fs.statSync(mp4Path).size <= qProfile.targetMaxBytes) return;
  const passes = qProfile.isR2Large
    ? [{ crf: qProfile.compactCrf, maxrate: '5500k', bufsize: '11000k', audio: qProfile.compactAudioBitrate }]
    : [
        { crf: qProfile.compactCrf, maxrate: '1800k', bufsize: '3600k', audio: '160k' },
        { crf: '27', maxrate: '1300k', bufsize: '2600k', audio: '128k' },
      ];
  for (let p = 0; p < passes.length; p += 1) {
    if (fs.statSync(mp4Path).size <= qProfile.targetMaxBytes) break;
    const pass = passes[p];
    const compact = path.join(outDir, `${label}_compact_${p}.mp4`);
    await execFileAsync(
      BIN_FFMPEG,
      [
        '-y', '-i', mp4Path,
        '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
        '-preset', 'medium', '-crf', pass.crf,
        '-maxrate', pass.maxrate,
        '-bufsize', pass.bufsize,
        '-c:a', 'aac', '-b:a', pass.audio, '-ar', String(MASTER_AUDIO_RATE), '-ac', '2',
        '-movflags', '+faststart', compact,
      ],
      { timeout: 120_000 },
    );
    if (fs.existsSync(compact) && fs.statSync(compact).size > 1024) {
      fs.renameSync(compact, mp4Path);
    }
  }
}

if (!WORKER_URL || !CRON_TOKEN) {
  console.error('Missing CLOUDFLARE_WORKER_URL or CRON_AUTH_TOKEN environment variables.');
  process.exit(1);
}

const IMAGE_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-image-preview',
  'gemini-3.1-flash-lite-image',
  'gemini-3.1-flash-image',
];

const HF_STYLE_PROFILES = {
  photoreal_comedy: {
    label: 'Photorealistic Talking / Comedy',
    image: ['black-forest-labs/FLUX.1-schnell', 'stabilityai/stable-diffusion-xl-base-1.0', 'black-forest-labs/FLUX.1-dev'],
    i2v: ['Wan-AI/Wan2.2-I2V-A14B', 'Lightricks/LTX-2.3', 'Wan-AI/Wan2.1-I2V-14B-720P'],
    t2v: ['Wan-AI/Wan2.1-T2V-1.3B', 'Lightricks/LTX-Video-0.9.5', 'Wan-AI/Wan2.2-TI2V-5B'],
  },
  fast_rhyme_quiz: {
    label: 'Fast Turbo Rhyme / Quiz',
    image: ['black-forest-labs/FLUX.1-schnell', 'stabilityai/stable-diffusion-xl-base-1.0'],
    i2v: ['Lightricks/LTX-2.3', 'Wan-AI/Wan2.1-I2V-14B-480P'],
    t2v: ['Wan-AI/Wan2.1-T2V-1.3B', 'Lightricks/LTX-Video-0.9.5', 'Wan-AI/Wan2.2-TI2V-5B'],
  },
  nursery_3d_musical: {
    label: '3D NuNu-TV / CoComelon Nursery Musical',
    image: ['black-forest-labs/FLUX.1-schnell', 'black-forest-labs/FLUX.1-dev', 'stabilityai/stable-diffusion-xl-base-1.0'],
    i2v: ['Lightricks/LTX-2.3', 'Wan-AI/Wan2.1-I2V-14B-720P', 'Wan-AI/Wan2.2-I2V-A14B'],
    t2v: ['Wan-AI/Wan2.1-T2V-1.3B', 'Wan-AI/Wan2.2-TI2V-5B', 'Lightricks/LTX-Video-0.9.5'],
  },
  pixar_story: {
    label: 'Pixar / Illustrated Storybook',
    image: ['black-forest-labs/FLUX.1-schnell', 'stabilityai/stable-diffusion-xl-base-1.0', 'black-forest-labs/FLUX.1-dev'],
    i2v: ['Lightricks/LTX-2', 'Wan-AI/Wan2.1-I2V-14B-720P'],
    t2v: ['Wan-AI/Wan2.1-T2V-1.3B', 'Wan-AI/Wan2.2-TI2V-5B', 'Lightricks/LTX-Video-0.9.5'],
  },
};

function selectHfProfileForProject(project) {
  const hay = `${project.title || ''} ${project.subtitle || ''} ${project.verses.map((v) => v.visualPrompt || v.lyric).join(' ')}`.toLowerCase();
  if (/photoreal|toddler laugh|talking food|fruit|smoothie|drink|ice cream|prank/.test(hay)) {
    return HF_STYLE_PROFILES.photoreal_comedy;
  }
  if (/123|one two three|slide|humpty|grocery|eeny meeny|safari|litter|clean|habits|playground|nursery|rhyme|song|wheels/.test(hay)) {
    return HF_STYLE_PROFILES.nursery_3d_musical;
  }
  if (/story|adventure|moral|fairy|illustrated|lullaby|bedtime|pixar/.test(hay)) {
    return HF_STYLE_PROFILES.pixar_story;
  }
  return HF_STYLE_PROFILES.fast_rhyme_quiz;
}

function resolveSystemBin(cmd) {
  if (process.platform !== 'win32') return cmd;
  const localApp = process.env.LOCALAPPDATA || '';
  const appData = process.env.APPDATA || '';
  const candidates = [];
  if (cmd === 'ffmpeg' || cmd === 'ffprobe') {
    if (localApp) {
      candidates.push(path.join(localApp, 'Microsoft', 'WinGet', 'Links', `${cmd}.exe`));
    }
    if (cmd === 'ffmpeg' && appData) {
      const ffDir = path.join(appData, 'Python', 'Python314', 'site-packages', 'imageio_ffmpeg', 'binaries');
      if (fs.existsSync(ffDir)) {
        const exe = fs.readdirSync(ffDir).find((f) => f.startsWith('ffmpeg') && f.endsWith('.exe'));
        if (exe) candidates.push(path.join(ffDir, exe));
      }
    }
  } else if (appData) {
    candidates.push(path.join(appData, 'Python', 'Python314', 'Scripts', `${cmd}.exe`));
  }
  candidates.push(`C:\\Python314\\Scripts\\${cmd}.exe`);
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return cmd;
}

const BIN_FFMPEG = resolveSystemBin('ffmpeg');
const BIN_FFPROBE = resolveSystemBin('ffprobe');
const BIN_EDGETTS = resolveSystemBin('edge-tts');
const BIN_YTDLP = resolveSystemBin('yt-dlp');

const TTS_MODELS = [
  'gemini-2.5-flash-preview-tts',
  'gemini-2.5-pro-preview-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
];

const NURSERY_MELODIES = {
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
  playground_123: [
    { midi: 60, beats: 0.75, bass: 48 },
    { midi: 64, beats: 0.75 },
    { midi: 67, beats: 0.75, bass: 55 },
    { midi: 72, beats: 1.25, bass: 48 },
    { midi: 71, beats: 0.75, bass: 55 },
    { midi: 69, beats: 0.75 },
    { midi: 67, beats: 1.5, bass: 53 },
    { midi: 65, beats: 0.75, bass: 53 },
    { midi: 64, beats: 0.75 },
    { midi: 62, beats: 0.75, bass: 55 },
    { midi: 60, beats: 1.5, bass: 48 },
  ],
  good_habits: [
    { midi: 67, beats: 1, bass: 48 },
    { midi: 69, beats: 0.5 },
    { midi: 67, beats: 0.5, bass: 55 },
    { midi: 64, beats: 1 },
    { midi: 60, beats: 1, bass: 48 },
    { midi: 62, beats: 0.5, bass: 50 },
    { midi: 64, beats: 0.5 },
    { midi: 65, beats: 1, bass: 53 },
    { midi: 67, beats: 1.5, bass: 55 },
    { midi: 64, beats: 0.5 },
    { midi: 60, beats: 1.5, bass: 48 },
  ],
};

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Polyphonic wooden marimba + bell overtone + warm triangle bass WAV synthesizer
 * matching storybox-3d/src/engine/audioEngine.ts
 */
function synthesizeMarimbaMelodyWav(wavPath, durationSec, preset = 'twinkle', bpm = 110, seedHint = 0) {
  const sampleRate = 44100;
  const totalSamples = Math.max(sampleRate * 2, Math.floor(sampleRate * durationSec));
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);
  const melodyKeys = Object.keys(NURSERY_MELODIES);
  const melody = NURSERY_MELODIES[preset] || NURSERY_MELODIES[melodyKeys[Math.abs(seedHint) % melodyKeys.length]];
  // Transpose key per video so videos NEVER sound like the same tune!
  const transposeOptions = [0, 2, 4, 5, 7, -3, -2, -5];
  const semiShift = transposeOptions[Math.abs(seedHint) % transposeOptions.length];
  const secPerBeat = 60 / Math.max(84, Math.min(134, bpm));
  const isGentle = /lullaby|sleep|twinkle|starlight/.test(preset);

  const addStereo = (idx, sample, pan = 0) => {
    const p = Math.max(-1, Math.min(1, pan));
    const lGain = Math.sqrt(0.5 * (1 - p));
    const rGain = Math.sqrt(0.5 * (1 + p));
    left[idx] += sample * lGain;
    right[idx] += sample * rGain;
  };

  let t = 0.04;
  let noteIdx = 0;
  let beatIdx = 0;
  while (t < durationSec) {
    const note = melody[noteIdx % melody.length];
    const dur = note.beats * secPerBeat;

    // 1. Melody: warm wooden marimba + bright glockenspiel chime harmonic (slight stereo spread)
    if (note.midi > 0) {
      const shifted = note.midi + semiShift;
      const freq = midiToFreq(shifted);
      const maxDur = Math.min(dur * 1.3, isGentle ? 1.35 : 0.85);
      const startSample = Math.floor(t * sampleRate);
      const endSample = Math.min(totalSamples, startSample + Math.floor(maxDur * sampleRate));
      const pan = Math.sin(noteIdx * 0.7) * 0.25;
      for (let s = startSample; s < endSample; s += 1) {
        const dt = (s - startSample) / sampleRate;
        const attack = Math.min(1, dt / 0.01);
        const body = Math.sin(2 * Math.PI * freq * dt) * 0.25 * Math.exp((-dt * (isGentle ? 3.0 : 4.8)) / maxDur);
        const bell = Math.sin(2 * Math.PI * freq * 2 * dt) * (isGentle ? 0.10 : 0.08) * Math.exp(-dt * 9.0);
        const sparkle = Math.sin(2 * Math.PI * freq * 3 * dt) * 0.035 * Math.exp(-dt * 16.5);
        addStereo(s, attack * (body + bell + sparkle), pan);
      }
    }

    // 2. Chord accompaniment: warm stereo ukulele / piano triad strum + triangle bass
    if (note.bass) {
      const rootMidi = note.bass + semiShift;
      const triad = [rootMidi + 12, rootMidi + 16, rootMidi + 19];
      for (let ti = 0; ti < triad.length; ti += 1) {
        const cFreq = midiToFreq(triad[ti]);
        const cStart = Math.floor((t + ti * (isGentle ? 0.048 : 0.02)) * sampleRate);
        const cMax = Math.min(dur * 1.45, isGentle ? 1.4 : 0.72);
        const cEnd = Math.min(totalSamples, cStart + Math.floor(cMax * sampleRate));
        const cPan = -0.35 + ti * 0.35;
        for (let s = cStart; s < cEnd; s += 1) {
          const dt = (s - cStart) / sampleRate;
          const atk = Math.min(1, dt / 0.015);
          const env = atk * Math.exp((-dt * (isGentle ? 2.6 : 5.6)) / cMax);
          addStereo(s, Math.sin(2 * Math.PI * cFreq * dt) * (isGentle ? 0.07 : 0.08) * env, cPan);
        }
      }

      const bFreq = midiToFreq(rootMidi);
      const bMax = Math.min(dur * 1.5, 1.1);
      const startSample = Math.floor(t * sampleRate);
      const endSample = Math.min(totalSamples, startSample + Math.floor(bMax * sampleRate));
      for (let s = startSample; s < endSample; s += 1) {
        const dt = (s - startSample) / sampleRate;
        const attack = Math.min(1, dt / 0.025);
        const decay = Math.exp((-dt * 3.2) / bMax);
        const triPhase = (dt * bFreq) % 1;
        addStereo(s, (4 * Math.abs(triPhase - 0.5) - 1) * 0.22 * attack * decay, 0);
      }
    }

    // 3. Soft shaker / clap groove panned subtly right for upbeat rhymes & quizzes
    if (!isGentle && (beatIdx % 2 === 1)) {
      const shStart = Math.floor(t * sampleRate);
      const shLen = Math.floor(0.05 * sampleRate);
      const shEnd = Math.min(totalSamples, shStart + shLen);
      for (let s = shStart; s < shEnd; s += 1) {
        const dt = (s - shStart) / sampleRate;
        const noise = ((Math.sin(s * 12.9898) * 43758.5453) % 1) * 2 - 1;
        addStereo(s, noise * 0.036 * Math.exp(-dt * 52), 0.32);
      }
    }

    t += dur;
    noteIdx += 1;
    beatIdx += 1;
  }

  // Gentle studio slapback warmth echo (125ms & 215ms crossed stereo)
  const delay1 = Math.floor(0.125 * sampleRate);
  const delay2 = Math.floor(0.215 * sampleRate);
  for (let s = delay2; s < totalSamples; s += 1) {
    left[s] += right[s - delay1] * 0.14 + left[s - delay2] * 0.06;
    right[s] += left[s - delay1] * 0.14 + right[s - delay2] * 0.06;
  }

  const channels = 2;
  const pcmBytes = totalSamples * channels * 2;
  const buf = Buffer.alloc(44 + pcmBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + pcmBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(pcmBytes, 40);

  for (let i = 0; i < totalSamples; i += 1) {
    const l = Math.max(-0.92, Math.min(0.92, left[i]));
    const r = Math.max(-0.92, Math.min(0.92, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
  }
  fs.writeFileSync(wavPath, buf);
}

function wrapPcmL16ToWav(pcmBuf, sampleRate = 24000) {
  const out = Buffer.alloc(44 + pcmBuf.length);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + pcmBuf.length, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(pcmBuf.length, 40);
  pcmBuf.copy(out, 44);
  return out;
}

function writeSilentWav(wavPath, durationSec = 4.0) {
  const sampleRate = 24000;
  const totalSamples = Math.max(2400, Math.floor(sampleRate * durationSec));
  const buf = wrapPcmL16ToWav(Buffer.alloc(totalSamples * 2), sampleRate);
  fs.writeFileSync(wavPath, buf);
}

let gradioClientMod = null;
async function loadGradioClient() {
  if (gradioClientMod !== null) return gradioClientMod;
  try {
    const mod = await import('@gradio/client');
    gradioClientMod = mod.Client || mod.default?.Client || false;
  } catch {
    console.warn('Notice: @gradio/client is not installed — skipping HF ZeroGPU Space audio calls.');
    gradioClientMod = false;
  }
  return gradioClientMod;
}

const gradioConnCache = new Map();
async function connectGradioSpace(spaceId, timeoutMs = 15_000) {
  const key = `space:${spaceId}`;
  if (DEAD_MODELS.has(key)) return null;
  if (gradioConnCache.has(spaceId)) return gradioConnCache.get(spaceId);
  const Client = await loadGradioClient();
  if (!Client) return null;
  try {
    const opts = HF_TOKEN ? { hf_token: HF_TOKEN } : {};
    const client = await Promise.race([
      Client.connect(spaceId, opts),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`connect timeout (${timeoutMs}ms)`)), timeoutMs)),
    ]);
    gradioConnCache.set(spaceId, client);
    return client;
  } catch (err) {
    const msg = err?.message || String(err);
    console.warn(`HF Space ${spaceId} unavailable: ${msg.slice(0, 140)}`);
    DEAD_MODELS.add(key);
    return null;
  }
}

async function extractAudioToWav(rawResult, outWavPath, maxSec = 35) {
  const flat = Array.isArray(rawResult?.data) ? rawResult.data : [rawResult];
  let audioItem = null;
  for (const item of flat) {
    if (!item) continue;
    if (item instanceof Uint8Array || Buffer.isBuffer(item)) {
      audioItem = { bytes: Buffer.from(item) };
      break;
    }
    if (typeof item === 'string' && /^https?:\/\//i.test(item)) {
      audioItem = { url: item };
      break;
    }
    if (typeof item === 'object' && (item.url || item.path)) {
      audioItem = item;
      break;
    }
  }
  if (!audioItem) return false;

  const tmpRaw = outWavPath.replace(/\.wav$/i, '.gradio.bin');
  try {
    if (audioItem.bytes) {
      fs.writeFileSync(tmpRaw, audioItem.bytes);
    } else if (audioItem.url && /^https?:\/\//i.test(audioItem.url)) {
      const headers = HF_TOKEN && audioItem.url.includes('.hf.space') ? { Authorization: `Bearer ${HF_TOKEN}` } : {};
      const r = await fetch(audioItem.url, { headers, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) return false;
      fs.writeFileSync(tmpRaw, Buffer.from(await r.arrayBuffer()));
    } else if (audioItem.path && fs.existsSync(audioItem.path)) {
      fs.copyFileSync(audioItem.path, tmpRaw);
    } else {
      return false;
    }
    if (!fs.existsSync(tmpRaw) || fs.statSync(tmpRaw).size < 1000) return false;
    await execFileAsync(
      BIN_FFMPEG,
      ['-y', '-i', tmpRaw, '-t', maxSec.toFixed(3), '-ar', String(MASTER_AUDIO_RATE), '-ac', '2', outWavPath],
      { timeout: 30_000 },
    );
    return fs.existsSync(outWavPath) && fs.statSync(outWavPath).size > 2000;
  } finally {
    if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
  }
}

async function resolveGradioEndpoint(client, preferRegex, excludeRegex = null) {
  try {
    const api = await client.view_api();
    const entries = Object.entries(api?.named_endpoints || {});
    if (entries.length === 0) return null;
    const eligible = excludeRegex ? entries.filter(([name]) => !excludeRegex.test(name)) : entries;
    const pool = eligible.length > 0 ? eligible : entries;
    const hit = pool.find(([name]) => preferRegex.test(name)) || pool[0];
    return { name: hit[0], params: hit[1]?.parameters || [] };
  } catch {
    return null;
  }
}

function buildGradioArgsFromSchema(params, valueMap) {
  if (!Array.isArray(params) || params.length === 0) return valueMap.fallback || {};
  const payload = {};
  for (const p of params) {
    const pName = String(p.parameter_name || '');
    const label = `${pName} ${p.label || ''}`.toLowerCase();
    const defVal = p.parameter_has_default ? p.parameter_default : undefined;
    const isFileOrAudioRef = /audio_prompt|ref_audio|input_image|input_video|cover/.test(label);
    if (isFileOrAudioRef) {
      if (defVal !== undefined) payload[pName] = defVal;
      continue;
    }
    if (/^(lrc|lyrics)$|\blyric/.test(label)) {
      payload[pName] = valueMap.lyrics ?? defVal ?? '';
    } else if (/voice_description|instruct|caption|style|tag|genre|mood/.test(label)) {
      payload[pName] = valueMap.style ?? defVal ?? '';
    } else if (/text_prompt|text_input|target_text|^(text|prompt)$/.test(pName.toLowerCase()) || (/text|prompt|script|sentence/.test(label) && !/negative/.test(label))) {
      payload[pName] = valueMap.text ?? defVal ?? '';
    } else if (/duration|length|second/.test(label) && /number|int|float|slider/i.test(String(p.type || p.component || ''))) {
      payload[pName] = Math.round(valueMap.durationSec ?? 24);
    } else if (/lang/.test(label)) {
      payload[pName] = valueMap.language ?? defVal ?? 'English';
    } else if (/exaggerat|emotion/.test(label) && typeof defVal === 'number') {
      payload[pName] = valueMap.exaggeration ?? 0.78;
    } else if (defVal !== undefined) {
      payload[pName] = defVal;
    }
  }
  return payload;
}

function formatRhymeLyricsForSong(verses, timestamped = false) {
  const lines = (verses || [])
    .flatMap((v) =>
      String(v.spokenText || v.lyric || '')
        .trim()
        .replace(/\s*\|\s*/g, '\n')
        .replace(/([.!?])\s+(?=[A-Z])/g, '$1\n')
        .split('\n'),
    )
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return timestamped ? '[00:00.00]La la la, let\'s sing and play!' : '[verse]\nLa la la, let\'s sing and play!';
  if (timestamped) {
    return lines.map((line, i) => {
      const sec = i * 2.5;
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = (sec % 60).toFixed(2).padStart(5, '0');
      return `[${mm}:${ss}]${line}`;
    }).join('\n');
  }
  const mid = Math.max(1, Math.floor(lines.length / 2));
  const versePart = lines.slice(0, mid).join('\n');
  const chorusPart = lines.slice(mid).join('\n');
  return chorusPart ? `[verse]\n${versePart}\n\n[chorus]\n${chorusPart}` : `[verse]\n${versePart}`;
}

async function downloadGradioMediaItem(rawResult, destPath) {
  const flat = Array.isArray(rawResult?.data) ? rawResult.data : [rawResult];
  let item = null;
  for (const entry of flat) {
    if (!entry) continue;
    if (entry instanceof Uint8Array || Buffer.isBuffer(entry)) {
      fs.writeFileSync(destPath, Buffer.from(entry));
      return fs.existsSync(destPath) && fs.statSync(destPath).size > 1000;
    }
    if (typeof entry === 'string' && /^https?:\/\//i.test(entry)) {
      item = { url: entry };
      break;
    }
    if (typeof entry === 'object' && (entry.url || entry.path || entry.video?.url)) {
      item = entry.video ? entry.video : entry;
      break;
    }
  }
  if (!item) return false;
  if (item.url && /^https?:\/\//i.test(item.url)) {
    const headers = HF_TOKEN && item.url.includes('.hf.space') ? { Authorization: `Bearer ${HF_TOKEN}` } : {};
    const r = await fetch(item.url, { headers, signal: AbortSignal.timeout(40_000) });
    if (!r.ok) return false;
    fs.writeFileSync(destPath, Buffer.from(await r.arrayBuffer()));
  } else if (item.path && fs.existsSync(item.path)) {
    fs.copyFileSync(item.path, destPath);
  } else {
    return false;
  }
  return fs.existsSync(destPath) && fs.statSync(destPath).size > 1000;
}

async function synthesizeViaGradioSongSpace(bgmWavPath, durationSec, project) {
  if (!ENABLE_HF_SPACES) return { ok: false, engine: 'disabled' };
  const isLullaby = project.contentFormat === 'bedtime_lullaby';
  const isHindiSong = isHindiOrHinglish(`${project.title || ''} ${project.sunoLyrics || ''}`, project.language);
  const langVocals = isHindiSong ? 'clear cheerful Hindi/Hinglish singing vocals' : 'clear playful English singing vocals';
  const stylePrompt =
    (project.sunoStylePrompt && String(project.sunoStylePrompt).trim()) ||
    (isLullaby
      ? `soft warm human female singer, gentle bedtime nursery rhyme lullaby, ${langVocals}, music box, acoustic guitar, calm ${project.tempoBpm || 88} bpm, studio master`
      : `bright cheerful pitched kid vocalist, catchy kids nursery rhyme song, ${langVocals}, ukulele, marimba, xylophone, hand claps, bouncy ${project.tempoBpm || 122} bpm, major key, studio master`);
  const aceLyrics =
    (project.sunoLyrics && String(project.sunoLyrics).trim()) ||
    formatRhymeLyricsForSong(project.verses, false);
  const diffLrc = formatRhymeLyricsForSong(project.verses, true);

  const spaces = [
    { id: ACE_MUSIC_SPACE, label: 'ace_music_v1_flash', epName: '/compose' },
    { id: DIFFRHYTHM_SPACE, label: 'diffrhythm2', epName: '/infer_music' },
  ].filter((s) => s.id && !DEAD_MODELS.has(`space:${s.id}`));

  for (const sp of spaces) {
    const client = await connectGradioSpace(sp.id, 20_000);
    if (!client) continue;
    try {
      const dur = Math.min(30, Math.max(20, Math.round(durationSec)));
      let payload;
      let epName = sp.epName;
      if (sp.label === 'ace_music_v1_flash') {
        payload = {
          caption: stylePrompt,
          lyrics: aceLyrics,
          seconds: dur,
          seed: Math.abs(project.seedHash || 42) % 100000,
          score: 0.75,
          cover: 0,
        };
      } else if (sp.label === 'diffrhythm2') {
        payload = {
          lrc: diffLrc,
          audio_prompt: null,
          text_prompt: stylePrompt,
          seed: Math.abs(project.seedHash || 42) % 100000,
          randomize_seed: true,
          steps: 16,
          cfg_strength: 4.0,
          file_type: 'wav',
          odeint_method: 'euler',
        };
      } else {
        const ep = await resolveGradioEndpoint(client, /compose|infer_music|gen|song|music|predict/i);
        if (!ep) {
          DEAD_MODELS.add(`space:${sp.id}`);
          continue;
        }
        epName = ep.name;
        payload = buildGradioArgsFromSchema(ep.params, {
          text: stylePrompt,
          style: stylePrompt,
          lyrics: aceLyrics,
          durationSec: dur,
          fallback: { caption: stylePrompt, lyrics: aceLyrics },
        });
      }
      console.log(`[${project.id}] Generating sung nursery track via HF ZeroGPU Space ${sp.id} (${epName})...`);
      const res = await Promise.race([
        client.predict(epName, payload),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Space song timeout (70s)')), 70_000)),
      ]);
      const ok = await extractAudioToWav(res, bgmWavPath, Math.min(32, Math.max(20, durationSec)));
      if (ok) {
        console.log(`[${project.id}] Synthesized SUNG track via ${sp.id}`);
        return { ok: true, engine: sp.label };
      }
      console.warn(`[${project.id}] HF Space ${sp.id} returned no usable audio payload.`);
    } catch (err) {
      const msg = err?.message || String(err);
      console.warn(`[${project.id}] HF Space ${sp.id} skipped: ${msg.slice(0, 150)}`);
      DEAD_MODELS.add(`space:${sp.id}`);
    }
  }
  return { ok: false, engine: 'none' };
}

async function synthesizeViaGradioTtsSpace(spoken, outWavPath, styleHint, seedHint = 0, language = 'en') {
  if (!ENABLE_HF_SPACES) return { ok: false, engine: 'disabled' };
  const spaces = [
    { id: QWEN_TTS_SPACE, label: 'qwen3_tts' },
    { id: CHATTERBOX_SPACE, label: 'chatterbox' },
  ].filter((s) => s.id && !DEAD_MODELS.has(`space:${s.id}`));

  for (const sp of spaces) {
    const client = await connectGradioSpace(sp.id, 18_000);
    if (!client) continue;
    try {
      let epName;
      let payload;
      if (sp.label === 'qwen3_tts') {
        epName = '/generate_voice_design';
        payload = {
          text: spoken,
          language: isHindiOrHinglish(spoken, language) ? 'Hindi' : 'English',
          voice_description: styleHint,
        };
      } else if (sp.label === 'chatterbox') {
        epName = '/generate_tts_audio';
        payload = {
          text_input: spoken.slice(0, 290),
          audio_prompt_path_input: null,
          exaggeration_input: seedHint % 2 === 0 ? 0.8 : 0.72,
          temperature_input: 0.8,
          seed_num_input: 0,
          cfgw_input: 0.5,
          vad_trim_input: false,
        };
      } else {
        const ep = await resolveGradioEndpoint(
          client,
          /voice_design|custom_voice|tts_audio|gen|tts|synth|speak/i,
          /clone|ref|upload/i,
        );
        if (!ep) {
          DEAD_MODELS.add(`space:${sp.id}`);
          continue;
        }
        epName = ep.name;
        payload = buildGradioArgsFromSchema(ep.params, {
          text: spoken,
          style: styleHint,
          language: isHindiOrHinglish(spoken, language) ? 'Hindi' : 'English',
          exaggeration: 0.78,
          fallback: { text: spoken },
        });
      }
      const res = await Promise.race([
        client.predict(epName, payload),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Space TTS timeout (25s)')), 25_000)),
      ]);
      const ok = await extractAudioToWav(res, outWavPath, 16);
      if (ok) {
        return { ok: true, engine: `hf_space:${sp.label}` };
      }
    } catch (err) {
      const msg = err?.message || String(err);
      console.warn(`HF TTS Space ${sp.id} skipped: ${msg.slice(0, 140)}`);
      DEAD_MODELS.add(`space:${sp.id}`);
    }
  }
  return { ok: false, engine: 'none' };
}

async function synthesizeLyriaOrInstrumental(bgmWavPath, durationSec, project, includeVocals = false) {
  if (!GEMINI_KEY || DEAD_MODELS.has('lyria_all')) return false;
  const formattedSongLyrics = (
    (project.sunoLyrics && String(project.sunoLyrics).trim()) ||
    formatRhymeLyricsForSong(project.verses)
  ).slice(0, 480);
  const styleHint = project.sunoStylePrompt ? `${project.sunoStylePrompt}. ` : '';
  const musicPrompt = includeVocals
    ? `${styleHint}Joyful, studio-quality human kids nursery rhyme song WITH warm, crystal-clear sung vocals, ${project.tempoBpm || 118} BPM, acoustic ukulele, marimba, xylophone, playful hand claps, bright major key matching "${project.title}". Sing these rhyming lines clearly with bouncy catchy melody:\n${formattedSongLyrics}`
    : `${styleHint}Studio-quality colorful preschool nursery rhyme music bed, ${project.tempoBpm || 116} BPM, wooden marimba, glockenspiel, bright ukulele strum, soft shaker groove, warm upright bass matching "${project.title}", no vocals, instrumental only.`;
  for (const model of ['lyria-4', 'lyria-3.5', 'lyria-3-clip-preview']) {
    if (DEAD_MODELS.has(model)) continue;
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
        body: JSON.stringify({
          model,
          input: [{ type: 'text', text: musicPrompt }],
          response_format: { type: 'audio' },
          store: false,
        }),
        signal: AbortSignal.timeout(35_000),
      });
      if (!r.ok) {
        const errTxt = (await r.text().catch(() => '')).slice(0, 120);
        console.warn(`[${project.id}] Lyria ${model} skipped: HTTP ${r.status} ${errTxt}`);
        if (r.status === 429 && /limit\s*[:=]\s*0|billing|quota/i.test(errTxt)) {
          DEAD_MODELS.add('lyria_all');
          break;
        }
        markModelDeadIfPermanent(model, `${r.status} ${errTxt}`);
        continue;
      }
      const d = await r.json().catch(() => ({}));
      const b64 = d.output_audio?.data;
      if (!b64) continue;
      const tmpRaw = bgmWavPath.replace(/\.wav$/i, '.lyria.bin');
      fs.writeFileSync(tmpRaw, Buffer.from(b64, 'base64'));
      await execFileAsync(
        BIN_FFMPEG,
        ['-y', '-stream_loop', '-1', '-i', tmpRaw, '-t', durationSec.toFixed(3), '-ar', String(MASTER_AUDIO_RATE), '-ac', '2', bgmWavPath],
        { timeout: 30_000 },
      );
      if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
      if (fs.existsSync(bgmWavPath) && fs.statSync(bgmWavPath).size > 2000) {
        console.log(`[${project.id}] Synthesized ${includeVocals ? 'SUNG song' : 'music bed'} with ${model}`);
        return true;
      }
    } catch (err) {
      console.warn(`[${project.id}] Lyria ${model} error: ${(err?.message || String(err)).slice(0, 100)}`);
    }
  }
  return false;
}

function hashJobSeed(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const WORLDS_POOL = ['dino_jungle', 'candy_land', 'space_cosmos', 'orchard', 'coral', 'meadow', 'town', 'river', 'starlight'];
const HUMAN_POOL = [
  { kind: 'boy', name: 'Leo Explorer', accentColor: '#3b82f6' },
  { kind: 'girl', name: 'Maya Sunshine', accentColor: '#ec4899' },
];
const UNIQUE_CHAR_POOL = [
  { kind: 'dino', name: 'Rex Baby Dino', accentColor: '#22c55e' },
  { kind: 'bunny', name: 'Clover Bunny', accentColor: '#f5ebe0' },
  { kind: 'fox', name: 'Rusty Fox', accentColor: '#ea580c' },
  { kind: 'duck', name: 'Sunny Duck', accentColor: '#facc15' },
  { kind: 'bear', name: 'Honey Bear', accentColor: '#b45309' },
  { kind: 'sheep', name: 'Woolly Lamb', accentColor: '#f8fafc' },
  { kind: 'elephant', name: 'Milo Elephant', accentColor: '#7dd3fc' },
  { kind: 'panda', name: 'Pip Panda', accentColor: '#facc15' },
  { kind: 'robot', name: 'Bleep Buddy', accentColor: '#38bdf8' },
  { kind: 'rocket', name: 'Zoom Rocket', accentColor: '#ef4444' },
  { kind: 'bus', name: 'Happy Town Bus', accentColor: '#f59e0b' },
  { kind: 'boat', name: 'Rainbow Explorer', accentColor: '#f97316' },
  { kind: 'submarine', name: 'Coral Sub', accentColor: '#38bdf8' },
  { kind: 'star', name: 'Sunny Star', accentColor: '#fde047' },
];

function mapJobToStageProject(job) {
  const script = job.script || {};
  const seedHash = hashJobSeed(`${job.job_id}:${script.concept_fingerprint || job.source_video_id}`);
  // Match world & characters strictly on the video's title/world metadata (not generic scene prompts like "rainbow" or "sweet")
  const titleWorldBlob = [
    script.title_working || '',
    script.unique_world || '',
    job.source_title || '',
  ]
    .join(' ')
    .toLowerCase();

  let worldTheme = WORLDS_POOL[seedHash % WORLDS_POOL.length] || 'meadow';
  let melodyPreset = ['twinkle', 'bus', 'farm', 'boat'][(seedHash >>> 2) % 4] || 'twinkle';
  let timeOfDay = ['day', 'sunset', 'night'][(seedHash >>> 4) % 3] || 'day';

  if (/\b(dino|jungle|safari|volcano|trex|dinosaur|palm)\b/.test(titleWorldBlob)) {
    worldTheme = 'dino_jungle';
    melodyPreset = 'farm';
    timeOfDay = 'day';
  } else if (/\b(space|rocket|planet|galaxy|astro|mars|cosmos|astronaut)\b/.test(titleWorldBlob)) {
    worldTheme = 'space_cosmos';
    melodyPreset = 'twinkle';
    timeOfDay = 'night';
  } else if (/\b(candy|lollipop|cupcake|chocolate|sugar)\b/.test(titleWorldBlob)) {
    worldTheme = 'candy_land';
    melodyPreset = 'bus';
    timeOfDay = 'day';
  } else if (/\b(coral|submarine|reef|underwater|ocean|whale|seashell|shell|tidepool|mermaid|shark|fish)\b/.test(titleWorldBlob)) {
    worldTheme = 'coral';
    melodyPreset = 'boat';
  } else if (/\b(apple|orchard|fruit|berry|farmers market|farm|harvest|sunflower|barn|cow|pig|sheep|hen)\b/.test(titleWorldBlob)) {
    worldTheme = 'orchard';
    melodyPreset = 'farm';
  } else if (/\b(river|lake|swim|pool|boat|pond|stream|origami|duck|splash)\b/.test(titleWorldBlob)) {
    worldTheme = 'river';
    melodyPreset = 'boat';
  } else if (/\b(star|moon|night|sleep|bedtime|lullaby|dream|snow globe|observatory|lantern)\b/.test(titleWorldBlob)) {
    worldTheme = 'starlight';
    melodyPreset = 'twinkle';
    timeOfDay = 'night';
  } else if (/\b(bus|car|train|town|street|wheel|school|courtyard|traffic|truck|city|playground|slide)\b/.test(titleWorldBlob)) {
    worldTheme = 'town';
    melodyPreset = 'bus';
  } else if (/\b(meadow|park|garden|picnic|flower|bunny|fox)\b/.test(titleWorldBlob)) {
    worldTheme = 'meadow';
    melodyPreset = 'farm';
  }

  if (worldTheme === 'space_cosmos') timeOfDay = 'night';
  else if (/\b(twilight|moon|night|bedtime|starlight|lullaby|sleep)\b/.test(titleWorldBlob)) timeOfDay = 'night';
  else if (/\b(sunset|golden|evening|dusk)\b/.test(titleWorldBlob) && worldTheme !== 'coral') timeOfDay = 'sunset';
  else if (/\b(morning|daylight|sunny|sunlit|afternoon|bright)\b/.test(titleWorldBlob)) timeOfDay = 'day';

  const characters = [];
  const addChar = (kind, name, accentColor) => {
    if (!characters.some((c) => c.kind === kind) && characters.length < 3) {
      characters.push({ id: `${job.job_id}-${kind}`, name, kind, accentColor });
    }
  };
  if (/\b(dino|dinosaur|dragon|trex)\b/.test(titleWorldBlob)) addChar('dino', 'Rex Baby Dino', '#22c55e');
  if (/\b(bunny|rabbit|hopper)\b/.test(titleWorldBlob)) addChar('bunny', 'Clover Bunny', '#f5ebe0');
  if (/\b(fox|rusty)\b/.test(titleWorldBlob)) addChar('fox', 'Rusty Fox', '#ea580c');
  if (/\b(duck|quack|duckling)\b/.test(titleWorldBlob)) addChar('duck', 'Sunny Duck', '#facc15');
  if (/\b(bear|teddy|cub)\b/.test(titleWorldBlob)) addChar('bear', 'Honey Bear', '#b45309');
  if (/\b(sheep|lamb|wool)\b/.test(titleWorldBlob)) addChar('sheep', 'Woolly Lamb', '#f8fafc');
  if (/\b(elephant)\b/.test(titleWorldBlob)) addChar('elephant', 'Milo Elephant', '#7dd3fc');
  if (/\b(panda)\b/.test(titleWorldBlob)) addChar('panda', 'Pip Panda', '#facc15');
  if (/\b(rocket|astronaut|spaceship)\b/.test(titleWorldBlob)) addChar('rocket', 'Zoom Rocket', '#ef4444');
  if (/\b(robot|beep|android)\b/.test(titleWorldBlob)) addChar('robot', 'Bleep Buddy', '#38bdf8');
  if (/\b(submarine|\bsub\b)\b/.test(titleWorldBlob)) addChar('submarine', 'Coral Sub', '#38bdf8');
  if (/\b(boat|ship|origami)\b/.test(titleWorldBlob)) addChar('boat', 'Rainbow Explorer', '#f97316');
  if (/\b(bus|wheel|drive|school)\b/.test(titleWorldBlob)) addChar('bus', 'Happy Town Bus', '#f59e0b');
  if (worldTheme === 'starlight' || /\b(star|twinkle)\b/.test(titleWorldBlob)) addChar('star', 'Sunny Star', '#fde047');

  // Include a human kid hero (~2 out of 3 videos) alternating cleanly between boy & girl
  if (characters.length < 3 && (seedHash % 3) !== 2) {
    const humanLead = HUMAN_POOL[(seedHash >>> 1) % HUMAN_POOL.length] || HUMAN_POOL[0];
    addChar(humanLead.kind, humanLead.name, humanLead.accentColor);
  }

  // Coprime +1 rotation over ALL 14 non-human characters (fixes the offset*3 % 9 subgroup bug!)
  for (let offset = 0; offset < UNIQUE_CHAR_POOL.length && characters.length < 3; offset += 1) {
    const fallback = UNIQUE_CHAR_POOL[(seedHash + offset) % UNIQUE_CHAR_POOL.length];
    if (fallback.kind === 'star' && timeOfDay !== 'night') continue;
    addChar(fallback.kind, fallback.name, fallback.accentColor);
  }

  const choreoCycle = ['wave', 'bounce', 'parade', 'spin', 'float'];
  const camCycle = ['wide', 'hero', 'orbit', 'closeup', 'low'];
  const rawScenes =
    Array.isArray(script.scenes) && script.scenes.length > 0
      ? script.scenes
      : [{ scene_index: 1, duration_seconds: 5, narration_or_lyric: script.hook_line || job.source_title, caption_text: job.source_title }];

  const verses = rawScenes.map((sc, idx) => {
    const camHint = `${sc.camera_motion || ''} ${sc.fresh_visual_focus || ''}`.toLowerCase();
    let cameraPreset = camCycle[idx % camCycle.length];
    if (/close|zoom in|face/.test(camHint)) cameraPreset = 'closeup';
    else if (/orbit|spin|around/.test(camHint)) cameraPreset = 'orbit';
    else if (/low|up/.test(camHint)) cameraPreset = 'low';
    else if (/hero|medium|dolly/.test(camHint)) cameraPreset = 'hero';

    const motionHint = `${sc.narration_or_lyric || ''} ${sc.visual_prompt || ''}`.toLowerCase();
    let choreography = choreoCycle[idx % choreoCycle.length];
    if (/sleep|calm|gentle|rest|lullaby/.test(motionHint)) choreography = 'sleep';
    else if (/spin|twirl|swirl/.test(motionHint)) choreography = 'spin';
    else if (/march|zoom|fast|swim|drive|parade/.test(motionHint)) choreography = 'parade';
    else if (/jump|hop|bounce|happy/.test(motionHint)) choreography = 'bounce';
    else if (/wave|hello|bye|goodbye/.test(motionHint)) choreography = 'wave';

    return {
      id: `${job.job_id}-v${idx + 1}`,
      lyric: sc.caption_text || sc.narration_or_lyric || script.title_working || 'KikiMooTv!',
      spokenText: sc.narration_or_lyric || sc.caption_text || script.hook_line || 'KikiMooTv!',
      durationSec: Math.max(4.5, Number(sc.duration_seconds) || 5.0),
      choreography,
      cameraPreset,
      characterIds: Array.isArray(sc.character_ids) ? sc.character_ids.map(String) : [],
      visualPrompt: sc.visual_prompt || sc.fresh_visual_focus || '',
    };
  });

  if (/slide|123|one two three|playground/.test(`${script.title_working} ${script.full_narration_text}`.toLowerCase())) {
    melodyPreset = 'playground_123';
  } else if (/litter|clean|brush|share|habit|officer|helper|trash/.test(`${script.title_working} ${script.full_narration_text}`.toLowerCase())) {
    melodyPreset = 'good_habits';
  }

  // Guarantee total video length stays between 30 and 40 seconds
  const rawTotalSec = verses.reduce((sum, v) => sum + v.durationSec, 0);
  if (verses.length > 0 && rawTotalSec < 30) {
    const scale = 34.0 / Math.max(1, rawTotalSec);
    for (const v of verses) v.durationSec = Number((v.durationSec * scale).toFixed(2));
  } else if (verses.length > 0 && rawTotalSec > 40) {
    const scale = 38.0 / rawTotalSec;
    for (const v of verses) v.durationSec = Math.max(4.0, Number((v.durationSec * scale).toFixed(2)));
  }

  return {
    id: job.job_id,
    title: script.title_working || job.publish_metadata?.title || job.source_title || 'KikiMooTv 3D',
    subtitle: script.moral_or_learning_goal || 'KikiMooTv Kids',
    contentFormat: script.content_format || 'nursery_rhyme',
    language: script.language || 'hi-en',
    viralArchetype: script.viral_archetype || '',
    heroCharacterAnchor: script.hero_character_anchor || '',
    sunoStylePrompt: script.suno_style_prompt || '',
    sunoLyrics: script.suno_lyrics || '',
    negativePrompt: script.negative_prompt || '',
    seedHash,
    worldTheme,
    timeOfDay,
    tempoBpm: Math.min(126, Math.max(88, Number(script.bpm || job.brief?.bpm_suggestion || 108))),
    melodyPreset,
    voice: ['Puck', 'Kore', 'Zephyr'][seedHash % 3],
    characters,
    verses,
  };
}

function rotateModels(list, seed) {
  if (!Array.isArray(list) || list.length <= 1) return list || [];
  const off = Math.abs(Number(seed) || 0) % list.length;
  return [...list.slice(off), ...list.slice(0, off)];
}

const DEAD_MODELS = new Set();

function markModelDeadIfPermanent(model, statusOrMsg) {
  const txt = String(statusOrMsg || '');
  if (/404|402|403|500|502|503|504|timeout|aborted|limit\s*[:=]\s*0|billing|not found|not supported|inference provider|pre-paid|credit|deprecated/i.test(txt)) {
    DEAD_MODELS.add(model);
  }
}

const EDGE_VOICE_POOL = [
  { voice: 'en-US-AnaNeural', rate: '+3%', pitch: '+4Hz' },
  { voice: 'en-GB-MaisieNeural', rate: '+2%', pitch: '+4Hz' },
  { voice: 'en-US-JennyNeural', rate: '+3%', pitch: '+3Hz' },
  { voice: 'en-AU-NatashaNeural', rate: '+2%', pitch: '+3Hz' },
  { voice: 'en-CA-ClaraNeural', rate: '+2%', pitch: '+3Hz' },
  { voice: 'en-US-AriaNeural', rate: '+3%', pitch: '+4Hz' },
  { voice: 'en-GB-LibbyNeural', rate: '+2%', pitch: '+4Hz' },
  { voice: 'en-US-SteffanNeural', rate: '+1%', pitch: '+1Hz' },
];

const HINDI_EDGE_VOICE_POOL = [
  { voice: 'hi-IN-SwaraNeural', rate: '+4%', pitch: '+4Hz' },
  { voice: 'hi-IN-MadhurNeural', rate: '+3%', pitch: '+3Hz' },
];

function isHindiOrHinglish(text = '', lang = '') {
  if (/^hi\b|hi-en|hinglish|hindi/i.test(String(lang || ''))) return true;
  if (/[\u0900-\u097F]/.test(String(text || ''))) return true;
  return /\b(golu|gajar|suno|yaar|karo|mera|meri|chintu|bittu|laga|dekho|bhai|arey|oye|kya|hai|hum|aao|chalo|bachho|dosto|namaste|khushi|masti|naccho|naach|gao|haath|paani|sabun|tara|piko|bhaiyya|didi|raja|rani|ji)\b/i.test(
    String(text || ''),
  );
}

function formatTextForRhymeCadence(spoken) {
  return String(spoken || '')
    .trim()
    .replace(/\s*\|\s*/g, '\n')
    .replace(/([.!?])\s+(?=[A-Z])/g, '$1\n')
    .replace(/,\s+/g, ', ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatTextForEdgeRhyme(spoken) {
  return formatTextForRhymeCadence(spoken)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ... ');
}

async function generateSceneVoice(text, voiceName, outWavPath, characterIds = [], seedHint = 0, contentFormat = 'nursery_rhyme', viralArchetype = '', language = 'en') {
  const spoken = formatTextForRhymeCadence(text);
  if (!spoken) return { ok: false, engine: 'none' };

  const isHindi = isHindiOrHinglish(spoken, language);
  const roleText = `${(characterIds || []).join(' ')} ${viralArchetype}`.toLowerCase();
  const isLullaby = contentFormat === 'bedtime_lullaby';
  const isRhyme = contentFormat === 'nursery_rhyme';
  const langPromptNote = isHindi ? ' in authentic joyful Hindi/Hinglish kids-show tone with clear pronunciation' : '';
  let preferredGeminiVoice = voiceName || 'Kore';
  let voiceStylePrompt = isLullaby
    ? `Sing-speak these bedtime rhyme lines${langPromptNote} in a soft, gentle, loving human parent voice with a slow swaying musical lullaby melody and warm pauses between lines—never like flat reading`
    : /talking_veggie|carrot|cucumber|spinach|mango|food|fruit|veggie/.test(roleText)
      ? `Playful, cheeky, high-energy animated cartoon character voice${langPromptNote} with funny human comedic swagger and punchy sing-song rhythm—never dry narration`
      : /oops_comedy|giggle|splash/.test(roleText)
        ? `Bubbly, surprised, giggling toddler cartoon voice${langPromptNote} delivering rhythmic comedic beats with joyful pitch lifts—never flat reading`
        : /slide_counting|count|123/.test(roleText)
          ? `Bright, bouncy, high-energy kids rhyme singer${langPromptNote} excitedly counting along on the beat with playful musical rises—never flat narration`
          : /good_habit|wash|brush|clean/.test(roleText)
            ? `Warm, catchy, cheerful kids-show helper${langPromptNote} singing a bouncy good-habit chant with crisp joyful rhythm—never robotic reading`
            : /bear|teddy|barnaby/.test(roleText)
              ? `Cute, bouncy, slightly goofy plush teddy bear character voice${langPromptNote} with warm toddler cartoon charm`
              : /animal_action|elephant|hathi|monkey|dino|frog|duck/.test(roleText)
                ? `Bubbly, expressive cartoon animal kid voice${langPromptNote} chanting playfully in a rhythmic sing-song loop—never flat reading`
                : isRhyme
                  ? `Sing-song and chant these nursery rhyme lines${langPromptNote} in a bright, warm, joyful human voice with a bouncy musical beat, playful pitch lifts on the rhyming words at the end of each line, and crisp rhythmic pauses between lines—sound like a real person singing a rhyme to a happy toddler, never like reading a book`
                  : `Perform these playful rhyme lines${langPromptNote} like a warm, friendly human kids-show host playing a singing game—natural conversational warmth, bouncy musical rhythm on rhymes, happy pitch jumps, never stiff or robotic reading`;

  const basePick = isHindi
    ? HINDI_EDGE_VOICE_POOL[Math.abs(seedHint) % HINDI_EDGE_VOICE_POOL.length]
    : EDGE_VOICE_POOL[Math.abs(seedHint) % EDGE_VOICE_POOL.length];
  let edgeProfile = isHindi
    ? isLullaby
      ? { voice: 'hi-IN-SwaraNeural', rate: '-5%', pitch: '-1Hz' }
      : /veggie|carrot|bear|dino|oops|comedy/.test(roleText)
        ? { voice: 'hi-IN-MadhurNeural', rate: '+5%', pitch: '+4Hz' }
        : basePick
    : isLullaby
      ? { voice: basePick.voice, rate: '-7%', pitch: '-2Hz' }
      : /carrot|spinach|bear|teddy|dino/.test(roleText)
        ? { voice: 'en-US-SteffanNeural', rate: '+4%', pitch: '+3Hz' }
        : /helper|officer|parent|teacher|mom|dad/.test(roleText)
          ? { voice: 'en-US-AriaNeural', rate: '+2%', pitch: '+3Hz' }
          : /singer|star|sunny|quiz|chorus/.test(roleText)
            ? { voice: EDGE_VOICE_POOL[Math.abs(seedHint + 2) % EDGE_VOICE_POOL.length].voice, rate: '+4%', pitch: '+5Hz' }
            : basePick;

  if (GEMINI_KEY && !DEAD_MODELS.has('gemini_tts_all')) {
    const primary25 = rotateModels(['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'], seedHint);
    const extraModels = TTS_MODELS.filter((m) => !primary25.includes(m));
    const ttsCandidates = [...primary25, ...extraModels].filter((m) => !DEAD_MODELS.has(m));
    for (const model of ttsCandidates) {
      try {
        // Gemini 3.8 TTS reads inline direction prefixes aloud; send clean lyrics only there while keeping sing-song prompts on Gemini 2.5 TTS
        const ttsText = /^gemini-2\.5-/.test(model)
          ? `${voiceStylePrompt}:\n\n${spoken}`
          : spoken.replace(/\s*\n+\s*/g, ' ... ');
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: ttsText }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: preferredGeminiVoice } } },
              },
            }),
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (r.ok) {
          const d = await r.json();
          const p = (d.candidates?.[0]?.content?.parts || []).find((x) => x.inlineData?.data);
          if (p?.inlineData?.data) {
            const raw = Buffer.from(p.inlineData.data, 'base64');
            const wavBuf = raw.subarray(0, 4).toString('ascii') === 'RIFF' ? raw : wrapPcmL16ToWav(raw, 24000);
            fs.writeFileSync(outWavPath, wavBuf);
            return { ok: true, engine: `gemini:${model}:${preferredGeminiVoice}` };
          }
        } else {
          const errTxt = (await r.text().catch(() => '')).slice(0, 120);
          console.warn(`Gemini TTS ${model} skipped: HTTP ${r.status} ${errTxt}`);
          if (r.status === 429 && /limit\s*[:=]\s*0|billing|quota/i.test(errTxt)) {
            DEAD_MODELS.add('gemini_tts_all');
            break;
          }
          markModelDeadIfPermanent(model, `${r.status} ${errTxt}`);
        }
      } catch (err) {
        console.warn(`Gemini TTS ${model} error: ${(err?.message || String(err)).slice(0, 90)}`);
      }
    }
  }

  // Expressive ZeroGPU TTS Spaces (Qwen3-TTS -> Chatterbox) before Edge TTS
  const spaceTts = await synthesizeViaGradioTtsSpace(spoken, outWavPath, voiceStylePrompt, seedHint, language);
  if (spaceTts.ok) {
    return spaceTts;
  }

  // Neural multi-voice fallback via Microsoft Edge TTS
  const mp3Tmp = outWavPath.replace(/\.wav$/i, '.mp3');
  const edgeText = formatTextForEdgeRhyme(spoken);
  try {
    await execFileAsync(
      BIN_EDGETTS,
      ['--voice', edgeProfile.voice, `--rate=${edgeProfile.rate}`, `--pitch=${edgeProfile.pitch}`, '--text', edgeText, '--write-media', mp3Tmp],
      { timeout: 30_000 },
    );
    if (fs.existsSync(mp3Tmp)) {
      await execFileAsync(BIN_FFMPEG, ['-y', '-i', mp3Tmp, '-ar', String(MASTER_AUDIO_RATE), '-ac', '2', outWavPath], { timeout: 30_000 });
      fs.unlinkSync(mp3Tmp);
      return { ok: fs.existsSync(outWavPath), engine: `edge:${edgeProfile.voice}` };
    }
  } catch (err) {
    if (fs.existsSync(mp3Tmp)) fs.unlinkSync(mp3Tmp);
    console.warn(`edge-tts ${edgeProfile.voice} failed: ${(err?.message || String(err)).slice(0, 90)}`);
  }
  return { ok: false, engine: 'none' };
}

async function probeDurationSec(filePath, fallback = 4.5) {
  try {
    const { stdout } = await execFileAsync(
      BIN_FFPROBE,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 10_000 },
    );
    const val = Number.parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0.3 ? val : fallback;
  } catch {
    return fallback;
  }
}

function cleanSubtitle(str, maxLen = 58) {
  return (
    String(str || '')
      .replace(/[^a-zA-Z0-9 !?.,-]/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, maxLen)
      .trim() || 'KikiMooTv Kids'
  );
}

function buildPhotorealPixarPrompt(verse, project) {
  const isNursery3D = /123|one two three|slide|humpty|grocery|eeny meeny|safari|litter|clean|habits|playground|nursery|rhyme|song|wheels|slide_counting|good_habit/.test(
    `${project.title || ''} ${project.viralArchetype || ''} ${verse.visualPrompt || ''} ${verse.lyric || ''}`.toLowerCase(),
  );
  const styleAnchor = isNursery3D
    ? 'Feature-film Pixar and Disney Junior 3D CGI animation still, ultra-crisp global illumination, soft subsurface scattering, rounded expressive toddler characters with huge glossy sparkling eyes, vibrant sunlit colors, shallow cinematic depth of field, 9:16 vertical composition, 4K render quality, NO text, NO captions, NO subtitles, NO watermarks.'
    : 'Ultra-detailed feature-film Pixar 3D CGI vertical frame, adorable expressive animated character with huge glossy eyes, rich plush/skin/fabric micro-textures, warm golden cinematic rim lighting, dreamy bokeh background, vibrant joyful palette, 9:16 vertical framing, 4K render quality, NO text, NO captions, NO subtitles, NO watermarks.';
  const heroAnchor = project.heroCharacterAnchor
    ? `Consistent lead character (keep IDENTICAL face, proportions, eyes, and outfit in every shot): ${project.heroCharacterAnchor}.`
    : '';
  const negLine = project.negativePrompt ? `Avoid: ${project.negativePrompt}.` : '';
  return [
    styleAnchor,
    heroAnchor,
    `Story: ${project.title}.`,
    `Shot action: ${verse.visualPrompt || verse.lyric}.`,
    negLine,
  ]
    .filter(Boolean)
    .join(' ');
}

let cachedHfClient = null;
async function getHfClient() {
  if (!HF_TOKEN) return null;
  if (cachedHfClient !== null) return cachedHfClient || null;
  try {
    const mod = await import('@huggingface/inference');
    const Client = mod.InferenceClient || mod.HfInference;
    cachedHfClient = Client ? new Client(HF_TOKEN) : false;
  } catch {
    cachedHfClient = false;
  }
  return cachedHfClient || null;
}

async function generateSceneKeyframe(verse, project, outPath, hfState, sceneIdx = 0) {
  const fullPrompt = buildPhotorealPixarPrompt(verse, project);
  const seedHint = hashJobSeed(`${project.id}:${sceneIdx}`);

  if (GEMINI_KEY && !DEAD_MODELS.has('gemini_img_all')) {
    const imgModels = rotateModels(IMAGE_MODELS, seedHint).filter((m) => !DEAD_MODELS.has(m)).slice(0, 2);
    for (const model of imgModels) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: fullPrompt }] }],
              generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '9:16' } },
            }),
            signal: AbortSignal.timeout(16_000),
          },
        );
        if (r.ok) {
          const d = await r.json();
          const parts = d.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find((p) => p.inlineData?.data);
          if (imgPart?.inlineData?.data) {
            fs.writeFileSync(outPath, Buffer.from(imgPart.inlineData.data, 'base64'));
            return true;
          }
        } else {
          const errTxt = await r.text().catch(() => '');
          console.warn(`Gemini Image ${model} skipped: ${r.status} ${errTxt.slice(0, 120)}`);
          if (r.status === 429 || /limit\s*[:=]\s*0|billing|quota/i.test(errTxt)) {
            DEAD_MODELS.add('gemini_img_all');
            break;
          }
          markModelDeadIfPermanent(model, `${r.status} ${errTxt}`);
        }
      } catch (err) {
        console.warn(`Gemini Image ${model} error: ${(err?.message || String(err)).slice(0, 100)}`);
      }
    }
  }

  if (HF_TOKEN && !hfState.exhausted && !DEAD_MODELS.has('hf_img_all')) {
    const hf = await getHfClient();
    const profile = selectHfProfileForProject(project);
    if (hf) {
      const hfImgs = rotateModels(profile.image, seedHint).filter((m) => !DEAD_MODELS.has(m)).slice(0, 1);
      for (const imgModel of hfImgs) {
        try {
          const imgBlob = await hf.textToImage(
            {
              model: imgModel,
              provider: 'hf-inference',
              inputs: fullPrompt,
              parameters: { width: 720, height: 1280 },
            },
            { signal: AbortSignal.timeout(35_000) },
          );
          const buf = Buffer.from(await imgBlob.arrayBuffer());
          if (buf.byteLength > 8000) {
            fs.writeFileSync(outPath, buf);
            return true;
          }
        } catch (err) {
          const msg = err?.message || String(err);
          console.warn(`HF Image ${imgModel} skipped: ${msg.slice(0, 120)}`);
          markModelDeadIfPermanent(imgModel, msg);
          if (/pre-paid|402|403|credit|quota|payment|inference provider/i.test(msg)) {
            DEAD_MODELS.add('hf_img_all');
            hfState.exhausted = true;
            break;
          }
        }
      }
    }
  }
  if (ENABLE_HF_SPACES && FLUX_IMAGE_SPACE && !DEAD_MODELS.has(`space:${FLUX_IMAGE_SPACE}`)) {
    const client = await connectGradioSpace(FLUX_IMAGE_SPACE, 18_000);
    if (client) {
      try {
        console.log(`[${project.id}] Generating Pixar-3D keyframe ${sceneIdx + 1} via ZeroGPU ${FLUX_IMAGE_SPACE}...`);
        const res = await Promise.race([
          client.predict('/infer', {
            prompt: fullPrompt,
            seed: Math.abs(hashJobSeed(project.id)) % 2147483647,
            randomize_seed: false,
            width: 768,
            height: 1344,
            num_inference_steps: 4,
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('FLUX Space timeout (45s)')), 45_000)),
        ]);
        if (await downloadGradioMediaItem(res, outPath)) {
          return true;
        }
      } catch (err) {
        const msg = err?.message || String(err);
        console.warn(`ZeroGPU FLUX keyframe skipped: ${msg.slice(0, 140)}`);
        DEAD_MODELS.add(`space:${FLUX_IMAGE_SPACE}`);
      }
    }
  }

  return false;
}

async function generateSceneSpaceVideo(verse, project, keyframePath, outMp4Path, sceneIdx = 0) {
  if (!ENABLE_HF_SPACES) return false;
  const heroTag = project.heroCharacterAnchor ? `${project.heroCharacterAnchor.slice(0, 140)}, ` : '';
  const motionPrompt = `Lively feature-film Pixar 3D CGI animation in continuous motion, consistent character face and outfit (${heroTag}), ${verse.visualPrompt || verse.lyric}, expressive head bobbing, joyful blinking eyes, animated lip-sync talking and laughing mouth, bouncy dancing arms and legs, floating sunlit sparkles and particles, dynamic smooth cinematic camera tracking push-in, bright warm daylight, crisp sharp focus`;
  if (keyframePath && fs.existsSync(keyframePath) && WAN_VIDEO_SPACE && !DEAD_MODELS.has(`space:${WAN_VIDEO_SPACE}`)) {
    const client = await connectGradioSpace(WAN_VIDEO_SPACE, 18_000);
    if (client) {
      try {
        console.log(`[${project.id}] Animating scene ${sceneIdx + 1} via ZeroGPU ${WAN_VIDEO_SPACE}...`);
        const imgBuf = fs.readFileSync(keyframePath);
        const res = await Promise.race([
          client.predict('/generate_video', {
            input_image: new Blob([imgBuf], { type: 'image/png' }),
            prompt: motionPrompt,
            height: 896,
            width: 512,
            duration_seconds: 4,
            guidance_scale: 1,
            steps: 6,
            seed: Math.abs(hashJobSeed(`${project.id}:wan:${sceneIdx}`)) % 2147483647,
            randomize_seed: false,
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Wan2.1 Space timeout (65s)')), 65_000)),
        ]);
        if (await downloadGradioMediaItem(res, outMp4Path)) {
          return WAN_VIDEO_SPACE;
        }
      } catch (err) {
        console.warn(`ZeroGPU Wan2.1 skipped: ${(err?.message || String(err)).slice(0, 130)}`);
        DEAD_MODELS.add(`space:${WAN_VIDEO_SPACE}`);
      }
    }
  }
  if (keyframePath && fs.existsSync(keyframePath) && LTX_VIDEO_SPACE && !DEAD_MODELS.has(`space:${LTX_VIDEO_SPACE}`)) {
    const client = await connectGradioSpace(LTX_VIDEO_SPACE, 18_000);
    if (client) {
      try {
        console.log(`[${project.id}] Animating scene ${sceneIdx + 1} via ZeroGPU ${LTX_VIDEO_SPACE}...`);
        const imgBuf = fs.readFileSync(keyframePath);
        const res = await Promise.race([
          client.predict('/image_to_video', {
            prompt: motionPrompt,
            input_image_filepath: new Blob([imgBuf], { type: 'image/png' }),
            height_ui: 896,
            width_ui: 512,
            mode: 'image-to-video',
            duration_ui: 4,
            ui_frames_to_use: 17,
            seed_ui: Math.abs(hashJobSeed(`${project.id}:ltx:${sceneIdx}`)) % 2147483647,
            randomize_seed: false,
            ui_guidance_scale: 1,
            improve_texture_flag: true,
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('LTX Space timeout (65s)')), 65_000)),
        ]);
        if (await downloadGradioMediaItem(res, outMp4Path)) {
          return LTX_VIDEO_SPACE;
        }
      } catch (err) {
        console.warn(`ZeroGPU LTX skipped: ${(err?.message || String(err)).slice(0, 130)}`);
        DEAD_MODELS.add(`space:${LTX_VIDEO_SPACE}`);
      }
    }
  }
  return false;
}

async function generateSceneHfVideo(verse, project, keyframePath, outMp4Path, hfState, sceneIdx = 0) {
  if (process.env.ENABLE_HF_INFERENCE !== 'true') {
    return generateSceneSpaceVideo(verse, project, keyframePath, outMp4Path, sceneIdx);
  }
  if (!HF_TOKEN || hfState.exhausted || DEAD_MODELS.has('hf_vid_all') || Date.now() > hfState.deadlineMs) return false;
  const hf = await getHfClient();
  if (!hf) return false;

  const profile = selectHfProfileForProject(project);
  const seedHint = hashJobSeed(`${project.id}:vid:${sceneIdx}`);
  const motionPrompt = [
    `Smooth lively animated video, ${verse.visualPrompt || verse.lyric}, natural facial expressions, smiling talking lips, cute animated gestures, gentle cinematic camera push-in, bright warm lighting`,
  ].join(' ');

  if (keyframePath && fs.existsSync(keyframePath)) {
    const imgBlob = new Blob([fs.readFileSync(keyframePath)], { type: 'image/png' });
    const i2vPick = rotateModels(profile.i2v, seedHint).filter((m) => !DEAD_MODELS.has(m)).slice(0, 1);
    for (const model of i2vPick) {
      if (Date.now() > hfState.deadlineMs) return false;
      try {
        console.log(`Animating scene [${profile.label}] with HF I2V (${model})...`);
        const vidBlob = await hf.imageToVideo(
          {
            model,
            provider: 'hf-inference',
            inputs: imgBlob,
            parameters: { prompt: motionPrompt },
          },
          { signal: AbortSignal.timeout(55_000) },
        );
        const buf = Buffer.from(await vidBlob.arrayBuffer());
        if (buf.byteLength > 15_000) {
          fs.writeFileSync(outMp4Path, buf);
          return model;
        }
      } catch (err) {
        const msg = err?.message || String(err);
        console.warn(`HF I2V ${model} skipped: ${msg.slice(0, 140)}`);
        markModelDeadIfPermanent(model, msg);
        if (/not supported for provider|pre-paid|402|403|credit|quota|payment/i.test(msg)) {
          DEAD_MODELS.add('hf_vid_all');
          return false;
        }
      }
    }
  }

  const t2vPick = rotateModels(profile.t2v, seedHint).filter((m) => !DEAD_MODELS.has(m)).slice(0, 1);
  for (const model of t2vPick) {
    if (Date.now() > hfState.deadlineMs) return false;
    try {
      console.log(`Generating scene [${profile.label}] with HF T2V (${model})...`);
      const vidBlob = await hf.textToVideo(
        {
          model,
          provider: 'hf-inference',
          inputs: buildPhotorealPixarPrompt(verse, project) + ' ' + motionPrompt,
        },
        { signal: AbortSignal.timeout(55_000) },
      );
      const buf = Buffer.from(await vidBlob.arrayBuffer());
      if (buf.byteLength > 15_000) {
        fs.writeFileSync(outMp4Path, buf);
        return model;
      }
    } catch (err) {
      const msg = err?.message || String(err);
      console.warn(`HF T2V ${model} skipped: ${msg.slice(0, 140)}`);
      markModelDeadIfPermanent(model, msg);
      if (/not supported for provider|pre-paid|402|403|credit|quota|payment/i.test(msg)) {
        DEAD_MODELS.add('hf_vid_all');
        return false;
      }
    }
  }
  return false;
}

async function renderJobAiDiffusionOrPixar(project, audioBundle, outDir, hfState, qProfile = getQualityProfile()) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav, usedSungLyria } = audioBundle;
  const segList = new Array(verseTimings.length);
  const fontArg = resolveSubtitleFontArg();
  let hfCount = 0;
  let keyframeCount = 0;
  let aborted = false;

  const CONCURRENCY = 1;
  let cursor = 0;
  async function workerTask() {
    while (!aborted) {
      const i = cursor++;
      if (i >= verseTimings.length) return;
      if (Date.now() > hfState.deadlineMs) {
        aborted = true;
        return;
      }
      const v = verseTimings[i];
      const pngPath = path.join(outDir, `${project.id}_kf_${i}.png`);
      const rawVidPath = path.join(outDir, `${project.id}_hf_${i}.mp4`);
      const segPath = path.join(outDir, `${project.id}_aiseg_${i}.mp4`);

      const hasKeyframe = await generateSceneKeyframe(v, project, pngPath, hfState, i);
      if (hasKeyframe) keyframeCount += 1;

      const allowVideoAnim = Date.now() < hfState.deadlineMs - 15_000;
      const hfModel = allowVideoAnim ? await generateSceneHfVideo(v, project, hasKeyframe ? pngPath : null, rawVidPath, hfState, i) : false;
      if (hfModel) hfCount += 1;

      if (!hfModel && !hasKeyframe) {
        aborted = true;
        return;
      }

      const subText = cleanSubtitle(v.lyric, 42).replace(/[':\\]/g, '');
      const captionVf = `drawtext=${fontArg}text='${subText}':x=(w-text_w)/2:y=1420+sin(t*4)*8:fontsize=56:fontcolor=white:borderw=5:bordercolor=0x111827@0.92:shadowx=2:shadowy=4:shadowcolor=black@0.55:alpha='if(lt(t,0.22),t/0.22,1)'`;
      const encArgs = [
        '-an', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
        '-preset', qProfile.videoPreset, '-crf', qProfile.videoCrf,
        '-maxrate', qProfile.videoMaxrate, '-bufsize', qProfile.videoBufsize,
      ];

      const fadePad = i < verseTimings.length - 1 ? 0.35 : 0;
      const segDur = v.actualDur + fadePad;
      if (hfModel) {
        const baseVf = `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=3:3:0.35,setsar=1,fps=${FPS}`;
        try {
          await execFileAsync(
            BIN_FFMPEG,
            ['-y', '-stream_loop', '-1', '-i', rawVidPath, '-t', segDur.toFixed(3), '-vf', `${baseVf},${captionVf}`, ...encArgs, segPath],
            { timeout: 120_000 },
          );
        } catch {
          await execFileAsync(
            BIN_FFMPEG,
            ['-y', '-stream_loop', '-1', '-i', rawVidPath, '-t', segDur.toFixed(3), '-vf', baseVf, ...encArgs, segPath],
            { timeout: 120_000 },
          );
        }
      } else {
        const frames = Math.max(2, Math.round(segDur * FPS));
        // Dynamic lively motion: 2160x3840 lanczos supersampling + beat-synced zoom bounce + diagonal smooth sway + warm breathing glow
        const zoomExpr =
          i % 3 === 0
            ? `min(1.02+on*0.0014+sin(on*0.18)*0.012,1.20)`
            : i % 3 === 1
              ? `max(1.18-on*0.0012+sin(on*0.20)*0.012,1.02)`
              : `min(1.04+abs(sin(on*0.09))*0.12,1.18)`;
        const panExpr =
          i % 3 === 0
            ? `iw/2-(iw/zoom/2)+sin(on*0.11)*46`
            : i % 3 === 1
              ? `iw/2-(iw/zoom/2)-on*0.55+sin(on*0.14)*24`
              : `iw/2-(iw/zoom/2)+on*0.55-sin(on*0.14)*24`;
        const tiltExpr = `ih/2-(ih/zoom/2)+sin(on*0.16)*26`;
        const baseVf = `scale=2160:3840:force_original_aspect_ratio=increase:flags=lanczos,crop=2160:3840,zoompan=z='${zoomExpr}':x='${panExpr}':y='${tiltExpr}':d=${frames}:s=1080x1920:fps=${FPS},eq=brightness='0.015*sin(t*3.2)':saturation=1.06,unsharp=3:3:0.35,setsar=1`;
        try {
          await execFileAsync(
            BIN_FFMPEG,
            ['-y', '-i', pngPath, '-vf', `${baseVf},${captionVf}`, ...encArgs, '-t', segDur.toFixed(3), segPath],
            { timeout: 120_000 },
          );
        } catch {
          await execFileAsync(
            BIN_FFMPEG,
            ['-y', '-i', pngPath, '-vf', baseVf, ...encArgs, '-t', segDur.toFixed(3), segPath],
            { timeout: 120_000 },
          );
        }
      }

      segList[i] = segPath;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => workerTask()));
  if (aborted || segList.some((s) => !s)) {
    return null;
  }

  const videoOnly = path.join(outDir, `${project.id}_aiv.mp4`);
  const finalMp4 = path.join(outDir, `${project.id}_ai.mp4`);

  // Smooth cinematic xfade transitions between shots (with clean concat fallback)
  let stitched = false;
  if (segList.length >= 2) {
    try {
      const fadeDur = 0.35;
      const transitions = ['fade', 'smoothleft', 'smoothup', 'circleopen'];
      const inputs = segList.flatMap((p) => ['-i', p]);
      const parts = [];
      let runningDur = verseTimings[0].actualDur + 0.35;
      let prev = '0:v';
      for (let i = 1; i < segList.length; i += 1) {
        const outLabel = i === segList.length - 1 ? 'vxfade' : `vx${i}`;
        const offset = Math.max(0.2, runningDur - fadeDur * i).toFixed(3);
        const tr = transitions[(i - 1) % transitions.length];
        parts.push(`[${prev}][${i}:v]xfade=transition=${tr}:duration=${fadeDur}:offset=${offset}[${outLabel}]`);
        prev = outLabel;
        runningDur += verseTimings[i].actualDur + (i < segList.length - 1 ? fadeDur : 0);
      }
      await execFileAsync(
        BIN_FFMPEG,
        [
          '-y', ...inputs,
          '-filter_complex', parts.join(';'),
          '-map', '[vxfade]',
          '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
          '-preset', qProfile.videoPreset, '-crf', qProfile.videoCrf,
          '-maxrate', qProfile.videoMaxrate, '-bufsize', qProfile.videoBufsize,
          videoOnly,
        ],
        { timeout: 120_000 },
      );
      stitched = fs.existsSync(videoOnly) && fs.statSync(videoOnly).size > 5000;
    } catch {
      stitched = false;
    }
  }
  if (!stitched) {
    const listTxt = path.join(outDir, `${project.id}_ailist.txt`);
    fs.writeFileSync(listTxt, segList.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
    await execFileAsync(BIN_FFMPEG, ['-y', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c', 'copy', videoOnly], { timeout: 60_000 });
  }
  await runMasterMuxFfmpeg(videoOnly, voiceFullWav, bgmWav, finalMp4, totalDur, Boolean(usedSungLyria), qProfile, 90_000);
  await ensureUnderUploadLimit(finalMp4, outDir, `${project.id}_ai`, qProfile);

  return {
    mp4Path: finalMp4,
    engineKey: hfCount > 0 ? 'hf_wan22_i2v' : 'gemini_pixar_motion',
    summary: hfCount > 0 ? `HQ AI Diffusion (${hfCount}/${verseTimings.length} scenes) + Pixar (${keyframeCount}) + 48kHz Stereo Master` : `HQ Pixar Motion (${keyframeCount}/${verseTimings.length} scenes) + 48kHz Stereo Master`,
  };
}

function startStaticDistServer(distDir) {
  const mime = {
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
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function prepareSyncedAudio(project, outDir) {
  const voiceFullWav = path.join(outDir, `${project.id}_voice_full.wav`);
  const bgmWav = path.join(outDir, `${project.id}_bgm.wav`);
  const lyricBlob = `${project.title || ''} ${project.verses.map((v) => `${v.spokenText} ${(v.characterIds || []).join(' ')}`).join(' ')}`.toLowerCase();
  const isDialogueComedySkit = /\b(litter|trash|bin|sorry|skit)\b/.test(lyricBlob) && !project.sunoLyrics && !/\b(lullaby|sing along|melody|rhyme)\b/.test(lyricBlob);
  const wantsSong =
    !isDialogueComedySkit &&
    (Boolean(project.sunoLyrics && String(project.sunoLyrics).trim()) ||
      project.contentFormat === 'nursery_rhyme' ||
      project.contentFormat === 'bedtime_lullaby' ||
      (project.contentFormat === 'moral_story' && /\b(song|rhyme|sing|wash|clean|brush|lullaby)\b/.test(lyricBlob)));

  // For rhymes & lullabies, try REAL sung melody generation FIRST (Gemini Lyria -> ACE-Music-V1-Flash -> DiffRhythm2)
  // so we skip robotic speech TTS completely when a real sung track succeeds!
  if (wantsSong) {
    const rawTotal = project.verses.reduce((sum, v) => sum + (Number(v.durationSec) || 5), 0);
    const estTotal = Math.min(40, Math.max(32.0, rawTotal));
    const lyriaOk = await synthesizeLyriaOrInstrumental(bgmWav, estTotal + 0.4, project, true);
    const songRes = lyriaOk
      ? { ok: true, engine: 'lyria' }
      : await synthesizeViaGradioSongSpace(bgmWav, estTotal + 0.4, project);
    if (songRes.ok) {
      const sungDur = Math.min(40.0, Math.max(30.0, await probeDurationSec(bgmWav, estTotal)));
      const weightSum = Math.max(1, project.verses.reduce((s, v) => s + Math.max(1, v.durationSec), 0));
      let cursor = 0;
      const verseTimings = project.verses.map((v, idx) => {
        const share =
          idx === project.verses.length - 1
            ? Math.max(3.5, sungDur - cursor)
            : (Math.max(1, v.durationSec) / weightSum) * sungDur;
        const startSec = cursor;
        cursor += share;
        return { ...v, startSec, endSec: startSec + share, actualDur: share };
      });
      writeSilentWav(voiceFullWav, sungDur);
      console.log(`[${project.id}] Using REAL sung song track (${songRes.engine}, ${sungDur.toFixed(2)}s)`);
      return { verseTimings, totalDur: sungDur, voiceFullWav, bgmWav, usedSungLyria: true };
    }
  }

  const paddedList = [];
  const verseTimings = [];
  let totalDur = 0;

  for (let i = 0; i < project.verses.length; i += 1) {
    const v = project.verses[i];
    const rawWav = path.join(outDir, `${project.id}_vraw_${i}.wav`);
    const padWav = path.join(outDir, `${project.id}_vpad_${i}.wav`);

    const roleVoice = ['Puck', 'Kore', 'Zephyr'][(project.seedHash + i) % 3];
    const voiceRes = await generateSceneVoice(
      v.spokenText,
      roleVoice,
      rawWav,
      v.characterIds,
      project.seedHash + i,
      project.contentFormat,
      project.viralArchetype,
      project.language,
    );
    const hasVoice = Boolean(voiceRes.ok);
    if (i < project.verses.length - 1) {
      await new Promise((r) => setTimeout(r, 350));
    }
    const voiceDur = hasVoice ? await probeDurationSec(rawWav, 3.8) : 0;
    const minShare = Math.max(4.5, 32.0 / Math.max(1, project.verses.length));
    const dur = Math.max(v.durationSec, voiceDur + 0.55, minShare);

    console.log(`Verse ${i + 1}: engine=${voiceRes.engine}, spoken_dur=${voiceDur.toFixed(2)}s, verse_dur=${dur.toFixed(2)}s`);

    if (hasVoice) {
      await execFileAsync(
        BIN_FFMPEG,
        ['-y', '-i', rawWav, '-af', `apad=whole_dur=${dur.toFixed(3)}`, '-ar', String(MASTER_AUDIO_RATE), '-ac', '2', '-t', dur.toFixed(3), padWav],
        { timeout: 30_000 },
      );
    } else {
      writeSilentWav(padWav, dur);
    }

    paddedList.push(`file '${padWav.replace(/'/g, "'\\''")}'`);
    verseTimings.push({ ...v, startSec: totalDur, endSec: totalDur + dur, actualDur: dur });
    totalDur += dur;
  }

  const concatTxt = path.join(outDir, `${project.id}_voice_list.txt`);
  fs.writeFileSync(concatTxt, paddedList.join('\n'));
  await execFileAsync(
    BIN_FFMPEG,
    ['-y', '-f', 'concat', '-safe', '0', '-i', concatTxt, '-c:a', 'pcm_s16le', voiceFullWav],
    { timeout: 30_000 },
  );

  // Instrumental backing bed for spoken formats (or when sung models were unavailable)
  const bgmOk = !wantsSong && (await synthesizeLyriaOrInstrumental(bgmWav, totalDur + 0.4, project, false));
  if (!bgmOk) {
    console.log(`[${project.id}] Using multi-instrument transposed backing track (preset=${project.melodyPreset}, seed=${project.seedHash % 8})`);
    synthesizeMarimbaMelodyWav(bgmWav, totalDur + 0.4, project.melodyPreset, project.tempoBpm, project.seedHash);
  }
  return { verseTimings, totalDur, voiceFullWav, bgmWav, usedSungLyria: false };
}

async function renderJobReal3D(page, project, audioBundle, outDir, qProfile = getQualityProfile()) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav } = audioBundle;
  const finalMp4 = path.join(outDir, `${project.id}_3d.mp4`);
  const CAPTURE_FPS = qProfile.captureFps;
  const totalFrames = Math.ceil(totalDur * CAPTURE_FPS);

  const loadInfo = await page.evaluate((proj) => window.__KIKIMOOTV_STAGE__.loadProject(proj), project);
  console.log(`Loaded Three.js 3D Stage [${project.worldTheme}/${project.timeOfDay}] Cast: ${loadInfo.characters.join(', ')} (${CAPTURE_FPS}fps)`);

  const ff = spawn(BIN_FFMPEG, [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', String(CAPTURE_FPS),
    '-i', 'pipe:0',
    '-i', voiceFullWav,
    '-i', bgmWav,
    '-filter_complex',
    `[0:v]scale=1080:1920:flags=lanczos,unsharp=3:3:0.25,fps=${FPS},format=yuv420p,setsar=1[vout];${buildSimpleAudioFilter(Boolean(audioBundle.usedSungLyria))}`,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-profile:v', 'high',
    '-level', '4.1',
    '-pix_fmt', 'yuv420p',
    '-preset', 'medium',
    '-crf', qProfile.videoCrf,
    '-maxrate', qProfile.videoMaxrate,
    '-bufsize', qProfile.videoBufsize,
    '-c:a', 'aac',
    '-b:a', qProfile.audioBitrate,
    '-ar', String(MASTER_AUDIO_RATE),
    '-ac', '2',
    '-t', totalDur.toFixed(3),
    '-movflags', '+faststart',
    finalMp4,
  ]);
  ff.stdin.on('error', () => {});

  let ffStderr = '';
  ff.stderr.on('data', (chunk) => {
    ffStderr += chunk.toString();
  });

  const ffDone = new Promise((resolve, reject) => {
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 3D pipe exited ${code}: ${ffStderr.slice(-600)}`));
    });
    ff.on('error', reject);
  });
  ffDone.catch(() => {});

  const render3dDeadlineMs = Math.min(Date.now() + 3.5 * 60_000, (audioBundle.runDeadlineMs || RUN_DEADLINE_MS) - 90_000);
  const dt = 1 / CAPTURE_FPS;
  for (let f = 0; f < totalFrames; f += 1) {
    if (Date.now() > render3dDeadlineMs) {
      if (f >= Math.floor(totalFrames * 0.55)) {
        console.warn(`[${project.id}] Reached 15m cycle budget at ${f}/${totalFrames} frames — finalizing captured 3D clip cleanly.`);
        break;
      }
      ff.kill('SIGKILL');
      throw new Error(`Three.js 3D frame loop reached cycle budget at frame ${f}/${totalFrames}`);
    }
    const elapsedSec = f * dt;
    const activeVerse =
      verseTimings.find((v) => elapsedSec >= v.startSec && elapsedSec < v.endSec) ||
      verseTimings[verseTimings.length - 1];
    const verseProgress = Math.min(1, Math.max(0, (elapsedSec - activeVerse.startSec) / activeVerse.actualDur));

    const dataUrl = await Promise.race([
      page.evaluate(
        ({ dtVal, state, overlay }) => window.__KIKIMOOTV_STAGE__.renderFrame(dtVal, state, overlay),
        {
          dtVal: dt,
          state: {
            isPlaying: true,
            choreography: activeVerse.choreography,
            cameraPreset: 'auto',
            verseCameraPreset: activeVerse.cameraPreset,
            tempoBpm: project.tempoBpm,
          },
          overlay: {
            title: project.title,
            lyric: activeVerse.lyric,
            showSubtitles: true,
            elapsedSec,
            verseProgress,
          },
        },
      ),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`Frame ${f} evaluate timed out (15s)`)), 15_000)),
    ]);

    const base64 = dataUrl.split(',')[1];
    const frameBuf = Buffer.from(base64, 'base64');
    if (!ff.stdin.write(frameBuf)) {
      await new Promise((r) => ff.stdin.once('drain', r));
    }
  }
  ff.stdin.end();
  await ffDone;

  await ensureUnderUploadLimit(finalMp4, outDir, `${project.id}_3d`, qProfile);
  return finalMp4;
}

async function renderJobImageFallback(project, audioBundle, outDir, qProfile = getQualityProfile()) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav, usedSungLyria } = audioBundle;
  const segList = [];
  const bgPalette = ['#93C5FD', '#FDE68A', '#F9A8D4', '#A7F3D0'];

  for (let i = 0; i < verseTimings.length; i += 1) {
    const v = verseTimings[i];
    const segPath = path.join(outDir, `${project.id}_fbseg_${i}.mp4`);
    await execFileAsync(
      BIN_FFMPEG,
      ['-y', '-f', 'lavfi', '-i', `color=c=${bgPalette[i % bgPalette.length]}:s=1080x1920:r=${FPS}:d=${v.actualDur.toFixed(3)}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', segPath],
      { timeout: 60_000 },
    );
    segList.push(`file '${segPath.replace(/'/g, "'\\''")}'`);
  }

  const listTxt = path.join(outDir, `${project.id}_fblist.txt`);
  const videoOnly = path.join(outDir, `${project.id}_fbv.mp4`);
  const finalMp4 = path.join(outDir, `${project.id}_fb.mp4`);
  fs.writeFileSync(listTxt, segList.join('\n'));
  await execFileAsync(BIN_FFMPEG, ['-y', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c', 'copy', videoOnly], { timeout: 60_000 });
  await runMasterMuxFfmpeg(videoOnly, voiceFullWav, bgmWav, finalMp4, totalDur, Boolean(usedSungLyria), qProfile, 60_000);
  return finalMp4;
}

async function renderJobSafeClipCut(job, outDir, qProfile = getQualityProfile()) {
  const plan = job.clip_plan;
  const win = plan?.recommended_clips?.[0] || { start_sec: 2, end_sec: 26, duration_sec: 24 };
  const rawMp4 = path.join(outDir, `${job.job_id}_yt_raw.mp4`);
  const outMp4 = path.join(outDir, `${job.job_id}_clipcut.mp4`);
  const startSec = Math.max(0, Number(win.start_sec) || 2);
  const clipDur = Math.max(30, Math.min(40, Number(win.duration_sec) || 34));

  const ytUrls = [
    `https://www.youtube.com/shorts/${job.source_video_id}`,
    `https://www.youtube.com/watch?v=${job.source_video_id}`,
  ];
  const cookieB64 = (process.env.YT_COOKIES_B64 || '').trim();
  const cookiePath = cookieB64 ? path.join(outDir, 'yt_cookies.txt') : '';
  if (cookiePath) {
    try {
      fs.writeFileSync(cookiePath, Buffer.from(cookieB64, 'base64'));
    } catch {
      // ignore invalid cookie env
    }
  }
  const clientAttempts = [
    null,
    'youtube:player_client=tv,mweb',
    'youtube:player_client=android_vr,ios',
  ];
  let downloaded = false;
  let lastDlErr = '';
  for (const ytUrl of ytUrls) {
    for (const clientArg of clientAttempts) {
      try {
        await execFileAsync(
          BIN_YTDLP,
          [
            '--no-playlist',
            '--force-ipv4',
            '--geo-bypass',
            '--js-runtimes',
            'node',
            '--remote-components',
            'ejs:github',
            ...(cookiePath && fs.existsSync(cookiePath) ? ['--cookies', cookiePath] : []),
            ...(clientArg ? ['--extractor-args', clientArg] : []),
            '-f',
            'bv*[height<=1920][ext=mp4]+ba[ext=m4a]/bv*+ba/b',
            '--merge-output-format',
            'mp4',
            '-o',
            rawMp4,
            ytUrl,
          ],
          { timeout: 90_000 },
        );
        if (fs.existsSync(rawMp4) && fs.statSync(rawMp4).size > 10_000) {
          downloaded = true;
          break;
        }
      } catch (dlErr) {
        lastDlErr = String(dlErr?.stderr || dlErr?.message || dlErr).replace(/\s+/g, ' ').trim();
      }
    }
    if (downloaded) break;
  }
  if (!downloaded) {
    throw new Error(`yt-dlp could not fetch ${job.source_video_id}: ${lastDlErr.slice(-260)}`);
  }

  // Probe raw duration so startSec never seeks past the end of a short clip
  const rawDur = await probeDurationSec(rawMp4, clipDur);
  const safeStartSec = rawDur > clipDur + 1 ? Math.min(startSec, Math.max(0, rawDur - clipDur)) : rawDur > startSec + 3 ? startSec : 0;

  // Crop directly to YouTube Shorts 9:16 1080x1920 (center 84% watermark-free crop) with broadcast-loudness stereo audio!
  await execFileAsync(
    BIN_FFMPEG,
    [
      '-y',
      ...(rawDur < clipDur ? ['-stream_loop', '-1'] : []),
      '-ss', safeStartSec.toFixed(2),
      '-t', String(clipDur),
      '-i', rawMp4,
      '-vf',
      'setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920:(iw-1080)/2:(ih-1920)/2,unsharp=3:3:0.25,fps=30,format=yuv420p,setsar=1',
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-af', `aresample=${MASTER_AUDIO_RATE},loudnorm=I=-14:TP=-1.5:LRA=11`,
      '-aspect', '9:16',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-level', '4.1',
      '-pix_fmt', 'yuv420p',
      '-preset', qProfile.videoPreset,
      '-crf', qProfile.videoCrf,
      '-maxrate', qProfile.videoMaxrate,
      '-bufsize', qProfile.videoBufsize,
      '-c:a', 'aac',
      '-b:a', qProfile.audioBitrate,
      '-ar', String(MASTER_AUDIO_RATE),
      '-ac', '2',
      '-t', String(clipDur),
      '-movflags', '+faststart',
      outMp4,
    ],
    { timeout: 150_000 },
  );

  await ensureUnderUploadLimit(outMp4, outDir, `${job.job_id}_clip`, qProfile);
  return outMp4;
}

async function openPlaywrightStage() {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.warn('dist/index.html missing; run npm run build first to enable Three.js 3D renderer.');
    return null;
  }

  let pw = null;
  try {
    pw = await import('playwright');
  } catch {
    try {
      pw = await import('playwright-core');
    } catch {
      console.warn('Playwright not installed; using image fallback.');
      return null;
    }
  }

  const srv = await startStaticDistServer(distDir);
  const browser = await pw.chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
  await page.goto(`http://127.0.0.1:${srv.port}/?render3d=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__KIKIMOOTV_STAGE__?.ready), { timeout: 20_000 });

  return {
    page,
    close: async () => {
      await browser.close().catch(() => {});
      srv.server.close();
    },
  };
}

async function processSingleJobInWorker(job, commonHeaders, maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES, runDeadlineMs = RUN_DEADLINE_MS) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `kikimootv-${job.job_id}-`));
  const qProfile = getQualityProfile(maxUploadBytes);
  let stageCtx = null;
  // Cap AI generation strictly inside our 15-minute workflow cycle (leaves >= 3m for fallback + master + upload)
  const hfState = {
    exhausted: false,
    deadlineMs: Math.min(Date.now() + 4.5 * 60_000, runDeadlineMs - 3 * 60_000),
  };
  const softJobDeadlineMs = Math.min(Date.now() + 7.5 * 60_000, runDeadlineMs - 90_000);
  try {
    let mp4Path = null;
    let engineKey = 'threejs_3d';
    let usedEngine = 'Three.js 3D';

    // Direct Cut Clips: try cutting the YouTube clip first; if YouTube blocks datacenter IP, fall back seamlessly to AI Pixar-3D / 3D Stage!
    if (job.render_engine_used === 'clip_cut_ci' && job.clip_plan) {
      try {
        mp4Path = await renderJobSafeClipCut(job, outDir, qProfile);
        engineKey = 'clip_cut_ci';
        usedEngine = 'Direct YouTube Cut Clip (1080x1920 Shorts, 48kHz Stereo Master)';
      } catch (clipErr) {
        console.warn(`[${job.job_id}] Direct cut clip unavailable on runner, falling back to AI Pixar-3D / 3D Stage: ${(clipErr?.message || String(clipErr)).slice(0, 220)}`);
        mp4Path = null;
      }
    }

    if (!mp4Path) {
      const project = mapJobToStageProject(job);
      const audioBundle = await prepareSyncedAudio(project, outDir);
      audioBundle.runDeadlineMs = runDeadlineMs;

      // Run Pixar-3D / AI Diffusion when paid HF Inference is opted in OR free ZeroGPU Spaces / Gemini Image are enabled!
      if (process.env.ENABLE_HF_INFERENCE === 'true' || ENABLE_HF_SPACES || GEMINI_KEY) {
        const aiRes = await renderJobAiDiffusionOrPixar(project, audioBundle, outDir, hfState, qProfile).catch((err) => {
          console.warn(`[${job.job_id}] AI diffusion/Pixar step fallback:`, err?.message || err);
          return null;
        });
        if (aiRes?.mp4Path) {
          mp4Path = aiRes.mp4Path;
          engineKey = aiRes.engineKey;
          usedEngine = aiRes.summary;
        }
      }

      if (!mp4Path) {
        if (Date.now() < softJobDeadlineMs) {
          stageCtx = await openPlaywrightStage().catch((err) => {
            console.warn(`[${job.job_id}] Could not start headless WebGL 3D stage:`, err?.message || err);
            return null;
          });
          if (stageCtx?.page) {
            mp4Path = await renderJobReal3D(stageCtx.page, project, audioBundle, outDir, qProfile).catch((err) => {
              console.warn(`[${job.job_id}] Three.js 3D render fallback:`, err?.message || err);
              return null;
            });
            if (mp4Path) {
              engineKey = 'threejs_3d';
              usedEngine = `Three.js 3D (${qProfile.captureFps}fps, 48kHz Stereo)`;
            }
          }
        }
        if (!mp4Path) {
          mp4Path = await renderJobImageFallback(project, audioBundle, outDir, qProfile);
          engineKey = 'threejs_3d';
          usedEngine = 'Pastel Fallback (48kHz Stereo)';
        }
      }
    }

    const mp4Buf = fs.readFileSync(mp4Path);
    const sizeMb = (mp4Buf.byteLength / (1024 * 1024)).toFixed(2);
    console.log(`[${job.job_id}] Rendered ${sizeMb} MB (${usedEngine})`);

    const upRes = await fetch(
      `${WORKER_URL}/api/cron/upload-render?job_id=${encodeURIComponent(job.job_id)}&engine=${encodeURIComponent(engineKey)}&continue_loop=1`,
      {
        method: 'POST',
        headers: { ...commonHeaders, 'Content-Type': 'video/mp4' },
        body: mp4Buf,
        signal: AbortSignal.timeout(120_000),
      },
    );
    const upData = await upRes.json().catch(() => ({}));
    if (!upRes.ok) {
      throw new Error(`Upload failed (${upRes.status}): ${JSON.stringify(upData)}`);
    }
    console.log(
      `[${job.job_id}] Rendered & scheduled -> status=${upData.job?.status}, yt=${upData.job?.youtube_video_id}`,
    );
    return { ok: true, job_id: job.job_id, engineKey, usedEngine };
  } finally {
    if (stageCtx) await stageCtx.close().catch(() => {});
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function runJobOnDedicatedThread(job, commonHeaders, maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES, runDeadlineMs = RUN_DEADLINE_MS) {
  return new Promise((resolve) => {
    const selfPath = fileURLToPath(import.meta.url);
    const w = new Worker(selfPath, {
      workerData: { job, commonHeaders, maxUploadBytes, runDeadlineMs },
    });
    const threadTimeoutMs = Math.max(60_000, Math.min(9.5 * 60_000, runDeadlineMs - Date.now() - 15_000));
    const timer = setTimeout(() => {
      console.warn(`[${job.job_id}] Thread hit cycle safety budget (${Math.round(threadTimeoutMs / 1000)}s) — stopping cleanly for next 15m run.`);
      void w.terminate();
      resolve({ ok: false, timedOut: true, job_id: job.job_id, error: `Cycle budget reached (${Math.round(threadTimeoutMs / 1000)}s)` });
    }, threadTimeoutMs);

    let settled = false;
    w.on('message', (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(msg);
    });
    w.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      console.error(`[${job.job_id}] Worker thread error:`, err?.message || err);
      resolve({ ok: false, job_id: job.job_id, error: err?.message || 'Worker error' });
    });
    w.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ ok: false, job_id: job.job_id, error: `Worker exited with code ${code}` });
      } else {
        resolve({ ok: true, job_id: job.job_id });
      }
    });
  });
}

async function main() {
  if (!WORKER_URL.startsWith('https://') && !WORKER_URL.startsWith('http://')) {
    throw new Error(`Invalid CLOUDFLARE_WORKER_URL "${WORKER_URL}". Must start with https://`);
  }
  const commonHeaders = {
    'X-Cron-Token': CRON_TOKEN,
    'User-Agent': 'KikiMooTv-CI-Renderer/3.0',
  };
  async function fetchNextPendingJob() {
    const transientStatuses = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);
    let lastPendingErr = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const pendingRes = await fetch(`${WORKER_URL}/api/cron/pending-jobs`, {
          headers: commonHeaders,
          signal: AbortSignal.timeout(45_000),
        });
        if (pendingRes.ok) {
          return await pendingRes.json();
        }
        const errText = await pendingRes.text().catch(() => '');
        lastPendingErr = { status: pendingRes.status, body: errText };
        if (!transientStatuses.has(pendingRes.status)) {
          throw new Error(`pending-jobs HTTP ${pendingRes.status}: ${errText}`);
        }
        console.warn(
          `[pending-jobs] attempt ${attempt}/3 hit transient HTTP ${pendingRes.status}: ${errText.slice(0, 180)}`,
        );
      } catch (fetchErr) {
        if (fetchErr instanceof Error && /^pending-jobs HTTP \d+:/.test(fetchErr.message)) {
          throw fetchErr;
        }
        lastPendingErr = {
          status: 524,
          body: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
        };
        console.warn(`[pending-jobs] attempt ${attempt}/3 network/timeout error: ${lastPendingErr.body}`);
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 4_000));
      }
    }
    console.warn(
      `[pending-jobs] Worker/upstream timed out after 3 retries (HTTP ${lastPendingErr?.status}): ${String(lastPendingErr?.body || '').slice(0, 220)}. Stopping cleanly.`,
    );
    return null;
  }

  // 1 video per 15-minute run by default so every cycle completes cleanly with margin
  const MAX_JOBS_PER_RUN = Math.max(1, Math.min(3, Number(process.env.MAX_JOBS_PER_RUN) || 1));
  const seenJobIds = new Set();
  const results = [];
  console.log(
    `Runner Env -> gemini=${Boolean(GEMINI_KEY)}, hf=${Boolean(HF_TOKEN)}, mode=sequential (1 video at a time), max_jobs=${MAX_JOBS_PER_RUN}, cycle_budget=${Math.round(MAX_RUN_MS / 1000)}s`,
  );
  if (!HF_TOKEN) {
    console.warn('Notice: HF_TOKEN secret is not set in GitHub Actions Secrets — using Gemini/Three.js 3D renderer directly.');
  }

  for (let slot = 1; slot <= MAX_JOBS_PER_RUN; slot += 1) {
    const remainingMs = RUN_DEADLINE_MS - Date.now();
    if (remainingMs < 150_000) {
      console.log(`Cycle budget almost spent (${Math.round(remainingMs / 1000)}s left) — handing remaining queue to next 15m run cleanly.`);
      break;
    }
    const payload = await fetchNextPendingJob();
    if (!payload) break;
    const { jobs = [], warning, max_upload_bytes: maxUploadBytes, storage_backend: storageBackend } = payload;
    if (warning) {
      console.warn(`[pending-jobs] Worker warning: ${warning}`);
    }
    const nextJob = jobs.find((j) => j && j.job_id && !seenJobIds.has(j.job_id));
    if (!nextJob) {
      if (slot === 1) {
        console.log('No new pending jobs waiting to render.');
      } else {
        console.log(`Sequential queue complete — ${results.filter((r) => r?.ok).length}/${results.length} finished.`);
      }
      break;
    }

    seenJobIds.add(nextJob.job_id);
    const effectiveMaxBytes = Number(maxUploadBytes) > 1024 * 1024 ? Number(maxUploadBytes) : DEFAULT_MAX_UPLOAD_BYTES;
    console.log(
      `[Sequential ${slot}/${MAX_JOBS_PER_RUN}] Starting ${nextJob.job_id} (${nextJob.script?.title_working ?? nextJob.source_title}) — quality=${VIDEO_QUALITY_MODE}, storage=${storageBackend || 'd1'}, budget_left=${Math.round(remainingMs / 1000)}s.`,
    );
    const res = await runJobOnDedicatedThread(nextJob, commonHeaders, effectiveMaxBytes, RUN_DEADLINE_MS);
    results.push(res);
    console.log(
      `[Sequential ${slot}/${MAX_JOBS_PER_RUN}] Finished ${nextJob.job_id}: ok=${Boolean(res?.ok)}${res?.error ? ` (${res.error})` : ''}. Elapsed=${Math.round((Date.now() - RUN_STARTED_AT) / 1000)}s.`,
    );
    if (!res?.ok) {
      break;
    }
  }

  const succeeded = results.filter((r) => r?.ok).length;
  const onlyTimedOut = results.length > 0 && succeeded === 0 && results.every((r) => r?.timedOut);
  console.log(`Cycle finished in ${Math.round((Date.now() - RUN_STARTED_AT) / 1000)}s: ${succeeded}/${results.length} rendered & uploaded.`);
  if (onlyTimedOut) {
    console.warn('Cycle stopped cleanly at its 15-minute safety budget — next scheduled run will retry.');
    return;
  }
  if (results.length > 0 && succeeded === 0) {
    throw new Error(`0/${results.length} jobs succeeded rendering. Errors: ${results.map((r) => `${r?.job_id}:${r?.error}`).join('; ')}`);
  }
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  const { job, commonHeaders, maxUploadBytes, runDeadlineMs } = workerData;
  processSingleJobInWorker(job, commonHeaders, maxUploadBytes, runDeadlineMs)
    .then((res) => {
      parentPort?.postMessage(res);
    })
    .catch((err) => {
      console.error(`[${job?.job_id || 'worker'}] Failed:`, err?.message || err);
      parentPort?.postMessage({ ok: false, job_id: job?.job_id, error: err?.message || String(err) });
    });
}
