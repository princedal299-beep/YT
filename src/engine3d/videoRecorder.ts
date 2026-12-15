import type { RecordedClip, WorldTheme } from './types';

export interface VideoOverlayState {
  title: string;
  lyric: string;
  showSubtitles: boolean;
  elapsedSec: number;
  verseProgress: number;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 2);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function drawComposited3DFrame(
  ctx: CanvasRenderingContext2D,
  cw: number,
  ch: number,
  sourceCanvas: HTMLCanvasElement,
  overlay: VideoOverlayState
): void {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  if (sw === 0 || sh === 0) return;

  const targetAspect = cw / ch;
  const sourceAspect = sw / sh;
  let sx = 0;
  let sy = 0;
  let drawW = sw;
  let drawH = sh;

  if (sourceAspect > targetAspect) {
    drawW = sh * targetAspect;
    sx = (sw - drawW) * 0.5;
  } else {
    drawH = sw / targetAspect;
    sy = (sh - drawH) * 0.5;
  }

  ctx.drawImage(sourceCanvas, sx, sy, drawW, drawH, 0, 0, cw, ch);

  const isPortrait = ch > cw;
  const badgeFontSize = isPortrait ? 34 : 24;

  // Brand + title pill during intro
  if (overlay.elapsedSec < 3.0) {
    const alpha = overlay.elapsedSec < 2.2 ? 1 : Math.max(0, (3.0 - overlay.elapsedSec) / 0.8);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(11, 15, 25, 0.78)';
    const boxW = Math.min(cw - 80, overlay.title.length * (badgeFontSize * 0.62) + 84);
    drawRoundedRect(ctx, 44, isPortrait ? 90 : 36, boxW, isPortrait ? 78 : 54, 18);
    ctx.fill();
    ctx.font = `700 ${badgeFontSize}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = '#fef3c7';
    ctx.textBaseline = 'middle';
    ctx.fillText(overlay.title.slice(0, 34), 72, (isPortrait ? 90 : 36) + (isPortrait ? 39 : 27));
    ctx.restore();
  }

  // Broadcast-clean kids sing-along subtitles at the bottom
  if (overlay.showSubtitles && overlay.lyric) {
    ctx.save();
    const gradH = isPortrait ? 340 : 170;
    const grad = ctx.createLinearGradient(0, ch - gradH, 0, ch);
    grad.addColorStop(0, 'rgba(11, 15, 25, 0)');
    grad.addColorStop(1, 'rgba(11, 15, 25, 0.86)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, ch - gradH, cw, gradH);

    const subSize = isPortrait ? 48 : 32;
    ctx.font = `800 ${subSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lines = wrapText(ctx, overlay.lyric, cw - (isPortrait ? 120 : 160));
    const baseBottom = isPortrait ? 210 : 52;
    const lineStep = isPortrait ? 62 : 42;
    const startY = ch - baseBottom - (lines.length - 1) * (lineStep * 0.85);
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      ctx.lineWidth = isPortrait ? 10 : 6;
      ctx.strokeStyle = 'rgba(11, 15, 25, 0.92)';
      ctx.strokeText(line, cw / 2, y);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(line, cw / 2, y);
    });
    ctx.restore();
  }
}

export class StudioVideoRecorder {
  private compositor: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private active = false;
  private startedAt = 0;
  private activeMeta: { title: string; worldTheme: WorldTheme } | null = null;
  private resolveStop: ((clip: RecordedClip | null) => void) | null = null;

  constructor(width = 720, height = 1280) {
    this.compositor = document.createElement('canvas');
    this.compositor.width = width;
    this.compositor.height = height;
    this.ctx = this.compositor.getContext('2d')!;
  }

  public isRecording(): boolean {
    return this.active;
  }

  public start(
    audioStream: MediaStream | null,
    meta: { title: string; worldTheme: WorldTheme }
  ): void {
    if (this.active) return;

    const videoStream = this.compositor.captureStream(30);
    const combinedTracks = [...videoStream.getVideoTracks()];
    if (audioStream) {
      for (const track of audioStream.getAudioTracks()) {
        combinedTracks.push(track);
      }
    }
    const combinedStream = new MediaStream(combinedTracks);

    const preferredTypes = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    const mimeType =
      preferredTypes.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ||
      '';

    this.chunks = [];
    this.activeMeta = meta;
    this.startedAt = performance.now();

    const options: MediaRecorderOptions = mimeType
      ? { mimeType, videoBitsPerSecond: 4_500_000 }
      : { videoBitsPerSecond: 4_500_000 };

    this.recorder = new MediaRecorder(combinedStream, options);
    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    this.recorder.onstop = () => {
      const durationSec = Math.max(1, (performance.now() - this.startedAt) / 1000);
      const finalType = this.recorder?.mimeType || 'video/webm';
      const blob = new Blob(this.chunks, { type: finalType });
      const url = URL.createObjectURL(blob);

      const clip: RecordedClip | null =
        blob.size > 0 && this.activeMeta
          ? {
              id: `clip-${Date.now()}`,
              title: this.activeMeta.title,
              worldTheme: this.activeMeta.worldTheme,
              durationSec,
              resolution: `${this.compositor.width}×${this.compositor.height}`,
              mimeType: finalType,
              sizeBytes: blob.size,
              url,
              createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            }
          : null;

      this.active = false;
      this.recorder = null;
      if (this.resolveStop) {
        const resolver = this.resolveStop;
        this.resolveStop = null;
        resolver(clip);
      }
    };

    this.active = true;
    this.recorder.start(250);
  }

  public drawFrame(sourceCanvas: HTMLCanvasElement, overlay: VideoOverlayState): void {
    if (!this.active) return;
    drawComposited3DFrame(
      this.ctx,
      this.compositor.width,
      this.compositor.height,
      sourceCanvas,
      overlay
    );
  }

  public stop(): Promise<RecordedClip | null> {
    if (!this.active || !this.recorder) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.resolveStop = resolve;
      try {
        this.recorder?.stop();
      } catch {
        this.active = false;
        resolve(null);
      }
    });
  }
}
