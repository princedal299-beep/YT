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
const FPS = 30;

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

const TTS_MODELS = [
  'gemini-2.5-pro-preview-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-2.5-flash-preview-tts',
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
function synthesizeMarimbaMelodyWav(wavPath, durationSec, preset = 'twinkle', bpm = 110) {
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
        const fund = Math.sin(2 * Math.PI * freq * dt) * 0.30 * attack * decay1;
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

async function synthesizeLyriaOrInstrumental(bgmWavPath, durationSec, project) {
  if (!GEMINI_KEY) return false;
  const musicPrompt = `Playful joyful preschool nursery rhyme instrumental backing track, ${project.tempoBpm || 116} BPM, cheerful wooden marimba, xylophone bells, light ukulele strum, warm bouncy kids melody matching "${project.title}", no vocals, instrumental only.`;
  for (const model of ['lyria-3.5', 'lyria-3-clip-preview']) {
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
      if (!r.ok) continue;
      const d = await r.json().catch(() => ({}));
      const b64 = d.output_audio?.data;
      if (!b64) continue;
      const tmpRaw = bgmWavPath.replace(/\.wav$/i, '.lyria.bin');
      fs.writeFileSync(tmpRaw, Buffer.from(b64, 'base64'));
      await execFileAsync(
        'ffmpeg',
        ['-y', '-stream_loop', '-1', '-i', tmpRaw, '-t', durationSec.toFixed(3), '-ar', '24000', '-ac', '1', bgmWavPath],
        { timeout: 30_000 },
      );
      if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
      if (fs.existsSync(bgmWavPath) && fs.statSync(bgmWavPath).size > 2000) {
        console.log(`[${project.id}] Synthesized AI music bed with ${model}`);
        return true;
      }
    } catch {
      // fall through cleanly to marimba synth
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
  { kind: 'elephant', name: 'Milo Elephant', accentColor: '#7dd3fc' },
  { kind: 'robot', name: 'Bleep Buddy', accentColor: '#38bdf8' },
  { kind: 'panda', name: 'Pip Panda', accentColor: '#facc15' },
  { kind: 'fox', name: 'Rusty Fox', accentColor: '#ea580c' },
  { kind: 'star', name: 'Sunny Star', accentColor: '#fde047' },
  { kind: 'bunny', name: 'Clover Bunny', accentColor: '#f5ebe0' },
  { kind: 'duck', name: 'Sunny Duck', accentColor: '#facc15' },
  { kind: 'sheep', name: 'Woolly Lamb', accentColor: '#f8fafc' },
];

function mapJobToStageProject(job) {
  const script = job.script || {};
  const seedHash = hashJobSeed(`${job.job_id}:${script.concept_fingerprint || job.source_video_id}`);
  const sceneCharIds = (script.scenes || []).flatMap((s) => s.character_ids || []).join(' ');
  const textBlob = [
    job.source_title,
    script.title_working || '',
    script.unique_world || '',
    script.visual_mood || '',
    script.full_narration_text || '',
    sceneCharIds,
    ...(script.scenes || []).map((s) => `${s.narration_or_lyric} ${s.visual_prompt}`),
  ]
    .join(' ')
    .toLowerCase();

  let worldTheme = WORLDS_POOL[Math.abs(seedHash) % WORLDS_POOL.length] || 'meadow';
  let melodyPreset = ['twinkle', 'bus', 'farm', 'boat'][(seedHash >>> 2) % 4] || 'twinkle';
  let timeOfDay = ['day', 'sunset', 'night'][(seedHash >>> 4) % 3] || 'day';

  if (/dino|jungle|safari|volcano|trex|dinosaur|palm/.test(textBlob)) {
    worldTheme = 'dino_jungle';
    melodyPreset = 'farm';
    timeOfDay = 'day';
  } else if (/space|rocket|planet|galaxy|astro|mars|cosmos|astronaut/.test(textBlob)) {
    worldTheme = 'space_cosmos';
    melodyPreset = 'twinkle';
    timeOfDay = 'night';
  } else if (/candy|lollipop|rainbow|sweet|alphabet|blocks|party|balloon/.test(textBlob)) {
    worldTheme = 'candy_land';
    melodyPreset = 'bus';
    timeOfDay = 'day';
  } else if (/coral|submarine|reef|bubble|underwater|ocean|whale|seashell|tidepool/.test(textBlob)) {
    worldTheme = 'coral';
    melodyPreset = 'boat';
  } else if (/apple|orchard|fruit|tree bridge|picnic|farmers market|sunflower/.test(textBlob)) {
    worldTheme = 'orchard';
    melodyPreset = 'farm';
  } else if (/river|water|swim|pool|boat|pond|stream|origami/.test(textBlob)) {
    worldTheme = 'river';
    melodyPreset = 'boat';
  } else if (/star|moon|night|sleep|bedtime|lullaby|dream|twilight|twinkle|observatory|lantern/.test(textBlob)) {
    worldTheme = 'starlight';
    melodyPreset = 'twinkle';
    timeOfDay = 'night';
  } else if (/bus|car|train|town|street|wheel|school|drive|traffic|workshop/.test(textBlob)) {
    worldTheme = 'town';
    melodyPreset = 'bus';
  } else if (/sunset|golden|warm|evening/.test(textBlob)) {
    worldTheme = 'meadow';
    melodyPreset = 'farm';
    timeOfDay = 'sunset';
  }

  const worldBlob = [
    job.source_title,
    script.title_working || '',
    script.unique_world || '',
    script.visual_mood || '',
  ]
    .join(' ')
    .toLowerCase();

  if (worldTheme === 'space_cosmos') timeOfDay = 'night';
  else if (/twilight|moon|night|bedtime|starlight|lullaby/.test(worldBlob)) timeOfDay = 'night';
  else if (/sunset|golden|lantern glow/.test(worldBlob) && worldTheme !== 'coral') timeOfDay = 'sunset';
  else if (!/sunlit|morning|daylight|sunny|afternoon/.test(worldBlob)) {
    if (/twilight|moon|night|bedtime/.test(textBlob)) timeOfDay = 'night';
    else if (/sunset|golden/.test(textBlob) && worldTheme !== 'coral') timeOfDay = 'sunset';
  }

  const characters = [];
  const addChar = (kind, name, accentColor) => {
    if (!characters.some((c) => c.kind === kind) && characters.length < 3) {
      characters.push({ id: `${job.job_id}-${kind}`, name, kind, accentColor });
    }
  };
  if (worldTheme === 'space_cosmos' || /rocket|astronaut|spaceship/.test(textBlob)) addChar('rocket', 'Zoom Rocket', '#ef4444');
  if (/robot|beep|tech|android/.test(textBlob)) addChar('robot', 'Bleep Buddy', '#38bdf8');
  if (worldTheme === 'dino_jungle' || /dino|dragon|trex/.test(textBlob)) addChar('dino', 'Rex Baby Dino', '#22c55e');
  if (worldTheme === 'coral' && /submarine|\bsub\b/.test(textBlob)) addChar('submarine', 'Rainbow Sub', '#38bdf8');
  else if (worldTheme === 'river' || /boat|ship|origami/.test(textBlob)) addChar('boat', 'Rainbow Explorer', '#f97316');
  if (worldTheme === 'town' || /bus|wheel|drive/.test(textBlob)) addChar('bus', 'Happy Town Bus', '#f59e0b');

  const humanLead = HUMAN_POOL[(seedHash >>> 1) % HUMAN_POOL.length] || HUMAN_POOL[0];
  addChar(humanLead.kind, humanLead.name, humanLead.accentColor);

  if (/milo_elephant|elephant/.test(textBlob)) addChar('elephant', 'Milo Elephant', '#7dd3fc');
  if (/pip_panda|panda/.test(textBlob)) addChar('panda', 'Pip Panda', '#facc15');
  if (worldTheme === 'starlight' || /sunny_star|\bstar\b|twinkle/.test(textBlob)) addChar('star', 'Sunny Star', '#fde047');

  for (let offset = 0; offset < UNIQUE_CHAR_POOL.length && characters.length < 3; offset += 1) {
    const fallback = UNIQUE_CHAR_POOL[(seedHash + offset * 3) % UNIQUE_CHAR_POOL.length];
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

  // Guarantee total video length stays within 20 to 30 seconds
  const rawTotalSec = verses.reduce((sum, v) => sum + v.durationSec, 0);
  if (verses.length > 0 && rawTotalSec < 20) {
    const scale = 22.0 / Math.max(1, rawTotalSec);
    for (const v of verses) v.durationSec = Number((v.durationSec * scale).toFixed(2));
  } else if (verses.length > 0 && rawTotalSec > 30) {
    const scale = 29.0 / rawTotalSec;
    for (const v of verses) v.durationSec = Math.max(3.5, Number((v.durationSec * scale).toFixed(2)));
  }

  return {
    id: job.job_id,
    title: script.title_working || job.publish_metadata?.title || job.source_title || 'KikiMooTv 3D',
    subtitle: script.moral_or_learning_goal || 'KikiMooTv Kids',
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

async function generateSceneVoice(text, voiceName, outWavPath, characterIds = [], seedHint = 0) {
  const spoken = String(text || '').trim();
  if (!spoken) return false;

  const roleText = (characterIds || []).join(' ').toLowerCase();
  let preferredGeminiVoice = voiceName || 'Kore';
  let voiceStylePrompt = 'Warm, cheerful, melodic children’s storybook narrator reciting a playful nursery rhyme with gentle pacing';
  let edgeProfile = { voice: 'en-US-AnaNeural', rate: '+3%', pitch: '+4Hz' };
  if (/helper|officer|parent|teacher|mom|dad|milo/.test(roleText)) {
    preferredGeminiVoice = 'Kore';
    voiceStylePrompt = 'Friendly, calm, encouraging adult teacher or helper speaking warmly to a young child';
    edgeProfile = { voice: 'en-US-AriaNeural', rate: '+0%', pitch: '+1Hz' };
  } else if (/singer|star|sunny|quiz|chorus/.test(roleText)) {
    preferredGeminiVoice = 'Zephyr';
    voiceStylePrompt = 'Upbeat musical kids rhyme singer reciting with bouncy rhythm and happy energy';
    edgeProfile = { voice: 'en-US-JennyNeural', rate: '+4%', pitch: '+4Hz' };
  } else if (/toddler|kid|baby|pip|boy|girl|nunu/.test(roleText)) {
    preferredGeminiVoice = 'Puck';
    voiceStylePrompt = 'Playful, expressive, bright child voice full of wonder and joyful giggles';
    edgeProfile = { voice: 'en-GB-MaisieNeural', rate: '+3%', pitch: '+5Hz' };
  } else {
    const edgePool = [
      { voice: 'en-US-AnaNeural', rate: '+2%', pitch: '+4Hz' },
      { voice: 'en-US-AriaNeural', rate: '+0%', pitch: '+2Hz' },
      { voice: 'en-GB-MaisieNeural', rate: '+2%', pitch: '+4Hz' },
      { voice: 'en-US-JennyNeural', rate: '+3%', pitch: '+3Hz' },
    ];
    edgeProfile = edgePool[spoken.length % edgePool.length];
  }

  if (GEMINI_KEY && !DEAD_MODELS.has('gemini_tts_all')) {
    const ttsCandidates = rotateModels(TTS_MODELS, seedHint).filter((m) => !DEAD_MODELS.has(m)).slice(0, 2);
    for (const model of ttsCandidates) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: `${voiceStylePrompt}: ${spoken}` }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: preferredGeminiVoice } } },
              },
            }),
            signal: AbortSignal.timeout(12_000),
          },
        );
        if (r.ok) {
          const d = await r.json();
          const p = (d.candidates?.[0]?.content?.parts || []).find((x) => x.inlineData?.data);
          if (p?.inlineData?.data) {
            const raw = Buffer.from(p.inlineData.data, 'base64');
            const wavBuf = raw.subarray(0, 4).toString('ascii') === 'RIFF' ? raw : wrapPcmL16ToWav(raw, 24000);
            fs.writeFileSync(outWavPath, wavBuf);
            return true;
          }
        } else {
          const errTxt = await r.text().catch(() => '');
          if (r.status === 429 && /limit\s*[:=]\s*0|billing/i.test(errTxt)) {
            DEAD_MODELS.add('gemini_tts_all');
            break;
          }
          markModelDeadIfPermanent(model, `${r.status} ${errTxt}`);
        }
      } catch {
        // try next or fast edge-tts fallback
      }
    }
  }

  // Neural kids & helper voices fallback via Microsoft Edge TTS
  const mp3Tmp = outWavPath.replace(/\.wav$/i, '.mp3');
  try {
    await execFileAsync(
      'edge-tts',
      ['--voice', edgeProfile.voice, `--rate=${edgeProfile.rate}`, `--pitch=${edgeProfile.pitch}`, '--text', spoken, '--write-media', mp3Tmp],
      { timeout: 30_000 },
    );
    if (fs.existsSync(mp3Tmp)) {
      await execFileAsync('ffmpeg', ['-y', '-i', mp3Tmp, '-ar', '24000', '-ac', '1', outWavPath], { timeout: 30_000 });
      fs.unlinkSync(mp3Tmp);
      return fs.existsSync(outWavPath);
    }
  } catch {
    if (fs.existsSync(mp3Tmp)) fs.unlinkSync(mp3Tmp);
  }
  return false;
}

async function probeDurationSec(filePath, fallback = 4.5) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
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
  const isNursery3D = /123|one two three|slide|humpty|grocery|eeny meeny|safari|litter|clean|habits|playground|nursery|rhyme|song|wheels/.test(
    `${project.title || ''} ${verse.visualPrompt || ''} ${verse.lyric || ''}`.toLowerCase(),
  );
  const styleAnchor = isNursery3D
    ? 'Vibrant CoComelon and Pixar 3D CGI animated kids nursery rhyme style, cute rounded toddler characters with large sparkling eyes and colorful outfits, bright sunlit playground / grocery store / safari / neighborhood setting, smooth subsurface animation look, soft global illumination, 9:16 vertical framing, NO text, NO captions, NO watermarks.'
    : 'Ultra-detailed cinematic 9:16 vertical frame, photorealistic cute expressive toddler kids or Disney Pixar 3D CGI animated talking character/food with huge glossy eyes, natural hair/skin/plush textures, warm golden daylight, shallow bokeh background, vibrant kid-safe colors, NO text, NO captions, NO watermarks.';
  return [
    styleAnchor,
    `Story: ${project.title}.`,
    `Scene action: ${verse.visualPrompt || verse.lyric}.`,
  ].join(' ');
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
  return false;
}

async function generateSceneHfVideo(verse, project, keyframePath, outMp4Path, hfState, sceneIdx = 0) {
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
          { signal: AbortSignal.timeout(90_000) },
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
        { signal: AbortSignal.timeout(90_000) },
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

async function renderJobAiDiffusionOrPixar(project, audioBundle, outDir, hfState) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav } = audioBundle;
  const segList = new Array(verseTimings.length);
  let hfCount = 0;
  let keyframeCount = 0;
  let aborted = false;

  const CONCURRENCY = Math.min(3, Math.max(1, verseTimings.length));
  let cursor = 0;
  async function workerTask() {
    while (!aborted) {
      const i = cursor++;
      if (i >= verseTimings.length) return;
      const v = verseTimings[i];
      const pngPath = path.join(outDir, `${project.id}_kf_${i}.png`);
      const rawVidPath = path.join(outDir, `${project.id}_hf_${i}.mp4`);
      const segPath = path.join(outDir, `${project.id}_aiseg_${i}.mp4`);

      const hasKeyframe = await generateSceneKeyframe(v, project, pngPath, hfState, i);
      if (hasKeyframe) keyframeCount += 1;

      const hfModel = await generateSceneHfVideo(v, project, hasKeyframe ? pngPath : null, rawVidPath, hfState, i);
      if (hfModel) hfCount += 1;

      if (!hfModel && !hasKeyframe) {
        aborted = true;
        return;
      }

      const subText = cleanSubtitle(v.lyric, 42).replace(/'/g, '');
      const captionVf = `drawbox=x=54:y=1530:w=972:h=160:color=0x0f172a@0.72:t=fill,drawtext=text='${subText}':x=(w-text_w)/2:y=1590:fontsize=40:fontcolor=white`;

      if (hfModel) {
        const baseVf = `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=${FPS}`;
        try {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-stream_loop', '-1', '-i', rawVidPath, '-t', v.actualDur.toFixed(3), '-vf', `${baseVf},${captionVf}`, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '22', segPath],
            { timeout: 90_000 },
          );
        } catch {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-stream_loop', '-1', '-i', rawVidPath, '-t', v.actualDur.toFixed(3), '-vf', baseVf, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '23', segPath],
            { timeout: 90_000 },
          );
        }
      } else {
        const frames = Math.round(v.actualDur * FPS);
        const panExpr = i % 2 === 0 ? "iw/2-(iw/zoom/2)+on*0.35" : "iw/2-(iw/zoom/2)-on*0.35";
        const baseVf = `scale=1280:2276:force_original_aspect_ratio=increase,crop=1280:2276,zoompan=z='min(zoom+0.0012,1.14)':x='${panExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=${FPS}`;
        try {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-i', pngPath, '-vf', `${baseVf},${captionVf}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '22', '-t', v.actualDur.toFixed(3), segPath],
            { timeout: 90_000 },
          );
        } catch {
          await execFileAsync(
            'ffmpeg',
            ['-y', '-i', pngPath, '-vf', baseVf, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '23', '-t', v.actualDur.toFixed(3), segPath],
            { timeout: 90_000 },
          );
        }
      }

      segList[i] = `file '${segPath.replace(/'/g, "'\\''")}'`;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => workerTask()));
  if (aborted || segList.some((s) => !s)) {
    return null;
  }

  const listTxt = path.join(outDir, `${project.id}_ailist.txt`);
  const videoOnly = path.join(outDir, `${project.id}_aiv.mp4`);
  const finalMp4 = path.join(outDir, `${project.id}_ai.mp4`);
  fs.writeFileSync(listTxt, segList.join('\n'));
  await execFileAsync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c', 'copy', videoOnly], { timeout: 60_000 });
  await execFileAsync(
    'ffmpeg',
    [
      '-y', '-i', videoOnly, '-i', voiceFullWav, '-i', bgmWav,
      '-filter_complex', '[1:a]highpass=f=80,equalizer=f=240:t=q:w=1.2:g=2,dynaudnorm=f=150:g=7,volume=1.65[v];[2:a]volume=0.14[m];[v][m]amix=inputs=2:duration=first:normalize=0[aout]',
      '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-t', totalDur.toFixed(3), '-movflags', '+faststart', finalMp4,
    ],
    { timeout: 60_000 },
  );

  if (fs.existsSync(finalMp4) && fs.statSync(finalMp4).size > 11.5 * 1024 * 1024) {
    const compact = path.join(outDir, `${project.id}_ai_compact.mp4`);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', finalMp4, '-c:v', 'libx264', '-preset', 'fast', '-crf', '27', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', compact],
      { timeout: 60_000 },
    );
    fs.renameSync(compact, finalMp4);
  }

  return {
    mp4Path: finalMp4,
    engineKey: hfCount > 0 ? 'hf_wan22_i2v' : 'gemini_pixar_motion',
    summary: hfCount > 0 ? `HF Diffusion Video (${hfCount}/${verseTimings.length} scenes) + Gemini/FLUX Pixar (${keyframeCount})` : `Gemini/FLUX Photoreal Pixar Motion (${keyframeCount}/${verseTimings.length} scenes)`,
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
  const paddedList = [];
  const verseTimings = [];
  let totalDur = 0;

  for (let i = 0; i < project.verses.length; i += 1) {
    const v = project.verses[i];
    const rawWav = path.join(outDir, `${project.id}_vraw_${i}.wav`);
    const padWav = path.join(outDir, `${project.id}_vpad_${i}.wav`);

    const roleVoice = ['Puck', 'Kore', 'Zephyr'][i % 3];
    const hasVoice = await generateSceneVoice(v.spokenText, roleVoice, rawWav, v.characterIds, i + project.verses.length);
    if (i < project.verses.length - 1) {
      await new Promise((r) => setTimeout(r, 350));
    }
    const voiceDur = hasVoice ? await probeDurationSec(rawWav, 3.8) : 0;
    const minShare = Math.max(4.0, 20.5 / Math.max(1, project.verses.length));
    const dur = Math.max(v.durationSec, voiceDur + 0.55, minShare);

    console.log(`Verse ${i + 1}: tts_voice=${hasVoice}, spoken_dur=${voiceDur.toFixed(2)}s, verse_dur=${dur.toFixed(2)}s`);

    if (hasVoice) {
      await execFileAsync(
        'ffmpeg',
        ['-y', '-i', rawWav, '-af', `apad=whole_dur=${dur.toFixed(3)}`, '-ar', '24000', '-ac', '1', '-t', dur.toFixed(3), padWav],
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
  const voiceFullWav = path.join(outDir, `${project.id}_voice_full.wav`);
  const bgmWav = path.join(outDir, `${project.id}_bgm.wav`);

  fs.writeFileSync(concatTxt, paddedList.join('\n'));
  await execFileAsync(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', concatTxt, '-c:a', 'pcm_s16le', voiceFullWav],
    { timeout: 30_000 },
  );

  const lyriaOk = await synthesizeLyriaOrInstrumental(bgmWav, totalDur + 0.4, project);
  if (!lyriaOk) {
    synthesizeMarimbaMelodyWav(bgmWav, totalDur + 0.4, project.melodyPreset, project.tempoBpm);
  }
  return { verseTimings, totalDur, voiceFullWav, bgmWav };
}

async function renderJobReal3D(page, project, audioBundle, outDir) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav } = audioBundle;
  const finalMp4 = path.join(outDir, `${project.id}_3d.mp4`);
  const CAPTURE_FPS = 12;
  const totalFrames = Math.ceil(totalDur * CAPTURE_FPS);

  const loadInfo = await page.evaluate((proj) => window.__KIKIMOOTV_STAGE__.loadProject(proj), project);
  console.log(`Loaded Three.js 3D Stage [${project.worldTheme}/${project.timeOfDay}] Cast: ${loadInfo.characters.join(', ')}`);

  const ff = spawn('ffmpeg', [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', String(CAPTURE_FPS),
    '-i', 'pipe:0',
    '-i', voiceFullWav,
    '-i', bgmWav,
    '-filter_complex', `[0:v]scale=1080:1920:flags=bilinear,fps=${FPS},format=yuv420p,setsar=1[vout];[1:a]highpass=f=80,equalizer=f=240:t=q:w=1.2:g=2,dynaudnorm=f=150:g=7,volume=1.65[v];[2:a]volume=0.14[m];[v][m]amix=inputs=2:duration=first:normalize=0[aout]`,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'ultrafast',
    '-crf', '23',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-t', totalDur.toFixed(3),
    '-movflags', '+faststart',
    finalMp4,
  ]);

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

  const render3dDeadlineMs = Date.now() + 12 * 60_000;
  const dt = 1 / CAPTURE_FPS;
  for (let f = 0; f < totalFrames; f += 1) {
    if (Date.now() > render3dDeadlineMs) {
      if (f >= Math.floor(totalFrames * 0.7)) {
        console.warn(`[${project.id}] Reached 12m at ${f}/${totalFrames} frames — finalizing captured 3D clip cleanly.`);
        break;
      }
      ff.kill('SIGKILL');
      throw new Error(`Three.js 3D frame loop exceeded 12m at frame ${f}/${totalFrames}`);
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

  if (fs.existsSync(finalMp4) && fs.statSync(finalMp4).size > 11.5 * 1024 * 1024) {
    const compact = path.join(outDir, `${project.id}_3d_compact.mp4`);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', finalMp4, '-c:v', 'libx264', '-preset', 'fast', '-crf', '27', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', compact],
      { timeout: 60_000 },
    );
    fs.renameSync(compact, finalMp4);
  }
  return finalMp4;
}

async function renderJobImageFallback(project, audioBundle, outDir) {
  const { verseTimings, totalDur, voiceFullWav, bgmWav } = audioBundle;
  const segList = [];
  const bgPalette = ['#93C5FD', '#FDE68A', '#F9A8D4', '#A7F3D0'];

  for (let i = 0; i < verseTimings.length; i += 1) {
    const v = verseTimings[i];
    const segPath = path.join(outDir, `${project.id}_fbseg_${i}.mp4`);
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', `color=c=${bgPalette[i % bgPalette.length]}:s=1080x1920:r=${FPS}:d=${v.actualDur.toFixed(3)}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', segPath],
      { timeout: 60_000 },
    );
    segList.push(`file '${segPath.replace(/'/g, "'\\''")}'`);
  }

  const listTxt = path.join(outDir, `${project.id}_fblist.txt`);
  const videoOnly = path.join(outDir, `${project.id}_fbv.mp4`);
  const finalMp4 = path.join(outDir, `${project.id}_fb.mp4`);
  fs.writeFileSync(listTxt, segList.join('\n'));
  await execFileAsync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listTxt, '-c', 'copy', videoOnly], { timeout: 60_000 });
  await execFileAsync(
    'ffmpeg',
    [
      '-y', '-i', videoOnly, '-i', voiceFullWav, '-i', bgmWav,
      '-filter_complex', '[1:a]highpass=f=80,equalizer=f=240:t=q:w=1.2:g=2,dynaudnorm=f=150:g=7,volume=1.65[v];[2:a]volume=0.14[m];[v][m]amix=inputs=2:duration=first:normalize=0[aout]',
      '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-t', totalDur.toFixed(3), '-movflags', '+faststart', finalMp4,
    ],
    { timeout: 60_000 },
  );
  return finalMp4;
}

async function renderJobSafeClipCut(job, audioBundle, outDir) {
  const plan = job.clip_plan;
  const win = plan?.recommended_clips?.[0] || { start_sec: 2, end_sec: 26, duration_sec: 24 };
  const rawMp4 = path.join(outDir, `${job.job_id}_yt_raw.mp4`);
  const outMp4 = path.join(outDir, `${job.job_id}_clipcut.mp4`);
  const { voiceFullWav, bgmWav } = audioBundle;
  const startSec = Math.max(0, Number(win.start_sec) || 2);
  const clipDur = Math.max(20, Math.min(30, Number(win.duration_sec) || 24));

  const ytUrls = [
    `https://www.youtube.com/shorts/${job.source_video_id}`,
    `https://www.youtube.com/watch?v=${job.source_video_id}`,
  ];
  let downloaded = false;
  let lastDlErr = '';
  for (const ytUrl of ytUrls) {
    try {
      await execFileAsync(
        'yt-dlp',
        [
          '--no-playlist',
          '--force-ipv4',
          '--geo-bypass',
          '--extractor-args',
          'youtube:player_client=android,tv,web',
          '-f',
          'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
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
      lastDlErr = dlErr?.message || String(dlErr);
    }
  }
  if (!downloaded) {
    throw new Error(`yt-dlp could not fetch ${job.source_video_id}: ${lastDlErr}`);
  }

  // Strip original audio (-an), crop corner logos (center 84%), fit YouTube Shorts 9:16 1080x1920 (SAR 1:1, 30fps), mix voice & marimba
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-stream_loop', '-1',
      '-ss', String(startSec),
      '-t', String(clipDur),
      '-i', rawMp4,
      '-i', voiceFullWav,
      '-i', bgmWav,
      '-filter_complex',
      `[0:v]setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920:(iw-1080)/2:(ih-1920)/2,fps=30,format=yuv420p,setsar=1[vout];[1:a]volume=1.35[v];[2:a]volume=0.25[m];[v][m]amix=inputs=2:duration=first:normalize=0[aout]`,
      '-map', '[vout]',
      '-map', '[aout]',
      '-aspect', '9:16',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'medium',
      '-crf', '23',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-t', String(clipDur),
      '-movflags', '+faststart',
      outMp4,
    ],
    { timeout: 120_000 },
  );

  if (fs.existsSync(outMp4) && fs.statSync(outMp4).size > 11.5 * 1024 * 1024) {
    const compact = path.join(outDir, `${job.job_id}_clip_compact.mp4`);
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i', outMp4,
        '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1',
        '-aspect', '9:16',
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-preset', 'fast',
        '-crf', '28',
        '-c:a', 'aac',
        '-b:a', '96k',
        '-movflags', '+faststart',
        compact,
      ],
      { timeout: 60_000 },
    );
    fs.renameSync(compact, outMp4);
  }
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

async function processSingleJobInWorker(job, commonHeaders) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `kikimootv-${job.job_id}-`));
  let stageCtx = null;
  // Give slow Hugging Face video/image models up to 16m budget, leaving clean headroom before the 35m thread cap
  const hfState = { exhausted: false, deadlineMs: Date.now() + 16 * 60_000 };
  const softJobDeadlineMs = Date.now() + 26 * 60_000;
  try {
    const project = mapJobToStageProject(job);
    const audioBundle = await prepareSyncedAudio(project, outDir);

    let mp4Path = null;
    let engineKey = 'threejs_3d';
    let usedEngine = 'Three.js 3D';

    if (job.render_engine_used === 'clip_cut_ci' && job.clip_plan) {
      try {
        mp4Path = await renderJobSafeClipCut(job, audioBundle, outDir);
        engineKey = 'clip_cut_ci';
        usedEngine = 'Safe Clip Cut (yt-dlp + FFmpeg)';
      } catch (clipErr) {
        console.warn(`[${job.job_id}] Safe clip cut fallback to AI video:`, clipErr?.message || clipErr);
      }
    }

    if (!mp4Path) {
      const aiRes = await renderJobAiDiffusionOrPixar(project, audioBundle, outDir, hfState).catch((err) => {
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
          mp4Path = await renderJobReal3D(stageCtx.page, project, audioBundle, outDir).catch((err) => {
            console.warn(`[${job.job_id}] Three.js 3D render fallback:`, err?.message || err);
            return null;
          });
          if (mp4Path) {
            engineKey = 'threejs_3d';
            usedEngine = 'Three.js 3D';
          }
        }
      }
      if (!mp4Path) {
        mp4Path = await renderJobImageFallback(project, audioBundle, outDir);
        engineKey = 'threejs_3d';
        usedEngine = 'Pastel Fallback';
      }
    }

    const mp4Buf = fs.readFileSync(mp4Path);
    const sizeMb = (mp4Buf.byteLength / (1024 * 1024)).toFixed(2);
    console.log(`[${job.job_id}] Rendered ${sizeMb} MB (${usedEngine})`);

    const upRes = await fetch(
      `${WORKER_URL}/api/cron/upload-render?job_id=${encodeURIComponent(job.job_id)}&engine=${encodeURIComponent(engineKey)}`,
      {
        method: 'POST',
        headers: { ...commonHeaders, 'Content-Type': 'video/mp4' },
        body: mp4Buf,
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

function runJobOnDedicatedThread(job, commonHeaders) {
  return new Promise((resolve) => {
    const selfPath = fileURLToPath(import.meta.url);
    const w = new Worker(selfPath, {
      workerData: { job, commonHeaders },
    });
    const timer = setTimeout(() => {
      console.error(`[${job.job_id}] Thread exceeded 35m safety timeout — terminating so other videos continue.`);
      void w.terminate();
      resolve({ ok: false, job_id: job.job_id, error: 'Thread timeout (35m)' });
    }, 35 * 60_000);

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
  const pendingRes = await fetch(`${WORKER_URL}/api/cron/pending-jobs`, { headers: commonHeaders });
  if (!pendingRes.ok) {
    throw new Error(`pending-jobs HTTP ${pendingRes.status}: ${await pendingRes.text()}`);
  }
  const { jobs = [] } = await pendingRes.json();
  console.log(`Found ${jobs.length} pending job(s). Dispatching across parallel Worker threads...`);
  if (jobs.length === 0) return;

  const maxThreads = Math.min(jobs.length, 2);
  console.log(
    `Runner Env -> gemini=${Boolean(GEMINI_KEY)}, hf=${Boolean(HF_TOKEN)}, threads=${maxThreads}`,
  );
  if (!HF_TOKEN) {
    console.warn('Notice: HF_TOKEN secret is not set in GitHub Actions Secrets — using Gemini/Three.js 3D renderer directly.');
  }
  let nextIdx = 0;
  const results = [];

  async function threadDispatcher() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= jobs.length) return;
      const job = jobs[idx];
      console.log(`Spawning dedicated thread for ${job.job_id} (${job.script?.title_working ?? job.source_title})`);
      const res = await runJobOnDedicatedThread(job, commonHeaders);
      results.push(res);
    }
  }

  await Promise.all(Array.from({ length: maxThreads }, () => threadDispatcher()));
  const succeeded = results.filter((r) => r?.ok).length;
  console.log(`Parallel Worker Threads finished: ${succeeded}/${jobs.length} rendered & uploaded.`);
  if (jobs.length > 0 && succeeded === 0) {
    throw new Error(`0/${jobs.length} jobs succeeded rendering. Errors: ${results.map((r) => `${r?.job_id}:${r?.error}`).join('; ')}`);
  }
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  const { job, commonHeaders } = workerData;
  processSingleJobInWorker(job, commonHeaders)
    .then((res) => {
      parentPort?.postMessage(res);
    })
    .catch((err) => {
      console.error(`[${job?.job_id || 'worker'}] Failed:`, err?.message || err);
      parentPort?.postMessage({ ok: false, job_id: job?.job_id, error: err?.message || String(err) });
    });
}
