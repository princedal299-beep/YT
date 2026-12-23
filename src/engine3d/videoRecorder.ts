import type { RecordedClip, WorldTheme } from './types';

export interface VideoOverlayState {
  title: string;
  lyric: string;
  showSubtitles: boolean;
  elapsedSec: number;
  verseProgress: number;
  totalDurSec?: number;
}

function wrapTextAll(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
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
  return lines;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  return wrapTextAll(ctx, text, maxWidth).slice(0, 2);
}

export function paginateWords(words: string[], lines: string[], linesPerPage = 2): Array<{ lines: string[]; startWordIdx: number; wordCount: number }> {
  const pages: Array<{ lines: string[]; startWordIdx: number; wordCount: number }> = [];
  let wordCursor = 0;
  for (let i = 0; i < lines.length; i += linesPerPage) {
    const chunk = lines.slice(i, i + linesPerPage);
    const wc = chunk.reduce((sum, ln) => sum + ln.split(/\s+/).filter(Boolean).length, 0);
    pages.push({ lines: chunk, startWordIdx: wordCursor, wordCount: wc });
    wordCursor += wc;
  }
  if (pages.length === 0 && words.length > 0) {
    pages.push({ lines: [words.join(' ')], startWordIdx: 0, wordCount: words.length });
  }
  return pages;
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

  // Soft warm cinematic vignette for StoryBox 3D depth
  const vig = ctx.createRadialGradient(cw / 2, ch * 0.45, Math.min(cw, ch) * 0.34, cw / 2, ch * 0.5, Math.max(cw, ch) * 0.72);
  vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vig.addColorStop(1, 'rgba(15, 23, 42, 0.28)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, cw, ch);

  // StoryBox 3D gentle warm shimmer on scene transitions
  if (overlay.verseProgress < 0.08 && overlay.elapsedSec > 0.5) {
    const flashAlpha = (1 - overlay.verseProgress / 0.08) * 0.14;
    ctx.fillStyle = `rgba(254, 243, 199, ${flashAlpha.toFixed(3)})`;
    ctx.fillRect(0, 0, cw, ch);
  }

  // Storybook intro title card with crest badge & auto-measured wrapped title
  if (overlay.elapsedSec < 3.4) {
    const fadeIn = Math.min(1, overlay.elapsedSec / 0.35);
    const fadeOut = overlay.elapsedSec < 2.6 ? 1 : Math.max(0, (3.4 - overlay.elapsedSec) / 0.8);
    const alpha = Math.min(fadeIn, fadeOut);
    ctx.save();
    ctx.globalAlpha = alpha;
    const scalePop = 0.94 + fadeIn * 0.06;
    const cardMaxW = cw - (isPortrait ? 88 : 160);
    const titleSize = isPortrait ? 34 : 24;
    ctx.font = `800 ${titleSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
    const titleLines = wrapText(ctx, overlay.title, cardMaxW - 56);
    const measuredMax = Math.max(
      180,
      ...titleLines.map((ln) => ctx.measureText(ln).width),
    );
    const cardW = Math.min(cardMaxW, measuredMax + 64);
    const lineH = titleSize * 1.24;
    const cardH = 38 + titleLines.length * lineH + 22;
    const cx = cw / 2;
    const topY = isPortrait ? 82 : 34;

    ctx.translate(cx, topY + cardH / 2);
    ctx.scale(scalePop, scalePop);
    ctx.translate(-cx, -(topY + cardH / 2));

    const cardGrad = ctx.createLinearGradient(0, topY, 0, topY + cardH);
    cardGrad.addColorStop(0, 'rgba(30, 27, 75, 0.88)');
    cardGrad.addColorStop(1, 'rgba(15, 23, 42, 0.92)');
    ctx.fillStyle = cardGrad;
    drawRoundedRect(ctx, cx - cardW / 2, topY, cardW, cardH, 24);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.85)';
    ctx.stroke();

    ctx.font = `700 ${isPortrait ? 18 : 14}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = '#fde047';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KIKIMOOTV STORYBOX 3D', cx, topY + 24);

    ctx.font = `800 ${titleSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = '#fffbeb';
    titleLines.forEach((ln, idx) => {
      ctx.fillText(ln, cx, topY + 54 + idx * lineH);
    });
    ctx.restore();
  }

  // Broadcast StoryBox 3D word-by-word karaoke sing-along subtitles
  if (overlay.showSubtitles && overlay.lyric) {
    ctx.save();
    const gradH = isPortrait ? 380 : 185;
    const grad = ctx.createLinearGradient(0, ch - gradH, 0, ch);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0)');
    grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.56)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.88)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, ch - gradH, cw, gradH);

    const subSize = isPortrait ? 46 : 31;
    ctx.font = `800 ${subSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const maxLineW = cw - (isPortrait ? 110 : 160);
    const fullLines = wrapTextAll(ctx, overlay.lyric, maxLineW);
    const allWords = fullLines.flatMap((l) => l.split(/\s+/).filter(Boolean));
    const totalWords = Math.max(1, allWords.length);
    const activeWordIdx = Math.min(
      totalWords - 1,
      Math.floor(Math.max(0, Math.min(0.999, overlay.verseProgress)) * totalWords),
    );
    const pages = paginateWords(allWords, fullLines, 2);
    const activePage =
      pages.find((p) => activeWordIdx >= p.startWordIdx && activeWordIdx < p.startWordIdx + p.wordCount) ||
      pages[pages.length - 1];
    const lines = activePage?.lines ?? fullLines.slice(0, 2);

    const baseBottom = isPortrait ? 205 : 52;
    const lineStep = isPortrait ? 64 : 44;
    const startY = ch - baseBottom - (lines.length - 1) * (lineStep * 0.85);
    const spaceW = ctx.measureText(' ').width * 1.15;

    let runningWordIdx = activePage?.startWordIdx ?? 0;
    lines.forEach((line, lineIdx) => {
      const words = line.split(/\s+/).filter(Boolean);
      const lineW = words.reduce((acc, w, wi) => acc + ctx.measureText(w).width + (wi > 0 ? spaceW : 0), 0);
      let cursorX = (cw - lineW) / 2;
      const y = startY + lineIdx * lineStep;

      words.forEach((word, wi) => {
        const wW = ctx.measureText(word).width;
        const isCurrent = runningWordIdx === activeWordIdx;
        const isSpoken = runningWordIdx < activeWordIdx;

        ctx.save();
        if (isCurrent) {
          const midX = cursorX + wW / 2;
          ctx.translate(midX, y - 3);
          ctx.scale(1.09, 1.09);
          ctx.translate(-midX, -(y - 3));
        }
        ctx.lineWidth = isPortrait ? 10 : 6;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = isCurrent ? 'rgba(120, 53, 15, 0.96)' : 'rgba(11, 15, 25, 0.92)';
        ctx.strokeText(word, cursorX, y);
        ctx.fillStyle = isCurrent ? '#fde047' : isSpoken ? '#fef3c7' : '#ffffff';
        ctx.fillText(word, cursorX, y);
        ctx.restore();

        cursorX += wW + (wi < words.length - 1 ? spaceW : 0);
        runningWordIdx += 1;
      });
    });

    // Subtle warm progress hairline at bottom
    if (overlay.totalDurSec && overlay.totalDurSec > 0) {
      const pct = Math.min(1, Math.max(0, overlay.elapsedSec / overlay.totalDurSec));
      const barW = cw - (isPortrait ? 96 : 120);
      const barX = (cw - barW) / 2;
      const barY = ch - (isPortrait ? 64 : 18);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      drawRoundedRect(ctx, barX, barY, barW, 6, 3);
      ctx.fill();
      ctx.fillStyle = '#fde047';
      drawRoundedRect(ctx, barX, barY, Math.max(8, barW * pct), 6, 3);
      ctx.fill();
    }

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
      ? { mimeType, videoBitsPerSecond: 6_000_000 }
      : { videoBitsPerSecond: 6_000_000 };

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
