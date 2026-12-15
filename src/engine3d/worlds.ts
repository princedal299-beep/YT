import * as THREE from 'three';
import type { TimeOfDay, WorldTheme } from './types';
import { getAtmospherePalette, type ProceduralTextureSet } from './materials';

export interface WorldHandles {
  group: THREE.Group;
  update: (elapsed: number, isPlaying: boolean) => void;
  dispose: () => void;
}

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

function createStorybookTree(trunkMat: THREE.Material, foliageMat: THREE.Material, scale = 1): THREE.Group {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.3, 1.5, 10), trunkMat);
  trunk.position.y = 0.75;
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  tree.add(trunk);

  const puff1 = new THREE.Mesh(new THREE.SphereGeometry(0.95, 14, 12), foliageMat);
  puff1.position.set(0, 1.95, 0);
  puff1.castShadow = true;
  tree.add(puff1);

  const puff2 = new THREE.Mesh(new THREE.SphereGeometry(0.68, 12, 10), foliageMat);
  puff2.position.set(0.45, 2.38, 0.2);
  puff2.castShadow = true;
  tree.add(puff2);

  const puff3 = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 10), foliageMat);
  puff3.position.set(-0.42, 2.28, -0.18);
  tree.add(puff3);

  tree.scale.setScalar(scale);
  return tree;
}

function createCloudCluster(mat: THREE.Material, scale = 1): THREE.Group {
  const cloud = new THREE.Group();
  const puffs: [number, number, number, number][] = [
    [0, 0, 0, 1.15],
    [-1.0, -0.18, 0.1, 0.85],
    [1.05, -0.15, -0.05, 0.9],
    [0.38, 0.45, 0.1, 0.78],
  ];
  for (const [x, y, z, r] of puffs) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), mat);
    m.position.set(x, y, z);
    cloud.add(m);
  }
  cloud.scale.setScalar(scale);
  return cloud;
}

function createCottage(
  wallColor: number,
  roofColor: number,
  isNight: boolean,
  woodTex: THREE.Texture
): THREE.Group {
  const house = new THREE.Group();
  const wallMat = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.85 });
  const roofMat = new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.72 });
  const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.75 });
  const windowMat = new THREE.MeshStandardMaterial({
    color: isNight ? 0xfef08a : 0xbae6fd,
    emissive: isNight ? 0xfbbf24 : 0x000000,
    emissiveIntensity: isNight ? 1.15 : 0,
    roughness: 0.22,
  });

  const base = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.0, 2.3), wallMat);
  base.position.y = 1.0;
  base.castShadow = true;
  base.receiveShadow = true;
  house.add(base);

  const roof = new THREE.Mesh(new THREE.ConeGeometry(2.25, 1.55, 4), roofMat);
  roof.rotation.y = Math.PI / 4;
  roof.position.y = 2.75;
  roof.castShadow = true;
  house.add(roof);

  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.1, 0.42), wallMat);
  chimney.position.set(0.7, 2.85, -0.4);
  house.add(chimney);

  const door = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.15, 0.12), woodMat);
  door.position.set(0, 0.58, 1.16);
  house.add(door);

  for (const side of [-1, 1]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.52, 0.12), windowMat);
    win.position.set(side * 0.75, 1.28, 1.16);
    house.add(win);
  }

  return house;
}

export function buildWorldTheme(
  theme: WorldTheme,
  timeOfDay: TimeOfDay,
  textures: ProceduralTextureSet
): WorldHandles {
  const group = new THREE.Group();
  const palette = getAtmospherePalette(timeOfDay);
  const isNight = timeOfDay === 'night';

  const updaters: Array<(elapsed: number, isPlaying: boolean) => void> = [];

  const groundMat = new THREE.MeshStandardMaterial({
    map: textures.grass,
    color: palette.groundTint,
    roughness: 0.92,
    metalness: 0.0,
  });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(95, 64), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  const hillMat = new THREE.MeshStandardMaterial({
    color: isNight ? 0x24463d : timeOfDay === 'sunset' ? 0x5c8244 : 0x5ea349,
    roughness: 0.94,
  });
  const hillPositions: [number, number, number, number][] = [
    [-16, -2.6, -18, 12],
    [15, -2.8, -20, 14],
    [0, -3.5, -26, 17],
    [-24, -3.2, -4, 13],
    [25, -3.0, -6, 13],
    [-18, -3.4, 18, 12],
    [20, -3.4, 17, 13],
  ];
  for (const [hx, hy, hz, hr] of hillPositions) {
    const hill = new THREE.Mesh(new THREE.SphereGeometry(hr, 24, 16), hillMat);
    hill.scale.set(1.3, 0.42, 1.1);
    hill.position.set(hx, hy, hz);
    hill.receiveShadow = true;
    group.add(hill);
  }

  const cloudMat = new THREE.MeshStandardMaterial({
    color: timeOfDay === 'sunset' ? 0xffedd5 : isNight ? 0x475569 : 0xffffff,
    roughness: 0.95,
    metalness: 0,
  });
  const clouds: { obj: THREE.Group; baseX: number; speed: number }[] = [];
  for (let i = 0; i < 6; i++) {
    const cloud = createCloudCluster(cloudMat, 0.85 + (i % 3) * 0.25);
    const baseX = -24 + i * 9.5;
    cloud.position.set(baseX, 8.8 + (i % 3) * 1.4, -14 - (i % 2) * 7);
    group.add(cloud);
    clouds.push({ obj: cloud, baseX, speed: 0.25 + (i % 3) * 0.08 });
  }
  updaters.push((elapsed) => {
    for (const c of clouds) {
      c.obj.position.x = ((c.baseX + elapsed * c.speed + 32) % 64) - 32;
    }
  });

  if (isNight || theme === 'starlight') {
    const moonGroup = new THREE.Group();
    moonGroup.position.set(-8.5, 9.2, -16);
    const moonMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xfde68a,
      emissiveIntensity: 0.95,
      roughness: 0.4,
    });
    const moon = new THREE.Mesh(new THREE.TorusGeometry(1.4, 0.46, 16, 32, Math.PI * 1.3), moonMat);
    moon.rotation.z = 0.65;
    moonGroup.add(moon);
    group.add(moonGroup);

    const starCount = 120;
    const starGeo = new THREE.OctahedronGeometry(0.14, 0);
    const starMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
    const stars = new THREE.InstancedMesh(starGeo, starMat, starCount);
    stars.frustumCulled = false;
    const starCoords: [number, number, number, number][] = [];
    for (let i = 0; i < starCount; i++) {
      const theta = (i * 2.39996) % (Math.PI * 2);
      const radius = 16 + (i % 24);
      const y = 7 + ((i * 7) % 15);
      const x = Math.cos(theta) * radius;
      const z = -Math.abs(Math.sin(theta) * radius) - 4;
      starCoords.push([x, y, z, 0.55 + (i % 5) * 0.18]);
    }
    group.add(stars);
    updaters.push((elapsed) => {
      for (let i = 0; i < starCount; i++) {
        const [x, y, z, s] = starCoords[i];
        const twinkle = s * (0.7 + Math.sin(elapsed * 2.4 + i) * 0.35);
        _dummy.position.set(x, y, z);
        _dummy.scale.setScalar(twinkle);
        _dummy.rotation.set(elapsed * 0.5, elapsed * 0.8 + i, 0);
        _dummy.updateMatrix();
        stars.setMatrixAt(i, _dummy.matrix);
      }
      stars.instanceMatrix.needsUpdate = true;
    });
  }

  const trunkMat = new THREE.MeshStandardMaterial({ map: textures.wood, roughness: 0.85 });
  const leafColors = isNight ? [0x2d6a4f, 0x1b4332, 0x40916c] : [0x4caf50, 0x66bb6a, 0x388e3c];
  const leafMats = leafColors.map(
    (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.82 })
  );

  if (theme === 'starlight') {
    const cottage = createCottage(0xfef3c7, 0x7c3aed, true, textures.wood);
    cottage.position.set(-5.8, 0, -5.6);
    cottage.rotation.y = 0.52;
    group.add(cottage);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.88 });
    for (let i = 0; i < 6; i++) {
      const stone = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.46, 0.08, 12), stoneMat);
      stone.position.set(-4.2 + i * 0.85, 0.04, -3.5 + i * 0.65);
      stone.receiveShadow = true;
      group.add(stone);
    }

    const ffCount = 26;
    const ffMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.065, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xfde047 }),
      ffCount
    );
    ffMesh.frustumCulled = false;
    group.add(ffMesh);
    updaters.push((elapsed) => {
      for (let i = 0; i < ffCount; i++) {
        const angle = elapsed * 0.35 + i * 0.9;
        const r = 2.8 + (i % 6) * 1.1;
        _dummy.position.set(
          Math.cos(angle) * r,
          0.9 + Math.sin(elapsed * 1.8 + i) * 0.55 + (i % 3) * 0.45,
          Math.sin(angle) * r - 1
        );
        _dummy.scale.setScalar(0.65 + Math.sin(elapsed * 4 + i * 2) * 0.35);
        _dummy.updateMatrix();
        ffMesh.setMatrixAt(i, _dummy.matrix);
      }
      ffMesh.instanceMatrix.needsUpdate = true;
    });

    const treeCoords: [number, number, number][] = [
      [5.8, -5.2, 1.15],
      [8.2, -3.2, 0.95],
      [-9.5, -2.5, 1.2],
      [-2.2, -8.5, 1.05],
      [3.2, -9.2, 1.25],
    ];
    treeCoords.forEach(([tx, tz, sc], idx) => {
      const tree = createStorybookTree(trunkMat, leafMats[idx % leafMats.length], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    });
  } else if (theme === 'meadow') {
    const barn = new THREE.Group();
    barn.position.set(-5.6, 0, -6.4);
    barn.rotation.y = 0.42;
    const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.72 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.6 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.78 });

    const barnBody = new THREE.Mesh(new THREE.BoxGeometry(3.8, 2.5, 3.2), redMat);
    barnBody.position.y = 1.25;
    barnBody.castShadow = true;
    barnBody.receiveShadow = true;
    barn.add(barnBody);

    const barnRoof = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 2.75, 1.65, 4), roofMat);
    barnRoof.rotation.y = Math.PI / 4;
    barnRoof.position.y = 3.3;
    barnRoof.castShadow = true;
    barn.add(barnRoof);

    const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.6, 0.14), trimMat);
    doorFrame.position.set(0, 0.82, 1.6);
    barn.add(doorFrame);
    const doorInner = new THREE.Mesh(new THREE.BoxGeometry(1.26, 1.4, 0.18), redMat);
    doorInner.position.set(0, 0.8, 1.61);
    barn.add(doorInner);
    const loft = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.65, 0.14), trimMat);
    loft.position.set(0, 2.05, 1.6);
    barn.add(loft);
    group.add(barn);

    const mill = new THREE.Group();
    mill.position.set(6.2, 0, -6.5);
    mill.rotation.y = -0.45;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 1.1, 4.2, 10), trimMat);
    tower.position.y = 2.1;
    tower.castShadow = true;
    mill.add(tower);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.85, 0.9, 10), redMat);
    cap.position.y = 4.6;
    mill.add(cap);

    const rotor = new THREE.Group();
    rotor.position.set(0, 3.85, 0.82);
    for (let b = 0; b < 4; b++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.2, 0.06), trunkMat);
      blade.rotation.z = (b * Math.PI) / 2;
      blade.position.set(Math.sin((b * Math.PI) / 2) * 1.1, Math.cos((b * Math.PI) / 2) * 1.1, 0);
      blade.castShadow = true;
      rotor.add(blade);
    }
    mill.add(rotor);
    group.add(mill);
    updaters.push((elapsed, isPlaying) => {
      rotor.rotation.z = -elapsed * (isPlaying ? 1.45 : 0.4);
    });

    for (let f = -5; f <= 5; f++) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.95, 0.16), trimMat);
      post.position.set(f * 1.35, 0.47, -3.6);
      post.castShadow = true;
      group.add(post);
    }
    const railTop = new THREE.Mesh(new THREE.BoxGeometry(13.8, 0.1, 0.08), trimMat);
    railTop.position.set(0, 0.76, -3.6);
    const railLow = new THREE.Mesh(new THREE.BoxGeometry(13.8, 0.1, 0.08), trimMat);
    railLow.position.set(0, 0.36, -3.6);
    group.add(railTop, railLow);

    const flowerCount = 48;
    const flowerMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.11, 8, 8),
      new THREE.MeshStandardMaterial({ roughness: 0.6 }),
      flowerCount
    );
    const flowerPalette = [0xfef08a, 0xf9a8d4, 0xfb923c, 0xffffff, 0x93c5fd];
    for (let i = 0; i < flowerCount; i++) {
      const angle = i * 0.72;
      const r = 3.2 + (i % 7) * 1.15;
      _dummy.position.set(Math.cos(angle) * r, 0.12, Math.sin(angle) * r);
      _dummy.scale.setScalar(0.85 + (i % 3) * 0.18);
      _dummy.updateMatrix();
      flowerMesh.setMatrixAt(i, _dummy.matrix);
      _color.setHex(flowerPalette[i % flowerPalette.length]);
      flowerMesh.setColorAt(i, _color);
    }
    flowerMesh.instanceMatrix.needsUpdate = true;
    if (flowerMesh.instanceColor) flowerMesh.instanceColor.needsUpdate = true;
    flowerMesh.computeBoundingSphere();
    group.add(flowerMesh);

    const treeCoords: [number, number, number][] = [
      [-9.8, -3.2, 1.2],
      [9.4, -2.6, 1.1],
      [1.2, -9.2, 1.25],
    ];
    treeCoords.forEach(([tx, tz, sc], idx) => {
      const tree = createStorybookTree(trunkMat, leafMats[idx % leafMats.length], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    });
  } else if (theme === 'town') {
    const roadMat = new THREE.MeshStandardMaterial({
      map: textures.road,
      roughness: 0.85,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const road = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 42), roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0.03, 0);
    road.receiveShadow = true;
    group.add(road);

    const houses: [number, number, number, number, number][] = [
      [-5.6, -5.2, 0.45, 0xfde68a, 0xef4444],
      [5.8, -5.8, -0.45, 0xbfdbfe, 0x2563eb],
      [-6.8, 1.2, 1.35, 0xfbcfe8, 0xdb2777],
      [6.8, 1.5, -1.35, 0xd9f99d, 0x16a34a],
    ];
    for (const [x, z, ry, wall, roof] of houses) {
      const house = createCottage(wall, roof, isNight, textures.wood);
      house.position.set(x, 0, z);
      house.rotation.y = ry;
      group.add(house);
    }

    const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.6 });
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xfbbf24,
      emissiveIntensity: isNight ? 1.4 : 0.35,
    });
    for (const [lx, lz] of [
      [-2.8, -2.5],
      [2.8, -2.5],
      [-2.8, 3.2],
      [2.8, 3.2],
    ]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 2.8, 10), poleMat);
      pole.position.set(lx, 1.4, lz);
      pole.castShadow = true;
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 14), bulbMat);
      lamp.position.set(lx, 2.9, lz);
      group.add(pole, lamp);
    }

    const treeCoords: [number, number, number][] = [
      [-4.8, -9.2, 1.15],
      [4.8, -9.4, 1.2],
      [-8.5, -3.5, 1.05],
      [8.5, -3.0, 1.05],
    ];
    treeCoords.forEach(([tx, tz, sc], idx) => {
      const tree = createStorybookTree(trunkMat, leafMats[idx % leafMats.length], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    });
  } else {
    const waterGeo = new THREE.PlaneGeometry(5.6, 46, 16, 48);
    const waterMat = new THREE.MeshPhysicalMaterial({
      color: isNight ? 0x1d4ed8 : timeOfDay === 'sunset' ? 0x3b82f6 : 0x0ea5e9,
      roughness: 0.16,
      metalness: 0.12,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.y = 0.04;
    water.receiveShadow = true;
    group.add(water);

    const posAttr = waterGeo.attributes.position as THREE.BufferAttribute;
    const baseZ = new Float32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) {
      baseZ[i] = posAttr.getZ(i);
    }
    updaters.push((elapsed) => {
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const y = posAttr.getY(i);
        const wave = Math.sin(y * 0.9 + elapsed * 2.4) * 0.055 + Math.cos(x * 1.4 + elapsed * 1.8) * 0.03;
        posAttr.setZ(i, baseZ[i] + wave);
      }
      posAttr.needsUpdate = true;
      waterGeo.computeVertexNormals();
    });

    const bridge = new THREE.Group();
    bridge.position.set(0, 0.25, -6.2);
    const arch = new THREE.Mesh(
      new THREE.TorusGeometry(3.4, 0.35, 10, 24, Math.PI),
      trunkMat
    );
    arch.scale.set(1.0, 0.52, 2.2);
    arch.castShadow = true;
    bridge.add(arch);
    group.add(bridge);

    const lilyMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.65 });
    for (const [lx, lz] of [
      [-1.7, 2.4],
      [1.8, -1.5],
      [-1.9, -2.9],
      [1.6, 3.1],
    ]) {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 16, 1, false, 0, Math.PI * 1.82), lilyMat);
      pad.position.set(lx, 0.09, lz);
      group.add(pad);
    }

    const fishMat = new THREE.MeshPhysicalMaterial({ color: 0xfb923c, roughness: 0.25, clearcoat: 0.6 });
    const fish = new THREE.Group();
    const fBody = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 12), fishMat);
    fBody.scale.set(0.7, 0.85, 1.55);
    const fTail = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.3, 8), fishMat);
    fTail.rotation.x = Math.PI / 2;
    fTail.position.z = -0.4;
    fish.add(fBody, fTail);
    group.add(fish);
    updaters.push((elapsed, isPlaying) => {
      const cycle = (elapsed * (isPlaying ? 0.65 : 0.25)) % 1;
      const arc = Math.sin(cycle * Math.PI);
      fish.position.set(1.65, -0.35 + arc * 1.45, 1.4 - cycle * 2.2);
      fish.rotation.x = (0.5 - cycle) * 1.8;
    });

    const treeCoords: [number, number, number][] = [
      [-5.6, -4.4, 1.25],
      [5.4, -4.8, 1.15],
      [-6.2, 2.2, 1.05],
      [6.4, 1.8, 1.2],
    ];
    treeCoords.forEach(([tx, tz, sc], idx) => {
      const tree = createStorybookTree(trunkMat, leafMats[idx % leafMats.length], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    });
  }

  return {
    group,
    update: (elapsed, isPlaying) => {
      for (const fn of updaters) fn(elapsed, isPlaying);
    },
    dispose: () => {
      group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry.dispose();
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose());
          } else {
            mesh.material.dispose();
          }
        }
      });
    },
  };
}
