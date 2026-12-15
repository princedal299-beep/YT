import crypto from 'node:crypto';
import type { KidsScript, ProductionJob } from './types.ts';

export interface FreshConceptSeed {
  world: string;
  learning_angle: string;
  visual_mood: string;
  lead_character_id: string;
  secondary_character_id: string;
  forbidden_titles: string[];
  forbidden_worlds: string[];
  forbidden_hooks: string[];
  nonce: string;
}

export interface UniquenessEvaluation {
  unique: boolean;
  uniqueness_score: number;
  max_similarity: number;
  closest_job_title: string | null;
  uses_cached_asset_ref: boolean;
  reasons: string[];
}

export const STORYBOOK_WORLDS: string[] = [
  'Sunlit Apple Orchard with Wooden Tree Bridges',
  'Fluffy Cloud Bakery Floating Above Pastel Hills',
  'Rainbow Glass Submarine in a Friendly Coral Reef',
  'Starlight Treehouse Observatory with Paper Lanterns',
  'Musical Tidepool Cove with Singing Seashells',
  'Cozy Living-Room Blanket Fort with Glow-in-the-Dark Stars',
  'Whispering Bamboo Stream Garden with Origami Boats',
  'Firefly Lavender Meadow at Golden Sunset',
  'Clockwork Wooden Toy Workshop with Spinning Gears',
  'Pastel Snow Globe Village with Warm Cocoa Stands',
  'Hot-Air Balloon Harbor Above Patchwork Farmlands',
  'Rainbow Wooden Train Station in Rolling Daisy Valleys',
  'Glass Butterfly Conservatory with Giant Sunflowers',
  'Moonbeam Pillow Castle with Bouncy Cloud Trampolines',
  'Sunny Farmers Market with Colorful Fruit Stalls',
  'Puddle-Splash Rainy Courtyard with Bright Yellow Umbrellas',
];

const LEARNING_ANGLES: string[] = [
  'Playful counting 1 to 5 with surprise musical reveals',
  'Primary color mixing magic creating new bright shades',
  'Gentle turn-taking and sharing with a friend',
  'Animal sound call-and-response rhythm game',
  'Big vs. small and fast vs. slow opposites adventure',
  'Hidden shape treasure hunt (circle, star, triangle, square)',
  'Happy tidy-up and bedtime wind-down routine',
  'Healthy habits: brushing teeth, washing hands, eating fruit',
  'Weather wonder: sunny, breezy, rainy, and rainbow skies',
  'Kind helper mission cheering up a shy forest friend',
  'Discovering xylophone, drum, and ukulele beats',
  'Naming feelings: happy, curious, sleepy, proud',
];

const VISUAL_MOODS: string[] = [
  'Morning dew sunlight with soft sky-blue and buttercup-yellow highlights',
  'Warm golden-hour storybook glow with peach, coral, and honey tones',
  'Crisp mint-green and berry-pink spring picnic illumination',
  'Cozy twilight lavender and warm lantern gold atmosphere',
  'Vibrant tropical sorbet daylight with sparkling water reflections',
  'Soft pastel watercolor-inspired 3D clay bounce lighting',
  'Fresh after-rain rainbow shimmer with glossy dewdrop textures',
  'Gentle sunlit nursery studio bounce with warm birchwood accents',
];

const CHARACTER_IDS = ['pip_panda', 'milo_elephant', 'sunny_star'];

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2);
}

function makeBigrams(tokens: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i += 1) {
    out.add(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function buildFreshConceptSeed(
  existingJobs: ProductionJob[],
  characterIds: string[] = CHARACTER_IDS,
): FreshConceptSeed {
  const recentJobs = existingJobs.slice(0, 30);
  const recentWorlds = new Set(
    recentJobs.map((j) => j.script?.unique_world?.toLowerCase()).filter(Boolean),
  );
  const recentAngles = new Set(
    recentJobs.map((j) => j.script?.learning_angle?.toLowerCase()).filter(Boolean),
  );
  const recentMoods = new Set(
    recentJobs.map((j) => j.script?.visual_mood?.toLowerCase()).filter(Boolean),
  );

  const unusedWorlds = STORYBOOK_WORLDS.filter((w) => !recentWorlds.has(w.toLowerCase()));
  const worldPool = unusedWorlds.length > 0 ? unusedWorlds : STORYBOOK_WORLDS;
  const world = worldPool[crypto.randomInt(worldPool.length)];

  const unusedAngles = LEARNING_ANGLES.filter((a) => !recentAngles.has(a.toLowerCase()));
  const anglePool = unusedAngles.length > 0 ? unusedAngles : LEARNING_ANGLES;
  const learning_angle = anglePool[crypto.randomInt(anglePool.length)];

  const unusedMoods = VISUAL_MOODS.filter((m) => !recentMoods.has(m.toLowerCase()));
  const moodPool = unusedMoods.length > 0 ? unusedMoods : VISUAL_MOODS;
  const visual_mood = moodPool[crypto.randomInt(moodPool.length)];

  const cast = characterIds.length > 0 ? characterIds : CHARACTER_IDS;
  const leadIdx = existingJobs.length % cast.length;
  const secondIdx = (leadIdx + 1) % cast.length;

  return {
    world,
    learning_angle,
    visual_mood,
    lead_character_id: cast[leadIdx],
    secondary_character_id: cast[secondIdx],
    forbidden_titles: recentJobs
      .map((j) => j.script?.title_working)
      .filter((t): t is string => Boolean(t))
      .slice(0, 15),
    forbidden_worlds: recentJobs
      .map((j) => j.script?.unique_world)
      .filter((w): w is string => Boolean(w))
      .slice(0, 10),
    forbidden_hooks: recentJobs
      .map((j) => j.script?.hook_line)
      .filter((h): h is string => Boolean(h))
      .slice(0, 10),
    nonce: crypto.randomBytes(4).toString('hex'),
  };
}

export function computeConceptFingerprint(script: KidsScript): string {
  const basis = [
    script.title_working.toLowerCase().trim(),
    (script.unique_world ?? '').toLowerCase().trim(),
    script.full_narration_text.toLowerCase().trim(),
  ].join('|');
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

export function generateSceneSeed(): number {
  return crypto.randomInt(100_000, 999_999_999);
}

export function evaluateConceptUniqueness(
  script: KidsScript,
  existingJobs: ProductionJob[],
  maxAllowedSimilarity = 0.35,
): UniquenessEvaluation {
  const reasons: string[] = [];

  // 1. Ensure no cached static asset paths are referenced inside scene visual prompts
  const allPrompts = script.scenes.map((s) => s.visual_prompt).join(' ').toLowerCase();
  const usesCachedAssetRef =
    allPrompts.includes('src/assets/images') ||
    allPrompts.includes('char_pip_panda_') ||
    allPrompts.includes('char_milo_elephant_') ||
    allPrompts.includes('char_sunny_star_');

  if (usesCachedAssetRef) {
    reasons.push('Scene prompt references a cached static portrait instead of fresh unique visuals.');
  }

  // 2. Ensure internal scenes within the same Short are visually distinct from one another
  for (let i = 0; i < script.scenes.length; i += 1) {
    for (let j = i + 1; j < script.scenes.length; j += 1) {
      const sim = jaccard(
        new Set(tokenize(script.scenes[i].visual_prompt)),
        new Set(tokenize(script.scenes[j].visual_prompt)),
      );
      if (sim > 0.88) {
        reasons.push(
          `Scene ${script.scenes[i].scene_index} and Scene ${script.scenes[j].scene_index} visual prompts are too repetitive.`,
        );
      }
    }
  }

  // 3. Compare title, narration, and scene visuals against the last 50 produced Shorts
  const newTokens = new Set(
    tokenize(`${script.title_working} ${script.moral_or_learning_goal} ${script.full_narration_text}`),
  );
  const newBigrams = makeBigrams(tokenize(script.full_narration_text));
  const newTitleNorm = script.title_working.toLowerCase().trim();

  let maxSimilarity = 0;
  let closestJobTitle: string | null = null;

  for (const prev of existingJobs.slice(0, 50)) {
    if (!prev.script || prev.script.script_id === script.script_id) continue;
    const prevTitleNorm = prev.script.title_working.toLowerCase().trim();
    if (prevTitleNorm === newTitleNorm) {
      maxSimilarity = 1.0;
      closestJobTitle = prev.script.title_working;
      reasons.push(`Title duplicates an earlier Short: "${prev.script.title_working}".`);
      break;
    }

    const prevTokens = new Set(
      tokenize(
        `${prev.script.title_working} ${prev.script.moral_or_learning_goal} ${prev.script.full_narration_text}`,
      ),
    );
    const prevBigrams = makeBigrams(tokenize(prev.script.full_narration_text));

    const tokenSim = jaccard(newTokens, prevTokens);
    const bigramSim = jaccard(newBigrams, prevBigrams);
    const combinedSim = Number((tokenSim * 0.65 + bigramSim * 0.35).toFixed(3));

    if (combinedSim > maxSimilarity) {
      maxSimilarity = combinedSim;
      closestJobTitle = prev.script.title_working;
    }
  }

  if (maxSimilarity > maxAllowedSimilarity) {
    reasons.push(
      `Concept overlap ${(maxSimilarity * 100).toFixed(0)}% with "${closestJobTitle}" exceeds ${(maxAllowedSimilarity * 100).toFixed(0)}% novelty limit.`,
    );
  }

  const uniquenessScore = Number(Math.max(0, Math.min(1, 1 - maxSimilarity)).toFixed(3));
  const unique = reasons.length === 0 && !usesCachedAssetRef && maxSimilarity <= maxAllowedSimilarity;

  return {
    unique,
    uniqueness_score: uniquenessScore,
    max_similarity: maxSimilarity,
    closest_job_title: closestJobTitle,
    uses_cached_asset_ref: usesCachedAssetRef,
    reasons,
  };
}
