import crypto from 'node:crypto';
import type { KidsScript, ProductionJob } from './types.ts';

export interface ViralArchetypeSpec {
  id: string;
  label: string;
  style_notes: string;
  sample_characters: string[];
  preferred_format: 'nursery_rhyme' | 'moral_story' | 'interactive_quiz' | 'bedtime_lullaby';
}

export const VIRAL_ARCHETYPES: ViralArchetypeSpec[] = [
  {
    id: 'talking_food_comedy',
    label: 'Talking 3D Food & Veggie Comedy',
    style_notes:
      'Photorealistic Pixar-3D talking fruits/veggies with expressive faces, sunglasses/props, and funny first-person rhyming lines + healthy tip for kids.',
    sample_characters: ['cool_carrot', 'spa_cucumber', 'spinach_hero', 'giggling_mango'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'good_habits_song',
    label: 'Good Habits Melodic Kids Song',
    style_notes:
      'Warm Pixar-3D child doing everyday healthy habits (washing water bottle, brushing teeth, soapy handwash, tidying toys) with true sing-along AABB nursery rhyme lyrics.',
    sample_characters: ['maya_girl', 'leo_boy'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'playground_counting',
    label: '3D Playground Action & Counting Chant',
    style_notes:
      'Energetic 3D toddler climbing rainbow slide, hopping puddles, or bouncing on trampoline—sparse punchy 1-2-3-4-5 counting chant + Ready, steady, GO!',
    sample_characters: ['leo_boy', 'maya_girl', 'hoppy_frog'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'manners_slapstick',
    label: 'Cute Manners & Rescue Micro-Skit',
    style_notes:
      'Playful 3D plush animal (bear/bunny) makes a funny oopsie (drops wrapper/spills blocks) and a helpful kid teaches kindness cleanly with short 2-5 word character reactions.',
    sample_characters: ['barnaby_bear', 'leo_boy'],
    preferred_format: 'moral_story',
  },
  {
    id: 'animal_loop_comedy',
    label: 'Funny Animal Slapstick & Catchphrase Loop',
    style_notes:
      'Cute 3D animal in quirky gear (baby elephant in headphones spilling juice, cheeky monkey juggling bananas) with a catchy rhythmic loop rhyme.',
    sample_characters: ['milo_elephant', 'bongo_monkey', 'rex_dino'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'vehicle_rescue_rhyme',
    label: 'Friendly Vehicle & Town Helper Rhyme',
    style_notes:
      'Smiling 3D fire truck, yellow school bus, or steam train helping friends around a sunny pastel town with bouncy rhythmic chorus.',
    sample_characters: ['sunny_bus', 'toot_train', 'leo_boy'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'dino_safari_discovery',
    label: 'Baby Dino & Jungle Color/Size Rhyme',
    style_notes:
      'Cute baby dinosaur and jungle buddies learning bright colors, big vs small, or animal sounds with energetic rhyme pairs.',
    sample_characters: ['rex_dino', 'bongo_monkey'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'ocean_bubble_song',
    label: 'Underwater Coral & Bubble Song',
    style_notes:
      'Glowing underwater reef with a friendly submarine, baby whale, and singing seashells counting colorful bubbles.',
    sample_characters: ['coral_sub', 'milo_elephant'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'guess_sound_quiz',
    label: 'Guess-the-Sound & Color Interactive Quiz',
    style_notes:
      'Playful 3-2-1 countdown guessing game where kids guess mystery animal sounds, fruits, or shapes before the big cheerful reveal.',
    sample_characters: ['bleep_robot', 'clover_bunny'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'starlight_lullaby',
    label: 'Cozy Bedtime & Moonbeam Lullaby',
    style_notes:
      'Gentle twilight bedroom or floating cloud cradle where sleepy friends yawn, count glowing stars, and drift off to a soft sung melody.',
    sample_characters: ['sunny_star', 'pip_panda', 'clover_bunny'],
    preferred_format: 'bedtime_lullaby',
  },
];

export interface FreshConceptSeed {
  archetype_id: string;
  archetype_label: string;
  archetype_notes: string;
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
  'Sunny Kitchen Sink with Shiny Blue Water Bottle & Bubbles',
  'Colorful Backyard Rainbow Slide & Grassy Playground',
  'Sunny Town Park with Yellow Toy Car & Recycling Bin',
  'Warm Wooden Kitchen Table with Talking Sunglasses Carrot & Juice',
  'Bright Pastel Backyard with Headphones Baby Elephant & Juice Cup',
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

const CHARACTER_IDS = [
  'cool_carrot',
  'spa_cucumber',
  'spinach_hero',
  'leo_boy',
  'maya_girl',
  'barnaby_bear',
  'milo_elephant',
  'rex_dino',
  'bongo_monkey',
  'hoppy_frog',
  'clover_bunny',
  'bleep_robot',
  'pip_panda',
  'sunny_star',
];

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
  const recentChars = new Set(
    recentJobs.slice(0, 4).flatMap((j) => (j.script?.scenes ?? []).flatMap((s) => s.character_ids ?? [])),
  );
  const recentTextBlob = recentJobs
    .slice(0, 6)
    .map((j) => `${j.script?.title_working ?? ''} ${j.script?.unique_world ?? ''}`.toLowerCase())
    .join(' ');

  const unusedArchetypes = VIRAL_ARCHETYPES.filter(
    (a) => !recentTextBlob.includes(a.id.replace(/_/g, ' ')) && !a.sample_characters.some((c) => recentChars.has(c)),
  );
  const archetypePool = unusedArchetypes.length > 0 ? unusedArchetypes : VIRAL_ARCHETYPES;
  const archetype = archetypePool[existingJobs.length % archetypePool.length];

  const unusedWorlds = STORYBOOK_WORLDS.filter((w) => !recentWorlds.has(w.toLowerCase()));
  const worldPool = unusedWorlds.length > 0 ? unusedWorlds : STORYBOOK_WORLDS;
  const world = worldPool[crypto.randomInt(worldPool.length)];

  const unusedAngles = LEARNING_ANGLES.filter((a) => !recentAngles.has(a.toLowerCase()));
  const anglePool = unusedAngles.length > 0 ? unusedAngles : LEARNING_ANGLES;
  const learning_angle = anglePool[crypto.randomInt(anglePool.length)];

  const unusedMoods = VISUAL_MOODS.filter((m) => !recentMoods.has(m.toLowerCase()));
  const moodPool = unusedMoods.length > 0 ? unusedMoods : VISUAL_MOODS;
  const visual_mood = moodPool[crypto.randomInt(moodPool.length)];

  const mergedCast = Array.from(new Set([...archetype.sample_characters, ...(characterIds.length > 0 ? characterIds : CHARACTER_IDS), ...CHARACTER_IDS]));
  const freshCast = mergedCast.filter((id) => !recentChars.has(id));
  const cast = freshCast.length >= 2 ? freshCast : mergedCast;
  const lead_character_id = cast[0];
  const secondary_character_id = cast[1] ?? cast[0];

  return {
    archetype_id: archetype.id,
    archetype_label: archetype.label,
    archetype_notes: archetype.style_notes,
    world,
    learning_angle,
    visual_mood,
    lead_character_id,
    secondary_character_id,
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
