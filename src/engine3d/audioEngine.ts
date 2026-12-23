import type { MelodyPreset } from './types';

interface MelodyNote {
  midi: number;
  beats: number;
  bass?: number;
}

export const NURSERY_MELODIES: Record<MelodyPreset, MelodyNote[]> = {
  twinkle: [
    { midi: 60, beats: 1, bass: 48 },
    { midi: 60, beats: 1 },
    { midi: 67, beats: 1, bass: 55 },
    { midi: 67, beats: 1 },
    { midi: 69, beats: 1, bass: 53 },
    { midi: 69, beats: 1 },
    { midi: 67, beats: 2, bass: 48 },
    { midi: 65, beats: 1, bass: 53 },
    { midi: 65, beats: 1 },
    { midi: 64, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 62, beats: 1, bass: 55 },
    { midi: 62, beats: 1 },
    { midi: 60, beats: 2, bass: 48 },
  ],
  bus: [
    { midi: 60, beats: 0.5, bass: 48 },
    { midi: 65, beats: 1, bass: 53 },
    { midi: 65, beats: 0.5 },
    { midi: 65, beats: 0.5 },
    { midi: 65, beats: 1 },
    { midi: 69, beats: 1, bass: 53 },
    { midi: 72, beats: 1 },
    { midi: 69, beats: 1 },
    { midi: 65, beats: 1.5, bass: 53 },
    { midi: 67, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 60, beats: 1.5 },
  ],
  farm: [
    { midi: 67, beats: 1, bass: 55 },
    { midi: 67, beats: 1 },
    { midi: 67, beats: 1 },
    { midi: 62, beats: 1, bass: 50 },
    { midi: 64, beats: 1, bass: 48 },
    { midi: 64, beats: 1 },
    { midi: 62, beats: 2, bass: 55 },
    { midi: 71, beats: 1, bass: 55 },
    { midi: 71, beats: 1 },
    { midi: 69, beats: 1, bass: 50 },
    { midi: 69, beats: 1 },
    { midi: 67, beats: 2, bass: 55 },
  ],
  boat: [
    { midi: 60, beats: 1.5, bass: 48 },
    { midi: 60, beats: 1.5 },
    { midi: 60, beats: 1, bass: 48 },
    { midi: 62, beats: 0.5 },
    { midi: 64, beats: 1.5 },
    { midi: 64, beats: 1, bass: 55 },
    { midi: 62, beats: 0.5 },
    { midi: 64, beats: 1 },
    { midi: 65, beats: 0.5 },
    { midi: 67, beats: 3, bass: 48 },
  ],
};

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const CHORD_VOICINGS: Record<number, number[]> = {
  48: [60, 64, 67], // C
  50: [62, 66, 69], // D
  53: [60, 65, 69], // F
  55: [59, 62, 67], // G
};

function createSoftReverbImpulse(ctx: AudioContext, seconds = 1.6): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < len; i += 1) {
      const decay = Math.pow(1 - i / len, 2.8);
      data[i] = (Math.random() * 2 - 1) * decay * 0.45;
    }
  }
  return impulse;
}

export class NurseryAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private voiceAnalyser: AnalyserNode | null = null;
  private analyserBuf = new Uint8Array(256);
  private mediaDest: MediaStreamAudioDestinationNode | null = null;

  private schedulerTimer: number | null = null;
  private nextNoteTime = 0;
  private noteIndex = 0;
  private isPlaying = false;
  private musicEnabled = true;
  private preset: MelodyPreset = 'twinkle';
  private tempoBpm = 104;

  private voiceBuffer: AudioBuffer | null = null;
  private voiceSource: AudioBufferSourceNode | null = null;
  private voicePlaying = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.88;

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicEnabled ? 0.42 : 0;

      // Soft warm room reverb bus for StoryBox music-box richness
      const convolver = this.ctx.createConvolver();
      convolver.buffer = createSoftReverbImpulse(this.ctx, 1.5);
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.28;
      this.musicGain.connect(this.reverbSend);
      this.reverbSend.connect(convolver);
      convolver.connect(this.masterGain);

      this.voiceGain = this.ctx.createGain();
      this.voiceGain.gain.value = 1.05;

      this.voiceAnalyser = this.ctx.createAnalyser();
      this.voiceAnalyser.fftSize = 256;
      this.voiceAnalyser.smoothingTimeConstant = 0.55;
      this.voiceGain.connect(this.voiceAnalyser);

      this.musicGain.connect(this.masterGain);
      this.voiceGain.connect(this.masterGain);

      this.masterGain.connect(this.ctx.destination);
      this.mediaDest = this.ctx.createMediaStreamDestination();
      this.masterGain.connect(this.mediaDest);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public getSpeechEnergy(): number {
    if (!this.voicePlaying || !this.voiceAnalyser) return -1;
    this.voiceAnalyser.getByteTimeDomainData(this.analyserBuf);
    let sum = 0;
    for (let i = 0; i < this.analyserBuf.length; i += 1) {
      const v = (this.analyserBuf[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.analyserBuf.length);
    return Math.min(1, Math.max(0, rms * 5.2));
  }

  public getRecordingStream(): MediaStream {
    this.ensureContext();
    return this.mediaDest!.stream;
  }

  public setConfig(preset: MelodyPreset, tempoBpm: number, musicEnabled: boolean) {
    this.preset = preset;
    this.tempoBpm = tempoBpm;
    this.musicEnabled = musicEnabled;
    this.updateMusicGainTarget();
  }

  private updateMusicGainTarget() {
    if (this.musicGain && this.ctx) {
      const target = !this.musicEnabled ? 0 : this.voicePlaying ? 0.16 : 0.42;
      this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.12);
    }
  }

  public async loadVoiceBase64(base64Audio: string): Promise<void> {
    const ctx = this.ensureContext();
    const binary = atob(base64Audio);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    this.voiceBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
  }

  public clearVoice() {
    this.stopVoiceOnly();
    this.voiceBuffer = null;
  }

  public start(offsetSec = 0) {
    const ctx = this.ensureContext();
    this.stop();
    this.isPlaying = true;
    this.noteIndex = 0;
    this.nextNoteTime = ctx.currentTime + 0.06;

    this.schedulerTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.ctx) return;
      const melody = NURSERY_MELODIES[this.preset] || NURSERY_MELODIES.twinkle;
      const secPerBeat = 60 / this.tempoBpm;

      while (this.nextNoteTime < this.ctx.currentTime + 0.22) {
        const note = melody[this.noteIndex % melody.length];
        if (note.midi > 0) {
          this.triggerMarimbaNote(note.midi, this.nextNoteTime, note.beats * secPerBeat);
        }
        if (note.bass) {
          this.triggerBassNote(note.bass, this.nextNoteTime, note.beats * secPerBeat * 1.5);
          this.triggerChordArpeggioAndPad(note.bass, this.nextNoteTime, note.beats * secPerBeat * 2.1);
        }
        this.nextNoteTime += note.beats * secPerBeat;
        this.noteIndex = (this.noteIndex + 1) % melody.length;
      }
    }, 60);

    if (this.voiceBuffer && this.voiceGain) {
      const clampedOffset = Math.min(Math.max(0, offsetSec), Math.max(0, this.voiceBuffer.duration - 0.1));
      if (clampedOffset < this.voiceBuffer.duration - 0.15) {
        const src = ctx.createBufferSource();
        src.buffer = this.voiceBuffer;
        src.connect(this.voiceGain);
        src.onended = () => {
          if (this.voiceSource === src) {
            this.voicePlaying = false;
            this.voiceSource = null;
            this.updateMusicGainTarget();
          }
        };
        src.start(0, clampedOffset);
        this.voiceSource = src;
        this.voicePlaying = true;
        this.updateMusicGainTarget();
      }
    }
  }

  private stopVoiceOnly() {
    this.voicePlaying = false;
    if (this.voiceSource) {
      try {
        this.voiceSource.onended = null;
        this.voiceSource.stop();
        this.voiceSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.voiceSource = null;
    }
    this.updateMusicGainTarget();
  }

  public stop() {
    this.isPlaying = false;
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.stopVoiceOnly();
  }

  private triggerMarimbaNote(midi: number, time: number, duration: number) {
    if (!this.ctx || !this.musicGain) return;
    const freq = midiToFreq(midi);

    const osc1 = this.ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, time);

    const osc2 = this.ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2, time);

    const g1 = this.ctx.createGain();
    g1.gain.setValueAtTime(0.0001, time);
    g1.gain.linearRampToValueAtTime(0.32, time + 0.015);
    g1.gain.exponentialRampToValueAtTime(0.001, time + Math.min(duration * 1.15, 0.85));

    const g2 = this.ctx.createGain();
    g2.gain.setValueAtTime(0.0001, time);
    g2.gain.linearRampToValueAtTime(0.09, time + 0.01);
    g2.gain.exponentialRampToValueAtTime(0.001, time + 0.22);

    osc1.connect(g1).connect(this.musicGain);
    osc2.connect(g2).connect(this.musicGain);

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + Math.min(duration * 1.2, 0.95));
    osc2.stop(time + 0.28);
  }

  private triggerBassNote(midi: number, time: number, duration: number) {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(midiToFreq(midi), time);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.2, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(duration, 1.1));

    osc.connect(filter).connect(gain).connect(this.musicGain);
    osc.start(time);
    osc.stop(time + Math.min(duration + 0.05, 1.2));
  }

  private triggerChordArpeggioAndPad(bassMidi: number, time: number, duration: number) {
    if (!this.ctx || !this.musicGain) return;
    const chord = CHORD_VOICINGS[bassMidi] || CHORD_VOICINGS[48];
    const isCalm = this.preset === 'twinkle' || this.tempoBpm <= 94;

    // Gentle warm string pad
    chord.forEach((cm) => {
      if (!this.ctx || !this.musicGain) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiToFreq(cm), time);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isCalm ? 0.045 : 0.032, time + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.0008, time + Math.min(duration * 1.1, 1.8));
      osc.connect(gain).connect(this.musicGain);
      osc.start(time);
      osc.stop(time + Math.min(duration * 1.15, 1.85));
    });

    // Soft plucked ukulele/harp arpeggio
    chord.forEach((cm, idx) => {
      if (!this.ctx || !this.musicGain) return;
      const start = time + idx * 0.085;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(cm), start);
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.value = 1850;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.075, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, start + 0.55);
      osc.connect(filt).connect(gain).connect(this.musicGain);
      osc.start(start);
      osc.stop(start + 0.6);
    });
  }

  public playInteractSfx(kind: 'character' | 'pop' | 'sparkle' | 'celebrate' = 'character') {
    const ctx = this.ensureContext();
    const out = this.masterGain || ctx.destination;
    const now = ctx.currentTime;

    if (kind === 'pop') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.28, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.16);
      return;
    }

    const notes =
      kind === 'celebrate'
        ? [523.25, 659.25, 783.99, 1046.5]
        : kind === 'sparkle'
          ? [659.25, 880, 1046.5]
          : [587.33, 783.99, 987.77];

    notes.forEach((freq, idx) => {
      const start = now + idx * 0.055;
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.22, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
      osc.connect(gain).connect(out);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  }

  public dispose() {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
