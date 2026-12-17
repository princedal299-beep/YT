import type { KidsScript, PublishMetadata } from './types.ts';

const BLOCKED_CHANNEL_BRANDS = [
  'cocomelon',
  'moonbug',
  'pinkfong',
  'baby shark',
  'chuchu tv',
  'chuchu',
  'little baby bum',
  'super simple songs',
  'super simple',
  'nunu tv',
  'nunu-tv',
  'lulu lala',
  'lululala',
  'peppa pig',
  'paw patrol',
  'disney',
  'blippi',
  'ms rachel',
  'vlad and niki',
  'diana and roma',
  'kids diana',
  'like nastya',
  'likenastya',
  'dave and ava',
  'loo loo kids',
  'looloo kids',
  'bounce patrol',
  'mother goose club',
];

const BRAND_WORD_PATTERNS: RegExp[] = [
  ...BLOCKED_CHANNEL_BRANDS.map(
    (b) => new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'gi'),
  ),
  /\bjj\b/gi,
];

const AT_HANDLE_RE = /@[a-zA-Z0-9_.-]+/g;

const META_LEAK_PATTERNS: RegExp[] = [
  /\b(?:safe\s+)?transformative\b/gi,
  /\b(?:commentary\s+)?remix(?:ed|es|ing)?\b/gi,
  /\b(?:cut\s+clips?|clip\s+cuts?|cutted\s+clips?|kids\s+learning\s+clips?|learning\s+clips?)\b/gi,
  /\bscraped(?:\s+yt)?(?:\s+trend)?\b/gi,
  /\boriginal\s+audio\s+stripped\b/gi,
  /\bcenter[- ]cropped\b/gi,
  /\bcutting\s+(?:the\s+)?videos?\b/gi,
  /\bwatermark[- ]free\b/gi,
];

function containsBlockedBrandOrHandle(segment: string): boolean {
  if (/@[a-zA-Z0-9_.-]+/.test(segment)) return true;
  for (const re of BRAND_WORD_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(segment)) return true;
  }
  return false;
}

function stripInlineLeaks(text: string): string {
  let out = text.replace(AT_HANDLE_RE, ' ');
  for (const re of BRAND_WORD_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, ' ');
  }
  for (const re of META_LEAK_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, ' ');
  }
  return out
    .replace(/\(\s*\)/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizePublicKidsTitle(
  rawTitle: string | null | undefined,
  fallback = 'KikiMooTv Joyful Kids Song',
): string {
  let text = String(rawTitle ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/#shorts\b/gi, '')
    .trim();

  if (!text) return fallback;

  // Drop pipe- or dash-separated attribution segments that carry @handles or third-party brands
  const pipeSegments = text
    .split(/\s*\|\s*/)
    .map((part) => {
      const dashParts = part.split(/\s+[–—-]\s+/);
      const keptDash = dashParts.filter((dp) => !containsBlockedBrandOrHandle(dp));
      return keptDash.join(' - ').trim();
    })
    .filter((seg) => seg.length > 0 && !containsBlockedBrandOrHandle(seg));

  text = pipeSegments.length > 0 ? pipeSegments.join(' | ') : text;
  text = stripInlineLeaks(text)
    .replace(/\b(?:from|by|credit|source|feat\.?|ft\.?)\s*[:\-–—]?\s*$/gi, '')
    .replace(/^[|/:,\-–—\s]+|[|/:,\-–—\s]+$/g, '')
    .replace(/\s*\|\s*\|\s*/g, ' | ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text || fallback;
}

export function sanitizePublicKidsDescription(
  rawDesc: string | null | undefined,
  fallback = 'Watch, sing, and learn together with KikiMooTv!',
): string {
  const lines = String(rawDesc ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');

  const cleanedLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') {
        cleanedLines.push('');
      }
      continue;
    }

    // Preserve pure hashtag lines (filtering out blocked brand hashtags)
    if (/^(?:#[a-zA-Z0-9_]+\s*)+$/.test(trimmed)) {
      const safeTags = trimmed
        .split(/\s+/)
        .filter((tag) => !containsBlockedBrandOrHandle(tag.slice(1)) && !/remix|clipcut|cutclip/i.test(tag));
      if (safeTags.length > 0) cleanedLines.push(safeTags.join(' '));
      continue;
    }

    const segments = trimmed
      .split(/\s*\|\s*/)
      .filter((seg) => !containsBlockedBrandOrHandle(seg));
    const candidateLine = segments.length > 0 ? segments.join(' ') : trimmed;
    let cleaned = stripInlineLeaks(candidateLine)
      .replace(/^[|/:,\-–—\s]+|[|/:,\-–—\s]+$/g, '')
      .replace(/\s+([,.!?])/g, '$1')
      .trim();

    if (cleaned && !/^[#!?.,:;]+$/.test(cleaned)) {
      cleanedLines.push(cleaned);
    }
  }

  while (cleanedLines[0] === '') cleanedLines.shift();
  while (cleanedLines[cleanedLines.length - 1] === '') cleanedLines.pop();

  const nonHashtagText = cleanedLines
    .filter((l) => l && !/^(?:#[a-zA-Z0-9_]+\s*)+$/.test(l))
    .join(' ')
    .trim();

  if (!nonHashtagText) {
    const hashLines = cleanedLines.filter((l) => /^(?:#[a-zA-Z0-9_]+\s*)+$/.test(l));
    return hashLines.length > 0 ? `${fallback}\n\n${hashLines.join(' ')}` : fallback;
  }

  return cleanedLines.join('\n').slice(0, 5000);
}

export function sanitizePublicKidsTags(tags: string[] | null | undefined): string[] {
  const cleaned = (tags ?? [])
    .map((t) => stripInlineLeaks(String(t ?? '').replace(/[<>#]/g, '')).slice(0, 30))
    .filter((t) => t.length >= 2 && !containsBlockedBrandOrHandle(t));
  const unique = Array.from(new Set(cleaned));
  return unique.length > 0 ? unique.slice(0, 15) : ['kikimootv', 'kids shorts', 'kids learning'];
}

export function sanitizePublishMetadata(
  meta: PublishMetadata | null | undefined,
  fallbackTitle: string,
  fallbackGoal = 'Watch, sing, and learn together with KikiMooTv!',
): PublishMetadata {
  const cleanTitleBase = sanitizePublicKidsTitle(meta?.title ?? fallbackTitle, sanitizePublicKidsTitle(fallbackTitle));
  const title = `${cleanTitleBase.slice(0, 75)} #Shorts`.slice(0, 100);
  const safeGoal = sanitizePublicKidsDescription(fallbackGoal, 'Watch, sing, and learn together with KikiMooTv!');
  const rawHashtags = (meta?.hashtags ?? ['#Shorts', '#KikiMooTv', '#KidsLearning'])
    .map((h) => {
      const bare = String(h ?? '').trim().replace(/^#+/, '');
      if (!bare || containsBlockedBrandOrHandle(bare) || /remix|clipcut|cutclip/i.test(bare)) return '';
      return `#${bare}`;
    })
    .filter(Boolean);
  const hashtags = Array.from(
    new Set(rawHashtags.includes('#Shorts') ? rawHashtags : ['#Shorts', ...rawHashtags]),
  ).slice(0, 5);

  let description = sanitizePublicKidsDescription(meta?.description ?? safeGoal, safeGoal);
  const missingTags = hashtags.filter((h) => !description.toLowerCase().includes(h.toLowerCase()));
  if (missingTags.length > 0) {
    description = `${description}\n\n${missingTags.join(' ')}`;
  }

  return {
    title,
    description: description.slice(0, 5000),
    tags: sanitizePublicKidsTags(meta?.tags),
    hashtags,
    self_declared_made_for_kids: meta?.self_declared_made_for_kids ?? true,
    contains_synthetic_media: meta?.contains_synthetic_media ?? true,
    publish_at_utc: meta?.publish_at_utc ?? null,
  };
}

export function sanitizeScriptPublicFields(script: KidsScript): KidsScript {
  const titleWorking = sanitizePublicKidsTitle(script.title_working, 'KikiMooTv Joyful Kids Song');
  const moralGoal = sanitizePublicKidsDescription(
    script.moral_or_learning_goal,
    'Playful kids learning fun with KikiMooTv!',
  );
  const hookLine = sanitizePublicKidsDescription(script.hook_line, 'Let us sing and learn together!');
  const scenes = (script.scenes ?? []).map((sc) => ({
    ...sc,
    narration_or_lyric: sanitizePublicKidsDescription(
      sc.narration_or_lyric,
      'Let us sing and learn together on KikiMooTv!',
    ),
    caption_text: sanitizePublicKidsTitle(sc.caption_text, 'Let us learn and play!'),
  }));
  return {
    ...script,
    title_working: titleWorking,
    hook_line: hookLine,
    moral_or_learning_goal: moralGoal,
    scenes,
    full_narration_text: scenes.map((s) => s.narration_or_lyric).join(' '),
  };
}

export function hasDirtyPublicText(text: string | null | undefined): boolean {
  const val = String(text ?? '');
  if (!val) return false;
  if (containsBlockedBrandOrHandle(val)) return true;
  for (const re of META_LEAK_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(val)) return true;
  }
  return false;
}
