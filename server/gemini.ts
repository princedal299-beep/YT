import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  CharacterBible,
  ContentFormat,
  CreativeBrief,
  KidsScript,
  ProductionJob,
  PublishMetadata,
  QAReport,
  TrendCandidate,
} from './types.ts';
import {
  computeConceptFingerprint,
  evaluateConceptUniqueness,
  generateSceneSeed,
  type FreshConceptSeed,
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
  const ai = getAiClient();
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
    `Assigned Content Archetype: ${conceptSeed.archetype_label} — ${conceptSeed.archetype_notes}`,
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

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          hook_pattern_0_3s: { type: Type.STRING },
          core_educational_theme: { type: Type.STRING },
          emotional_tone: { type: Type.STRING },
          bpm_suggestion: { type: Type.INTEGER },
          color_palette: { type: Type.ARRAY, items: { type: Type.STRING } },
          pacing_beats: { type: Type.ARRAY, items: { type: Type.STRING } },
          trending_keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          originality_notes: { type: Type.STRING },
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
    },
  });

  const parsed = parseGeminiJson<Record<string, unknown>>(response.text);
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
  const ai = getAiClient();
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
    `You are Agent 3 (Kids Scriptwriter & Google Flow Storyboard Director) for ${bible.brand_name}.`,
    `Write a 100% ORIGINAL, EXCITING ${language} YouTube Kids Short script (total 22 to 36 seconds, 4 to 5 scenes, each scene 4 to 8 seconds) built specifically for fresh per-scene Google Flow 9:16 animation.`,
    '',
    `Format: ${brief.target_format}`,
    `Viral Kids Archetype: ${conceptSeed.archetype_label} — ${conceptSeed.archetype_notes}`,
    `Age Group: ${ageGroup}`,
    `Unique Storybook World (set EVERY scene in a distinct spot inside this world): ${conceptSeed.world}`,
    `Fresh Learning / Play Angle: ${conceptSeed.learning_angle}`,
    `Fresh Visual Mood & Lighting: ${conceptSeed.visual_mood}`,
    `Featured Lead Cast Rotation (DO NOT reuse recent cast—invent fresh character personalities matching the archetype!): ${conceptSeed.lead_character_id} and ${conceptSeed.secondary_character_id}`,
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
    'Strict Uniqueness, Human Rhyme & Visual Rules:',
    '- 100% original characters, fresh rhyme/story twist, and playful surprise moment so kids want to rewatch.',
    '- RHYME & SINGING LYRICS (CRITICAL): Every scene narration_or_lyric MUST be 2 to 4 short, bouncy, singable rhyming lines separated by newline (\\n) with clear end-rhymes (AABB or ABCB, 4-7 syllables per line, 10-16 words max per scene). Write in warm, natural everyday human language with contractions (let\'s, we\'re, it\'s, you\'re) and joyful musical cues (la-la-la!, yay!, wheee!, clap, clap!). NEVER write stiff storybook prose or robotic AI words like "embark", "discover", "vibrant", "delightful", "enchanted", "marvelous", "journey", or "let us observe".',
    '- Example good lyric: "One, two, three, look up high!\\nRed balloons go floating by!\\nWave hello and jump up too,\\nYay, they\'re dancing just for you!"',
    '- NEVER recycle static cached images or repeat the same camera angle/background across scenes.',
    '- Every single scene must have a distinct fresh_visual_focus (new prop, new action, new camera angle, new location detail inside the world).',
    '- Every scene visual_prompt MUST specify 9:16 vertical framing, unique environment details, lighting mood, dynamic camera motion, and NO text overlays baked into visuals.',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title_working: { type: Type.STRING },
          hook_line: { type: Type.STRING },
          moral_or_learning_goal: { type: Type.STRING },
          music_prompt: { type: Type.STRING },
          bpm: { type: Type.INTEGER },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                scene_index: { type: Type.INTEGER },
                duration_seconds: { type: Type.INTEGER },
                narration_or_lyric: { type: Type.STRING },
                caption_text: { type: Type.STRING },
                character_ids: { type: Type.ARRAY, items: { type: Type.STRING } },
                camera_motion: { type: Type.STRING },
                fresh_visual_focus: { type: Type.STRING },
                visual_prompt: { type: Type.STRING },
                sfx_cue: { type: Type.STRING },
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
    },
  });

  const parsed = parseGeminiJson<Record<string, unknown>>(response.text);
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
    total_target_seconds: Math.max(20, Math.min(30, totalSec || 24)),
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

  const durationOk = script.total_target_seconds >= 20 && script.total_target_seconds <= 58;
  if (!durationOk) {
    reasons.push(`Shorts duration out of 20-58s bounds (${script.total_target_seconds}s)`);
  }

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
    model: 'gemini-decision-1',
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

  if (safeAns?.type !== 'noul' || origAns?.type !== 'noul') {
    throw new Error('Gemini Decisions QA returned incomplete or blocked evaluation.');
  }

  const childSafeScore = blockedHits.length > 0 ? 0.0 : Number(safeAns.noul.toFixed(3));
  const originalityScore = Number(origAns.noul.toFixed(3));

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
  const ai = getAiClient();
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

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          tags: { type: Type.ARRAY, items: { type: Type.STRING } },
          hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['title', 'description', 'tags', 'hashtags'],
      },
    },
  });

  const parsed = parseGeminiJson<Record<string, unknown>>(response.text);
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

function ensureWavBase64(b64Data: string, mimeType?: string): { audioBase64: string; mimeType: string } {
  const raw = Buffer.from(b64Data, 'base64');
  if (raw.subarray(0, 4).toString('ascii') === 'RIFF') {
    return { audioBase64: b64Data, mimeType: mimeType || 'audio/wav' };
  }
  const sampleRate = 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + raw.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(raw.length, 40);
  return {
    audioBase64: Buffer.concat([header, raw]).toString('base64'),
    mimeType: 'audio/wav',
  };
}

export function formatRhymePerformanceText(script: KidsScript): string {
  const sceneLines = script.scenes
    .map((s) => String(s.narration_or_lyric ?? '').trim())
    .filter(Boolean);
  const joined = sceneLines.length > 0 ? sceneLines.join('\n') : String(script.full_narration_text ?? '').trim();
  return joined
    .replace(/\s*\|\s*/g, '\n')
    .replace(/([.!?])\s+(?=[A-Z])/g, '$1\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function getRhymeVoiceDirectorPrompt(format: ContentFormat): string {
  if (format === 'bedtime_lullaby') {
    return 'Sing-speak these bedtime rhyme lines in a soft, gentle, loving human parent voice with a slow, swaying musical lullaby melody and warm pauses between lines—never like flat reading';
  }
  if (format === 'interactive_quiz') {
    return 'Perform these playful rhyme lines like a warm, excited human preschool friend playing a singing game—bouncy musical rhythm, happy pitch lifts on questions and cheers, natural human warmth, never stiff or robotic reading';
  }
  return 'Sing-song and chant these nursery rhyme lines in a bright, warm, joyful human voice with a bouncy musical beat, playful pitch lifts on the rhyming words at the end of each line, and crisp rhythmic pauses between lines—sound like a real person singing a rhyme to a happy toddler, never like reading prose';
}

export async function generateVoicePreviewWav(script: KidsScript): Promise<{
  audioBase64: string;
  mimeType: string;
}> {
  const audioAi = getBetaAiClient();
  const formattedText = formatRhymePerformanceText(script);
  const directorPrompt = getRhymeVoiceDirectorPrompt(script.content_format);
  const voiceName = script.content_format === 'bedtime_lullaby' ? 'Zephyr' : 'Kore';

  for (const model of ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']) {
    try {
      const response = await audioAi.models.generateContent({
        model,
        contents: `${directorPrompt}:\n\n${formattedText}`,
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });
      const parts = response.candidates?.[0]?.content?.parts ?? [];
      const inline = parts.find((p) => p.inlineData?.data)?.inlineData;
      if (inline?.data) {
        return ensureWavBase64(inline.data, inline.mimeType);
      }
    } catch {
      // Fall through to next TTS model or Interactions API
    }
  }

  for (const model of ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']) {
    try {
      const interaction = await audioAi.interactions.create({
        model,
        input: [
          {
            type: 'text',
            text: formattedText,
            annotations: [
              {
                type: 'speech_metadata',
                style: directorPrompt,
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: 'en-US',
              voice: voiceName,
            },
          ],
        },
      });

      const audio = interaction.output_audio;
      if (audio?.data) {
        return ensureWavBase64(audio.data, audio.mime_type);
      }
    } catch {
      // Try next fallback model
    }
  }

  throw new Error('TTS narration model returned no audio payload.');
}
