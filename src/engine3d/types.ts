import type { ProductionJob } from '../types';

export type WorldTheme = 'starlight' | 'meadow' | 'town' | 'river';
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type MelodyPreset = 'twinkle' | 'bus' | 'farm' | 'boat';

export type CharacterKind =
  | 'bunny'
  | 'bear'
  | 'duck'
  | 'sheep'
  | 'fox'
  | 'bus'
  | 'boat'
  | 'star';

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

const CHAR_POOL: Array<{ kind: CharacterKind; name: string; accentColor: string }> = [
  { kind: 'bunny', name: 'Clover Bunny', accentColor: '#f5ebe0' },
  { kind: 'bear', name: 'Pip Bear', accentColor: '#c08457' },
  { kind: 'duck', name: 'Sunny Duck', accentColor: '#facc15' },
  { kind: 'sheep', name: 'Woolly Lamb', accentColor: '#f8fafc' },
  { kind: 'fox', name: 'Rusty Fox', accentColor: '#ea580c' },
];

const CHOREO_CYCLE: ChoreographyMove[] = ['wave', 'bounce', 'parade', 'spin', 'float'];
const CAM_CYCLE: CameraPreset[] = ['wide', 'hero', 'orbit', 'closeup', 'low'];

export function jobToStage3DProject(job: ProductionJob): Stage3DProject {
  const script = job.script;
  const textBlob = [
    job.source_title,
    script?.title_working || '',
    script?.unique_world || '',
    script?.visual_mood || '',
    script?.full_narration_text || '',
    ...(script?.scenes || []).map((s) => `${s.narration_or_lyric} ${s.visual_prompt}`),
  ]
    .join(' ')
    .toLowerCase();

  let worldTheme: WorldTheme = 'meadow';
  let melodyPreset: MelodyPreset = 'farm';
  let timeOfDay: TimeOfDay = 'day';

  if (/ocean|sea|water|river|swim|pool|boat|submarine|whale|fish|pond/.test(textBlob)) {
    worldTheme = 'river';
    melodyPreset = 'boat';
  } else if (/star|moon|night|sleep|bedtime|lullaby|dream|twilight|twinkle|space/.test(textBlob)) {
    worldTheme = 'starlight';
    melodyPreset = 'twinkle';
    timeOfDay = 'night';
  } else if (/bus|car|train|town|street|wheel|school|drive|traffic/.test(textBlob)) {
    worldTheme = 'town';
    melodyPreset = 'bus';
  } else if (/sunset|golden|warm|evening|lantern/.test(textBlob)) {
    worldTheme = 'meadow';
    melodyPreset = 'farm';
    timeOfDay = 'sunset';
  }

  if (/twilight|moon|night|bedtime|sleep/.test(textBlob)) {
    timeOfDay = 'night';
  } else if (/sunset|lantern|golden/.test(textBlob)) {
    timeOfDay = 'sunset';
  }

  // Pick 2-3 articulated 3D characters that match the story
  const characters: RhymeCharacter[] = [];
  const addChar = (kind: CharacterKind, name: string, accentColor: string) => {
    if (!characters.some((c) => c.kind === kind) && characters.length < 3) {
      characters.push({ id: `${job.job_id}-${kind}`, name, kind, accentColor });
    }
  };

  if (worldTheme === 'river' || /boat|submarine|ship|whale|swim/.test(textBlob)) {
    addChar('boat', 'Rainbow Explorer', '#f97316');
    addChar('duck', 'Sunny Duck', '#facc15');
  }
  if (worldTheme === 'town' || /bus|wheel|drive/.test(textBlob)) {
    addChar('bus', 'Happy Town Bus', '#f59e0b');
  }
  if (worldTheme === 'starlight' || /star|sunny_star|twinkle/.test(textBlob)) {
    addChar('star', 'Sunny Star', '#fde047');
  }
  if (/panda|bear|pip_panda/.test(textBlob)) {
    addChar('bear', 'Pip Bear', '#b47b4e');
  }
  if (/bunny|rabbit|hop/.test(textBlob)) {
    addChar('bunny', 'Clover Bunny', '#f5ebe0');
  }
  if (/sheep|lamb|farm/.test(textBlob)) {
    addChar('sheep', 'Woolly Lamb', '#f8fafc');
  }
  if (/fox|forest/.test(textBlob)) {
    addChar('fox', 'Rusty Fox', '#ea580c');
  }

  // Ensure at least 2 lively 3D characters on stage
  for (const cand of CHAR_POOL) {
    if (characters.length >= 2) break;
    addChar(cand.kind, cand.name, cand.accentColor);
  }
  if (characters.length < 3 && (worldTheme === 'meadow' || worldTheme === 'starlight')) {
    addChar('bunny', 'Clover Bunny', '#f5ebe0');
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

  const verses: RhymeVerse[] = rawScenes.map((sc, idx) => {
    const camHint = `${sc.camera_motion || ''} ${sc.fresh_visual_focus || ''}`.toLowerCase();
    let cameraPreset: CameraPreset = CAM_CYCLE[idx % CAM_CYCLE.length];
    if (/close|zoom in|face/.test(camHint)) cameraPreset = 'closeup';
    else if (/orbit|spin|around/.test(camHint)) cameraPreset = 'orbit';
    else if (/low|up/.test(camHint)) cameraPreset = 'low';
    else if (/hero|medium|dolly/.test(camHint)) cameraPreset = 'hero';

    const motionHint = `${sc.narration_or_lyric || ''} ${sc.visual_prompt || ''}`.toLowerCase();
    let choreography: ChoreographyMove = CHOREO_CYCLE[idx % CHOREO_CYCLE.length];
    if (/sleep|calm|gentle|rest|lullaby/.test(motionHint)) choreography = 'sleep';
    else if (/spin|twirl|swirl/.test(motionHint)) choreography = 'spin';
    else if (/march|zoom|fast|swim|drive|parade/.test(motionHint)) choreography = 'parade';
    else if (/jump|hop|bounce|happy/.test(motionHint)) choreography = 'bounce';
    else if (/wave|hello|bye|goodbye/.test(motionHint)) choreography = 'wave';

    return {
      id: `${job.job_id}-v${idx + 1}`,
      lyric: sc.caption_text || sc.narration_or_lyric || script?.title_working || 'KikiMooTv!',
      spokenText: sc.narration_or_lyric || sc.caption_text || script?.hook_line || 'KikiMooTv!',
      durationSec: Math.max(3.8, Number(sc.duration_seconds) || 4.2),
      choreography,
      cameraPreset,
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
    voice: timeOfDay === 'night' ? 'Zephyr' : worldTheme === 'river' ? 'Puck' : 'Kore',
    characters,
    verses,
  };
}
