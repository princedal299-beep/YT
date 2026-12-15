import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  CameraPreset,
  ChoreographyMove,
  RhymeCharacter,
  TimeOfDay,
  WorldTheme,
} from './types';
import {
  animateCharacterRig,
  createCharacterRig,
  type CharacterRig,
} from './characters';
import {
  createProceduralTextures,
  createSkyGradientTexture,
  getAtmospherePalette,
  type ProceduralTextureSet,
} from './materials';
import { buildWorldTheme, type WorldHandles } from './worlds';

export interface StageSyncState {
  isPlaying: boolean;
  choreography: ChoreographyMove;
  cameraPreset: CameraPreset | 'auto';
  verseCameraPreset: CameraPreset;
  tempoBpm: number;
}

export interface StageControllerOptions {
  manualStep?: boolean;
  width?: number;
  height?: number;
}

const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class NurseryStageController {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls | null = null;
  private isSoftwareGl: boolean;
  private manualStep: boolean;
  private textures: ProceduralTextureSet;

  private keyLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private skyDome: THREE.Mesh;
  private skyMat: THREE.MeshBasicMaterial;
  private skyTexture: THREE.CanvasTexture | null = null;

  private worldHandles: WorldHandles | null = null;
  private charactersGroup: THREE.Group;
  private characterRigs: CharacterRig[] = [];

  private state: StageSyncState = {
    isPlaying: false,
    choreography: 'float',
    cameraPreset: 'auto',
    verseCameraPreset: 'wide',
    tempoBpm: 96,
  };

  private manualOrbitActive = false;
  private frameId = 0;
  private destroyed = false;
  private clock = new THREE.Clock();
  private elapsed = 0;
  private onAfterRenderCallback: ((canvas: HTMLCanvasElement) => void) | null = null;
  private onContextLostCallback: ((lost: boolean) => void) | null = null;

  constructor(
    container: HTMLElement,
    onAfterRender?: (canvas: HTMLCanvasElement) => void,
    onContextLost?: (lost: boolean) => void,
    options: StageControllerOptions = {}
  ) {
    this.container = container;
    this.onAfterRenderCallback = onAfterRender || null;
    this.onContextLostCallback = onContextLost || null;
    this.manualStep = Boolean(options.manualStep);
    this.isSoftwareGl = detectSoftwareGl();

    this.scene = new THREE.Scene();

    const width = Math.max(1, options.width ?? container.clientWidth);
    const height = Math.max(1, options.height ?? container.clientHeight);
    const aspect = width / height;
    const isPortrait = aspect < 1;

    this.camera = new THREE.PerspectiveCamera(isPortrait ? 52 : 42, aspect, 0.1, 200);
    this.camera.position.set(0, isPortrait ? 3.8 : 4.2, isPortrait ? 12.2 : 10.6);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.manualStep ? true : !this.isSoftwareGl,
      preserveDrawingBuffer: this.manualStep,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.manualStep || this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled = this.manualStep || !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextures(maxAniso);

    this.skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(120, 24, 16), this.skyMat);
    this.scene.add(this.skyDome);

    this.hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x4b5563, 1.0);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff5dc, 2.2);
    this.keyLight.position.set(9, 14, 9);
    this.keyLight.castShadow = this.manualStep || !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.width = 1024;
    this.keyLight.shadow.mapSize.height = 1024;
    this.keyLight.shadow.camera.near = 1;
    this.keyLight.shadow.camera.far = 42;
    const d = 12;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xfef08a, 0.85);
    this.rimLight.position.set(-8, 7, -10);
    this.scene.add(this.rimLight);

    this.charactersGroup = new THREE.Group();
    this.scene.add(this.charactersGroup);

    if (!this.manualStep) {
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = !this.isSoftwareGl;
      this.controls.dampingFactor = 0.07;
      this.controls.minDistance = 4.2;
      this.controls.maxDistance = 20;
      this.controls.maxPolarAngle = Math.PI * 0.47;
      this.controls.target.set(0, 1.45, 0);
      this.controls.update();
      this.controls.addEventListener('start', () => {
        this.manualOrbitActive = true;
      });
      window.addEventListener('resize', this.handleResize);
    }

    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);

    if (!this.manualStep) {
      if (!this.isSoftwareGl) {
        this.renderer.compile(this.scene, this.camera);
      }
      this.startLoop();
    }
  }

  public getDomElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.onContextLostCallback?.(true);
  };

  private handleContextRestored = () => {
    this.onContextLostCallback?.(false);
  };

  private handleResize = () => {
    if (this.destroyed || this.manualStep) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.fov = width < height ? 52 : 42;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  public loadScene(
    worldTheme: WorldTheme,
    timeOfDay: TimeOfDay,
    characters: RhymeCharacter[]
  ) {
    this.elapsed = 0;
    const palette = getAtmospherePalette(timeOfDay);
    this.scene.fog = new THREE.FogExp2(palette.fogColor, palette.fogDensity);
    this.scene.background = new THREE.Color(palette.fogColor);

    this.keyLight.color.setHex(palette.keyColor);
    this.keyLight.intensity = palette.keyIntensity;
    this.hemiLight.color.setHex(palette.hemiSky);
    this.hemiLight.groundColor.setHex(palette.hemiGround);
    this.hemiLight.intensity = palette.hemiIntensity;
    this.rimLight.color.setHex(palette.rimColor);
    this.rimLight.intensity = palette.rimIntensity;

    if (this.skyTexture) this.skyTexture.dispose();
    this.skyTexture = createSkyGradientTexture(timeOfDay);
    this.skyMat.map = this.skyTexture;
    this.skyMat.needsUpdate = true;

    if (this.worldHandles) {
      this.scene.remove(this.worldHandles.group);
      this.worldHandles.dispose();
      this.worldHandles = null;
    }
    this.worldHandles = buildWorldTheme(worldTheme, timeOfDay, this.textures);
    this.scene.add(this.worldHandles.group);

    this.clearCharacters();
    const isPortrait = this.camera.aspect < 1;
    const spreadScale = isPortrait ? 0.72 : 1.0;
    const count = characters.length;

    characters.forEach((char, idx) => {
      let x = 0;
      let z = 0;
      let rotY = 0;

      if (char.kind === 'bus') {
        x = 0;
        z = -0.35;
        rotY = 0.25;
      } else if (char.kind === 'boat') {
        x = 0;
        z = 0.1;
        rotY = 0.32;
      } else if (char.kind === 'star') {
        x = 0;
        z = -0.3;
        rotY = 0;
      } else if (count === 1) {
        x = 0;
        z = 0.3;
        rotY = 0;
      } else if (count === 2) {
        x = (idx === 0 ? -1.85 : 1.85) * spreadScale;
        z = 0.4;
        rotY = idx === 0 ? 0.25 : -0.25;
      } else {
        const hasVehicleOrStar = characters.some(
          (c) => c.kind === 'bus' || c.kind === 'boat' || c.kind === 'star'
        );
        if (hasVehicleOrStar) {
          const nonVehicleIdx = characters
            .slice(0, idx)
            .filter((c) => c.kind !== 'bus' && c.kind !== 'boat' && c.kind !== 'star').length;
          x = (nonVehicleIdx === 0 ? -2.75 : 2.75) * spreadScale;
          z = 0.75;
          rotY = nonVehicleIdx === 0 ? 0.38 : -0.38;
        } else {
          const spread = (idx - 1) * 2.25 * spreadScale;
          x = spread;
          z = idx === 1 ? 0.15 : 0.75;
          rotY = -spread * 0.12;
        }
      }

      const rig = createCharacterRig(
        char.id,
        char.kind,
        char.accentColor,
        new THREE.Vector3(x, 0, z),
        rotY,
        this.textures.contactShadow
      );
      this.charactersGroup.add(rig.root);
      this.characterRigs.push(rig);
    });

    this.manualOrbitActive = false;
  }

  public syncState(next: Partial<StageSyncState>, resumeDirectorCamera = false) {
    this.state = { ...this.state, ...next };
    if (resumeDirectorCamera) {
      this.manualOrbitActive = false;
    }
  }

  private clearCharacters() {
    for (const rig of this.characterRigs) {
      this.charactersGroup.remove(rig.root);
      rig.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mat) => mat.dispose());
          } else {
            m.material.dispose();
          }
        }
      });
    }
    this.characterRigs = [];
  }

  private computeDirectorCamera(preset: CameraPreset, elapsed: number) {
    const zMul = this.camera.aspect < 1 ? 1.24 : 1.0;
    switch (preset) {
      case 'hero':
        _camTargetPos.set(Math.sin(elapsed * 0.3) * 1.4, 2.8, 7.6 * zMul);
        _camTargetLook.set(0, 1.55, 0);
        break;
      case 'orbit': {
        const angle = elapsed * 0.36;
        const r = 9.5 * zMul;
        _camTargetPos.set(Math.sin(angle) * r, 4.1 + Math.sin(elapsed * 0.6) * 0.45, Math.cos(angle) * r);
        _camTargetLook.set(0, 1.4, 0);
        break;
      }
      case 'closeup':
        _camTargetPos.set(Math.sin(elapsed * 0.4) * 1.1, 2.2, 5.8 * zMul);
        _camTargetLook.set(0, 1.5, 0.2);
        break;
      case 'low':
        _camTargetPos.set(Math.sin(elapsed * 0.25) * 2.2, 1.55, 8.6 * zMul);
        _camTargetLook.set(0, 2.1, 0);
        break;
      case 'wide':
      default:
        _camTargetPos.set(Math.sin(elapsed * 0.22) * 2.0, 4.3, 10.8 * zMul);
        _camTargetLook.set(0, 1.45, -0.4);
        break;
    }
  }

  public stepFrame(dt: number, next?: Partial<StageSyncState>): HTMLCanvasElement {
    if (next) {
      this.state = { ...this.state, ...next };
    }
    this.elapsed += dt;

    this.worldHandles?.update(this.elapsed, this.state.isPlaying);

    const beatHz = this.state.tempoBpm / 60;
    for (let i = 0; i < this.characterRigs.length; i++) {
      animateCharacterRig(
        this.characterRigs[i],
        this.state.choreography,
        this.elapsed,
        beatHz,
        i,
        this.state.isPlaying,
        dt
      );
    }

    if (!this.manualOrbitActive) {
      const activePreset =
        this.state.cameraPreset === 'auto'
          ? this.state.verseCameraPreset
          : this.state.cameraPreset;
      this.computeDirectorCamera(activePreset, this.elapsed);

      const dampLambda = 2.8;
      this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, _camTargetPos.x, dampLambda, dt);
      this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, _camTargetPos.y, dampLambda, dt);
      this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, _camTargetPos.z, dampLambda, dt);

      if (this.controls) {
        this.controls.target.x = THREE.MathUtils.damp(this.controls.target.x, _camTargetLook.x, dampLambda, dt);
        this.controls.target.y = THREE.MathUtils.damp(this.controls.target.y, _camTargetLook.y, dampLambda, dt);
        this.controls.target.z = THREE.MathUtils.damp(this.controls.target.z, _camTargetLook.z, dampLambda, dt);
      } else {
        this.camera.lookAt(_camTargetLook);
      }
    }

    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
    this.onAfterRenderCallback?.(this.renderer.domElement);
    return this.renderer.domElement;
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.destroyed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private startLoop() {
    this.clock.start();
    const tick = () => {
      if (this.destroyed) return;
      const dt = Math.min(this.clock.getDelta(), 0.08);
      this.stepFrame(dt);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.frameId = window.setTimeout(tick, 16);
    } else {
      this.frameId = requestAnimationFrame(tick);
    }
  }

  public dispose() {
    this.destroyed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    if (!this.manualStep) {
      window.removeEventListener('resize', this.handleResize);
    }
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);

    this.clearCharacters();
    if (this.worldHandles) {
      this.worldHandles.dispose();
      this.worldHandles = null;
    }
    this.textures.dispose();
    if (this.skyTexture) this.skyTexture.dispose();
    this.skyDome.geometry.dispose();
    this.skyMat.dispose();
    this.controls?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
