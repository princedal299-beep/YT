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
  triggerCharacterReaction,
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
  speechEnergy?: number;
}

export interface StageInteractEvent {
  kind: 'character' | 'prop' | 'celebrate';
  id: string;
  name: string;
  message: string;
  propKind?: string;
}

export interface StageControllerOptions {
  manualStep?: boolean;
  width?: number;
  height?: number;
  onInteract?: (event: StageInteractEvent) => void;
}

interface BurstParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  scale: number;
  color: THREE.Color;
}

const MAX_BURST_PARTICLES = 64;
const _dummyParticle = new THREE.Object3D();
const _worldPosTmp = new THREE.Vector3();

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
  private currentWorldTheme: WorldTheme = 'meadow';
  private charactersGroup: THREE.Group;
  private characterRigs: CharacterRig[] = [];

  private burstMesh: THREE.InstancedMesh;
  private burstParticles: BurstParticle[] = [];
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private hoveredCharacterId: string | null = null;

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
  private onInteractCallback: ((event: StageInteractEvent) => void) | null = null;
  private speechEnergyProvider: (() => number) | null = null;

  constructor(
    container: HTMLElement,
    onAfterRender?: (canvas: HTMLCanvasElement) => void,
    onContextLost?: (lost: boolean) => void,
    options: StageControllerOptions = {}
  ) {
    this.container = container;
    this.onAfterRenderCallback = onAfterRender || null;
    this.onContextLostCallback = onContextLost || null;
    this.onInteractCallback = options.onInteract || null;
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
      antialias: !this.isSoftwareGl,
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
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    // Keep RoomEnvironment active on both GPU and software WebGL so renders look consistently plush and warm
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextures(maxAniso);

    this.skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(120, 24, 16), this.skyMat);
    this.scene.add(this.skyDome);

    this.hemiLight = new THREE.HemisphereLight(0xa5d8ff, 0x6b7f55, 1.15);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff8ea, 2.45);
    this.keyLight.position.set(9, 14, 9);
    this.keyLight.castShadow = !this.isSoftwareGl;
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

    // Warm soft fill light opposite the key light for cinematic StoryBox 3D rounding
    const fillLight = new THREE.DirectionalLight(0xffe4e6, 0.72);
    fillLight.position.set(-9, 6, 8);
    this.scene.add(fillLight);

    this.rimLight = new THREE.DirectionalLight(0xfef3c7, 0.95);
    this.rimLight.position.set(-8, 7, -10);
    this.scene.add(this.rimLight);

    this.charactersGroup = new THREE.Group();
    this.scene.add(this.charactersGroup);

    const burstGeo = new THREE.OctahedronGeometry(0.11, 0);
    const burstMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.burstMesh = new THREE.InstancedMesh(burstGeo, burstMat, MAX_BURST_PARTICLES);
    this.burstMesh.frustumCulled = false;
    this.burstMesh.count = 0;
    this.scene.add(this.burstMesh);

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
      this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
      this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
      this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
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

  private updatePointerNdc(ev: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private findPropId(obj: THREE.Object3D | null): string | null {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (typeof cur.userData?.propId === 'string') return cur.userData.propId;
      cur = cur.parent;
    }
    return null;
  }

  private findCharacterId(obj: THREE.Object3D | null): string | null {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (typeof cur.userData?.characterId === 'string') return cur.userData.characterId;
      cur = cur.parent;
    }
    return null;
  }

  private handlePointerDown = (ev: PointerEvent) => {
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
  };

  private handlePointerMove = (ev: PointerEvent) => {
    if (this.destroyed || this.manualStep) return;
    this.updatePointerNdc(ev);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const targets: THREE.Object3D[] = [
      ...this.characterRigs.map((r) => r.body),
      ...(this.worldHandles?.interactiveProps.map((p) => p.mesh) || []),
    ];
    const hits = this.raycaster.intersectObjects(targets, true);
    const charHitId = hits.length > 0 ? this.findCharacterId(hits[0].object) : null;
    const propHitId = hits.length > 0 ? this.findPropId(hits[0].object) : null;

    this.hoveredCharacterId = charHitId;
    this.renderer.domElement.style.cursor = charHitId || propHitId ? 'pointer' : 'grab';
  };

  private handlePointerUp = (ev: PointerEvent) => {
    if (this.destroyed || this.manualStep) return;
    const dx = ev.clientX - this.pointerDownPos.x;
    const dy = ev.clientY - this.pointerDownPos.y;
    if (dx * dx + dy * dy > 36) return; // Dragged to orbit; do not treat as tap

    this.updatePointerNdc(ev);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const charHits = this.raycaster.intersectObjects(
      this.characterRigs.map((r) => r.body),
      true
    );
    if (charHits.length > 0) {
      const charId = this.findCharacterId(charHits[0].object);
      if (charId) {
        this.triggerCharacterById(charId);
        return;
      }
    }

    if (this.worldHandles && this.worldHandles.interactiveProps.length > 0) {
      const propHits = this.raycaster.intersectObjects(
        this.worldHandles.interactiveProps.map((p) => p.mesh),
        true
      );
      if (propHits.length > 0) {
        const propId = this.findPropId(propHits[0].object);
        const prop = this.worldHandles.interactiveProps.find((p) => p.id === propId);
        if (prop) {
          const message = prop.onTap();
          prop.mesh.getWorldPosition(_worldPosTmp);
          this.spawnBurst(_worldPosTmp, [0xfef08a, 0x38bdf8, 0xf472b6, 0x4ade80]);
          this.onInteractCallback?.({
            kind: 'prop',
            id: prop.id,
            name: prop.label,
            propKind: prop.kind,
            message,
          });
        }
      }
    }
  };

  public spawnBurst(origin: THREE.Vector3, palette = [0xfde047, 0xf472b6, 0x38bdf8, 0x4ade80]) {
    for (let i = 0; i < 16; i++) {
      if (this.burstParticles.length >= MAX_BURST_PARTICLES) {
        this.burstParticles.shift();
      }
      const theta = Math.random() * Math.PI * 2;
      const speed = 1.6 + Math.random() * 2.4;
      this.burstParticles.push({
        pos: origin.clone().add(new THREE.Vector3(0, 0.2, 0)),
        vel: new THREE.Vector3(
          Math.cos(theta) * speed,
          2.2 + Math.random() * 2.4,
          Math.sin(theta) * speed
        ),
        life: 0.85,
        maxLife: 0.85,
        scale: 0.85 + Math.random() * 0.65,
        color: new THREE.Color(palette[i % palette.length]),
      });
    }
  }

  public triggerCharacterById(id: string) {
    const rig = this.characterRigs.find((r) => r.id === id);
    if (!rig) return;
    triggerCharacterReaction(rig);
    rig.root.getWorldPosition(_worldPosTmp);
    _worldPosTmp.y += rig.baseFloatY + 1.35;
    this.spawnBurst(_worldPosTmp);
    const greetings: Record<string, string> = {
      boy: 'Leo Explorer: "Woohoo! Let\'s explore & sing together!"',
      girl: 'Maya Sunshine: "Yay! Dance and sing along with us!"',
      dino: 'Rex Baby Dino: "Roar-giggle! Look at that!"',
      bunny: 'Clover Bunny: "Hop, hop, hooray! What a sunny day!"',
      fox: 'Rusty Fox: "Yippee! Let\'s discover something new!"',
      duck: 'Sunny Duck: "Quack, quack! Splash along with the song!"',
      bear: 'Honey Bear: "Big warm hug and a happy rhyme!"',
      sheep: 'Woolly Lamb: "Baa-la-la! Cozy singing time!"',
      robot: 'Bleep Buddy: "Beep-boop! Smart puzzle activated!"',
      rocket: 'Zoom Rocket: "Blast off to the stars! 3, 2, 1!"',
      panda: 'Pip Panda: "Yay! Let\'s count & play together!"',
      elephant: 'Milo Elephant: "Toot-toot! Happy dance time!"',
      star: 'Sunny Star: "Twinkle! You found a golden wish!"',
      submarine: 'Rainbow Sub: "Splash! Look at all the glowing bubbles!"',
      bus: 'Happy Bus: "Beep beep! All aboard!"',
      boat: 'Explorer Boat: "Row, row, row along the stream!"',
    };
    this.onInteractCallback?.({
      kind: 'character',
      id: rig.id,
      name: rig.name,
      message: greetings[rig.kind] || `${rig.name}: "Hooray!"`,
    });
  }

  public triggerCelebration() {
    for (const rig of this.characterRigs) {
      triggerCharacterReaction(rig, 'jump');
      rig.root.getWorldPosition(_worldPosTmp);
      _worldPosTmp.y += rig.baseFloatY + 1.4;
      this.spawnBurst(_worldPosTmp);
    }
    this.onInteractCallback?.({
      kind: 'celebrate',
      id: 'celebrate',
      name: 'KikiMooTv Cast',
      message: 'Sparkle Celebration! Everyone is dancing!',
    });
  }

  public resetCamera() {
    this.manualOrbitActive = false;
  }

  public setAtmosphere(timeOfDay: TimeOfDay) {
    const palette = getAtmospherePalette(timeOfDay, this.currentWorldTheme);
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
    this.skyTexture = createSkyGradientTexture(timeOfDay, this.currentWorldTheme);
    this.skyMat.map = this.skyTexture;
    this.skyMat.needsUpdate = true;
  }

  public loadScene(
    worldTheme: WorldTheme,
    timeOfDay: TimeOfDay,
    characters: RhymeCharacter[]
  ) {
    this.elapsed = 0;
    this.currentWorldTheme = worldTheme;
    this.setAtmosphere(timeOfDay);

    if (this.worldHandles) {
      this.scene.remove(this.worldHandles.group);
      this.worldHandles.dispose();
      this.worldHandles = null;
    }
    this.worldHandles = buildWorldTheme(worldTheme, timeOfDay, this.textures);
    this.scene.add(this.worldHandles.group);

    this.clearCharacters();
    const isPortrait = this.camera.aspect < 1;
    const spreadScale = isPortrait ? 0.68 : 1.0;
    const count = characters.length;
    const isCenterKind = (kind: string) =>
      kind === 'bus' || kind === 'boat' || kind === 'star' || kind === 'submarine' || kind === 'rocket';
    const hasVehicleOrStar = characters.some((c) => isCenterKind(c.kind));
    let centerpiecesPlaced = 0;
    let sidePlaced = 0;

    characters.forEach((char, idx) => {
      let x = 0;
      let z = 0;
      let rotY = 0;

      if (isCenterKind(char.kind)) {
        // Defensive guard: if two centerpieces ever appear together, offset them apart instead of stacking at x=0
        x = centerpiecesPlaced === 0 ? 0 : (centerpiecesPlaced % 2 === 1 ? -2.6 : 2.6) * spreadScale;
        z = char.kind === 'boat' ? 0.1 : -0.35;
        rotY = centerpiecesPlaced === 0 ? 0.22 : -0.22;
        centerpiecesPlaced += 1;
      } else if (count === 1) {
        x = 0;
        z = 0.3;
        rotY = 0;
      } else if (count === 2) {
        x = (idx === 0 ? -1.75 : 1.75) * spreadScale;
        z = 0.4;
        rotY = idx === 0 ? 0.24 : -0.24;
      } else if (hasVehicleOrStar) {
        x = (sidePlaced === 0 ? -2.3 : 2.3) * spreadScale;
        z = 0.85;
        rotY = sidePlaced === 0 ? 0.32 : -0.32;
        sidePlaced += 1;
      } else {
        const spread = (idx - 1) * 2.15 * spreadScale;
        x = spread;
        z = idx === 1 ? 0.15 : 0.72;
        rotY = -spread * 0.12;
      }

      const rig = createCharacterRig(
        char.id,
        char.name,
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

  public setSpeechEnergyProvider(provider: (() => number) | null) {
    this.speechEnergyProvider = provider;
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
    const zMul = this.camera.aspect < 1 ? 1.42 : 1.0;
    switch (preset) {
      case 'hero':
        _camTargetPos.set(Math.sin(elapsed * 0.3) * 1.15, 2.7, 8.2 * zMul);
        _camTargetLook.set(0, 1.5, 0);
        break;
      case 'orbit': {
        // Gentle front-facing arc (±35°) so characters always face the camera smiling
        const angle = Math.sin(elapsed * 0.34) * 0.62;
        const r = 9.4 * zMul;
        _camTargetPos.set(Math.sin(angle) * r, 3.6 + Math.sin(elapsed * 0.55) * 0.38, Math.cos(angle) * r);
        _camTargetLook.set(0, 1.45, 0);
        break;
      }
      case 'closeup':
        _camTargetPos.set(Math.sin(elapsed * 0.4) * 0.9, 2.35, 6.8 * zMul);
        _camTargetLook.set(0, 1.5, 0.2);
        break;
      case 'low':
        _camTargetPos.set(Math.sin(elapsed * 0.25) * 1.8, 1.65, 8.8 * zMul);
        _camTargetLook.set(0, 2.0, 0);
        break;
      case 'wide':
      default:
        _camTargetPos.set(Math.sin(elapsed * 0.22) * 1.6, 4.1, 10.6 * zMul);
        _camTargetLook.set(0, 1.45, -0.2);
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
    const liveSpeechEnergy =
      typeof this.state.speechEnergy === 'number'
        ? this.state.speechEnergy
        : this.speechEnergyProvider
          ? this.speechEnergyProvider()
          : -1;
    for (let i = 0; i < this.characterRigs.length; i++) {
      const rig = this.characterRigs[i];
      const targetHover = this.hoveredCharacterId === rig.id ? 1 : 0;
      rig.hoverBoost = THREE.MathUtils.damp(rig.hoverBoost, targetHover, 10, dt);
      animateCharacterRig(
        rig,
        this.state.choreography,
        this.elapsed,
        beatHz,
        i,
        this.state.isPlaying,
        dt,
        liveSpeechEnergy
      );
    }

    // Step 3D interactive sparkle burst particles
    for (let i = this.burstParticles.length - 1; i >= 0; i--) {
      const p = this.burstParticles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.burstParticles.splice(i, 1);
        continue;
      }
      p.vel.y -= 5.4 * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    this.burstMesh.count = this.burstParticles.length;
    for (let i = 0; i < this.burstParticles.length; i++) {
      const p = this.burstParticles[i];
      const ratio = Math.max(0, p.life / p.maxLife);
      _dummyParticle.position.copy(p.pos);
      _dummyParticle.rotation.set(this.elapsed * 5 + i, this.elapsed * 4, 0);
      _dummyParticle.scale.setScalar(p.scale * ratio);
      _dummyParticle.updateMatrix();
      this.burstMesh.setMatrixAt(i, _dummyParticle.matrix);
      this.burstMesh.setColorAt(i, p.color);
    }
    if (this.burstParticles.length > 0) {
      this.burstMesh.instanceMatrix.needsUpdate = true;
      if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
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
      this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
      this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
      this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    }
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);

    this.burstMesh.geometry.dispose();
    (this.burstMesh.material as THREE.Material).dispose();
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
