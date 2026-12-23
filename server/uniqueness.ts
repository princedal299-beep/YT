import crypto from 'node:crypto';
import type { KidsScript, ProductionJob, ViralArchetype } from './types.ts';

export interface ViralArchetypeSpec {
  id: ViralArchetype;
  label: string;
  duration_range: [number, number];
  shot_count: [number, number];
  default_language: 'en' | 'hi-en';
  action_rules: string;
  example_hooks: string[];
}

export interface HeroCharacterProfile {
  id: string;
  name: string;
  species: string;
  archetypes: ViralArchetype[];
  anchor: string;
}

export interface FreshConceptSeed {
  world: string;
  learning_angle: string;
  visual_mood: string;
  lead_character_id: string;
  secondary_character_id: string;
  viral_archetype?: ViralArchetype;
  archetype_id?: string;
  archetype_label?: string;
  archetype_notes?: string;
  hero_character?: HeroCharacterProfile;
  forbidden_titles: string[];
  forbidden_worlds: string[];
  forbidden_hooks: string[];
  nonce: string;
}

export interface LiveViralArchetypeSpec {
  id: string;
  label: string;
  style_notes: string;
  sample_characters: string[];
  preferred_format: 'nursery_rhyme' | 'moral_story' | 'interactive_quiz' | 'bedtime_lullaby';
}

export const VIRAL_ARCHETYPES: LiveViralArchetypeSpec[] = [
  {
    id: 'talking_food_comedy',
    label: 'Talking 3D Food & Veggie Comedy',
    style_notes:
      'Photorealistic Pixar-3D talking fruits/veggies with expressive faces, sunglasses/props, and funny first-person rhyming lines + healthy tip for kids.',
    sample_characters: ['golu_carrot', 'cheeku_cucumber', 'tinku_tomato', 'raju_mango'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'good_habits_song',
    label: 'Good Habits Melodic Kids Song',
    style_notes:
      'Warm Pixar-3D child doing everyday healthy habits (washing water bottle, brushing teeth, soapy handwash, tidying toys) with true sing-along AABB nursery rhyme lyrics.',
    sample_characters: ['tara_toddler', 'chintu_toddler'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'playground_counting',
    label: '3D Playground Action & Counting Chant',
    style_notes:
      'Energetic 3D toddler climbing rainbow slide, hopping puddles, or bouncing on trampoline—sparse punchy 1-2-3-4-5 counting chant + Ready, steady, GO!',
    sample_characters: ['chintu_toddler', 'laddoo_boy', 'mimi_bunny'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'manners_slapstick',
    label: 'Cute Manners & Rescue Micro-Skit',
    style_notes:
      'Playful 3D plush animal (bear/bunny) makes a funny oopsie (drops wrapper/spills blocks) and a helpful kid teaches kindness cleanly with short 2-5 word character reactions.',
    sample_characters: ['bruno_bear', 'tara_toddler'],
    preferred_format: 'moral_story',
  },
  {
    id: 'animal_loop_comedy',
    label: 'Funny Animal Slapstick & Catchphrase Loop',
    style_notes:
      'Cute 3D animal in quirky gear (baby elephant in headphones spilling juice, cheeky monkey juggling bananas) with a catchy rhythmic loop rhyme.',
    sample_characters: ['bittu_elephant', 'coco_monkey', 'dino_rexy'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'vehicle_rescue_rhyme',
    label: 'Friendly Vehicle & Town Helper Rhyme',
    style_notes:
      'Smiling 3D fire truck, yellow school bus, or steam train helping friends around a sunny pastel town with bouncy rhythmic chorus.',
    sample_characters: ['momo_puppy', 'chintu_toddler', 'rusty_fox'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'dino_safari_discovery',
    label: 'Baby Dino & Jungle Color/Size Rhyme',
    style_notes:
      'Cute baby dinosaur and jungle buddies learning bright colors, big vs small, or animal sounds with energetic rhyme pairs.',
    sample_characters: ['dino_rexy', 'kiki_parrot', 'coco_monkey'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'ocean_bubble_song',
    label: 'Underwater Coral & Bubble Song',
    style_notes:
      'Glowing underwater reef with a friendly duckling, baby elephant, and singing seashells counting colorful bubbles.',
    sample_characters: ['piko_duckling', 'bittu_elephant', 'poppy_ladybug'],
    preferred_format: 'nursery_rhyme',
  },
  {
    id: 'guess_sound_quiz',
    label: 'Guess-the-Sound & Color Interactive Quiz',
    style_notes:
      'Playful 3-2-1 countdown guessing game where kids guess mystery animal sounds, fruits, or shapes before the big cheerful reveal.',
    sample_characters: ['fizz_apple', 'mimi_bunny', 'nani_owl'],
    preferred_format: 'interactive_quiz',
  },
  {
    id: 'starlight_lullaby',
    label: 'Cozy Bedtime & Moonbeam Lullaby',
    style_notes:
      'Gentle twilight bedroom or floating cloud cradle where sleepy friends yawn, count glowing stars, and drift off to a soft sung melody.',
    sample_characters: ['nani_owl', 'sunny_panda', 'mimi_bunny'],
    preferred_format: 'bedtime_lullaby',
  },
];

export const VIRAL_ARCHETYPE_SPECS: Record<ViralArchetype, ViralArchetypeSpec> = {
  talking_veggie: {
    id: 'talking_veggie',
    label: 'Talking Veggie Comedy',
    duration_range: [10, 15],
    shot_count: [2, 3],
    default_language: 'hi-en',
    action_rules:
      'Close-up expressive 3D talking fruit or vegetable character in a cozy funny prop outfit (bathrobe, towel, apron, cap) gesturing with tiny animated hands, eyebrow raises, lip-sync grin, comic side-eye, and playful punchline wiggle.',
    example_hooks: [
      'Arre suno ji, main hoon fresh crunchy Golu Gajar!',
      'Wait a minute! Who forgot to peel me before lunch?',
    ],
  },
  slide_counting: {
    id: 'slide_counting',
    label: 'Slide Counting 1-2-3',
    duration_range: [9, 14],
    shot_count: [2, 3],
    default_language: 'en',
    action_rules:
      'Full 3D toddler or kid character physically climbing colorful ladder steps with real foot placement, pausing at the top with a big grin, waving, and sliding fast down a curvy rainbow slide with wind-blown hair, outstretched arms, and bouncy splash-mat landing while counting 1-2-3.',
    example_hooks: [
      'One, two, three — whoosh down the rainbow slide with me!',
      'Climb up high, shout hooray, count the steps and slide away!',
    ],
  },
  good_habit: {
    id: 'good_habit',
    label: 'Good Habit Mini-Story',
    duration_range: [10, 15],
    shot_count: [2, 3],
    default_language: 'en',
    action_rules:
      'Clear oops-to-fix everyday habit action with realistic hand physics: rinsing a bottle under shimmering running faucet water with soap bubbles, or noticing a dropped snack wrapper, bending down to pick it up, walking over, flipping open a smiling bin lid, dropping it inside, and doing a proud clapping cheer.',
    example_hooks: [
      'Oops! Wrapper on the grass — let us toss it in the bin fast!',
      'Rinse, scrub, sparkle bright — clean water bottle feels so right!',
    ],
  },
  oops_comedy: {
    id: 'oops_comedy',
    label: 'Oops! Spill Comedy',
    duration_range: [9, 13],
    shot_count: [2, 3],
    default_language: 'en',
    action_rules:
      'Setup of joyful anticipation (sipping colorful juice through a curly straw, balancing a wobbly cupcake, blowing a giant bubble), sudden hilarious micro-surprise physics (wobble, tilt, bright liquid splash droplets, widening shocked cartoon eyes, hands on cheeks), and a cute laughing giggle recovery beat.',
    example_hooks: [
      'Sip, sip, yummy juice — oh no, whoa, splash! Gir gaya!',
      'Steady, steady, hold it tight — oops! Big giggle splash tonight!',
    ],
  },
  animal_action: {
    id: 'animal_action',
    label: 'Animal Action Adventure',
    duration_range: [9, 14],
    shot_count: [2, 3],
    default_language: 'en',
    action_rules:
      'Lively adorable baby animal actively performing kinetic play in a vibrant sunlit setting: puddle stomping with real water rings, rhythmic bouncing, peek-a-boo behind leaves, flapping wings, ear wiggling, happy spinning, and clapping paws toward camera.',
    example_hooks: [
      'Hop, hop, splash! Little ducky dances in the sunny rain!',
      'Peek-a-boo, who is peeking through? Jump and giggle just like you!',
    ],
  },
};

export const VIRAL_ARCHETYPE_LIST: ViralArchetype[] = [
  'talking_veggie',
  'slide_counting',
  'good_habit',
  'oops_comedy',
  'animal_action',
];

export function pickHeroForLiveArchetype(
  existingJobs: ProductionJob[],
  liveArchetypeId: string,
): HeroCharacterProfile {
  const liveSpec = VIRAL_ARCHETYPES.find((a) => a.id === liveArchetypeId);
  const preferredIds = liveSpec?.sample_characters ?? [];
  const preferredPool = UNIQUE_HERO_CAST.filter((h) => preferredIds.includes(h.id));
  const recentAnchors = existingJobs
    .slice(0, 12)
    .map((j) => (j.script?.hero_character_anchor ?? '').toLowerCase())
    .join(' | ');
  const freshPreferred = preferredPool.filter(
    (h) => !recentAnchors.includes(`named ${h.name.toLowerCase()}`),
  );
  if (freshPreferred.length > 0) return freshPreferred[existingJobs.length % freshPreferred.length];
  const freshAny = UNIQUE_HERO_CAST.filter(
    (h) => !recentAnchors.includes(`named ${h.name.toLowerCase()}`),
  );
  const pool = freshAny.length > 0 ? freshAny : preferredPool.length > 0 ? preferredPool : UNIQUE_HERO_CAST;
  return pool[existingJobs.length % pool.length];
}

export const UNIQUE_HERO_CAST: HeroCharacterProfile[] = [
  {
    id: 'golu_carrot',
    name: 'Golu Carrot',
    species: 'Talking Carrot',
    archetypes: ['talking_veggie'],
    anchor:
      'Pixar-style 3D cute plump orange carrot character named Golu with leafy green tufted hair, oversized glossy brown cartoon eyes, thick expressive eyebrows, tiny orange arms and five-finger hands, cozy sky-blue terrycloth bathrobe loosely tied at the waist, soft subsurface scattering on dimpled carrot skin, warm studio rim light, 9:16 vertical framing, no text.',
  },
  {
    id: 'cheeku_cucumber',
    name: 'Cheeku Cucumber',
    species: 'Talking Cucumber',
    archetypes: ['talking_veggie'],
    anchor:
      'Pixar-style 3D cheerful glossy green cucumber character named Cheeku with subtle bumped veggie texture, tiny round golden glasses, fluffy white spa headband, expressive smiling mouth and rosy cheeks, animated little arms gesturing comedically, warm sunlit bathroom-chair backdrop, subsurface scattering, ultra-detailed CGI, 9:16 vertical, no text.',
  },
  {
    id: 'tinku_tomato',
    name: 'Tinku Tomato',
    species: 'Talking Tomato',
    archetypes: ['talking_veggie'],
    anchor:
      'Pixar-style 3D round shiny red tomato character named Tinku with a perky green calyx hat, big sparkling hazel eyes, expressive animated eyebrows, plump tiny hands, striped mini chef apron, dewdrops glistening on glossy tomato skin, cozy sunlit kitchen counter bokeh, Unreal/Pixar subsurface lighting, 9:16 vertical, no text.',
  },
  {
    id: 'raju_mango',
    name: 'Raju Mango',
    species: 'Talking Mango',
    archetypes: ['talking_veggie'],
    anchor:
      'Pixar-style 3D golden-yellow plump Alphonso mango character named Raju with a tiny curled green leaf on top, big laughing cartoon eyes, cheeky raised brow, vibrant tiny sunglasses pushed onto forehead, colorful kurta vest, soft velvety fruit skin with warm golden-hour rim light, 9:16 vertical, no text.',
  },
  {
    id: 'fizz_apple',
    name: 'Fizz Apple',
    species: 'Talking Apple',
    archetypes: ['talking_veggie', 'good_habit'],
    anchor:
      'Pixar-style 3D crisp ruby-red smiling apple character named Fizz with a bouncy stem and bright leaf, starry big expressive eyes, rosy cheeks, cute red sneakers, tiny articulated hands, soft sunlit picnic table background, crisp subsurface specular highlights, 9:16 vertical, no text.',
  },
  {
    id: 'chintu_toddler',
    name: 'Chintu',
    species: 'Toddler Boy',
    archetypes: ['slide_counting', 'good_habit'],
    anchor:
      'Pixar-style 3D joyful 3-year-old Indian toddler boy named Chintu with soft tousled dark curls, big twinkling warm brown eyes, round dimpled cheeks, bright sunshine-yellow t-shirt, denim dungaree shorts, red velcro sneakers, realistic tiny five-finger hands, warm morning sunlight, soft fabric weave detail, 9:16 vertical, no text.',
  },
  {
    id: 'tara_toddler',
    name: 'Tara',
    species: 'Toddler Girl',
    archetypes: ['good_habit', 'slide_counting'],
    anchor:
      'Pixar-style 3D cheerful 3-year-old girl named Tara with twin bouncy pigtails tied with coral ribbons, big expressive sparkling eyes, sunny smile, mint-green polo tee, peach pleated shorts, white sneakers, natural tiny hands with crisp finger motion, sunlit tiled kitchen or park lighting, Pixar subsurface skin glow, 9:16 vertical, no text.',
  },
  {
    id: 'laddoo_boy',
    name: 'Laddoo',
    species: 'Toddler Boy',
    archetypes: ['slide_counting', 'oops_comedy'],
    anchor:
      'Pixar-style 3D chubby smiling 3-year-old toddler boy named Laddoo with a cute tuft of wavy hair, giant curious hazel eyes, sky-blue striped romper, orange rain boots, expressive bouncy eyebrows, detailed knitted cotton texture, soft daylight bounce, 9:16 vertical, no text.',
  },
  {
    id: 'bruno_bear',
    name: 'Bruno Plush Bear',
    species: 'Plush Teddy Bear',
    archetypes: ['good_habit', 'oops_comedy'],
    anchor:
      'Pixar-style 3D lovable honey-brown fluffy plush teddy bear named Bruno with stitched button nose, warm amber eyes, soft velvety fur strands catching sunlight, bright teal scarf, animated stubby paws, gentle storybook park lighting, ultra-tactile plush CGI, 9:16 vertical, no text.',
  },
  {
    id: 'bittu_elephant',
    name: 'Bittu Elephant',
    species: 'Baby Elephant',
    archetypes: ['oops_comedy', 'animal_action'],
    anchor:
      'Pixar-style 3D adorable chubby baby lavender-grey elephant named Bittu with oversized floppy pink-lined ears, expressive curved trunk, sparkling big cartoon eyes, pastel yellow chunky headphones resting around ears, mint-green striped shorts, soft velvet skin texture, sunlit cozy kitchen table glow, 9:16 vertical, no text.',
  },
  {
    id: 'piko_duckling',
    name: 'Piko Duckling',
    species: 'Baby Duckling',
    archetypes: ['animal_action', 'oops_comedy'],
    anchor:
      'Pixar-style 3D fluffy buttercup-yellow baby duckling named Piko with soft feathery tuft on head, glossy bright orange bill, huge joyful dark eyes, tiny webbed feet, mini sky-blue polka-dot raincoat, sparkling water-droplet reflections, sunny courtyard daylight, 9:16 vertical, no text.',
  },
  {
    id: 'mimi_bunny',
    name: 'Mimi Bunny',
    species: 'Baby Bunny',
    archetypes: ['animal_action', 'slide_counting'],
    anchor:
      'Pixar-style 3D sweet snowy-white baby bunny named Mimi with long floppy peach-lined ears, twitching pink nose, sparkling violet-brown eyes, strawberry-pink overalls with brass buttons, ultra-soft fluffy fur shader, golden meadow rim light, 9:16 vertical, no text.',
  },
  {
    id: 'rusty_fox',
    name: 'Rusty Fox',
    species: 'Baby Fox',
    archetypes: ['animal_action', 'oops_comedy'],
    anchor:
      'Pixar-style 3D playful rust-orange baby fox named Rusty with fluffy white-tipped tail, oversized alert ears, bright amber eyes, knitted forest-green bow tie, plush fine fur detail, dappled sunlit woodland bounce lighting, 9:16 vertical, no text.',
  },
  {
    id: 'sunny_panda',
    name: 'Sunny Panda',
    species: 'Baby Panda',
    archetypes: ['animal_action', 'good_habit'],
    anchor:
      'Pixar-style 3D round cuddly baby giant panda named Sunny with velvety black-and-cream fur, giant expressive glossy eyes, tiny bright yellow bucket hat, plump articulated paws, sunlit bamboo garden bokeh, rich soft CGI lighting, 9:16 vertical, no text.',
  },
  {
    id: 'kiki_parrot',
    name: 'Kiki Parrot',
    species: 'Baby Parrot',
    archetypes: ['talking_veggie', 'animal_action'],
    anchor:
      'Pixar-style 3D vibrant emerald-and-gold baby parrot named Kiki with feathered crest tuft, shiny curved coral beak, cheeky expressive eyes, tiny turquoise bandana, detailed iridescent feather texture, sunlit tropical balcony glow, 9:16 vertical, no text.',
  },
  {
    id: 'dino_rexy',
    name: 'Rexy Dino',
    species: 'Baby Dinosaur',
    archetypes: ['slide_counting', 'animal_action'],
    anchor:
      'Pixar-style 3D adorable chubby mint-green baby T-Rex named Rexy with rounded butter-yellow belly plates, tiny soft teal dorsal bumps, oversized happy eyes, tiny clapping arms, red neckerchief, soft matte-pebbled dino skin with subsurface bounce, sunny meadow glow, 9:16 vertical, no text.',
  },
  {
    id: 'momo_puppy',
    name: 'Momo Puppy',
    species: 'Baby Puppy',
    archetypes: ['good_habit', 'oops_comedy'],
    anchor:
      'Pixar-style 3D fluffy golden-cream baby golden retriever puppy named Momo with floppy ears, glossy dark nose, joyful panting smile, big wet puppy eyes, sky-blue collar with golden bell, soft sunlit fur strands, cozy pastel living-room lighting, 9:16 vertical, no text.',
  },
  {
    id: 'coco_monkey',
    name: 'Coco Monkey',
    species: 'Baby Monkey',
    archetypes: ['oops_comedy', 'slide_counting'],
    anchor:
      'Pixar-style 3D cheeky cinnamon-brown baby monkey named Coco with curly bouncing tail, huge sparkling hazel eyes, peach rounded ears, bright orange athletic headband, soft silky fur texture, sunlit pastel playground glow, 9:16 vertical, no text.',
  },
  {
    id: 'poppy_ladybug',
    name: 'Poppy Ladybug',
    species: 'Baby Ladybug',
    archetypes: ['animal_action', 'talking_veggie'],
    anchor:
      'Pixar-style 3D adorable glossy cherry-red baby ladybug named Poppy with velvet black polka-dot shell, bouncy heart-tipped antennae, giant twinkling cartoon eyes, tiny white gloves, miniature yellow rubber boots, macro dewdrop garden sunlight, 9:16 vertical, no text.',
  },
  {
    id: 'nani_owl',
    name: 'Ollie Owl',
    species: 'Baby Owl',
    archetypes: ['good_habit', 'animal_action'],
    anchor:
      'Pixar-style 3D fluffy indigo-and-cream baby owl named Ollie with oversized round golden spectacles, feathery ear tufts, warm sparkling amber eyes, knitted lavender scarf, soft layered plumage catching twilight lantern glow, 9:16 vertical, no text.',
  },
];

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
  'Bright Pastel Playground with a Big Curvy Rainbow Slide',
  'Cheerful Neighborhood Grocery Store with Colorful Produce Aisles',
  'Golden Sunny Safari Meadow with Peek-a-Boo Acacias and Pond',
  'Clean Blossom Park with Smiling Recycling Bins and Picnic Blankets',
  'Sunny Dino Jungle Volcano Valley with Palm Trees and Glowing Gems',
  'Starry Outer Space Galaxy with Smiling Planets and Zoom Rocket',
  'Pastel Candy Land Village with Giant Rainbow Lollipops and Cupcakes',
  'Sparkling Coral Reef Lagoon with Friendly Bubbles and Submarine',
  'Cheerful Sunny Town Bus Stop with Colorful Houses and Crossing',
  'Happy Duck River Adventure with Wooden Bridges and Origami Boat',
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
  'Playground slide counting 1-2-3-4-5 with bouncy cheer pauses',
  'Everyday grocery shopping rhyme spotting fruits, colors, and numbers',
  'Safari and farm animal peek-a-boo playtime with playful sound cues',
  'Good habits mini-story: putting trash in the bin and keeping the park clean',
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

export function pickFreshViralArchetype(existingJobs: ProductionJob[]): ViralArchetype {
  const recent = existingJobs
    .slice(0, 12)
    .map((j) => j.script?.viral_archetype)
    .filter((a): a is ViralArchetype => Boolean(a));

  const lastCounts = new Map<ViralArchetype, number>();
  for (const arch of VIRAL_ARCHETYPE_LIST) lastCounts.set(arch, 0);
  for (const a of recent) {
    lastCounts.set(a, (lastCounts.get(a) ?? 0) + 1);
  }
  const minCount = Math.min(...lastCounts.values());
  const candidates = VIRAL_ARCHETYPE_LIST.filter((a) => (lastCounts.get(a) ?? 0) === minCount);
  // Avoid repeating the single most recent archetype when alternatives exist
  const filtered =
    candidates.length > 1 && recent[0] ? candidates.filter((a) => a !== recent[0]) : candidates;
  return filtered[crypto.randomInt(filtered.length)];
}

export function pickFreshHeroCharacter(
  existingJobs: ProductionJob[],
  archetype: ViralArchetype,
  preferredHeroId?: string,
): HeroCharacterProfile {
  if (preferredHeroId) {
    const found = UNIQUE_HERO_CAST.find((h) => h.id === preferredHeroId);
    if (found) return found;
  }

  const recentHeroText = existingJobs
    .slice(0, 18)
    .map((j) => {
      const anchor = j.script?.hero_character_anchor?.toLowerCase() ?? '';
      const ids = (j.script?.scenes ?? []).flatMap((s) => s.character_ids ?? []).join(' ').toLowerCase();
      return `${anchor} ${ids}`;
    })
    .join(' | ');

  const matched = UNIQUE_HERO_CAST.filter((h) => h.archetypes.includes(archetype));
  const pool = matched.length > 0 ? matched : UNIQUE_HERO_CAST;
  const fresh = pool.filter(
    (h) => !recentHeroText.includes(h.id.toLowerCase()) && !recentHeroText.includes(`named ${h.name.toLowerCase()}`),
  );
  const finalPool = fresh.length > 0 ? fresh : pool;
  return finalPool[crypto.randomInt(finalPool.length)];
}

export function buildFreshConceptSeed(
  existingJobs: ProductionJob[],
  characterIds: string[] = CHARACTER_IDS,
  options?: { viralArchetype?: ViralArchetype; preferredHeroId?: string; useViralHeroCast?: boolean },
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

  const viralArchetype = options?.viralArchetype ?? pickFreshViralArchetype(existingJobs);
  const heroCharacter = pickFreshHeroCharacter(
    existingJobs,
    viralArchetype,
    options?.preferredHeroId,
  );
  const useHero = options?.useViralHeroCast ?? Boolean(options?.viralArchetype || options?.preferredHeroId);

  const secondaryHeroPool = UNIQUE_HERO_CAST.filter((h) => h.id !== heroCharacter.id);
  const secondaryHero = secondaryHeroPool[crypto.randomInt(secondaryHeroPool.length)];

  const recentChars = new Set(
    recentJobs.slice(0, 4).flatMap((j) => (j.script?.scenes ?? []).flatMap((s) => s.character_ids ?? [])),
  );
  const unusedLiveArchetypes = VIRAL_ARCHETYPES.filter(
    (a) => !a.sample_characters.some((c) => recentChars.has(c)),
  );
  const liveArchPool = unusedLiveArchetypes.length > 0 ? unusedLiveArchetypes : VIRAL_ARCHETYPES;
  const chosenLiveArch = liveArchPool[existingJobs.length % liveArchPool.length];

  return {
    world,
    learning_angle,
    visual_mood,
    lead_character_id: useHero ? heroCharacter.id : cast[leadIdx],
    secondary_character_id: useHero ? secondaryHero.id : cast[secondIdx],
    viral_archetype: viralArchetype,
    archetype_id: chosenLiveArch.id,
    archetype_label: chosenLiveArch.label,
    archetype_notes: chosenLiveArch.style_notes,
    hero_character: heroCharacter,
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
