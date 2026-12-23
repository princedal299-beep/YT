import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  hasSqlStudioState,
  readStudioStateFromSql,
  upsertTrendingCandidates,
  writeStudioStateToSql,
} from './db.ts';
import type {
  ChannelSource,
  CharacterBible,
  ContentFormat,
  KidsScript,
  ProductionJob,
  QuotaStatus,
  StudioState,
} from './types.ts';

const ROOT_DIR = process.cwd();
const CONFIG_DIR = path.resolve(ROOT_DIR, 'config');
const DATA_DIR = path.resolve(ROOT_DIR, 'data');
const STATE_FILE = path.resolve(DATA_DIR, 'studio_state.json');
const FLOW_PACKS_DIR = path.resolve(DATA_DIR, 'flow_packs');
const FLOW_RENDERS_DIR = path.resolve(DATA_DIR, 'flow_renders');
const CHANNELS_FILE = path.resolve(CONFIG_DIR, 'channels.json');
const BIBLE_FILE = path.resolve(CONFIG_DIR, 'character_bible.json');

const SAFE_JOB_ID_RE = /^job_[a-f0-9]{6,20}$/;

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(FLOW_PACKS_DIR, { recursive: true });
  fs.mkdirSync(FLOW_RENDERS_DIR, { recursive: true });
}

export function assertSafeJobId(jobId: string): string {
  if (!SAFE_JOB_ID_RE.test(jobId)) {
    throw new Error('Invalid job identifier format.');
  }
  return jobId;
}

export function resolveConfinedDir(baseDir: string, childName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, childName);
  const rel = path.relative(resolvedBase, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path confinement check failed.');
  }
  return target;
}

export function getTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function loadChannelsConfig(): {
  channels: ChannelSource[];
  trending_seed_keywords: string[];
} {
  if (!fs.existsSync(CHANNELS_FILE)) {
    return { channels: [], trending_seed_keywords: [] };
  }
  const raw = JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf-8'));
  return {
    channels: Array.isArray(raw.channels) ? raw.channels : [],
    trending_seed_keywords: Array.isArray(raw.trending_seed_keywords)
      ? raw.trending_seed_keywords
      : [],
  };
}

export function saveChannelsConfig(
  channels: ChannelSource[],
  trendingSeedKeywords: string[],
): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const payload = {
    notes:
      'YouTube channel IDs (UC...) monitored via 0-quota RSS feeds and low-quota stats enrichment.',
    channels,
    trending_seed_keywords: trendingSeedKeywords,
  };
  fs.writeFileSync(CHANNELS_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
}

export function loadCharacterBible(): CharacterBible {
  if (!fs.existsSync(BIBLE_FILE)) {
    return {
      brand_name: 'KikiMooTv',
      visual_style_anchor:
        'Warm, vibrant 3D CGI animated kids show aesthetic, soft global illumination, rounded toddler-friendly proportions, 9:16 vertical framing, no baked-in text.',
      characters: [],
    };
  }
  return JSON.parse(fs.readFileSync(BIBLE_FILE, 'utf-8')) as CharacterBible;
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (!raw) return fallback;
  const norm = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(norm)) return true;
  if (['false', '0', 'no', 'off'].includes(norm)) return false;
  return fallback;
}

function createInitialState(): StudioState {
  const freeTierDefault = envBool('FREE_TIER_MODE', true);
  const engineRaw = (process.env.VIDEO_ENGINE ?? (freeTierDefault ? 'flow_hybrid' : 'gemini_omni'))
    .trim()
    .toLowerCase();
  const videoEngine = engineRaw === 'gemini_omni' ? 'gemini_omni' : 'flow_hybrid';

  return {
    settings: {
      publish_interval_hours: envInt('PUBLISH_INTERVAL_HOURS', 4, 1, 24),
      videos_per_day: envInt('VIDEOS_PER_DAY', 6, 1, 24),
      target_buffer_size: envInt('TARGET_BUFFER_SIZE', 18, 4, 72),
      min_buffer_alert: envInt('MIN_BUFFER_ALERT', 6, 1, 48),
      scout_interval_minutes: envInt('SCOUT_INTERVAL_MINUTES', 30, 5, 240),
      autonomous_scraper_enabled: envBool('AUTONOMOUS_SCRAPER_ENABLED', true),
      auto_produce_enabled: envBool('AUTO_PRODUCE_ENABLED', true),
      publish_triggered_loop_enabled: envBool('PUBLISH_TRIGGERED_LOOP_ENABLED', true),
      daily_original_count: envInt('DAILY_ORIGINAL_COUNT', 4, 0, 24),
      daily_clip_count: envInt('DAILY_CLIP_COUNT', 2, 0, 24),
      free_tier_mode: envBool('FREE_TIER_MODE', true),
      last_loop_triggered_at: null,
      video_engine: videoEngine,
      human_approval_required: envBool('HUMAN_APPROVAL_REQUIRED', false),
      use_pre_scheduled_publish_at: envBool('USE_PRE_SCHEDULED_PUBLISH_AT', true),
      contains_synthetic_media: envBool('CONTAINS_SYNTHETIC_MEDIA', true),
      youtube_daily_quota_limit: envInt('YOUTUBE_DAILY_QUOTA_LIMIT', 10000, 1600, 200000),
      default_age_group: process.env.DEFAULT_AGE_GROUP?.trim() || '2-5',
      default_language: process.env.DEFAULT_LANGUAGE?.trim() || 'hi-en',
    },
    candidates: [],
    jobs: [],
    format_weights: {
      nursery_rhyme: 1.0,
      moral_story: 1.0,
      interactive_quiz: 1.0,
      bedtime_lullaby: 1.0,
    },
    quota_by_date: {},
    performance: [],
    last_scouted_at: null,
  };
}

export function loadState(): StudioState {
  ensureDirs();
  const base = createInitialState();

  if (!hasSqlStudioState()) {
    if (fs.existsSync(STATE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<StudioState>;
      const migrated: StudioState = {
        settings: { ...base.settings, ...(raw.settings ?? {}) },
        candidates: Array.isArray(raw.candidates) ? raw.candidates : [],
        jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
        format_weights: { ...base.format_weights, ...(raw.format_weights ?? {}) },
        quota_by_date: raw.quota_by_date ?? {},
        performance: Array.isArray(raw.performance) ? raw.performance : [],
        last_scouted_at: raw.last_scouted_at ?? null,
      };
      if (migrated.candidates.length > 0) {
        upsertTrendingCandidates(migrated.candidates);
      }
      writeStudioStateToSql(migrated);
      syncDueScheduledJobs(migrated);
      return migrated;
    }
    writeStudioStateToSql(base);
    return base;
  }

  const sqlState = readStudioStateFromSql(base);
  syncDueScheduledJobs(sqlState);
  return sqlState;
}

export function saveState(state: StudioState): void {
  ensureDirs();
  writeStudioStateToSql(state);
}

export function syncDueScheduledJobs(state: StudioState): number {
  const nowMs = Date.now();
  let transitioned = 0;
  for (const job of state.jobs) {
    if (job.status === 'scheduled' && job.scheduled_publish_at) {
      const slotMs = Date.parse(job.scheduled_publish_at);
      if (!Number.isNaN(slotMs) && slotMs <= nowMs) {
        job.status = 'published';
        job.published_at = job.scheduled_publish_at;
        job.updated_at = new Date().toISOString();
        transitioned += 1;
      }
    }
  }
  if (transitioned > 0) {
    saveState(state);
  }
  return transitioned;
}

export function getQuotaStatus(state: StudioState): QuotaStatus {
  const dateUtc = getTodayUtc();
  const used = state.quota_by_date[dateUtc] ?? 0;
  const limit = state.settings.youtube_daily_quota_limit;
  const remaining = Math.max(0, limit - used);
  const uploadsPerDay = Math.floor(24 / Math.max(1, state.settings.publish_interval_hours));
  return {
    date_utc: dateUtc,
    used_units: used,
    daily_limit: limit,
    remaining_units: remaining,
    remaining_uploads: Math.floor(remaining / 1600),
    uploads_needed_daily: uploadsPerDay,
    units_needed_daily: uploadsPerDay * 1600,
  };
}

export function computeNextPublishSlotUtc(state: StudioState): string {
  const interval = Math.max(1, Math.min(24, state.settings.publish_interval_hours));
  const now = new Date();
  let latestMs = now.getTime();

  for (const job of state.jobs) {
    if (job.status === 'scheduled' || job.status === 'published') {
      const ts = job.scheduled_publish_at ?? job.published_at;
      if (ts) {
        const parsed = Date.parse(ts);
        if (!Number.isNaN(parsed) && parsed > latestMs) {
          latestMs = parsed;
        }
      }
    }
  }

  const anchor = new Date(latestMs);
  const slot = new Date(
    Date.UTC(
      anchor.getUTCFullYear(),
      anchor.getUTCMonth(),
      anchor.getUTCDate(),
      anchor.getUTCHours(),
      0,
      0,
      0,
    ),
  );
  const nextHour = (Math.floor(slot.getUTCHours() / interval) + 1) * interval;
  if (nextHour >= 24) {
    slot.setUTCDate(slot.getUTCDate() + 1);
    slot.setUTCHours(nextHour - 24, 0, 0, 0);
  } else {
    slot.setUTCHours(nextHour, 0, 0, 0);
  }

  if (slot.getTime() <= anchor.getTime() + 2 * 60 * 1000) {
    slot.setUTCHours(slot.getUTCHours() + interval);
  }
  return slot.toISOString();
}

export function pickWeightedFormat(state: StudioState): ContentFormat {
  const formats: ContentFormat[] = [
    'nursery_rhyme',
    'moral_story',
    'interactive_quiz',
    'bedtime_lullaby',
  ];
  const totalJobs = state.jobs.length;
  let best: ContentFormat = formats[0];
  let bestScore = -1;
  for (let i = 0; i < formats.length; i += 1) {
    const fmt = formats[i];
    const score =
      (state.format_weights[fmt] ?? 1.0) + (totalJobs % formats.length === i ? 0.15 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = fmt;
    }
  }
  return best;
}

export function writeGoogleFlowPack(
  jobId: string,
  script: KidsScript,
): { packDir: string; renderDir: string; markdown: string; manifest: Record<string, unknown> } {
  ensureDirs();
  const safeId = assertSafeJobId(jobId);
  const packDir = resolveConfinedDir(FLOW_PACKS_DIR, safeId);
  const renderDir = resolveConfinedDir(FLOW_RENDERS_DIR, safeId);
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(renderDir, { recursive: true });

  const manifest = {
    job_id: safeId,
    title: script.title_working,
    content_format: script.content_format,
    viral_archetype: script.viral_archetype ?? null,
    language: script.language,
    total_target_seconds: script.total_target_seconds,
    unique_world: script.unique_world,
    visual_mood: script.visual_mood,
    hero_character_anchor: script.hero_character_anchor ?? null,
    suno_style_prompt: script.suno_style_prompt ?? null,
    suno_lyrics: script.suno_lyrics ?? null,
    negative_prompt: script.negative_prompt ?? null,
    concept_fingerprint: script.concept_fingerprint,
    no_cached_assets: true,
    aspect_ratio: '9:16',
    resolution: '1080x1920',
    expected_render_dir: path.relative(ROOT_DIR, renderDir),
    music_prompt: script.music_prompt,
    bpm: script.bpm,
    scenes: script.scenes.map((scene) => ({
      scene_index: scene.scene_index,
      scene_seed: scene.scene_seed,
      fresh_visual_focus: scene.fresh_visual_focus,
      expected_filename: `scene_${String(scene.scene_index).padStart(2, '0')}_${scene.scene_seed}.mp4`,
      duration_seconds: scene.duration_seconds,
      camera_motion: scene.camera_motion,
      character_ids: scene.character_ids,
      visual_prompt: scene.visual_prompt,
      narration_or_lyric: scene.narration_or_lyric,
      caption_text: scene.caption_text,
      sfx_cue: scene.sfx_cue ?? null,
    })),
  };

  const mdLines = [
    `# Viral Pixar Hybrid Prompt Pack — ${script.title_working} (${safeId})`,
    '',
    `- **Format / Archetype:** ${script.viral_archetype ?? script.content_format}`,
    `- **Language:** ${script.language}`,
    `- **Target Length:** ${script.total_target_seconds}s · 9:16 Vertical (1080x1920)`,
    `- **Unique World:** ${script.unique_world}`,
    `- **Visual Mood & Lighting:** ${script.visual_mood}`,
    `- **Concept Fingerprint:** \`${script.concept_fingerprint}\``,
    `- **Tools:** Google Flow (Veo) · Kling AI · Hailuo / MiniMax · PixVerse (free daily credits)`,
    `- **Upload Final Clip:** Studio → Upload MP4 (or drop into \`${path.relative(ROOT_DIR, renderDir)}\`)`,
    '',
  ];

  if (script.hero_character_anchor) {
    mdLines.push(
      '## Master Pixar Character Anchor (Paste Into Every Shot)',
      script.hero_character_anchor,
      '',
    );
  }
  if (script.suno_style_prompt || script.suno_lyrics) {
    mdLines.push('## Suno / Udio Real Sung Melody Pack');
    if (script.suno_style_prompt) {
      mdLines.push(`- **Style Prompt (${script.bpm} BPM):** ${script.suno_style_prompt}`);
    }
    if (script.suno_lyrics) {
      mdLines.push('', '**Sung Lyrics:**', script.suno_lyrics);
    }
    mdLines.push('');
  }
  if (script.negative_prompt) {
    mdLines.push('## Negative Prompt', script.negative_prompt, '');
  }

  for (const scene of script.scenes) {
    const fileLabel = `scene_${String(scene.scene_index).padStart(2, '0')}_${scene.scene_seed}.mp4`;
    mdLines.push(
      `## Shot ${scene.scene_index} (${fileLabel} · ${scene.duration_seconds}s · Seed ${scene.scene_seed})`,
      `- **Action Focus:** ${scene.fresh_visual_focus}`,
      `- **Camera Motion:** ${scene.camera_motion}`,
      `- **Copy-Ready 9:16 Video Prompt:** ${scene.visual_prompt}`,
      `- **Sung Line / Dialogue:** ${scene.narration_or_lyric}`,
      `- **On-Screen Caption:** ${scene.caption_text}`,
      ...(scene.sfx_cue ? [`- **SFX Cue:** ${scene.sfx_cue}`] : []),
      '',
    );
  }

  const markdown = mdLines.join('\n');
  fs.writeFileSync(
    path.resolve(packDir, 'flow_manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf-8',
  );
  fs.writeFileSync(path.resolve(packDir, 'PROMPTS.md'), markdown, 'utf-8');

  return {
    packDir: path.relative(ROOT_DIR, packDir),
    renderDir: path.relative(ROOT_DIR, renderDir),
    markdown,
    manifest,
  };
}

export function readGoogleFlowPack(
  jobId: string,
): { manifest: Record<string, unknown>; markdown: string } | null {
  const safeId = assertSafeJobId(jobId);
  const packDir = resolveConfinedDir(FLOW_PACKS_DIR, safeId);
  const manifestPath = path.resolve(packDir, 'flow_manifest.json');
  const mdPath = path.resolve(packDir, 'PROMPTS.md');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(mdPath)) {
    return null;
  }
  return {
    manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf-8')),
    markdown: fs.readFileSync(mdPath, 'utf-8'),
  };
}

export function getBufferDepth(state: StudioState): number {
  syncDueScheduledJobs(state);
  return state.jobs.filter(
    (j: ProductionJob) => j.status === 'ready_to_publish' || j.status === 'scheduled',
  ).length;
}
