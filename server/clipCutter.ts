import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { saveClipPlan } from './db.ts';
import type {
  SafeClipPlan,
  SafeClipSegment,
  TrademarkHazardZone,
  TrendCandidate,
} from './types.ts';

const execFileAsync = promisify(execFile);

const CLIPS_DIR = path.resolve(process.cwd(), 'data', 'clips');
const TEMP_CLIPS_DIR = path.resolve(process.cwd(), 'data', 'clips_tmp');

const STRICT_TRADEMARK_BRANDS = [
  'cocomelon',
  'jj',
  'moonbug',
  'pinkfong',
  'baby shark',
  'chuchu',
  'little baby bum',
  'super simple',
  'peppa pig',
  'paw patrol',
  'disney',
  'nick jr',
  'blippi',
  'vlad and niki',
  'diana and roma',
  'ms rachel',
  'sesame street',
  'bluey',
];

function getFfmpegBin(): string {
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

function getYtdlpBin(): string {
  const configured = process.env.YTDLP_PATH?.trim();
  if (configured && configured !== 'yt-dlp') return configured;
  if (process.platform === 'win32') {
    const candidates = [
      process.env.APPDATA
        ? path.join(process.env.APPDATA, 'Python', 'Python314', 'Scripts', 'yt-dlp.exe')
        : '',
      'C:\\Python314\\Scripts\\yt-dlp.exe',
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return configured || 'yt-dlp';
}

const SAFE_YT_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

export function assertSafeYouTubeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('Invalid YouTube URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Malformed YouTube URL.');
  }
  if (parsed.protocol !== 'https:' || !SAFE_YT_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Only https:// YouTube URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not permitted.');
  }
  return parsed.toString();
}

function sanitizeCropFilter(filter: string): string {
  const fallback =
    'setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1';
  if (!/^[a-zA-Z0-9_=.,:*+/() -]{8,260}$/.test(filter)) {
    return fallback;
  }
  return filter;
}

let cachedToolsAvailability: { ffmpeg: boolean; ytdlp: boolean } | null = null;

async function checkBinaryExists(bin: string, flag = '-version'): Promise<boolean> {
  try {
    await execFileAsync(bin, [flag], { timeout: 12_000 });
    return true;
  } catch {
    return false;
  }
}

export async function getClipToolsAvailability(): Promise<{
  ffmpeg: boolean;
  ytdlp: boolean;
}> {
  if (cachedToolsAvailability?.ffmpeg && cachedToolsAvailability?.ytdlp) {
    return cachedToolsAvailability;
  }
  const [ffmpeg, ytdlp] = await Promise.all([
    checkBinaryExists(getFfmpegBin(), '-version'),
    checkBinaryExists(getYtdlpBin(), '--version'),
  ]);
  cachedToolsAvailability = { ffmpeg, ytdlp };
  return cachedToolsAvailability;
}

function detectTrademarkBrands(candidate: TrendCandidate): string[] {
  const haystack = `${candidate.channel_name} ${candidate.title} ${candidate.description}`.toLowerCase();
  return STRICT_TRADEMARK_BRANDS.filter((brand) => haystack.includes(brand));
}

function buildFfmpegPreviewCommand(
  inputPlaceholder: string,
  outputPath: string,
  segment: SafeClipSegment,
): string {
  // Strips original copyrighted audio (-an), crops inner 84% to remove corner logos/watermarks,
  // scales to 1080x1920 vertical 9:16, and applies subtle transformative color/brightness framing.
  return [
    getFfmpegBin(),
    '-y',
    '-ss',
    String(segment.start_sec),
    '-to',
    String(segment.end_sec),
    '-i',
    `"${inputPlaceholder}"`,
    '-an',
    '-vf',
    `"${segment.ffmpeg_crop_filter},eq=saturation=1.06:brightness=0.02,setsar=1"`,
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '21',
    `"${outputPath}"`,
  ].join(' ');
}

function buildDeterministicClipAnalysis(candidate: TrendCandidate): {
  excluded_zones: TrademarkHazardZone[];
  recommended_clips: SafeClipSegment[];
  notes: string;
} {
  const totalSec = candidate.duration_seconds && candidate.duration_seconds > 12
    ? candidate.duration_seconds
    : candidate.is_short
      ? 42
      : 120;

  const introEnd = Math.min(5, Math.max(3, Math.floor(totalSec * 0.12)));
  const outroStart = Math.max(introEnd + 8, totalSec - 6);
  const clipStart = introEnd;
  const clipEnd = Math.min(outroStart, clipStart + 12);
  const duration = Math.max(4, clipEnd - clipStart);

  const excluded_zones: TrademarkHazardZone[] = [
    {
      start_sec: 0,
      end_sec: introEnd,
      hazard_type: 'channel_intro',
      reason: 'Trim channel intro slate, animated logo sting, and subscriber banner.',
    },
    {
      start_sec: 0,
      end_sec: totalSec,
      hazard_type: 'copyright_music',
      reason: 'Strip 100% of original song/voice audio (-an) to prevent Audio Content ID matches.',
    },
    {
      start_sec: 0,
      end_sec: totalSec,
      hazard_type: 'logo_watermark',
      reason: 'Crop outer 8% margin on all sides to exclude corner channel logos and end-card overlays.',
    },
    {
      start_sec: outroStart,
      end_sec: totalSec,
      hazard_type: 'end_screen',
      reason: 'Trim outro call-to-action, channel name card, and next-video end screen.',
    },
  ];

  const recommended_clips: SafeClipSegment[] = [
    {
      start_sec: clipStart,
      end_sec: clipEnd,
      duration_sec: duration,
      crop_region: 'YouTube Shorts 9:16 (1080x1920, center 84% watermark-free crop)',
      ffmpeg_crop_filter:
        'setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1',
      audio_action: 'strip_and_replace_original_tts',
      visual_transform: 'Original audio stripped; center-cropped 9:16 + KikiMooTv narration & caption overlay',
      reason_safe: 'Mid-video action window excluding intro/outro slates, corner watermarks, and copyrighted audio.',
    },
  ];

  return {
    excluded_zones,
    recommended_clips,
    notes: 'Deterministic watermark-margin crop & audio-strip plan generated.',
  };
}

export async function analyzeSafeClipPlan(
  candidate: TrendCandidate,
): Promise<SafeClipPlan> {
  const tools = await getClipToolsAvailability();
  const brandHits = detectTrademarkBrands(candidate);
  const trademarkDetected = brandHits.length > 0;
  const clipId = `clip_${crypto.randomBytes(5).toString('hex')}`;
  const outPath = path.relative(process.cwd(), path.resolve(CLIPS_DIR, `${clipId}.mp4`));

  let analysis = buildDeterministicClipAnalysis(candidate);

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    try {
      const { GoogleGenAI, Type } = await import('@google/genai');
      const ai = new GoogleGenAI({ apiKey });
      const totalSec = candidate.duration_seconds ?? (candidate.is_short ? 42 : 90);
      const prompt = [
        'You are a YouTube Kids copyright & trademark compliance specialist.',
        'Analyze this trending video metadata and propose ONLY mid-video clip cut windows that avoid channel intros, outros, corner watermarks, and branded characters.',
        `Channel: ${candidate.channel_name}`,
        `Title: ${candidate.title}`,
        `Description: ${candidate.description.slice(0, 500)}`,
        `Estimated Duration Seconds: ${totalSec}`,
        `Views: ${candidate.view_count}, Likes: ${candidate.like_count}`,
        '',
        'Rules:',
        '- Exclude first 3-5s (intro logos) and last 5-10s (outro end screens).',
        '- Recommend 1 to 2 short highlight windows (4-12s each).',
        '- Always note audio must be stripped and replaced with original narration/music.',
      ].join('\n');

      const resp = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              excluded_zones: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start_sec: { type: Type.INTEGER },
                    end_sec: { type: Type.INTEGER },
                    hazard_type: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['start_sec', 'end_sec', 'hazard_type', 'reason'],
                },
              },
              recommended_clips: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start_sec: { type: Type.INTEGER },
                    end_sec: { type: Type.INTEGER },
                    crop_region: { type: Type.STRING },
                    visual_transform: { type: Type.STRING },
                    reason_safe: { type: Type.STRING },
                  },
                  required: [
                    'start_sec',
                    'end_sec',
                    'crop_region',
                    'visual_transform',
                    'reason_safe',
                  ],
                },
              },
            },
            required: ['excluded_zones', 'recommended_clips'],
          },
        },
      });

      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        excluded_zones?: Array<Record<string, unknown>>;
        recommended_clips?: Array<Record<string, unknown>>;
      };

      const validHazardTypes = new Set([
        'channel_intro',
        'logo_watermark',
        'trademark_character',
        'end_screen',
        'copyright_music',
      ]);

      if (Array.isArray(parsed.excluded_zones) && parsed.excluded_zones.length > 0) {
        analysis.excluded_zones = parsed.excluded_zones.slice(0, 6).map((z) => {
          const ht = String(z.hazard_type ?? 'logo_watermark');
          return {
            start_sec: Math.max(0, Number(z.start_sec) || 0),
            end_sec: Math.max(1, Number(z.end_sec) || 5),
            hazard_type: (validHazardTypes.has(ht)
              ? ht
              : 'logo_watermark') as TrademarkHazardZone['hazard_type'],
            reason: String(z.reason ?? 'Trademark/watermark exclusion zone'),
          };
        });
      }

      if (Array.isArray(parsed.recommended_clips) && parsed.recommended_clips.length > 0) {
        analysis.recommended_clips = parsed.recommended_clips.slice(0, 2).map((c) => {
          const start = Math.max(3, Number(c.start_sec) || 4);
          const end = Math.max(start + 4, Math.min(start + 15, Number(c.end_sec) || start + 8));
          return {
            start_sec: start,
            end_sec: end,
            duration_sec: end - start,
            crop_region: String(
              c.crop_region ?? 'Center-safe 84% crop (no corner watermarks) -> 1080x1920',
            ),
            ffmpeg_crop_filter:
              'setsar=1,crop=trunc(iw*0.84/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.08/2)*2:trunc(ih*0.08/2)*2,scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,fps=30,format=yuv420p,setsar=1',
            audio_action: 'strip_and_replace_original_tts',
            visual_transform: String(
              c.visual_transform ??
                'Audio stripped + watermark-free 9:16 crop + original KikiMooTv TTS',
            ),
            reason_safe: String(c.reason_safe ?? 'Mid-clip educational action without channel branding.'),
          };
        });
      }
    } catch {
      // Keep deterministic analysis fallback if Gemini is unavailable or rate-limited
    }
  }

  const strikeRiskScore = trademarkDetected ? 86 : 38;
  const strikeRiskLevel: SafeClipPlan['strike_risk_level'] = trademarkDetected
    ? 'high'
    : 'medium';
  const recommendedStrategy: SafeClipPlan['recommended_strategy'] = trademarkDetected
    ? 'recreate_original_ai_only'
    : 'safe_transformative_clip';

  const complianceWarning = trademarkDetected
    ? `HIGH COPYRIGHT / CONTENT ID RISK (${brandHits.join(', ')}): Commercial kids studios use YouTube Content ID video+audio fingerprinting. Even after cropping logos and stripping audio, re-uploading their animation can still trigger a claim or strike. Recommended: use 100% original KikiMooTv AI visuals (Flow / Gemini Omni) inspired by this trend.`
    : 'MODERATE RISK: Always strip original audio (-an), crop outer 8% watermark margins, trim intros/outros, and add transformative original narration/educational commentary.';

  const primarySeg = analysis.recommended_clips[0];
  const ffmpegPreview = buildFfmpegPreviewCommand(
    `source_${candidate.video_id}.mp4`,
    outPath,
    primarySeg,
  );

  const plan: SafeClipPlan = {
    clip_id: clipId,
    source_video_id: candidate.video_id,
    source_title: candidate.title,
    channel_name: candidate.channel_name,
    view_count: candidate.view_count,
    like_count: candidate.like_count,
    trademark_detected: trademarkDetected,
    strike_risk_level: strikeRiskLevel,
    strike_risk_score: strikeRiskScore,
    recommended_strategy: recommendedStrategy,
    compliance_warning: complianceWarning,
    excluded_zones: analysis.excluded_zones,
    recommended_clips: analysis.recommended_clips,
    ffmpeg_command_preview: ffmpegPreview,
    execution_status: 'planned',
    output_path: null,
    tools_available: tools,
    created_at: new Date().toISOString(),
  };

  saveClipPlan(plan);
  return plan;
}

export async function executeSafeClipCut(
  plan: SafeClipPlan,
  sourceUrl: string,
  _allowHighRiskOverride = true,
): Promise<SafeClipPlan> {
  const tools = await getClipToolsAvailability();
  plan.tools_available = tools;

  if (!tools.ffmpeg || !tools.ytdlp) {
    plan.execution_status = 'tools_missing';
    saveClipPlan(plan);
    return plan;
  }

  const seg = plan.recommended_clips[0];
  if (!seg) {
    throw new Error('Clip plan has no recommended cut segment.');
  }

  const safeUrl = assertSafeYouTubeUrl(sourceUrl);
  const startSec = Number(seg.start_sec);
  const endSec = Number(seg.end_sec);
  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec ||
    endSec > 3600
  ) {
    throw new Error('Invalid clip segment timestamps.');
  }
  const safeCropFilter = sanitizeCropFilter(seg.ffmpeg_crop_filter);

  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  fs.mkdirSync(TEMP_CLIPS_DIR, { recursive: true });

  const safeId = plan.clip_id.replace(/[^a-zA-Z0-9_-]/g, '');
  const tempDownload = path.resolve(TEMP_CLIPS_DIR, `${safeId}_raw.mp4`);
  const finalOutput = path.resolve(CLIPS_DIR, `${safeId}.mp4`);

  try {
    await execFileAsync(
      getYtdlpBin(),
      [
        '--no-playlist',
        '--js-runtimes',
        'node',
        '--remote-components',
        'ejs:github',
        '-f',
        'bv*[height<=1080][ext=mp4]/bv*+ba/b',
        '--download-sections',
        `*${startSec}-${endSec}`,
        '-o',
        tempDownload,
        '--',
        safeUrl,
      ],
      { timeout: 120_000 },
    );

    await execFileAsync(
      getFfmpegBin(),
      [
        '-y',
        '-i',
        tempDownload,
        '-an',
        '-vf',
        `${safeCropFilter},eq=saturation=1.06:brightness=0.02,setsar=1`,
        '-aspect',
        '9:16',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'fast',
        '-crf',
        '21',
        finalOutput,
      ],
      { timeout: 120_000 },
    );

    plan.execution_status = 'rendered';
    plan.output_path = path.relative(process.cwd(), finalOutput);
    saveClipPlan(plan);
    return plan;
  } finally {
    if (fs.existsSync(tempDownload)) {
      fs.unlinkSync(tempDownload);
    }
  }
}
