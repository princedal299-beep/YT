import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Camera,
  Captions,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Sun,
  Sunset,
  Moon,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ProductionJob } from '../types';
import {
  jobToStage3DProject,
  type CameraPreset,
  type ChoreographyMove,
  type RecordedClip,
  type RhymeVerse,
  type TimeOfDay,
} from '../engine3d/types';
import { NurseryStageController, type StageInteractEvent } from '../engine3d/stageController';
import { NurseryAudioEngine } from '../engine3d/audioEngine';
import { StudioVideoRecorder } from '../engine3d/videoRecorder';

interface Stage3DPreviewProps {
  job: ProductionJob;
  onSynthesizeAudio: (
    jobId: string,
    options?: {
      voice?: 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
      style?: 'rhyme' | 'lullaby' | 'story' | 'quiz';
    },
  ) => Promise<{ audioBase64: string; mimeType: string; voiceUsed?: string; styleUsed?: string } | null>;
  onSaveRecordedVideo?: (jobId: string, blob: Blob) => Promise<void>;
}

const CAMERA_OPTIONS: Array<{ key: CameraPreset | 'auto'; label: string }> = [
  { key: 'auto', label: 'Auto Director' },
  { key: 'wide', label: 'Wide' },
  { key: 'hero', label: 'Hero' },
  { key: 'orbit', label: 'Orbit' },
  { key: 'closeup', label: 'Close-Up' },
  { key: 'low', label: 'Low Angle' },
];

const CHOREO_OPTIONS: Array<{ key: ChoreographyMove | 'auto'; label: string }> = [
  { key: 'auto', label: 'Auto (Scene)' },
  { key: 'wave', label: 'Wave' },
  { key: 'bounce', label: 'Bounce' },
  { key: 'spin', label: 'Spin' },
  { key: 'parade', label: 'Parade' },
  { key: 'float', label: 'Float' },
  { key: 'sleep', label: 'Sleepy' },
];

export const Stage3DPreview: React.FC<Stage3DPreviewProps> = ({
  job,
  onSynthesizeAudio,
  onSaveRecordedVideo,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<NurseryStageController | null>(null);
  const audioRef = useRef<NurseryAudioEngine | null>(null);
  const recorderRef = useRef<StudioVideoRecorder | null>(null);
  const elapsedValRef = useRef<number>(0);
  const recordActionRef = useRef<'download' | 'upload'>('download');
  const onSaveRef = useRef(onSaveRecordedVideo);
  onSaveRef.current = onSaveRecordedVideo;

  const project = useMemo(() => jobToStage3DProject(job), [job]);

  const verseRanges = useMemo(() => {
    let acc = 0;
    return project.verses.map((v, idx) => {
      const start = acc;
      acc += v.durationSec;
      return { verse: v, index: idx, startSec: start, endSec: acc };
    });
  }, [project.verses]);

  const totalSec = useMemo(
    () => Math.max(4, verseRanges.reduce((s, r) => s + r.verse.durationSec, 0)),
    [verseRanges]
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isSavingToJob, setIsSavingToJob] = useState(false);
  const [musicOn, setMusicOn] = useState(true);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [cameraOverride, setCameraOverride] = useState<CameraPreset | 'auto'>('auto');
  const [choreoOverride, setChoreoOverride] = useState<ChoreographyMove | 'auto'>('auto');
  const [atmosphere, setAtmosphere] = useState<TimeOfDay>(project.timeOfDay);
  const [interactCount, setInteractCount] = useState(0);
  const [speechBubble, setSpeechBubble] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [webglLost, setWebglLost] = useState(false);
  const [voiceChoice, setVoiceChoice] = useState<'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir'>(project.voice);
  const [styleChoice, setStyleChoice] = useState<'rhyme' | 'lullaby' | 'story' | 'quiz'>(() => {
    const fmt = job.script?.content_format;
    if (fmt === 'bedtime_lullaby') return 'lullaby';
    if (fmt === 'interactive_quiz') return 'quiz';
    if (fmt === 'moral_story') return 'story';
    return 'rhyme';
  });
  const speechTimeoutRef = useRef<number | null>(null);

  const activeRange = useMemo(() => {
    return (
      verseRanges.find((r) => elapsedSec >= r.startSec && elapsedSec < r.endSec) ||
      verseRanges[verseRanges.length - 1] ||
      null
    );
  }, [verseRanges, elapsedSec]);

  const activeVerse: RhymeVerse | undefined = activeRange?.verse ?? project.verses[0];
  const activeSceneIdx = activeRange?.index ?? 0;
  const activeVerseProgress = activeRange
    ? Math.min(1, Math.max(0, (elapsedSec - activeRange.startSec) / activeRange.verse.durationSec))
    : 0;

  const overlayRef = useRef({
    title: project.title,
    lyric: activeVerse?.lyric || '',
    showSubtitles: true,
    elapsedSec: 0,
    verseProgress: 0,
    totalDurSec: totalSec,
  });

  useEffect(() => {
    overlayRef.current = {
      title: project.title,
      lyric: activeVerse?.lyric || '',
      showSubtitles,
      elapsedSec,
      verseProgress: activeVerseProgress,
      totalDurSec: totalSec,
    };
  }, [project.title, activeVerse?.lyric, showSubtitles, elapsedSec, activeVerseProgress, totalSec]);

  const showBubble = (msg: string) => {
    setSpeechBubble(msg);
    if (speechTimeoutRef.current !== null) {
      window.clearTimeout(speechTimeoutRef.current);
    }
    speechTimeoutRef.current = window.setTimeout(() => setSpeechBubble(null), 2600);
  };

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const audio = new NurseryAudioEngine();
    const recorder = new StudioVideoRecorder(720, 1280);
    audioRef.current = audio;
    recorderRef.current = recorder;

    const handleInteract = (ev: StageInteractEvent) => {
      setInteractCount((c) => c + 1);
      showBubble(ev.message);
      if (ev.kind === 'prop') {
        audio.playInteractSfx(ev.propKind === 'bubble' ? 'pop' : 'sparkle');
      } else if (ev.kind === 'celebrate') {
        audio.playInteractSfx('celebrate');
      } else {
        audio.playInteractSfx('character');
      }
    };

    try {
      const stage = new NurseryStageController(
        mount,
        (canvas) => {
          if (recorder.isRecording()) {
            recorder.drawFrame(canvas, overlayRef.current);
          }
        },
        (lost) => setWebglLost(lost),
        { onInteract: handleInteract },
      );
      stage.setSpeechEnergyProvider(() => audio.getSpeechEnergy());
      stageRef.current = stage;

      return () => {
        if (speechTimeoutRef.current !== null) {
          window.clearTimeout(speechTimeoutRef.current);
        }
        void recorder.stop();
        audio.dispose();
        stage.dispose();
        stageRef.current = null;
        audioRef.current = null;
        recorderRef.current = null;
      };
    } catch {
      setWebglLost(true);
      return () => {
        if (speechTimeoutRef.current !== null) {
          window.clearTimeout(speechTimeoutRef.current);
        }
        void recorder.stop();
        audio.dispose();
        stageRef.current = null;
        audioRef.current = null;
        recorderRef.current = null;
      };
    }
  }, []);

  useEffect(() => {
    setIsPlaying(false);
    elapsedValRef.current = 0;
    setElapsedSec(0);
    setCameraOverride('auto');
    setChoreoOverride('auto');
    setAtmosphere(project.timeOfDay);
    setVoiceChoice(project.voice);
    setInteractCount(0);
    setSpeechBubble(null);
    setStatusMsg(null);
    audioRef.current?.stop();
    audioRef.current?.clearVoice();
    try {
      stageRef.current?.loadScene(project.worldTheme, project.timeOfDay, project.characters);
    } catch {
      setWebglLost(true);
    }
  }, [project]);

  useEffect(() => {
    const effectiveChoreo =
      choreoOverride === 'auto' ? activeVerse?.choreography || 'bounce' : choreoOverride;
    stageRef.current?.syncState({
      isPlaying,
      choreography: effectiveChoreo,
      cameraPreset: cameraOverride,
      verseCameraPreset: activeVerse?.cameraPreset || 'wide',
      tempoBpm: project.tempoBpm,
    });
  }, [isPlaying, activeVerse?.choreography, activeVerse?.cameraPreset, cameraOverride, choreoOverride, project.tempoBpm]);

  useEffect(() => {
    audioRef.current?.setConfig(project.melodyPreset, project.tempoBpm, musicOn);
  }, [project.melodyPreset, project.tempoBpm, musicOn]);

  useEffect(() => {
    if (!isPlaying) return;
    let last = performance.now();
    let finishing = false;
    const timer = window.setInterval(() => {
      if (finishing) return;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const next = elapsedValRef.current + dt;
      if (next >= totalSec) {
        if (isRecording) {
          finishing = true;
          elapsedValRef.current = totalSec;
          setElapsedSec(totalSec);
          setIsPlaying(false);
          setIsRecording(false);
          audioRef.current?.stop();
          void recorderRef.current?.stop().then(async (clip: RecordedClip | null) => {
            if (!clip) return;
            if (recordActionRef.current === 'upload' && onSaveRef.current) {
              setIsSavingToJob(true);
              setStatusMsg('Saving 3D video to job (converting to 1080×1920 MP4)...');
              try {
                const resp = await fetch(clip.url);
                const blob = await resp.blob();
                await onSaveRef.current(job.job_id, blob);
                setStatusMsg('Saved interactive 3D render to job!');
              } catch (err) {
                setStatusMsg(err instanceof Error ? err.message : 'Failed to save 3D render.');
              } finally {
                URL.revokeObjectURL(clip.url);
                setIsSavingToJob(false);
              }
            } else {
              const a = document.createElement('a');
              a.href = clip.url;
              a.download = `${job.job_id}-3d.webm`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              window.setTimeout(() => URL.revokeObjectURL(clip.url), 1500);
              setStatusMsg(`Downloaded 3D WebM (${Math.round(clip.durationSec)}s).`);
            }
          });
          return;
        }
        elapsedValRef.current = 0;
        setElapsedSec(0);
        audioRef.current?.start(0);
        return;
      }
      elapsedValRef.current = next;
      setElapsedSec(next);
    }, 50);
    return () => window.clearInterval(timer);
  }, [isPlaying, isRecording, totalSec, job.job_id]);

  const togglePlay = () => {
    if (isPlaying) {
      audioRef.current?.stop();
      setIsPlaying(false);
      return;
    }
    const startAt = elapsedValRef.current >= totalSec - 0.15 ? 0 : elapsedValRef.current;
    elapsedValRef.current = startAt;
    setElapsedSec(startAt);
    audioRef.current?.start(startAt);
    setIsPlaying(true);
  };

  const jumpToTime = (sec: number, autoStart = false) => {
    const clamped = Math.max(0, Math.min(totalSec - 0.05, sec));
    elapsedValRef.current = clamped;
    setElapsedSec(clamped);
    if (isPlaying || autoStart) {
      audioRef.current?.start(clamped);
      setIsPlaying(true);
    }
  };

  const handleAtmosphereChange = (tod: TimeOfDay) => {
    setAtmosphere(tod);
    stageRef.current?.setAtmosphere(tod);
    audioRef.current?.playInteractSfx('sparkle');
  };

  const handleSelectCamera = (cam: CameraPreset | 'auto') => {
    setCameraOverride(cam);
    stageRef.current?.syncState({ cameraPreset: cam }, true);
  };

  const handleLoadAiVoice = async () => {
    setStatusMsg(`Generating melodious ${voiceChoice} (${styleChoice}) voiceover...`);
    const res = await onSynthesizeAudio(job.job_id, {
      voice: voiceChoice,
      style: styleChoice,
    });
    if (res?.audioBase64) {
      await audioRef.current?.loadVoiceBase64(res.audioBase64);
      setStatusMsg(
        `Synced ${res.voiceUsed ?? voiceChoice} (${res.styleUsed ?? styleChoice}) voice with live lip-sync & ducked music bed.`,
      );
      if (isPlaying) audioRef.current?.start(elapsedValRef.current);
    } else {
      setStatusMsg('AI voice could not be generated (check GEMINI_API_KEY). Music-box bed remains active.');
    }
  };

  const startRecording = (action: 'download' | 'upload') => {
    if (isRecording || isSavingToJob || typeof MediaRecorder === 'undefined') return;
    recordActionRef.current = action;
    elapsedValRef.current = 0;
    setElapsedSec(0);
    const stream = audioRef.current?.getRecordingStream() || null;
    audioRef.current?.start(0);
    recorderRef.current?.start(stream, {
      title: project.title,
      worldTheme: project.worldTheme,
    });
    setIsRecording(true);
    setIsPlaying(true);
    setStatusMsg(
      action === 'upload'
        ? `Recording 3D Stage (${Math.round(totalSec)}s) to save onto job...`
        : `Recording live 3D WebM (${Math.round(totalSec)}s)...`,
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <div className="flex items-center gap-2">
            <Box className="w-4 h-4 text-indigo-600" />
            <h3 className="text-base font-semibold text-slate-900">
              Interactive 3D Stage &amp; Director
            </h3>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-700 capitalize">
              {project.worldTheme} world
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Drag to orbit 360°, scroll to zoom, click characters or props ({project.characters.map((c) => c.name).join(', ')}) to interact live in 3D.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {expanded ? 'Compact' : 'Theater View'}
          </button>
          <button
            type="button"
            onClick={() => setShowSubtitles((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
              showSubtitles
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Captions className="w-3.5 h-3.5" />
            Captions
          </button>
          <button
            type="button"
            onClick={() => setMusicOn((m) => !m)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {musicOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            Music Bed
          </button>
          <select
            aria-label="Voice persona"
            value={voiceChoice}
            onChange={(e) =>
              setVoiceChoice(e.target.value as 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir')
            }
            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="Kore">Kore · Warm</option>
            <option value="Puck">Puck · Cheerful</option>
            <option value="Zephyr">Zephyr · Lullaby</option>
            <option value="Charon">Charon · Gentle</option>
            <option value="Fenrir">Fenrir · Cozy</option>
          </select>
          <select
            aria-label="Poem delivery style"
            value={styleChoice}
            onChange={(e) => setStyleChoice(e.target.value as 'rhyme' | 'lullaby' | 'story' | 'quiz')}
            className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="rhyme">Nursery Rhyme</option>
            <option value="lullaby">Lullaby Poem</option>
            <option value="story">Storybook Tale</option>
            <option value="quiz">Interactive Quiz</option>
          </select>
          <button
            type="button"
            onClick={handleLoadAiVoice}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Sync Melodic Voice
          </button>
        </div>
      </div>

      <div className={`grid grid-cols-1 ${expanded ? 'lg:grid-cols-12' : 'md:grid-cols-12'} gap-6 items-start`}>
        {/* 9:16 Interactive WebGL Viewport */}
        <div className={expanded ? 'lg:col-span-6 flex flex-col items-center' : 'md:col-span-5 flex flex-col items-center'}>
          <div
            className={`w-full ${
              expanded ? 'max-w-[420px]' : 'max-w-[320px]'
            } aspect-[9/16] rounded-2xl overflow-hidden border border-slate-200 bg-slate-950 relative shadow-md select-none`}
          >
            <div ref={mountRef} className="w-full h-full" />

            {/* Top Interactive Cue & Tap Counter */}
            <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-950/70 backdrop-blur-xs px-2.5 py-1 text-[11px] font-medium text-amber-100 truncate">
                <Sparkles className="w-3 h-3 text-amber-300 shrink-0" />
                <span className="truncate">{activeVerse?.interactiveCue || 'Tap characters in 3D!'}</span>
              </span>
              {interactCount > 0 && (
                <span className="shrink-0 rounded-full bg-emerald-500/90 px-2 py-0.5 text-[11px] font-bold text-white tabular-nums">
                  +{interactCount}
                </span>
              )}
            </div>

            {/* Speech Reaction Bubble */}
            {speechBubble && (
              <div className="pointer-events-none absolute inset-x-4 top-14 flex justify-center">
                <div className="rounded-xl bg-white/95 text-slate-900 px-3 py-1.5 text-xs font-semibold shadow-lg border border-amber-200 text-center">
                  {speechBubble}
                </div>
              </div>
            )}

            {webglLost && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/85 text-white text-xs p-4 text-center">
                WebGL context paused — reload or click Play 3D to restore.
              </div>
            )}

            {/* Live Storybook Karaoke Sing-Along Captions */}
            {showSubtitles && activeVerse && (() => {
              const words = activeVerse.lyric.split(/\s+/).filter(Boolean);
              const activeIdx = Math.min(
                Math.max(0, words.length - 1),
                Math.floor(Math.max(0, Math.min(0.999, activeVerseProgress)) * Math.max(1, words.length)),
              );
              return (
                <div className="pointer-events-none absolute inset-x-0 bottom-3 px-3 text-center">
                  <div className="inline-block rounded-xl bg-slate-950/78 px-3 py-1.5 text-xs font-bold leading-snug shadow-lg">
                    {words.map((w, idx) => (
                      <span
                        key={`${idx}-${w}`}
                        className={`inline-block mx-[2px] transition-transform duration-100 ${
                          idx === activeIdx
                            ? 'text-amber-300 scale-105'
                            : idx < activeIdx
                              ? 'text-amber-100'
                              : 'text-white'
                        }`}
                      >
                        {w}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Playback + Scrubber Bar */}
          <div className={`w-full ${expanded ? 'max-w-[420px]' : 'max-w-[320px]'} mt-3 space-y-2`}>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={togglePlay}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 shrink-0"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? 'Pause' : 'Play 3D'}
              </button>
              <input
                type="range"
                min={0}
                max={totalSec}
                step={0.05}
                value={Math.min(totalSec, elapsedSec)}
                onChange={(e) => jumpToTime(Number(e.target.value), false)}
                aria-label="3D stage timeline scrubber"
                className="flex-1 accent-slate-900 cursor-pointer"
              />
              <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                {elapsedSec.toFixed(1)}s / {totalSec.toFixed(0)}s
              </span>
            </div>
          </div>
        </div>

        {/* Right Interactive Director Controls */}
        <div className={expanded ? 'lg:col-span-6 space-y-4' : 'md:col-span-7 space-y-4'}>
          {/* Scene Switcher */}
          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">
              Jump to Interactive Scene ({project.verses.length} scenes)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {verseRanges.map((r) => {
                const active = r.index === activeSceneIdx;
                return (
                  <button
                    key={r.verse.id}
                    type="button"
                    onClick={() => jumpToTime(r.startSec + 0.02, true)}
                    className={`text-left rounded-lg border p-2.5 transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="font-semibold">Scene {r.index + 1}</span>
                      <span className={active ? 'text-slate-300' : 'text-slate-500'}>
                        {r.verse.cameraPreset} · {r.verse.choreography}
                      </span>
                    </div>
                    <p className={`text-xs mt-1 line-clamp-2 ${active ? 'text-slate-100' : 'text-slate-600'}`}>
                      {r.verse.lyric}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Character Tap Triggers & Sparkle Burst */}
          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">
              Interact with 3D Characters &amp; Effects
            </p>
            <div className="flex flex-wrap gap-2">
              {project.characters.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => stageRef.current?.triggerCharacterById(ch.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-amber-50 hover:border-amber-300 transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  Tap {ch.name}
                </button>
              ))}
              <button
                type="button"
                onClick={() => stageRef.current?.triggerCelebration()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Sparkle Party!
              </button>
            </div>
          </div>

          {/* Camera & Choreography & Lighting Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1">
                  <Camera className="w-3.5 h-3.5" />
                  Camera Angle
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCameraOverride('auto');
                    stageRef.current?.resetCamera();
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {CAMERA_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSelectCamera(opt.key)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium border ${
                      cameraOverride === opt.key
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold text-slate-700 mb-1.5">
                Choreography Move
              </span>
              <div className="flex flex-wrap gap-1.5">
                {CHOREO_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setChoreoOverride(opt.key)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium border ${
                      choreoOverride === opt.key
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Atmosphere Lighting */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-slate-700 mr-1">Lighting:</span>
              {([
                { key: 'day', label: 'Day', Icon: Sun },
                { key: 'sunset', label: 'Sunset', Icon: Sunset },
                { key: 'night', label: 'Night', Icon: Moon },
              ] as const).map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleAtmosphereChange(key)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border ${
                    atmosphere === key
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Export / Save Real 3D Video */}
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2.5">
            {onSaveRecordedVideo && (
              <button
                type="button"
                disabled={isRecording || isSavingToJob}
                onClick={() => startRecording('upload')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {isSavingToJob
                  ? 'Saving 3D MP4...'
                  : isRecording && recordActionRef.current === 'upload'
                    ? 'Recording 3D...'
                    : 'Render & Save 3D Video to Job'}
              </button>
            )}
            <button
              type="button"
              disabled={isRecording || isSavingToJob}
              onClick={() => startRecording('download')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {isRecording && recordActionRef.current === 'download' ? 'Recording...' : 'Download 3D WebM'}
            </button>
          </div>

          {statusMsg && <p className="text-xs font-medium text-indigo-700">{statusMsg}</p>}
        </div>
      </div>
    </div>
  );
};
