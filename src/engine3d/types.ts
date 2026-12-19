import type { ProductionJob } from '../types';

export type WorldTheme =
  | 'starlight'
  | 'meadow'
  | 'town'
  | 'river'
  | 'orchard'
  | 'coral'
  | 'dino_jungle'
  | 'space_cosmos'
  | 'candy_land';
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type MelodyPreset = 'twinkle' | 'bus' | 'farm' | 'boat';

export type CharacterKind =
  | 'boy'
  | 'girl'
  | 'dino'
  | 'robot'
  | 'rocket'
  | 'panda'
  | 'elephant'
  | 'star'
  | 'submarine'
  | 'bunny'
  | 'bear'
  | 'duck'
  | 'sheep'
  | 'fox'
  | 'bus'
  | 'boat';

export type ChoreographyMove =
  | 'bounce'
  | 'spin'
  | 'wave'
  | 'parade'
  | 'float'
  | 'sleep';

export type CameraPreset = 'wide' | 'hero' | 'orbit' | 'closeup' | 'low';

export interface RhymeCharacter {
  id: string;
  name: string;
  kind: CharacterKind;
  accentColor: string;
}

export interface RhymeVerse {
  id: string;
  lyric: string;
  spokenText: string;
  durationSec: number;
  choreography: ChoreographyMove;
  cameraPreset: CameraPreset;
  interactiveCue?: string;
  focusCharacterIds?: string[];
}

export interface Stage3DProject {
  id: string;
  title: string;
  subtitle: string;
  worldTheme: WorldTheme;
  timeOfDay: TimeOfDay;
  tempoBpm: number;
  melodyPreset: MelodyPreset;
  voice: 'Kore' | 'Puck' | 'Zephyr';
  characters: RhymeCharacter[];
  verses: RhymeVerse[];
}

export interface RecordedClip {
  id: string;
  title: string;
  worldTheme: WorldTheme;
  durationSec: number;
  resolution: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  createdAt: string;
}

const WORLDS_POOL: WorldTheme[] = [
  'dino_jungle',
  'candy_land',
  'space_cosmos',
  'orchard',
  'coral',
  'meadow',
  'town',
  'river',
  'starlight',
];

const HUMAN_POOL: Array<{ kind: CharacterKind; name: string; accentColor: string }> = [
  { kind: 'boy', name: 'Leo Explorer', accentColor: '#3b82f6' },
  { kind: 'girl', name: 'Maya Sunshine', accentColor: '#ec4899' },
];

const CHAR_POOL: Array<{ kind: CharacterKind; name: string; accentColor: string }> = [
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

function hashJobSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const CHOREO_CYCLE: ChoreographyMove[] = ['wave', 'bounce', 'parade', 'spin', 'float'];
const CAM_CYCLE: CameraPreset[] = ['wide', 'hero', 'orbit', 'closeup', 'low'];

export function jobToStage3DProject(job: ProductionJob): Stage3DProject {
  const script = job.script;
  const seedHash = hashJobSeed(`${job.job_id}:${script?.concept_fingerprint || job.source_video_id}`);
  // Match world & characters strictly on the video's title/world metadata (not generic scene prompts like "rainbow" or "sweet")
  const titleWorldBlob = [
    script?.title_working || '',
    script?.unique_world || '',
    job.source_title || '',
  ]
    .join(' ')
    .toLowerCase();

  let worldTheme: WorldTheme = WORLDS_POOL[seedHash % WORLDS_POOL.length] ?? 'meadow';
  let melodyPreset: MelodyPreset = (['twinkle', 'bus', 'farm', 'boat'] as MelodyPreset[])[(seedHash >>> 2) % 4] ?? 'twinkle';
  let timeOfDay: TimeOfDay = (['day', 'sunset', 'night'] as TimeOfDay[])[(seedHash >>> 4) % 3] ?? 'day';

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

  if (worldTheme === 'space_cosmos') {
    timeOfDay = 'night';
  } else if (/\b(twilight|moon|night|bedtime|starlight|lullaby|sleep)\b/.test(titleWorldBlob)) {
    timeOfDay = 'night';
  } else if (/\b(sunset|golden|evening|dusk)\b/.test(titleWorldBlob) && worldTheme !== 'coral') {
    timeOfDay = 'sunset';
  } else if (/\b(morning|daylight|sunny|sunlit|afternoon|bright)\b/.test(titleWorldBlob)) {
    timeOfDay = 'day';
  }

  // Pick 3 diverse articulated 3D characters across ALL 16 kinds (coprime step +1 avoids modulo subgroups)
  const characters: RhymeCharacter[] = [];
  const addChar = (kind: CharacterKind, name: string, accentColor: string) => {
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
    const humanLead = HUMAN_POOL[(seedHash >>> 1) % HUMAN_POOL.length] ?? HUMAN_POOL[0];
    addChar(humanLead.kind, humanLead.name, humanLead.accentColor);
  }

  // Coprime +1 rotation over ALL 14 non-human characters (never locks to 3-item subgroups!)
  const poolLen = CHAR_POOL.length;
  for (let offset = 0; offset < poolLen && characters.length < 3; offset += 1) {
    const cand = CHAR_POOL[(seedHash + offset) % poolLen];
    // Avoid picking 'star' as a random daytime filler
    if (cand.kind === 'star' && timeOfDay !== 'night') continue;
    addChar(cand.kind, cand.name, cand.accentColor);
  }

  const rawScenes =
    script?.scenes && script.scenes.length > 0
      ? script.scenes
      : [
          {
            scene_index: 1,
            duration_seconds: 5,
            narration_or_lyric: script?.hook_line || `Welcome to KikiMooTv! ${job.source_title}`,
            caption_text: script?.title_working || job.source_title,
            camera_motion: 'wide',
            character_ids: [],
            fresh_visual_focus: '',
            visual_prompt: '',
          },
        ];

  const defaultCueByWorld: Record<WorldTheme, string> = {
    orchard: 'Tap Leo, Pip, or the glowing red apples!',
    coral: 'Tap the floating bubbles, Milo, or Rainbow Sub!',
    starlight: 'Tap Sunny Star or the lanterns for stardust!',
    meadow: 'Tap the characters or flowers to dance!',
    town: 'Tap the bus or characters for a happy honk & wave!',
    river: 'Tap the boat, duck, or splashy fish!',
    dino_jungle: 'Tap Rex Baby Dino or the glowing volcano gems!',
    space_cosmos: 'Tap Zoom Rocket or orbiting star gems!',
    candy_land: 'Tap the giant rainbow lollipops or kids to dance!',
  };

  const verses: RhymeVerse[] = rawScenes.map((sc, idx) => {
    const camHint = `${sc.camera_motion || ''} ${sc.fresh_visual_focus || ''}`.toLowerCase();
    let cameraPreset: CameraPreset = CAM_CYCLE[idx % CAM_CYCLE.length];
    if (/close|zoom in|face/.test(camHint)) cameraPreset = 'closeup';
    else if (/orbit|spin|around/.test(camHint)) cameraPreset = 'orbit';
    else if (/low|up/.test(camHint)) cameraPreset = 'low';
    else if (/hero|medium|dolly|pan/.test(camHint)) cameraPreset = 'hero';

    const motionHint = `${sc.narration_or_lyric || ''} ${sc.visual_prompt || ''}`.toLowerCase();
    let choreography: ChoreographyMove = CHOREO_CYCLE[idx % CHOREO_CYCLE.length];
    if (/sleep|calm|gentle|rest|lullaby|goodnight|yawn/.test(motionHint)) choreography = 'sleep';
    else if (/spin|twirl|swirl|celebrat/.test(motionHint)) choreography = 'spin';
    else if (/march|zoom|fast|swim|drive|parade|cruis/.test(motionHint)) choreography = 'parade';
    else if (/jump|hop|bounce|happy|pop/.test(motionHint)) choreography = 'bounce';
    else if (/wave|hello|bye|goodbye|clap/.test(motionHint)) choreography = 'wave';

    return {
      id: `${job.job_id}-v${idx + 1}`,
      lyric: sc.caption_text || sc.narration_or_lyric || script?.title_working || 'KikiMooTv!',
      spokenText: sc.narration_or_lyric || sc.caption_text || script?.hook_line || 'KikiMooTv!',
      durationSec: Math.max(3.8, Number(sc.duration_seconds) || 4.2),
      choreography,
      cameraPreset,
      interactiveCue: sc.fresh_visual_focus || defaultCueByWorld[worldTheme],
      focusCharacterIds: Array.isArray(sc.character_ids) ? sc.character_ids : [],
    };
  });

  const tempoBpm = Math.min(126, Math.max(88, Number(script?.bpm || job.brief?.bpm_suggestion || 110)));

  return {
    id: job.job_id,
    title: script?.title_working || job.publish_metadata?.title || job.source_title || 'KikiMooTv 3D',
    subtitle: script?.moral_or_learning_goal || 'KikiMooTv Kids',
    worldTheme,
    timeOfDay,
    tempoBpm,
    melodyPreset,
    voice: timeOfDay === 'night' ? 'Zephyr' : worldTheme === 'coral' || worldTheme === 'river' ? 'Puck' : 'Kore',
    characters,
    verses,
  };
}
