import * as THREE from 'three';
import type { TimeOfDay, WorldTheme } from './types';

export interface ProceduralTextureSet {
  grass: THREE.CanvasTexture;
  wood: THREE.CanvasTexture;
  road: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dispose: () => void;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextureSet {
  // 1. Soft painterly storybook meadow grass
  const grassCanvas = document.createElement('canvas');
  grassCanvas.width = 512;
  grassCanvas.height = 512;
  const gCtx = grassCanvas.getContext('2d')!;
  gCtx.fillStyle = '#5da44e';
  gCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 1600; i++) {
    const x = (i * 73) % 512;
    const y = (i * 137) % 512;
    const r = 6 + (i % 18);
    gCtx.fillStyle = i % 3 === 0 ? 'rgba(134, 197, 94, 0.22)' : 'rgba(67, 130, 56, 0.22)';
    gCtx.beginPath();
    gCtx.arc(x, y, r, 0, Math.PI * 2);
    gCtx.fill();
  }
  const grass = new THREE.CanvasTexture(grassCanvas);
  grass.colorSpace = THREE.SRGBColorSpace;
  grass.wrapS = THREE.RepeatWrapping;
  grass.wrapT = THREE.RepeatWrapping;
  grass.repeat.set(14, 14);
  grass.anisotropy = maxAnisotropy;

  // 2. Warm storybook timber plank grain
  const woodCanvas = document.createElement('canvas');
  woodCanvas.width = 256;
  woodCanvas.height = 256;
  const wCtx = woodCanvas.getContext('2d')!;
  wCtx.fillStyle = '#a46a3f';
  wCtx.fillRect(0, 0, 256, 256);
  for (let row = 0; row < 8; row++) {
    const y = row * 32;
    wCtx.fillStyle = row % 2 === 0 ? 'rgba(255,235,205,0.08)' : 'rgba(60,30,10,0.09)';
    wCtx.fillRect(0, y, 256, 30);
    wCtx.fillStyle = 'rgba(55,28,12,0.28)';
    wCtx.fillRect(0, y + 30, 256, 2);
  }
  const wood = new THREE.CanvasTexture(woodCanvas);
  wood.colorSpace = THREE.SRGBColorSpace;
  wood.wrapS = THREE.RepeatWrapping;
  wood.wrapT = THREE.RepeatWrapping;
  wood.repeat.set(2, 2);
  wood.anisotropy = maxAnisotropy;

  // 3. Storybook asphalt & warm dashed lane road
  const roadCanvas = document.createElement('canvas');
  roadCanvas.width = 256;
  roadCanvas.height = 256;
  const rCtx = roadCanvas.getContext('2d')!;
  rCtx.fillStyle = '#475569';
  rCtx.fillRect(0, 0, 256, 256);
  rCtx.fillStyle = '#cbd5e1';
  rCtx.fillRect(0, 0, 14, 256);
  rCtx.fillRect(242, 0, 14, 256);
  rCtx.fillStyle = '#fbbf24';
  rCtx.fillRect(122, 24, 12, 84);
  rCtx.fillRect(122, 152, 12, 84);
  const road = new THREE.CanvasTexture(roadCanvas);
  road.colorSpace = THREE.SRGBColorSpace;
  road.wrapS = THREE.RepeatWrapping;
  road.wrapT = THREE.RepeatWrapping;
  road.repeat.set(1, 14);
  road.anisotropy = maxAnisotropy;

  // 4. Soft radial contact shadow
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 128;
  shadowCanvas.height = 128;
  const sCtx = shadowCanvas.getContext('2d')!;
  const grad = sCtx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(12, 16, 28, 0.55)');
  grad.addColorStop(0.55, 'rgba(12, 16, 28, 0.22)');
  grad.addColorStop(1, 'rgba(12, 16, 28, 0)');
  sCtx.fillStyle = grad;
  sCtx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(shadowCanvas);
  contactShadow.colorSpace = THREE.SRGBColorSpace;

  return {
    grass,
    wood,
    road,
    contactShadow,
    dispose: () => {
      grass.dispose();
      wood.dispose();
      road.dispose();
      contactShadow.dispose();
    },
  };
}

export function createSkyGradientTexture(
  timeOfDay: TimeOfDay,
  worldTheme?: WorldTheme
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 512);

  if (worldTheme === 'space_cosmos') {
    grad.addColorStop(0, '#020617');
    grad.addColorStop(0.45, '#1e1b4b');
    grad.addColorStop(0.8, '#312e81');
    grad.addColorStop(1, '#4c1d95');
  } else if (worldTheme === 'candy_land' && timeOfDay !== 'night') {
    grad.addColorStop(0, '#f472b6');
    grad.addColorStop(0.45, '#fbcfe8');
    grad.addColorStop(0.8, '#fde68a');
    grad.addColorStop(1, '#fef9c3');
  } else if (worldTheme === 'coral' && timeOfDay !== 'night') {
    grad.addColorStop(0, '#0284c7');
    grad.addColorStop(0.35, '#0ea5e9');
    grad.addColorStop(0.7, '#38bdf8');
    grad.addColorStop(1, '#99f6e4');
  } else if (timeOfDay === 'night') {
    grad.addColorStop(0, '#070b1a');
    grad.addColorStop(0.45, '#132043');
    grad.addColorStop(0.78, '#233b6e');
    grad.addColorStop(1, '#2b3d5e');
  } else if (timeOfDay === 'sunset') {
    grad.addColorStop(0, '#2a2a5e');
    grad.addColorStop(0.35, '#8c446c');
    grad.addColorStop(0.68, '#f08754');
    grad.addColorStop(1, '#fbd18e');
  } else {
    grad.addColorStop(0, '#3b82f6');
    grad.addColorStop(0.48, '#7dd3fc');
    grad.addColorStop(0.84, '#bae6fd');
    grad.addColorStop(1, '#e0f2fe');
  }

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function getAtmospherePalette(timeOfDay: TimeOfDay, worldTheme?: WorldTheme) {
  if (worldTheme === 'space_cosmos') {
    return {
      fogColor: 0x1e1b4b,
      fogDensity: 0.012,
      keyColor: 0xe0e7ff,
      keyIntensity: 2.1,
      hemiSky: 0x818cf8,
      hemiGround: 0x312e81,
      hemiIntensity: 1.05,
      rimColor: 0x38bdf8,
      rimIntensity: 1.3,
      groundTint: 0x4338ca,
    };
  }
  if (worldTheme === 'candy_land' && timeOfDay !== 'night') {
    return {
      fogColor: 0xfbcfe8,
      fogDensity: 0.011,
      keyColor: 0xfffbeb,
      keyIntensity: 2.3,
      hemiSky: 0xf9a8d4,
      hemiGround: 0xfda4af,
      hemiIntensity: 1.1,
      rimColor: 0xfef08a,
      rimIntensity: 0.95,
      groundTint: 0xf9a8d4,
    };
  }
  if (worldTheme === 'coral' && timeOfDay !== 'night') {
    return {
      fogColor: 0x38bdf8,
      fogDensity: 0.014,
      keyColor: 0xe0f2fe,
      keyIntensity: 2.35,
      hemiSky: 0x7dd3fc,
      hemiGround: 0x0e7490,
      hemiIntensity: 1.2,
      rimColor: 0xfde68a,
      rimIntensity: 1.0,
      groundTint: 0xfde68a,
    };
  }
  if (timeOfDay === 'night') {
    return {
      fogColor: 0x1a2a4c,
      fogDensity: 0.017,
      keyColor: 0xdbeafe,
      keyIntensity: 1.55,
      hemiSky: 0x60a5fa,
      hemiGround: 0x1e293b,
      hemiIntensity: 0.9,
      rimColor: 0xfde68a,
      rimIntensity: 1.15,
      groundTint: 0x3b6c4c,
    };
  }
  if (timeOfDay === 'sunset') {
    return {
      fogColor: 0xf2b585,
      fogDensity: 0.015,
      keyColor: 0xffd08a,
      keyIntensity: 2.35,
      hemiSky: 0xfca5a5,
      hemiGround: 0x5c4738,
      hemiIntensity: 0.95,
      rimColor: 0xfef08a,
      rimIntensity: 1.05,
      groundTint: 0x7cb057,
    };
  }
  return {
    fogColor: 0xc2e7ff,
    fogDensity: 0.012,
    keyColor: 0xfff7e6,
    keyIntensity: 2.25,
    hemiSky: 0x93c5fd,
    hemiGround: 0x5b6b4c,
    hemiIntensity: 1.05,
    rimColor: 0xfef08a,
    rimIntensity: 0.85,
    groundTint: 0x8ad06f,
  };
}
