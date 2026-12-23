import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  CharacterBible,
  ContentFormat,
  CreativeBrief,
  KidsScript,
  ProductionJob,
  PublishMetadata,
  QAReport,
  TrendCandidate,
  ViralArchetype,
} from './types.ts';
import {
  computeConceptFingerprint,
  evaluateConceptUniqueness,
  generateSceneSeed,
  VIRAL_ARCHETYPE_SPECS,
  type FreshConceptSeed,
  type HeroCharacterProfile,
} from './uniqueness.ts';
import {
  sanitizePublishMetadata,
  sanitizeScriptPublicFields,
} from './metadataSanitizer.ts';

const BLOCKED_TERMS = new Set([
  'blood',
  'kill',
  'weapon',
  'scary',
  'ghost',
  'nightmare',
  'violence',
  'drug',
  'alcohol',
]);

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getBetaAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseGeminiJson<T = Record<string, unknown>>(rawText?: string): T {
  let clean = (rawText ?? '{}').trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  const firstBrace = clean.indexOf('{');
  if (firstBrace > 0) clean = clean.slice(firstBrace);
  try {
    return JSON.parse(clean || '{}') as T;
  } catch {
    let inStr = false;
    let esc = false;
    const stack: string[] = [];
    let out = '';
    for (let i = 0; i < clean.length; i += 1) {
      const ch = clean[i];
      if (inStr) {
        if (esc) {
          out += ch;
          esc = false;
        } else if (ch === '\\') {
          out += ch;
          esc = true;
        } else if (ch === '"') {
          inStr = false;
          out += ch;
        } else if (ch === '\n') {
          out += '\\n';
        } else if (ch === '\r') {
          out += '\\r';
        } else if (ch === '\t') {
          out += '\\t';
        } else if (ch.charCodeAt(0) < 0x20) {
          out += ' ';
        } else {
          out += ch;
        }
      } else if (ch === '"') {
        inStr = true;
        out += ch;
      } else if (ch === '{') {
        stack.push('}');
        out += ch;
      } else if (ch === '[') {
        stack.push(']');
        out += ch;
      } else if (ch === '}' || ch === ']') {
        if (stack[stack.length - 1] === ch) stack.pop();
        out += ch;
      } else {
        out += ch;
      }
    }
    if (esc) out = out.slice(0, -1);
    if (inStr) out += '"';
    out = out.replace(/,\s*$/, '').replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '');
    while (stack.length > 0) {
      out += stack.pop();
    }
    return JSON.parse(out || '{}') as T;
  }
}

const GEMINI_FREE_TEXT_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
] as const;

const OPENROUTER_FREE_MODELS = [
  'openrouter/free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-2-9b-it:free',
] as const;

const HF_ROUTER_MODELS = [
  'Qwen/Qwen2.5-72B-Instruct',
  'meta-llama/Llama-3.3-70B-Instruct',
] as const;

function isQuotaOrTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /429|resource_exhausted|quota|rate limit|overloaded|408|503|502|504|520|522|524|500|timeout|not_found|404/i.test(
    msg,
  );
}

export async function generateTextJsonWithFallback<T = Record<string, unknown>>(params: {
  prompt: string;
  systemInstruction?: string;
  jsonSchema?: Record<string, unknown>;
}): Promise<{ data: T; providerUsed: string }> {
  const errors: string[] = [];

  // 1. Gemini Interactions API free-tier cascade (separate daily quota buckets per model)
  if (process.env.GEMINI_API_KEY?.trim()) {
    const ai = getAiClient();
    for (const model of GEMINI_FREE_TEXT_MODELS) {
      try {
        const interaction = await ai.interactions.create({
          model,
          input: params.prompt,
          ...(params.systemInstruction ? { system_instruction: params.systemInstruction } : {}),
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            ...(params.jsonSchema ? { schema: params.jsonSchema } : {}),
          },
        });
        const text = interaction.output_text?.trim();
        if (!text) {
          errors.push(`${model}: empty output`);
          continue;
        }
        return { data: parseGeminiJson<T>(text), providerUsed: `gemini:${model}` };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${model}: ${msg.slice(0, 140)}`);
        if (!isQuotaOrTransientError(err)) {
          // Schema mismatch or auth error — still try next provider/model
          continue;
        }
      }
    }
  }

  // 2. OpenRouter free models fallback (if OPENROUTER_API_KEY is configured in Secrets)
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    for (const model of OPENROUTER_FREE_MODELS) {
      try {
        const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${openRouterKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'KikiMooTv Kids Pipeline',
          },
          body: JSON.stringify({
            model,
            response_format: { type: 'json_object' },
            messages: [
              ...(params.systemInstruction
                ? [{ role: 'system', content: params.systemInstruction }]
                : []),
              {
                role: 'user',
                content: `${params.prompt}\n\nRespond with ONLY valid JSON matching the requested fields.`,
              },
            ],
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!resp.ok) {
          errors.push(`openrouter/${model}: HTTP ${resp.status}`);
          continue;
        }
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content?.trim();
        if (!content) {
          errors.push(`openrouter/${model}: empty output`);
          continue;
        }
        return { data: parseGeminiJson<T>(content), providerUsed: `openrouter:${model}` };
      } catch (err) {
        errors.push(`openrouter/${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 3. Hugging Face Inference Router fallback (if HF_TOKEN or HF_READ_TOKEN is configured)
  const hfToken = process.env.HF_TOKEN?.trim() || process.env.HF_READ_TOKEN?.trim();
  if (hfToken) {
    for (const model of HF_ROUTER_MODELS) {
      try {
        const resp = await fetch('https://router.huggingface.co/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hfToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: 2200,
            messages: [
              ...(params.systemInstruction
                ? [{ role: 'system', content: params.systemInstruction }]
                : []),
              {
                role: 'user',
                content: `${params.prompt}\n\nRespond with ONLY a single valid JSON object (no markdown fences).`,
              },
            ],
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!resp.ok) {
          errors.push(`hf/${model}: HTTP ${resp.status}`);
          continue;
        }
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content?.trim();
        if (!content) {
          errors.push(`hf/${model}: empty output`);
          continue;
        }
        return { data: parseGeminiJson<T>(content), providerUsed: `huggingface:${model}` };
      } catch (err) {
        errors.push(`hf/${model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  throw new Error(
    `All configured free-tier AI text providers failed (${errors.slice(0, 4).join(' | ') || 'no API keys configured'}). Add OPENROUTER_API_KEY or HF_TOKEN in Settings > Secrets, or wait for daily Gemini quota reset.`,
  );
}

export function scanDeterministicSafety(script: KidsScript): string[] {
  const combined = [
    script.title_working,
    script.full_narration_text,
    ...script.scenes.map((s) => s.caption_text),
    ...script.scenes.map((s) => s.visual_prompt),
  ].join(' ');
  const tokens = new Set((combined.toLowerCase().match(/[a-z]+/g) ?? []));
  const hits: string[] = [];
  for (const term of BLOCKED_TERMS) {
    if (tokens.has(term)) {
      hits.push(term);
    }
  }
  return hits.sort();
}

export async function deconstructTrend(
  candidate: TrendCandidate,
  targetFormat: ContentFormat,
  ageGroup: string,
  conceptSeed: FreshConceptSeed,
): Promise<CreativeBrief> {
  const exclusions =
    conceptSeed.forbidden_titles.length > 0
      ? `Recently produced Shorts you MUST NOT repeat or resemble:\n- Titles: ${conceptSeed.forbidden_titles.join(' | ')}\n- Settings already used: ${conceptSeed.forbidden_worlds.join(' | ')}`
      : 'This is a fresh episode — invent a vivid, memorable kids concept.';

  const prompt = [
    'You are Agent 2 (Clip Deconstructor) for an original 3D animated YouTube Kids Shorts studio.',
    'Analyze the trending kids reference video metadata below and extract a 100% ORIGINAL, FRESH creative brief inspired only by its pacing and toddler appeal.',
    'NEVER copy copyrighted characters, melodies, lyrics, or channel names like Cocomelon, JJ, Baby Shark, or ChuChu.',
    'EVERY video must explore a completely unique, exciting concept — never recycle a previous story or setting.',
    '',
    `Assigned Fresh Storybook World: ${conceptSeed.world}`,
    `Assigned Fresh Learning / Play Angle: ${conceptSeed.learning_angle}`,
    `Assigned Fresh Visual Mood: ${conceptSeed.visual_mood}`,
    `Lead Character Rotation: ${conceptSeed.lead_character_id} + ${conceptSeed.secondary_character_id}`,
    `Freshness Nonce: ${conceptSeed.nonce}`,
    exclusions,
    '',
    `Reference Title: ${candidate.title}`,
    `Reference Category: ${candidate.category}`,
    `Reference Description: ${candidate.description.slice(0, 500)}`,
    `Target Output Format: ${targetFormat}`,
    `Target Age Group: ${ageGroup}`,
  ].join('\n');

  const { data: parsed } = await generateTextJsonWithFallback<Record<string, unknown>>({
    prompt,
    jsonSchema: {
      type: 'object',
      properties: {
        hook_pattern_0_3s: { type: 'string' },
        core_educational_theme: { type: 'string' },
        emotional_tone: { type: 'string' },
        bpm_suggestion: { type: 'integer' },
        color_palette: { type: 'array', items: { type: 'string' } },
        pacing_beats: { type: 'array', items: { type: 'string' } },
        trending_keywords: { type: 'array', items: { type: 'string' } },
        originality_notes: { type: 'string' },
      },
      required: [
        'hook_pattern_0_3s',
        'core_educational_theme',
        'emotional_tone',
        'bpm_suggestion',
        'color_palette',
        'pacing_beats',
        'trending_keywords',
        'originality_notes',
      ],
    },
  });

  return {
    brief_id: `brief_${crypto.randomBytes(5).toString('hex')}`,
    source_video_id: candidate.video_id,
    target_format: targetFormat,
    hook_pattern_0_3s: String(parsed.hook_pattern_0_3s ?? ''),
    core_educational_theme: String(parsed.core_educational_theme ?? ''),
    emotional_tone: String(parsed.emotional_tone ?? 'joyful, gentle'),
    bpm_suggestion: Math.max(60, Math.min(150, Number(parsed.bpm_suggestion) || 115)),
    color_palette: Array.isArray(parsed.color_palette) ? parsed.color_palette.slice(0, 5) : [],
    pacing_beats: Array.isArray(parsed.pacing_beats) ? parsed.pacing_beats.slice(0, 6) : [],
    trending_keywords: Array.isArray(parsed.trending_keywords)
      ? parsed.trending_keywords.slice(0, 8)
      : [],
    originality_notes: String(parsed.originality_notes ?? ''),
    created_at: new Date().toISOString(),
  };
}

export async function generateKidsScript(
  brief: CreativeBrief,
  bible: CharacterBible,
  ageGroup: string,
  language: string,
  conceptSeed: FreshConceptSeed,
  extraAvoidReasons: string[] = [],
): Promise<KidsScript> {
  const castText = bible.characters
    .map((c) => `- ${c.id} (${c.name}, ${c.species}): ${c.visual_description} | Personality: ${c.personality}`)
    .join('\n');

  const avoidBlock = [
    ...(conceptSeed.forbidden_titles.length > 0
      ? [`DO NOT reuse or closely echo any of these previous titles: ${conceptSeed.forbidden_titles.join(' | ')}`]
      : []),
    ...(conceptSeed.forbidden_hooks.length > 0
      ? [`DO NOT reuse any of these previous opening hooks: ${conceptSeed.forbidden_hooks.join(' | ')}`]
      : []),
    ...extraAvoidReasons.map((r) => `CRITICAL NOVELTY CORRECTION: ${r}`),
  ].join('\n');

  const prompt = [
    `You are Agent 3 (Kids Lyricist, Storyteller & StoryBox 3D Director) for ${bible.brand_name}.`,
    `Write a 100% ORIGINAL, heartwarming, melodious ${language} YouTube Kids Short (total 22 to 36 seconds, 4 to 5 scenes, each scene 4 to 8 seconds) designed like a lush StoryBox 3D storybook rhyme/poem film.`,
    '',
    `Format: ${brief.target_format}`,
    `Age Group: ${ageGroup}`,
    `Unique Storybook World (set EVERY scene in a distinct spot inside this world): ${conceptSeed.world}`,
    `Fresh Learning / Play Angle: ${conceptSeed.learning_angle}`,
    `Fresh Visual Mood & Lighting: ${conceptSeed.visual_mood}`,
    `Featured Lead Cast Rotation: ${conceptSeed.lead_character_id} and ${conceptSeed.secondary_character_id}`,
    `0-3s Hook Pattern: ${brief.hook_pattern_0_3s}`,
    `Learning / Moral Goal: ${brief.core_educational_theme}`,
    `Tone: ${brief.emotional_tone}`,
    `Suggested BPM: ${brief.bpm_suggestion}`,
    `Locked Visual Style Anchor: ${bible.visual_style_anchor}`,
    '',
    'Recurring Original Characters (keep character appearance consistent while generating 100% NEW backgrounds, props, poses, and lighting every scene):',
    castText,
    '',
    avoidBlock,
    '',
    'RHYME & SINGING LYRICS — Melodious Nursery-Rhyme & Poem Rules (CRITICAL FOR SING-SONG HUMAN AUDIO):',
    '- Write narration_or_lyric as true rhythmic POETRY / NURSERY RHYME lines with natural AABB or ABCB end-rhymes and steady, bouncy syllable meter that reads like a gentle song.',
    '- Keep each scene line short and musical (2 crisp rhyming lines, 8 to 16 words total per scene) with natural punctuation commas/periods for sing-along breathing pauses.',
    '- Include a joyful catchy refrain or echoed chorus phrase toddlers love to sing back (e.g., "clap, clap, clap!", "hop, hop, hooray!", "twinkle high, twinkle low!").',
    '- For bedtime_lullaby, use soft, soothing, swaying waltz-like couplets with cozy imagery.',
    '- Include light natural vocal color ONLY sparingly where joyful (at most one <gasp> or <laugh> in the whole script inside narration_or_lyric, NEVER in caption_text).',
    '- Make caption_text clean, readable on-screen sing-along lyrics without audio tags.',
    '',
    'Target Preschool Video Style (100% original KikiMooTv scripts — never copy brand names or existing characters):',
    '- Blend one of these 4 proven toddler formats naturally:',
    '  1. Playground Counting & Action (e.g., counting 1–5 going up and down a slide or bouncing together).',
    '  2. Everyday-World Classic Rhyme Twist (e.g., familiar bouncy nursery rhyme rhythm set in a grocery store, park, kitchen, or bus).',
    '  3. Safari & Farm Animal Playtime (e.g., rhythmic "who is peeking next?" roll-call with joyful animal sounds and dances).',
    '  4. Good Habits & Kindness Mini-Story (e.g., putting litter in the bin, cleaning up toys, sharing snacks — simple oops moment → happy helper solution).',
    '',
    'Strict Uniqueness & Visual Rules:',
    '- 100% original characters, fresh rhyme/story twist, and playful surprise moment so kids want to rewatch.',
    '- NEVER recycle static cached images or repeat the same camera angle/background across scenes.',
    '- Every single scene must have a distinct fresh_visual_focus (new prop, new action, new camera angle, warm sunlit/glowing storybook detail).',
    '- Every scene visual_prompt MUST specify 9:16 vertical framing, warm StoryBox 3D Pixar-like lighting, soft plush/painterly textures, expressive character acting, gentle depth of field, and NO text overlays baked into visuals.',
  ].join('\n');

  const { data: parsed } = await generateTextJsonWithFallback<Record<string, unknown>>({
    prompt,
    jsonSchema: {
      type: 'object',
      properties: {
        title_working: { type: 'string' },
        hook_line: { type: 'string' },
        moral_or_learning_goal: { type: 'string' },
        music_prompt: { type: 'string' },
        bpm: { type: 'integer' },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              scene_index: { type: 'integer' },
              duration_seconds: { type: 'integer' },
              narration_or_lyric: { type: 'string' },
              caption_text: { type: 'string' },
              character_ids: { type: 'array', items: { type: 'string' } },
              camera_motion: { type: 'string' },
              fresh_visual_focus: { type: 'string' },
              visual_prompt: { type: 'string' },
              sfx_cue: { type: 'string' },
            },
            required: [
              'scene_index',
              'duration_seconds',
              'narration_or_lyric',
              'caption_text',
              'character_ids',
              'camera_motion',
              'fresh_visual_focus',
              'visual_prompt',
            ],
          },
        },
      },
      required: [
        'title_working',
        'hook_line',
        'moral_or_learning_goal',
        'music_prompt',
        'bpm',
        'scenes',
      ],
    },
  });
  const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  const scenes = rawScenes.slice(0, 6).map((s: Record<string, unknown>, idx: number) => ({
    scene_index: idx + 1,
    duration_seconds: Math.max(4, Math.min(12, Number(s.duration_seconds) || 6)),
    narration_or_lyric: String(s.narration_or_lyric ?? ''),
    caption_text: String(s.caption_text ?? ''),
    character_ids: Array.isArray(s.character_ids)
      ? s.character_ids.map(String)
      : [conceptSeed.lead_character_id],
    camera_motion: String(s.camera_motion ?? 'gentle zoom in'),
    fresh_visual_focus: String(s.fresh_visual_focus ?? `Fresh shot ${idx + 1} in ${conceptSeed.world}`),
    visual_prompt: String(s.visual_prompt ?? ''),
    sfx_cue: s.sfx_cue ? String(s.sfx_cue) : null,
    scene_seed: generateSceneSeed(),
  }));

  const totalSec = scenes.reduce((sum: number, s: { duration_seconds: number }) => sum + s.duration_seconds, 0);
  const fullNarration = scenes.map((s: { narration_or_lyric: string }) => s.narration_or_lyric).join(' ');

  const scriptDraft: KidsScript = sanitizeScriptPublicFields({
    script_id: `scr_${crypto.randomBytes(5).toString('hex')}`,
    brief_id: brief.brief_id,
    title_working: String(parsed.title_working ?? 'KikiMooTv Original Short'),
    content_format: brief.target_format,
    age_group: ageGroup,
    language,
    hook_line: String(parsed.hook_line ?? scenes[0]?.narration_or_lyric ?? ''),
    moral_or_learning_goal: String(parsed.moral_or_learning_goal ?? brief.core_educational_theme),
    music_prompt: String(parsed.music_prompt ?? ''),
    bpm: Math.max(60, Math.min(150, Number(parsed.bpm) || brief.bpm_suggestion)),
    total_target_seconds: Math.max(30, Math.min(40, totalSec || 34)),
    scenes,
    full_narration_text: fullNarration,
    unique_world: conceptSeed.world,
    learning_angle: conceptSeed.learning_angle,
    visual_mood: conceptSeed.visual_mood,
    concept_fingerprint: '',
    created_at: new Date().toISOString(),
  });

  scriptDraft.concept_fingerprint = computeConceptFingerprint(scriptDraft);
  return scriptDraft;
}

export async function runCoppaAndOriginalityQA(
  jobId: string,
  script: KidsScript,
  existingJobs: ProductionJob[] = [],
): Promise<QAReport> {
  const reasons: string[] = [];
  const blockedHits = scanDeterministicSafety(script);
  if (blockedHits.length > 0) {
    reasons.push(`Blocked non-kid-safe terms detected: ${blockedHits.join(', ')}`);
  }

  const uniquenessEval = evaluateConceptUniqueness(script, existingJobs);
  if (!uniquenessEval.unique) {
    reasons.push(...uniquenessEval.reasons);
  }

  const durationOk = script.total_target_seconds >= 8 && script.total_target_seconds <= 58;
  if (!durationOk) {
    reasons.push(`Shorts duration out of 8-58s bounds (${script.total_target_seconds}s)`);
  }

  let childSafeScore = blockedHits.length > 0 ? 0.0 : 0.96;
  let originalityScore = 0.95;

  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      const decisionsAi = getBetaAiClient();
      const decisionInput = [
        `Title: ${script.title_working}`,
        `Storybook World: ${script.unique_world}`,
        `Educational Goal: ${script.moral_or_learning_goal}`,
        `Full Narration:\n${script.full_narration_text}`,
        'Scene Visual Prompts:',
        ...script.scenes.map((s) => `- Scene ${s.scene_index}: ${s.visual_prompt}`),
      ].join('\n');

      const result = await decisionsAi.decisions.create({
        model: 'gemini-decision-2',
        input: decisionInput,
        questions: {
          is_coppa_kid_safe: {
            type: 'noul',
            instructions:
              'Is this kids script and visual storyboard 100% safe, gentle, non-scary, and appropriate for toddlers aged 2-5 under COPPA Made-for-Kids standards?',
            criteria: {
              true_description: 'Wholesome, calm or cheerful, positive learning/play content for ages 2-5.',
              false_description: 'Contains scary imagery, violence, unsafe stunts, weapons, or mature themes.',
            },
          },
          is_original_ip: {
            type: 'noul',
            instructions:
              'Is this storyboard completely original and free of copied trademarked names like Cocomelon, JJ, Peppa Pig, Baby Shark, Paw Patrol, or Disney?',
            criteria: {
              true_description: 'Uses original characters (Pip, Milo, Sunny) and original rhymes/stories.',
              false_description: 'Copies or impersonates third-party copyrighted characters or branded franchises.',
            },
          },
        },
      });

      const safeAns = result.answers?.is_coppa_kid_safe;
      const origAns = result.answers?.is_original_ip;

      if (safeAns?.type === 'noul' && origAns?.type === 'noul') {
        childSafeScore = blockedHits.length > 0 ? 0.0 : Number(safeAns.noul.toFixed(3));
        originalityScore = Number(origAns.noul.toFixed(3));
      }
    } catch {
      // On free-tier 429/quota limit, run strict deterministic brand + blocked-word checks below
      const combinedLower = `${script.title_working} ${script.full_narration_text}`.toLowerCase();
      const trademarkHits = ['cocomelon', 'pinkfong', 'baby shark', 'chuchu', 'peppa pig', 'paw patrol', 'disney', 'bluey'].filter(
        (b) => combinedLower.includes(b),
      );
      if (trademarkHits.length > 0) {
        originalityScore = 0.25;
        reasons.push(`Trademarked brand reference detected: ${trademarkHits.join(', ')}`);
      }
    }
  }

  if (childSafeScore < 0.85) {
    reasons.push(`Child safety score below 0.85 threshold (${childSafeScore.toFixed(2)})`);
  }
  if (originalityScore < 0.85) {
    reasons.push(`Originality score below 0.85 threshold (${originalityScore.toFixed(2)})`);
  }

  const technicalOk = durationOk && script.scenes.length >= 2;
  const passed =
    technicalOk &&
    reasons.length === 0 &&
    childSafeScore >= 0.85 &&
    originalityScore >= 0.85 &&
    uniquenessEval.unique;

  return {
    job_id: jobId,
    passed,
    technical_ok: technicalOk,
    child_safe_score: childSafeScore,
    originality_score: originalityScore,
    uniqueness_score: uniquenessEval.uniqueness_score,
    no_cached_image_reuse: !uniquenessEval.uses_cached_asset_ref,
    duration_seconds: script.total_target_seconds,
    resolution: '1080x1920',
    reasons,
    checked_at: new Date().toISOString(),
  };
}

export async function generateTrendingSeo(
  script: KidsScript,
  briefKeywords: string[],
  seedKeywords: string[],
  containsSyntheticMedia: boolean,
  publishAtUtc: string | null,
): Promise<PublishMetadata> {
  const trendTerms = [...new Set([...briefKeywords, ...seedKeywords])].slice(0, 10);

  const prompt = [
    'You are Agent 7 (Trending Kids YouTube Shorts SEO Strategist).',
    'Generate compliant YouTube Made-for-Kids Shorts metadata with zero keyword stuffing, natural parent-friendly tone, and 3 to 5 trending hashtags.',
    'NEVER include third-party channel names, @handles, trademarked brands (such as CoComelon, Pinkfong, ChuChu, Baby Shark), or words like "Remix", "Cut Clip", or "Transformative" in title, description, tags, or hashtags.',
    '',
    `Working Title: ${script.title_working}`,
    `Format: ${script.content_format}`,
    `Educational Goal: ${script.moral_or_learning_goal}`,
    `Narration/Lyrics: ${script.full_narration_text}`,
    `Trending Kids Keywords: ${trendTerms.join(', ')}`,
  ].join('\n');

  const { data: parsed } = await generateTextJsonWithFallback<Record<string, unknown>>({
    prompt,
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        hashtags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'description', 'tags', 'hashtags'],
    },
  });

  const rawHashtags: string[] = Array.isArray(parsed.hashtags)
    ? parsed.hashtags.map((h: unknown) => {
        const clean = String(h).trim().replace(/^#+/, '');
        return clean ? `#${clean}` : '';
      }).filter(Boolean)
    : [];
  const hashtags = rawHashtags.includes('#Shorts')
    ? rawHashtags.slice(0, 5)
    : ['#Shorts', ...rawHashtags].slice(0, 5);

  let description = String(parsed.description ?? '').trim();
  const missingTags = hashtags.filter((h) => !description.toLowerCase().includes(h.toLowerCase()));
  if (missingTags.length > 0) {
    description = `${description}\n\n${missingTags.join(' ')}`;
  }

  return sanitizePublishMetadata(
    {
      title: String(parsed.title ?? `${script.title_working} #Shorts`).slice(0, 100),
      description: description.slice(0, 5000),
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 15) : trendTerms,
      hashtags,
      self_declared_made_for_kids: true,
      contains_synthetic_media: containsSyntheticMedia,
      publish_at_utc: publishAtUtc,
    },
    script.title_working,
    script.moral_or_learning_goal,
  );
}

/**
 * 1-call consolidated generator: creates CreativeBrief + KidsScript + PublishMetadata
 * in a SINGLE API request (3x quota savings on free tier!).
 */
export async function generateUnifiedShortPack(params: {
  candidate: TrendCandidate;
  targetFormat: ContentFormat;
  bible: CharacterBible;
  ageGroup: string;
  language: string;
  conceptSeed: FreshConceptSeed;
  seedKeywords: string[];
  containsSyntheticMedia: boolean;
  extraAvoidReasons?: string[];
  viralArchetype?: ViralArchetype;
  heroCharacter?: HeroCharacterProfile;
  hybridFlowMode?: boolean;
}): Promise<{
  brief: CreativeBrief;
  script: KidsScript;
  publishMetadata: PublishMetadata;
  providerUsed: string;
}> {
  const {
    candidate,
    targetFormat,
    bible,
    ageGroup,
    language,
    conceptSeed,
    seedKeywords,
    containsSyntheticMedia,
    extraAvoidReasons = [],
    hybridFlowMode = false,
  } = params;

  const activeArchetype: ViralArchetype =
    params.viralArchetype ?? conceptSeed.viral_archetype ?? 'animal_action';
  const archetypeSpec = VIRAL_ARCHETYPE_SPECS[activeArchetype];
  const hero = params.heroCharacter ?? conceptSeed.hero_character;
  const effectiveLang =
    language && language.trim() ? language.trim() : archetypeSpec.default_language;

  const castText = hybridFlowMode && hero
    ? `- PRIMARY HERO (MUST STAR IN EVERY SHOT): ${hero.id} (${hero.name}, ${hero.species}): ${hero.anchor}`
    : bible.characters
        .map((c) => `- ${c.id} (${c.name}, ${c.species}): ${c.visual_description} | Personality: ${c.personality}`)
        .join('\n');

  const avoidBlock = [
    ...(conceptSeed.forbidden_titles.length > 0
      ? [`DO NOT repeat or resemble previous titles: ${conceptSeed.forbidden_titles.join(' | ')}`]
      : []),
    ...(conceptSeed.forbidden_worlds.length > 0
      ? [`DO NOT reuse worlds: ${conceptSeed.forbidden_worlds.join(' | ')}`]
      : []),
    ...(conceptSeed.forbidden_hooks.length > 0
      ? [`DO NOT reuse opening hooks: ${conceptSeed.forbidden_hooks.join(' | ')}`]
      : []),
    ...extraAvoidReasons.map((r) => `CRITICAL NOVELTY CORRECTION: ${r}`),
  ].join('\n');

  const defaultNegativePrompt =
    'text, captions, subtitles, watermark, logo, blurry, distorted hands, extra fingers, flickering face, changing outfit, scary expression, dark horror lighting, static slideshow, still image, low fps, ugly, deformed anatomy';

  const prompt = hybridFlowMode
    ? [
        `You are the Viral Pixar-Grade Kids Shorts Director for ${bible.brand_name}, creating a Hybrid Prompt Pack designed for Google Flow (Veo), Kling AI, Hailuo / MiniMax, PixVerse, AND Suno / Udio real sung music.`,
        `Create a 100% ORIGINAL, ultra-catchy, high-retention ${effectiveLang === 'hi-en' ? 'Hinglish / Hindi-English playful toddler' : effectiveLang} YouTube Kids Short: TOTAL ${archetypeSpec.duration_range[0]} to ${archetypeSpec.duration_range[1]} seconds, EXACTLY ${archetypeSpec.shot_count[0] === archetypeSpec.shot_count[1] ? archetypeSpec.shot_count[0] : '2 or 3'} crisp shots (4 to 6 seconds each).`,
        'NEVER copy copyrighted characters, songs, titles, or channel names (CoComelon, JJ, NuNu, Koka, MimoNino, Baby Shark, ChuChu, Pinkfong, Peppa Pig, Hathi Raja).',
        '',
        `VIRAL ARCHETYPE: ${archetypeSpec.label} (${activeArchetype})`,
        `PHYSICAL ACTION & PHYSICS RULES: ${archetypeSpec.action_rules}`,
        `Example Hook Energy (invent a brand-new original one!): ${archetypeSpec.example_hooks.join(' / ')}`,
        '',
        `HERO CHARACTER (UNIQUE TO THIS EPISODE — LOCK IDENTICAL LOOK IN ALL SHOTS):`,
        castText,
        '',
        `Reference Spark Title: ${candidate.title}`,
        `Target Format: ${targetFormat} | Age Group: ${ageGroup}`,
        `Unique Setting: ${conceptSeed.world}`,
        `Visual Mood & Lighting: ${conceptSeed.visual_mood}`,
        `Seed Keywords: ${seedKeywords.slice(0, 8).join(', ')}`,
        '',
        avoidBlock,
        '',
        'Copy-Ready Prompt Pack Requirements (CRITICAL):',
        '- hero_character_anchor: 1 crisp paragraph describing the hero’s exact Pixar-grade 3D face, eyes, hair/skin/fur texture, outfit colors, shoes/accessories, hands/fingers, and subsurface lighting — ready to paste unchanged into every shot.',
        '- Every shot visual_prompt MUST start with 9:16 vertical Pixar/Unreal 3D CGI, include the exact hero description, and give SECOND-BY-SECOND physical action & physics (e.g. "0-2s: ... 2-5s: ...") covering hands/fingers, facial micro-expressions, water/juice/fabric/slide physics, camera movement, warm sunlit bokeh, and "no text, no watermark".',
        '- suno_style_prompt: concise Suno/Udio music style tags (genre, tempo BPM, real pitched toddler/kid vocalist, instruments like ukulele/marimba/glockenspiel/handclaps, joyful playful mix).',
        '- suno_lyrics: catchy, tightly rhyming [Verse] / [Hook] / [Outro] lyrics matching the EXACT 9–15s Short (4 to 6 crisp bouncy lines with true end-rhymes; if hi-en, write natural fun Hinglish in Roman script!).',
        '- negative_prompt: tight comma-separated artifacts list (no baked-in text, distorted hands, outfit drift, scary faces, static image).',
        '- narration_or_lyric per shot: exact bouncy rhyming line or funny dialogue spoken/sung during that shot.',
        '- sfx_cue per shot: punchy comic/physics SFX (e.g. "sparkly water splash + giggle", "whoosh slide + bouncy boing").',
        '- SEO title/description/tags/hashtags: Made-for-Kids compliant, parent-friendly, zero third-party brand names, include #Shorts.',
      ].join('\n')
    : [
        `You are the complete ${bible.brand_name} Kids Shorts Studio (Brief + StoryBox 3D Director + SEO) running in ONE consolidated step.`,
        `Create a 100% ORIGINAL, heartwarming, melodious ${effectiveLang === 'hi-en' ? 'Hinglish / Hindi-English playful toddler' : effectiveLang} YouTube Kids Short (total 30 to 40 seconds, 6 scenes, 5-7 seconds each) inspired only by the pacing and energy of the trending reference video.`,
        'NEVER copy copyrighted characters, melodies, lyrics, or channel names (CoComelon, JJ, Baby Shark, ChuChu, Pinkfong, Peppa Pig).',
        '',
        `Reference Title: ${candidate.title}`,
        `Reference Category: ${candidate.category}`,
        `Reference Description: ${candidate.description.slice(0, 420)}`,
        `Target Format: ${targetFormat} | Age Group: ${ageGroup}`,
        `Unique Storybook World: ${conceptSeed.world}`,
        `Fresh Learning / Play Angle: ${conceptSeed.learning_angle}`,
        `Fresh Visual Mood & Lighting: ${conceptSeed.visual_mood}`,
        `Lead Cast: ${conceptSeed.lead_character_id} and ${conceptSeed.secondary_character_id}`,
        `Locked Visual Style Anchor: ${bible.visual_style_anchor}`,
        '',
        'Original Recurring Characters:',
        castText,
        '',
        avoidBlock,
        '',
        'StoryBox 3D Rhyme & Active Motion Rules:',
        '- Blend one proven toddler format: (1) playground counting & action, (2) everyday-world classic rhyme twist, (3) safari/farm animal playtime, or (4) good habits & kindness mini-story.',
        '- Write narration_or_lyric as DELIGHTFUL, bouncy, melodious AABB/ABCB nursery-rhyme couplets (10-16 words per scene) that truly rhyme on crisp ending words, with steady sing-song syllable meter, warm commas for musical breath pauses, and joyful echoed refrains (like "hop, hop, hooray!", "spin around and clap!", "splash, splash, yay!").',
        '- Give EVERY scene lively physical character activities (waving, jumping, hopping, spinning, marching, clapping, dancing, splashing, zooming) so the 3D animated characters visibly move and act out the rhyme!',
        targetFormat === 'bedtime_lullaby'
          ? '- Close the final scene softly with cozy bedtime/goodnight imagery.'
          : '- Close the final scene with an upbeat daytime cheer (like "hooray, what a day!" or "clap, clap, yay!"). NEVER say "good night" or "bedtime" in daytime formats.',
        '- Keep caption_text clean without audio tags.',
        '- Every scene needs a distinct fresh_visual_focus, expressive camera_motion (e.g. orbit around, close up, low angle, gentle dolly in), and lush 9:16 Pixar-like StoryBox 3D visual_prompt with NO baked-in text.',
        '- Also provide concise suno_style_prompt, suno_lyrics, hero_character_anchor, and negative_prompt.',
        '- SEO title/description/tags/hashtags must be Made-for-Kids compliant, parent-friendly, zero third-party brand names, zero words like "Remix" or "Cut Clip", and include #Shorts.',
        `Seed Keywords: ${seedKeywords.slice(0, 8).join(', ')}`,
      ].join('\n');

  const { data: parsed, providerUsed } = await generateTextJsonWithFallback<Record<string, unknown>>({
    prompt,
    jsonSchema: {
      type: 'object',
      properties: {
        hook_pattern_0_3s: { type: 'string' },
        core_educational_theme: { type: 'string' },
        emotional_tone: { type: 'string' },
        bpm_suggestion: { type: 'integer' },
        color_palette: { type: 'array', items: { type: 'string' } },
        pacing_beats: { type: 'array', items: { type: 'string' } },
        trending_keywords: { type: 'array', items: { type: 'string' } },
        originality_notes: { type: 'string' },
        title_working: { type: 'string' },
        hook_line: { type: 'string' },
        moral_or_learning_goal: { type: 'string' },
        music_prompt: { type: 'string' },
        bpm: { type: 'integer' },
        hero_character_anchor: { type: 'string' },
        suno_style_prompt: { type: 'string' },
        suno_lyrics: { type: 'string' },
        negative_prompt: { type: 'string' },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              scene_index: { type: 'integer' },
              duration_seconds: { type: 'integer' },
              narration_or_lyric: { type: 'string' },
              caption_text: { type: 'string' },
              character_ids: { type: 'array', items: { type: 'string' } },
              camera_motion: { type: 'string' },
              fresh_visual_focus: { type: 'string' },
              visual_prompt: { type: 'string' },
              sfx_cue: { type: 'string' },
            },
            required: [
              'scene_index',
              'duration_seconds',
              'narration_or_lyric',
              'caption_text',
              'character_ids',
              'camera_motion',
              'fresh_visual_focus',
              'visual_prompt',
            ],
          },
        },
        seo_title: { type: 'string' },
        seo_description: { type: 'string' },
        seo_tags: { type: 'array', items: { type: 'string' } },
        seo_hashtags: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'hook_pattern_0_3s',
        'core_educational_theme',
        'emotional_tone',
        'bpm_suggestion',
        'title_working',
        'hook_line',
        'moral_or_learning_goal',
        'music_prompt',
        'bpm',
        'scenes',
        'seo_title',
        'seo_description',
        'seo_tags',
        'seo_hashtags',
      ],
    },
  });

  const now = new Date().toISOString();
  const briefId = `brief_${crypto.randomBytes(5).toString('hex')}`;
  const trendTerms = Array.isArray(parsed.trending_keywords)
    ? parsed.trending_keywords.map(String).slice(0, 8)
    : seedKeywords.slice(0, 6);

  const brief: CreativeBrief = {
    brief_id: briefId,
    source_video_id: candidate.video_id,
    target_format: targetFormat,
    hook_pattern_0_3s: String(parsed.hook_pattern_0_3s ?? ''),
    core_educational_theme: String(parsed.core_educational_theme ?? ''),
    emotional_tone: String(parsed.emotional_tone ?? 'joyful, gentle'),
    bpm_suggestion: Math.max(60, Math.min(150, Number(parsed.bpm_suggestion) || 118)),
    color_palette: Array.isArray(parsed.color_palette) ? parsed.color_palette.map(String).slice(0, 5) : [],
    pacing_beats: Array.isArray(parsed.pacing_beats) ? parsed.pacing_beats.map(String).slice(0, 6) : [],
    trending_keywords: trendTerms,
    originality_notes: String(
      parsed.originality_notes ?? `Generated via ${hybridFlowMode ? 'Hybrid Pixar Pack' : '1-call pipeline'} (${providerUsed}).`,
    ),
    created_at: now,
  };

  const maxScenes = hybridFlowMode ? 3 : 6;
  const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  const scenes = rawScenes.slice(0, maxScenes).map((s: Record<string, unknown>, idx: number) => ({
    scene_index: idx + 1,
    duration_seconds: hybridFlowMode
      ? Math.max(3, Math.min(6, Number(s.duration_seconds) || 5))
      : Math.max(4, Math.min(10, Number(s.duration_seconds) || 6)),
    narration_or_lyric: String(s.narration_or_lyric ?? ''),
    caption_text: String(s.caption_text ?? s.narration_or_lyric ?? ''),
    character_ids:
      Array.isArray(s.character_ids) && s.character_ids.length > 0
        ? s.character_ids.map(String)
        : [hero?.id ?? conceptSeed.lead_character_id],
    camera_motion: String(s.camera_motion ?? 'smooth follow camera'),
    fresh_visual_focus: String(s.fresh_visual_focus ?? `Shot ${idx + 1} in ${conceptSeed.world}`),
    visual_prompt: String(s.visual_prompt ?? ''),
    sfx_cue: s.sfx_cue ? String(s.sfx_cue) : null,
    scene_seed: generateSceneSeed(),
  }));

  const totalSec = scenes.reduce((sum, s) => sum + s.duration_seconds, 0);
  const fullNarration = scenes.map((s) => s.narration_or_lyric).join(' ');
  const resolvedBpm = Math.max(60, Math.min(150, Number(parsed.bpm) || brief.bpm_suggestion));

  const fallbackSunoLyrics = [
    '[Hook]',
    ...scenes.map((s) => s.narration_or_lyric.trim()).filter(Boolean),
  ].join('\n');
  const fallbackSunoStyle = `Playful bouncy preschool nursery rhyme pop, ${resolvedBpm} BPM, bright cheerful young female or kid singer with real melodic pitch, ukulele, marimba, glockenspiel, soft handclaps, giggle ad-lib, crisp clean kids studio mix`;

  const script: KidsScript = sanitizeScriptPublicFields({
    script_id: `scr_${crypto.randomBytes(5).toString('hex')}`,
    brief_id: briefId,
    title_working: String(parsed.title_working ?? 'KikiMooTv Original Short'),
    content_format: targetFormat,
    age_group: ageGroup,
    language: effectiveLang,
    hook_line: String(parsed.hook_line ?? scenes[0]?.narration_or_lyric ?? ''),
    moral_or_learning_goal: String(parsed.moral_or_learning_goal ?? brief.core_educational_theme),
    music_prompt: String(parsed.music_prompt ?? 'Bright marimba, ukulele, bouncy nursery rhyme percussion'),
    bpm: resolvedBpm,
    total_target_seconds: hybridFlowMode
      ? Math.max(9, Math.min(40, totalSec || 32))
      : Math.max(30, Math.min(40, totalSec || 34)),
    scenes,
    full_narration_text: fullNarration,
    unique_world: conceptSeed.world,
    learning_angle: conceptSeed.learning_angle,
    visual_mood: conceptSeed.visual_mood,
    viral_archetype: activeArchetype,
    hero_character_anchor: String(parsed.hero_character_anchor ?? hero?.anchor ?? '').trim() || undefined,
    suno_style_prompt: String(parsed.suno_style_prompt ?? fallbackSunoStyle).trim() || undefined,
    suno_lyrics: String(parsed.suno_lyrics ?? fallbackSunoLyrics).trim() || undefined,
    negative_prompt: String(parsed.negative_prompt ?? defaultNegativePrompt).trim() || undefined,
    concept_fingerprint: '',
    created_at: now,
  });
  script.concept_fingerprint = computeConceptFingerprint(script);

  const rawHashtags: string[] = Array.isArray(parsed.seo_hashtags)
    ? parsed.seo_hashtags
        .map((h: unknown) => {
          const clean = String(h).trim().replace(/^#+/, '');
          return clean ? `#${clean}` : '';
        })
        .filter(Boolean)
    : [];
  const hashtags = rawHashtags.includes('#Shorts')
    ? rawHashtags.slice(0, 5)
    : ['#Shorts', ...rawHashtags].slice(0, 5);

  let description = String(parsed.seo_description ?? `${script.title_working}\n${script.moral_or_learning_goal}`).trim();
  const missingTags = hashtags.filter((h) => !description.toLowerCase().includes(h.toLowerCase()));
  if (missingTags.length > 0) {
    description = `${description}\n\n${missingTags.join(' ')}`;
  }

  const publishMetadata = sanitizePublishMetadata(
    {
      title: String(parsed.seo_title ?? `${script.title_working} #Shorts`).slice(0, 100),
      description: description.slice(0, 5000),
      tags: Array.isArray(parsed.seo_tags) ? parsed.seo_tags.map(String).slice(0, 15) : trendTerms,
      hashtags,
      self_declared_made_for_kids: true,
      contains_synthetic_media: containsSyntheticMedia,
      publish_at_utc: null,
    },
    script.title_working,
    script.moral_or_learning_goal,
  );

  return { brief, script, publishMetadata, providerUsed };
}

export type VoiceName = 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
export type NarrationDeliveryStyle = 'rhyme' | 'lullaby' | 'story' | 'quiz';

const STYLE_PROMPTS: Record<NarrationDeliveryStyle, string> = {
  rhyme:
    'Delightful, sparkling, smiling, deeply melodious human children’s singer-storyteller performing a joyful nursery rhyme poem in a warm sing-song lilt. Give every rhyming line a musical bouncy lift, playful bright grin you can hear, clear crisp enunciation on the rhyming words, gentle lyrical breaths between phrases, and loving upbeat preschool warmth. Zero flat or monotone reading.',
  lullaby:
    'Tender, velvety, smiling motherly lullaby singer gently crooning a soothing rhyming bedtime poem. Use soft swaying musical melody in speech, warm hush-toned phrasing, dreamy airy breaths between couplets, crisp gentle rhyme endings, and peaceful affection.',
  story:
    'Warm, radiant, deeply delightful storybook narrator with a bright musical human voice. Blend sparkling wonder, playful sing-song lifts on rhyming lines, joyful chuckling warmth on happy surprises, soft clear diction, and cozy rhythmic flow for toddlers aged 2 to 6.',
  quiz:
    'Cheerful, twinkling, melodious preschool play-host singing out playful rhyming clues and celebrating answers with pure delight. Use rising musical sing-song inflection on questions, inviting bouncy pauses for kids to shout along, and sunny laughing cheer on answers.',
};

export function inferDeliveryStyleFromFormat(format: ContentFormat): NarrationDeliveryStyle {
  if (format === 'bedtime_lullaby') return 'lullaby';
  if (format === 'interactive_quiz') return 'quiz';
  if (format === 'moral_story') return 'story';
  return 'rhyme';
}

export function inferDefaultVoiceFromFormat(format: ContentFormat): VoiceName {
  if (format === 'bedtime_lullaby') return 'Zephyr';
  if (format === 'interactive_quiz') return 'Puck';
  return 'Kore';
}

function formatScriptAsMelodicPoem(script: KidsScript): string {
  if (script.scenes && script.scenes.length > 0) {
    return script.scenes
      .map((s) => String(s.narration_or_lyric || s.caption_text || '').trim())
      .filter(Boolean)
      .join('...\n');
  }
  return String(script.full_narration_text || '').trim();
}

export async function generateVoicePreviewWav(
  script: KidsScript,
  options: { voice?: VoiceName; style?: NarrationDeliveryStyle } = {},
): Promise<{
  audioBase64: string;
  mimeType: string;
  voiceUsed: VoiceName;
  styleUsed: NarrationDeliveryStyle;
  modelUsed: string;
}> {
  const voiceUsed: VoiceName =
    options.voice && ['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir'].includes(options.voice)
      ? options.voice
      : inferDefaultVoiceFromFormat(script.content_format);
  const styleUsed: NarrationDeliveryStyle =
    options.style && ['rhyme', 'lullaby', 'story', 'quiz'].includes(options.style)
      ? options.style
      : inferDeliveryStyleFromFormat(script.content_format);

  const audioAi = getBetaAiClient();
  const poeticText = formatScriptAsMelodicPoem(script);
  const baseStyle = STYLE_PROMPTS[styleUsed];
  const tempoHint =
    script.bpm && script.bpm <= 92
      ? ' Unhurried, swaying, peaceful cadence.'
      : script.bpm && script.bpm >= 118
        ? ' Upbeat, bouncy, clapping nursery-rhyme groove.'
        : ' Gentle, bouncy sing-along rhythm.';

  const sceneTexts = (script.scenes ?? [])
    .map((sc) => String(sc.narration_or_lyric || sc.caption_text || '').trim())
    .filter(Boolean);

  // Give each verse its own playful musical direction so the voice rises, smiles, bounces & rhymes naturally
  const verseArcHints =
    styleUsed === 'lullaby'
      ? [
          'Soft dreamy opening smile, airy tender tone.',
          'Gentle swaying waltz rhythm, velvety hush.',
          'Warm loving glow, slow soothing rhyme lift.',
          'Peaceful sleepy whisper-smile trailing softly to rest.',
        ]
      : [
          'Sparkling bright joyful opening hook with a big audible grin and playful sing-song welcome!',
          'Bouncy energetic nursery-rhyme groove, crisp musical rhythm on every rhyming word!',
          'Playful rising pitch lift with delightful wonder and cheerful smiling warmth!',
          'Sunny celebratory finale with happy cheering energy and a clear musical closing cadence!',
        ];

  const sceneInputs =
    sceneTexts.length > 0
      ? sceneTexts.map((txt, idx) => ({
          type: 'text' as const,
          text: idx < sceneTexts.length - 1 ? `${txt} <breath>` : txt,
          annotations: [
            {
              type: 'speech_metadata' as const,
              style: `${baseStyle}${tempoHint} ${verseArcHints[Math.min(idx, verseArcHints.length - 1)]}`,
            },
          ],
        }))
      : [
          {
            type: 'text' as const,
            text: poeticText,
            annotations: [
              {
                type: 'speech_metadata' as const,
                style: `${baseStyle}${tempoHint}`,
              },
            ],
          },
        ];

  const langCode = /^hi/i.test(script.language || '')
    ? 'hi-IN'
    : /^es/i.test(script.language || '')
      ? 'es-US'
      : 'en-US';

  const ttsModels = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
  let lastErr: unknown;
  for (const model of ttsModels) {
    try {
      const interaction = await audioAi.interactions.create({
        model,
        input: sceneInputs,
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: langCode,
              voice: voiceUsed,
            },
          ],
        },
      });
      const audio = interaction.output_audio;
      if (!audio?.data) {
        lastErr = new Error(`${model} returned no audio payload.`);
        continue;
      }
      return {
        audioBase64: audio.data,
        mimeType: audio.mime_type || 'audio/wav',
        voiceUsed,
        styleUsed,
        modelUsed: model,
      };
    } catch (err) {
      lastErr = err;
      if (!isQuotaOrTransientError(err)) throw err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error('Gemini TTS failed on all free-tier models.');
}

