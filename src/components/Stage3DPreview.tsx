import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Pause, Play, Video, Volume2, VolumeX } from 'lucide-react';
import type { ProductionJob } from '../types';
import { jobToStage3DProject, type RecordedClip, type RhymeVerse } from '../engine3d/types';
import { NurseryStageController } from '../engine3d/stageController';
import { NurseryAudioEngine } from '../engine3d/audioEngine';
import { StudioVideoRecorder } from '../engine3d/videoRecorder';

interface Stage3DPreviewProps {
  job: ProductionJob;
  onSynthesizeAudio: (jobId: string) => Promise<{ audioBase64: string; mimeType: string } | null>;
}

export const Stage3DPreview: React.FC<Stage3DPreviewProps> = ({ job, onSynthesizeAudio }) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<NurseryStageController | null>(null);
  const audioRef = useRef<NurseryAudioEngine | null>(null);
  const recorderRef = useRef<StudioVideoRecorder | null>(null);
  const elapsedValRef = useRef<number>(0);

  const project = useMemo(() => jobToStage3DProject(job), [job]);
  const totalSec = useMemo(
    () => project.verses.reduce((s: number, v: RhymeVerse) => s + v.durationSec, 0),
    [project]
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [musicOn, setMusicOn] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const activeVerse = useMemo(() => {
    let acc = 0;
    for (const v of project.verses) {
      if (elapsedSec < acc + v.durationSec) return v;
      acc += v.durationSec;
    }
    return project.verses[0];
  }, [project.verses, elapsedSec]);

  const overlayRef = useRef({
    title: project.title,
    lyric: activeVerse?.lyric || '',
    showSubtitles: true,
    elapsedSec: 0,
    verseProgress: 0,
  });

  useEffect(() => {
    overlayRef.current = {
      title: project.title,
      lyric: activeVerse?.lyric || '',
      showSubtitles: true,
      elapsedSec,
      verseProgress: 0,
    };
  }, [project.title, activeVerse?.lyric, elapsedSec]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const audio = new NurseryAudioEngine();
    const recorder = new StudioVideoRecorder(720, 1280);
    audioRef.current = audio;
    recorderRef.current = recorder;

    const stage = new NurseryStageController(mount, (canvas) => {
      if (recorder.isRecording()) {
        recorder.drawFrame(canvas, overlayRef.current);
      }
    });
    stageRef.current = stage;

    return () => {
      void recorder.stop();
      audio.dispose();
      stage.dispose();
      stageRef.current = null;
      audioRef.current = null;
      recorderRef.current = null;
    };
  }, []);

  useEffect(() => {
    setIsPlaying(false);
    elapsedValRef.current = 0;
    setElapsedSec(0);
    audioRef.current?.stop();
    audioRef.current?.clearVoice();
    stageRef.current?.loadScene(project.worldTheme, project.timeOfDay, project.characters);
  }, [project]);

  useEffect(() => {
    stageRef.current?.syncState({
      isPlaying,
      choreography: activeVerse?.choreography || 'bounce',
      cameraPreset: 'auto',
      verseCameraPreset: activeVerse?.cameraPreset || 'wide',
      tempoBpm: project.tempoBpm,
    });
  }, [isPlaying, activeVerse?.choreography, activeVerse?.cameraPreset, project.tempoBpm]);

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
          void recorderRef.current?.stop().then((clip: RecordedClip | null) => {
            if (clip) {
              const a = document.createElement('a');
              a.href = clip.url;
              a.download = `${job.job_id}-3d.webm`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              window.setTimeout(() => URL.revokeObjectURL(clip.url), 1500);
              setStatusMsg(`Exported 3D WebM (${Math.round(clip.durationSec)}s).`);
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
    }, 60);
    return () => window.clearInterval(timer);
  }, [isPlaying, isRecording, totalSec, job.job_id]);

  const togglePlay = async () => {
    if (isPlaying) {
      audioRef.current?.stop();
      setIsPlaying(false);
      return;
    }
    elapsedValRef.current = 0;
    setElapsedSec(0);
    audioRef.current?.start(0);
    setIsPlaying(true);
  };

  const handleLoadAiVoice = async () => {
    setStatusMsg('Generating Gemini 3.8 TTS kids voiceover...');
    const res = await onSynthesizeAudio(job.job_id);
    if (res?.audioBase64) {
      await audioRef.current?.loadVoiceBase64(res.audioBase64);
      setStatusMsg('AI kids storyteller voice loaded onto 3D stage.');
      if (isPlaying) audioRef.current?.start(elapsedSec);
    } else {
      setStatusMsg('Voice synthesis failed; music track remains active.');
    }
  };

  const handleRecord3D = () => {
    if (isRecording || typeof MediaRecorder === 'undefined') return;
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
    setStatusMsg(`Recording live 3D Short (${Math.round(totalSec)}s)...`);
  };

  return (
    <div className="mt-5 pt-5 border-t border-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Box className="w-4 h-4 text-slate-700" />
          <h4 className="text-xs font-semibold text-slate-900">
            Interactive 3D Stage ({project.worldTheme} · {project.characters.map((c) => c.kind).join(', ')})
          </h4>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Pause 3D' : 'Play 3D'}
          </button>
          <button
            type="button"
            onClick={() => setMusicOn((m) => !m)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {musicOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            Marimba
          </button>
          <button
            type="button"
            onClick={handleLoadAiVoice}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Sync AI Voice
          </button>
          <button
            type="button"
            disabled={isRecording}
            onClick={handleRecord3D}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <Video className="w-3.5 h-3.5" />
            {isRecording ? 'Recording...' : 'Record 3D WebM'}
          </button>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[300px] aspect-[9/16] rounded-2xl overflow-hidden border border-slate-200 bg-slate-950 relative shadow-sm">
        <div ref={mountRef} className="w-full h-full" />
        {activeVerse && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 px-3 text-center">
            <span className="inline-block rounded-lg bg-slate-950/75 px-3 py-1.5 text-xs font-semibold text-white">
              {activeVerse.lyric}
            </span>
          </div>
        )}
      </div>

      {statusMsg && <p className="mt-2 text-xs text-slate-600 text-center">{statusMsg}</p>}
    </div>
  );
};
