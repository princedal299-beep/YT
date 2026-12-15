import { useEffect, useRef } from 'react';
import { NurseryStageController, type StageSyncState } from './stageController';
import { drawComposited3DFrame, type VideoOverlayState } from './videoRecorder';
import type { Stage3DProject } from './types';

declare global {
  interface Window {
    __KIKIMOOTV_STAGE__?: {
      ready: boolean;
      loadProject: (project: Stage3DProject) => { ok: boolean; characters: string[] };
      renderFrame: (dt: number, state: StageSyncState, overlay: VideoOverlayState) => string;
    };
  }
}

export default function HeadlessRenderApp() {
  const glContainerRef = useRef<HTMLDivElement | null>(null);
  const compositorRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const glContainer = glContainerRef.current;
    const compositor = compositorRef.current;
    if (!glContainer || !compositor) return;

    compositor.width = 1080;
    compositor.height = 1920;
    const ctx = compositor.getContext('2d')!;

    const stage = new NurseryStageController(glContainer, undefined, undefined, {
      manualStep: true,
      width: 1080,
      height: 1920,
    });

    window.__KIKIMOOTV_STAGE__ = {
      ready: true,
      loadProject(project: Stage3DProject) {
        stage.loadScene(project.worldTheme, project.timeOfDay, project.characters);
        return {
          ok: true,
          characters: project.characters.map((c) => `${c.name} (${c.kind})`),
        };
      },
      renderFrame(dt: number, state: StageSyncState, overlay: VideoOverlayState) {
        const glCanvas = stage.stepFrame(dt, state);
        drawComposited3DFrame(ctx, 1080, 1920, glCanvas, overlay);
        return compositor.toDataURL('image/jpeg', 0.92);
      },
    };

    return () => {
      delete window.__KIKIMOOTV_STAGE__;
      stage.dispose();
    };
  }, []);

  return (
    <div style={{ width: 1080, height: 1920, position: 'relative', overflow: 'hidden', background: '#0f172a' }}>
      <div
        ref={glContainerRef}
        style={{ width: 1080, height: 1920, position: 'absolute', left: -9999, top: 0 }}
      />
      <canvas
        id="render-canvas"
        ref={compositorRef}
        width={1080}
        height={1920}
        style={{ width: 1080, height: 1920, display: 'block' }}
      />
    </div>
  );
}
