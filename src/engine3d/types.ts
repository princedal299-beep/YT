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
  { kind: 'elephant', name: 'Milo Elephant', accentColor: '#7dd3fc' },
  { kind: 'robot', name: 'Bleep Buddy', accentColor: '#38bdf8' },
  { kind: 'panda', name: 'Pip Panda', accentColor: '#facc15' },
  { kind: 'fox', name: 'Rusty Fox', accentColor: '#ea580c' },
  { kind: 'star', name: 'Sunny Star', accentColor: '#fde047' },
  { kind: 'bunny', name: 'Clover Bunny', accentColor: '#f5ebe0' },
  { kind: 'duck', name: 'Sunny Duck', accentColor: '#facc15' },
  { kind: 'sheep', name: 'Woolly Lamb', accentColor: '#f8fafc' },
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
  const sceneCharIds = (script?.scenes || []).flatMap((s) => s.character_ids || []).join(' ');
  const textBlob = [
    job.source_title,
    script?.title_working || '',
    script?.unique_world || '',
    script?.visual_mood || '',
    script?.full_narration_text || '',
    sceneCharIds,
    ...(script?.scenes || []).map((s) => `${s.narration_or_lyric} ${s.visual_prompt}`),
  ]
    .join(' ')
    .toLowerCase();

  let worldTheme: WorldTheme = WORLDS_POOL[Math.abs(seedHash) % WORLDS_POOL.length] ?? 'meadow';
  let melodyPreset: MelodyPreset = (['twinkle', 'bus', 'farm', 'boat'] as MelodyPreset[])[(seedHash >>> 2) % 4] ?? 'twinkle';
  let timeOfDay: TimeOfDay = (['day', 'sunset', 'night'] as TimeOfDay[])[(seedHash >>> 4) % 3] ?? 'day';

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
    script?.title_working || '',
    script?.unique_world || '',
    script?.visual_mood || '',
  ]
    .join(' ')
    .toLowerCase();

  if (worldTheme === 'space_cosmos') {
    timeOfDay = 'night';
  } else if (/twilight|moon|night|bedtime|starlight|lullaby/.test(worldBlob)) {
    timeOfDay = 'night';
  } else if (/sunset|golden|lantern glow/.test(worldBlob) && worldTheme !== 'coral') {
    timeOfDay = 'sunset';
  } else if (!/sunlit|morning|daylight|sunny|afternoon/.test(worldBlob)) {
    if (/twilight|moon|night|bedtime/.test(textBlob)) {
      timeOfDay = 'night';
    } else if (/sunset|golden/.test(textBlob) && worldTheme !== 'coral') {
      timeOfDay = 'sunset';
    }
  }

  // Pick 2-3 articulated 3D characters mixing Animated Human Kids + diverse Animals/Heroes!
  const characters: RhymeCharacter[] = [];
  const addChar = (kind: CharacterKind, name: string, accentColor: string) => {
    if (!characters.some((c) => c.kind === kind) && characters.length < 3) {
      characters.push({ id: `${job.job_id}-${kind}`, name, kind, accentColor });
    }
  };

  if (worldTheme === 'space_cosmos' || /rocket|astronaut|spaceship/.test(textBlob)) {
    addChar('rocket', 'Zoom Rocket', '#ef4444');
  }
  if (/robot|beep|tech|android/.test(textBlob)) {
    addChar('robot', 'Bleep Buddy', '#38bdf8');
  }
  if (worldTheme === 'dino_jungle' || /dino|dragon|trex/.test(textBlob)) {
    addChar('dino', 'Rex Baby Dino', '#22c55e');
  }
  if (worldTheme === 'coral' && /submarine|\bsub\b/.test(textBlob)) {
    addChar('submarine', 'Rainbow Sub', '#38bdf8');
  } else if (worldTheme === 'river' || /boat|ship|origami/.test(textBlob)) {
    addChar('boat', 'Rainbow Explorer', '#f97316');
  }
  if (worldTheme === 'town' || /bus|wheel|drive/.test(textBlob)) {
    addChar('bus', 'Happy Town Bus', '#f59e0b');
  }

  // Include at least one Animated Human Toddler Kid (Leo Explorer or Maya Sunshine) for lively human presence!
  const humanLead = HUMAN_POOL[(seedHash >>> 1) % HUMAN_POOL.length] ?? HUMAN_POOL[0];
  addChar(humanLead.kind, humanLead.name, humanLead.accentColor);

  if (/milo_elephant|elephant/.test(textBlob)) {
    addChar('elephant', 'Milo Elephant', '#7dd3fc');
  }
  if (/pip_panda|panda/.test(textBlob)) {
    addChar('panda', 'Pip Panda', '#facc15');
  }
  if (worldTheme === 'starlight' || /sunny_star|\bstar\b|twinkle/.test(textBlob)) {
    addChar('star', 'Sunny Star', '#fde047');
  }

  // Hash-rotate remaining animal/hero slots so every video features fresh characters!
  for (let offset = 0; offset < CHAR_POOL.length && characters.length < 3; offset += 1) {
    const cand = CHAR_POOL[(seedHash + offset * 3) % CHAR_POOL.length];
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
