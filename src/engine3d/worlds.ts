import * as THREE from 'three';
import type { TimeOfDay, WorldTheme } from './types';
import { getAtmospherePalette, type ProceduralTextureSet } from './materials';

export interface InteractivePropHandle {
  id: string;
  kind: 'apple' | 'bubble' | 'lantern' | 'star_orb' | 'flower';
  label: string;
  mesh: THREE.Object3D;
  onTap: () => string;
}

export interface WorldHandles {
  group: THREE.Group;
  interactiveProps: InteractivePropHandle[];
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
    const winFrame = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.64, 0.1), woodMat);
    winFrame.position.set(side * 0.75, 1.28, 1.15);
    house.add(winFrame);
    const win = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.5, 0.13), windowMat);
    win.position.set(side * 0.75, 1.28, 1.16);
    house.add(win);
    const sill = new THREE.Mesh(
      new THREE.BoxGeometry(0.66, 0.12, 0.22),
      new THREE.MeshStandardMaterial({ color: 0xfffbeb, roughness: 0.7 }),
    );
    sill.position.set(side * 0.75, 0.94, 1.2);
    house.add(sill);
  }

  return house;
}

export function buildWorldTheme(
  theme: WorldTheme,
  timeOfDay: TimeOfDay,
  textures: ProceduralTextureSet
): WorldHandles {
  const group = new THREE.Group();
  const palette = getAtmospherePalette(timeOfDay, theme);
  const isNight = timeOfDay === 'night';
  const isCoral = theme === 'coral';

  const updaters: Array<(elapsed: number, isPlaying: boolean) => void> = [];
  const interactiveProps: InteractivePropHandle[] = [];

  const registerProp = (
    id: string,
    kind: InteractivePropHandle['kind'],
    label: string,
    mesh: THREE.Object3D,
    onTap: () => string
  ) => {
    mesh.traverse((child) => {
      child.userData.propId = id;
    });
    interactiveProps.push({ id, kind, label, mesh, onTap });
  };

  const groundMat = new THREE.MeshStandardMaterial({
    map: isCoral ? undefined : textures.grass,
    color: isCoral ? (isNight ? 0x334155 : 0xfde68a) : palette.groundTint,
    roughness: isCoral ? 0.88 : 0.92,
    metalness: 0.0,
  });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(95, 64), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  const hillMat = new THREE.MeshStandardMaterial({
    color: isCoral
      ? (isNight ? 0x1e3a5f : 0xfcd34d)
      : isNight
        ? 0x24463d
        : timeOfDay === 'sunset'
          ? 0x5c8244
          : 0x5ea349,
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

    // Interactive floating paper lanterns
    const lanternColors = [0xfef08a, 0xfda4af, 0xa7f3d0, 0xfdba74];
    const lanternNodes: Array<{ obj: THREE.Group; basePos: [number, number, number]; boost: number }> = [];
    const lanternCoords: [number, number, number][] = [
      [-3.1, 3.6, -1.8],
      [3.0, 3.9, -1.5],
      [-1.7, 4.7, -3.2],
      [1.8, 4.5, -3.0],
    ];
    lanternCoords.forEach((pos, idx) => {
      const lan = new THREE.Group();
      lan.position.set(pos[0], pos[1], pos[2]);
      const lMat = new THREE.MeshStandardMaterial({
        color: lanternColors[idx % lanternColors.length],
        emissive: lanternColors[idx % lanternColors.length],
        emissiveIntensity: 0.95,
        roughness: 0.35,
      });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.56, 14), lMat);
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.28, 0.1, 12),
        new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.6 })
      );
      cap.position.y = 0.3;
      lan.add(body, cap);
      group.add(lan);
      const node = { obj: lan, basePos: pos, boost: 0 };
      lanternNodes.push(node);
      registerProp(`lantern-${idx}`, 'lantern', 'Paper Lantern', lan, () => {
        node.boost = 1.0;
        return `Lantern #${idx + 1} glows warm & bright!`;
      });
    });
    updaters.push((elapsed) => {
      lanternNodes.forEach((ln, idx) => {
        if (ln.boost > 0) ln.boost = Math.max(0, ln.boost - 0.03);
        ln.obj.position.y = ln.basePos[1] + Math.sin(elapsed * 1.4 + idx * 1.3) * 0.28 + ln.boost * 0.45;
        ln.obj.rotation.y = elapsed * 0.4 + idx;
        ln.obj.scale.setScalar(1 + ln.boost * 0.28);
      });
    });
  } else if (theme === 'orchard') {
    // Sunlit Apple Orchard with wooden bridge, apple trees, interactive apples & picnic basket
    const bridgeGroup = new THREE.Group();
    bridgeGroup.position.set(0, 0.15, -4.6);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.18, 2.2), trunkMat);
    deck.position.y = 0.28;
    deck.castShadow = true;
    deck.receiveShadow = true;
    bridgeGroup.add(deck);
    for (const side of [-1, 1]) {
      for (const px of [-2.8, -1.0, 1.0, 2.8]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.95, 8), trunkMat);
        post.position.set(px, 0.72, side * 0.95);
        post.castShadow = true;
        bridgeGroup.add(post);
      }
      const rail = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.1, 0.12), trunkMat);
      rail.position.set(0, 1.15, side * 0.95);
      bridgeGroup.add(rail);
    }
    group.add(bridgeGroup);

    // Gentle orchard brook beneath bridge
    const brook = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 34),
      new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, roughness: 0.16, clearcoat: 0.8 })
    );
    brook.rotation.x = -Math.PI / 2;
    brook.position.set(0, 0.03, -4.6);
    brook.rotation.z = Math.PI / 2;
    group.add(brook);

    // Checkered picnic blanket + woven basket in foreground
    const blanket = new THREE.Mesh(
      new THREE.BoxGeometry(2.8, 0.04, 2.0),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.88 })
    );
    blanket.position.set(0, 0.03, 1.6);
    blanket.receiveShadow = true;
    group.add(blanket);

    const basketMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.78 });
    const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.34, 0.38, 16), basketMat);
    basket.position.set(0.85, 0.22, 1.9);
    basket.castShadow = true;
    group.add(basket);

    // Apple trees around the stage
    const appleTreeCoords: [number, number, number][] = [
      [-4.2, -2.4, 1.25],
      [4.2, -2.2, 1.2],
      [-5.8, 2.0, 1.05],
      [5.9, 1.9, 1.1],
    ];
    appleTreeCoords.forEach(([tx, tz, sc], idx) => {
      const tree = createStorybookTree(trunkMat, leafMats[idx % leafMats.length], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    });

    // Interactive shiny red 3D apples (5 countable apples!)
    const appleMat = new THREE.MeshPhysicalMaterial({
      color: 0xef4444,
      roughness: 0.22,
      clearcoat: 0.85,
    });
    const stemMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.7 });
    const appleLeafMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.65 });
    const appleCoords: [number, number, number][] = [
      [-3.7, 2.55, -1.6],
      [-4.5, 2.9, -2.1],
      [3.7, 2.5, -1.5],
      [4.5, 2.85, -2.0],
      [0.85, 0.52, 1.9],
    ];
    const appleNodes: Array<{ obj: THREE.Group; baseY: number; bounce: number }> = [];
    appleCoords.forEach(([ax, ay, az], idx) => {
      const apple = new THREE.Group();
      apple.position.set(ax, ay, az);
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.24, 18, 16), appleMat);
      body.scale.set(1.05, 0.96, 1.05);
      body.castShadow = true;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.14, 8), stemMat);
      stem.position.y = 0.24;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), appleLeafMat);
      leaf.scale.set(1.4, 0.35, 0.7);
      leaf.position.set(0.08, 0.26, 0);
      leaf.rotation.z = 0.35;
      apple.add(body, stem, leaf);
      group.add(apple);

      const node = { obj: apple, baseY: ay, bounce: 0 };
      appleNodes.push(node);
      registerProp(`apple-${idx}`, 'apple', `Red Apple #${idx + 1}`, apple, () => {
        node.bounce = 1.0;
        return `Counted Apple #${idx + 1}!`;
      });
    });

    // Floating blossom petals
    const petalCount = 34;
    const petalMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.075, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0xfbcfe8, roughness: 0.6 }),
      petalCount
    );
    petalMesh.frustumCulled = false;
    group.add(petalMesh);
    updaters.push((elapsed) => {
      appleNodes.forEach((an, idx) => {
        if (an.bounce > 0) an.bounce = Math.max(0, an.bounce - 0.04);
        const hop = Math.sin(an.bounce * Math.PI) * 0.55;
        an.obj.position.y = an.baseY + Math.sin(elapsed * 2.2 + idx) * 0.06 + hop;
        an.obj.rotation.y = elapsed * 0.8 + idx;
        an.obj.scale.setScalar(1 + Math.sin(an.bounce * Math.PI) * 0.35);
      });
      for (let i = 0; i < petalCount; i++) {
        const t = (elapsed * 0.28 + i * 0.17) % 1;
        const px = Math.sin(elapsed * 0.9 + i) * 5.2 + ((i % 7) - 3) * 1.1;
        const py = 5.5 - t * 5.3;
        const pz = Math.cos(elapsed * 0.7 + i * 1.3) * 4.0 - 1.0;
        _dummy.position.set(px, py, pz);
        _dummy.scale.set(1.3, 0.35, 0.9);
        _dummy.rotation.set(elapsed + i, elapsed * 0.7, i);
        _dummy.updateMatrix();
        petalMesh.setMatrixAt(i, _dummy.matrix);
      }
      petalMesh.instanceMatrix.needsUpdate = true;
    });
  } else if (theme === 'coral') {
    // Vibrant 3D Coral Reef with interactive glowing bubbles, swaying kelp, sunbeams & fish
    const coralColors = [0xf472b6, 0xfb7185, 0xc084fc, 0x34d399, 0xfbbf24];
    const coralSpots: [number, number, number][] = [
      [-4.2, -3.5, 1.2],
      [4.4, -3.8, 1.15],
      [-5.6, 0.8, 1.0],
      [5.8, 1.0, 1.05],
      [-2.8, -6.8, 1.4],
      [2.9, -7.2, 1.35],
    ];
    coralSpots.forEach(([cx, cz, sc], idx) => {
      const coral = new THREE.Group();
      coral.position.set(cx, 0, cz);
      const cMat = new THREE.MeshStandardMaterial({
        color: coralColors[idx % coralColors.length],
        roughness: 0.45,
      });
      for (let b = 0; b < 4; b++) {
        const angle = (b / 4) * Math.PI * 2 + idx;
        const branch = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 1.1 + (b % 2) * 0.5, 8, 12), cMat);
        branch.position.set(Math.cos(angle) * 0.35, 0.65, Math.sin(angle) * 0.35);
        branch.rotation.z = Math.cos(angle) * 0.32;
        branch.rotation.x = Math.sin(angle) * 0.32;
        branch.castShadow = true;
        coral.add(branch);
      }
      coral.scale.setScalar(sc);
      group.add(coral);
    });

    // Swaying underwater kelp ribbons
    const kelpMat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.65 });
    const kelpList: THREE.Mesh[] = [];
    for (const [kx, kz] of [
      [-6.5, -2.5],
      [6.5, -2.2],
      [-4.8, -5.8],
      [4.9, -6.0],
      [-3.4, 2.8],
      [3.5, 2.6],
    ]) {
      const kelp = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 2.8, 6, 10), kelpMat);
      kelp.position.set(kx, 1.4, kz);
      kelp.castShadow = true;
      group.add(kelp);
      kelpList.push(kelp);
    }

    // Translucent rising interactive 3D bubbles
    const bubbleMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.22,
      roughness: 0.05,
      metalness: 0.1,
      transparent: true,
      opacity: 0.72,
      clearcoat: 1.0,
    });
    const bubbles: Array<{ mesh: THREE.Mesh; baseX: number; baseZ: number; speed: number; offset: number; popPulse: number }> = [];
    for (let i = 0; i < 12; i++) {
      const r = 0.2 + (i % 3) * 0.1;
      const bMesh = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 16), bubbleMat);
      const bx = -3.4 + (i % 6) * 1.35;
      const bz = -2.2 + Math.floor(i / 6) * 2.5;
      bMesh.position.set(bx, 0.8 + (i % 4) * 1.1, bz);
      group.add(bMesh);
      const bNode = { mesh: bMesh, baseX: bx, baseZ: bz, speed: 0.55 + (i % 4) * 0.16, offset: i * 1.1, popPulse: 0 };
      bubbles.push(bNode);
      registerProp(`bubble-${i}`, 'bubble', 'Glowing Bubble', bMesh, () => {
        bNode.popPulse = 1.0;
        bNode.offset = Math.random() * 6;
        return 'Pop! Glowing Bubble!';
      });
    }

    // Swimming tropical fish
    const fishMat = new THREE.MeshPhysicalMaterial({ color: 0xfb923c, roughness: 0.25, clearcoat: 0.65 });
    const fishGroup = new THREE.Group();
    const fBody = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 12), fishMat);
    fBody.scale.set(0.7, 0.85, 1.5);
    const fTail = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.28, 8), fishMat);
    fTail.rotation.x = Math.PI / 2;
    fTail.position.z = -0.36;
    fishGroup.add(fBody, fTail);
    group.add(fishGroup);

    updaters.push((elapsed, isPlaying) => {
      kelpList.forEach((k, idx) => {
        k.rotation.z = Math.sin(elapsed * 1.6 + idx) * 0.16;
        k.rotation.x = Math.cos(elapsed * 1.2 + idx) * 0.08;
      });
      bubbles.forEach((b, idx) => {
        if (b.popPulse > 0) b.popPulse = Math.max(0, b.popPulse - 0.08);
        const cycle = ((elapsed * b.speed * (isPlaying ? 1.2 : 0.6) + b.offset) % 5.5);
        b.mesh.position.y = 0.5 + cycle;
        b.mesh.position.x = b.baseX + Math.sin(elapsed * 1.8 + idx) * 0.25;
        b.mesh.position.z = b.baseZ + Math.cos(elapsed * 1.4 + idx) * 0.2;
        b.mesh.scale.setScalar(1 + b.popPulse * 0.8);
      });
      const orbit = elapsed * (isPlaying ? 0.85 : 0.4);
      fishGroup.position.set(Math.cos(orbit) * 3.8, 2.2 + Math.sin(elapsed * 2.1) * 0.35, Math.sin(orbit) * 2.6 - 1.2);
      fishGroup.rotation.y = -orbit;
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
  } else if (theme === 'river') {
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

    for (const [tx, tz, sc] of [
      [-5.6, -4.4, 1.25],
      [5.4, -4.8, 1.15],
      [-6.2, 2.2, 1.05],
      [6.4, 1.8, 1.2],
    ]) {
      const tree = createStorybookTree(trunkMat, leafMats[0], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    }
  } else if (theme === 'dino_jungle') {
    const volc = new THREE.Mesh(
      new THREE.ConeGeometry(4.5, 6.2, 16),
      new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.9 })
    );
    volc.position.set(0, 3.0, -14);
    const lava = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xf97316 })
    );
    lava.position.set(0, 5.9, -14);
    group.add(volc, lava);

    for (const [tx, tz, sc] of [[-5.2, -5.0, 1.25], [5.4, -5.4, 1.18], [-8.0, -1.8, 1.05], [7.8, -1.8, 1.1]]) {
      const palm = createStorybookTree(trunkMat, leafMats[0], sc);
      palm.position.set(tx, 0, tz);
      group.add(palm);
    }

    for (let e = 0; e < 3; e += 1) {
      const eggMat = new THREE.MeshPhysicalMaterial({ color: 0xfef3c7, emissive: 0xf59e0b, emissiveIntensity: 0.15, clearcoat: 0.6 });
      const egg = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 14), eggMat);
      egg.scale.set(0.85, 1.25, 0.85);
      egg.position.set(-2.6 + e * 2.6, 0.48, -2.6);
      group.add(egg);
      registerProp(
        `dino-egg-${e}`,
        'apple',
        'Surprise Dino Egg',
        egg,
        () => {
          egg.scale.multiplyScalar(1.12);
          return `Cracked open Dino Egg #${e + 1}! +1 Star!`;
        },
      );
    }
  } else if (theme === 'space_cosmos') {
    const pad = new THREE.Mesh(
      new THREE.TorusGeometry(3.2, 0.14, 12, 36),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    pad.rotation.x = Math.PI / 2;
    pad.position.y = 0.08;
    group.add(pad);

    const saturn = new THREE.Group();
    const pBody = new THREE.Mesh(new THREE.SphereGeometry(1.6, 22, 18), new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.55 }));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.24, 8, 36), new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.4 }));
    ring.rotation.x = 1.2;
    ring.scale.y = 0.4;
    saturn.add(pBody, ring);
    saturn.position.set(-4.5, 6.8, -11);
    group.add(saturn);
    updaters.push((elapsed) => {
      saturn.rotation.y = elapsed * 0.35;
    });

    for (let s = 0; s < 3; s += 1) {
      const orb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.32, 0),
        new THREE.MeshBasicMaterial({ color: 0xfef08a })
      );
      orb.position.set(-2.4 + s * 2.4, 2.2 + (s % 2) * 0.6, -2.0);
      group.add(orb);
      registerProp(
        `cosmos-star-${s}`,
        'star_orb',
        'Cosmic Wishing Star',
        orb,
        () => {
          orb.rotation.y += 1.5;
          return `Cosmic Star #${s + 1} Wishes!`;
        },
      );
    }
  } else if (theme === 'candy_land') {
    const rainbowColors = [0xef4444, 0xf97316, 0xfacc15, 0x22c55e, 0x3b82f6, 0xa855f7];
    rainbowColors.forEach((rc, idx) => {
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(5.6 - idx * 0.34, 0.19, 10, 36, Math.PI),
        new THREE.MeshStandardMaterial({ color: rc, roughness: 0.35 })
      );
      band.position.set(0, 0.2, -7.8);
      group.add(band);
    });
    const stickMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    for (const [lx, lz, lc] of [
      [-3.8, -4.4, 0xec4899],
      [3.9, -4.8, 0x38bdf8],
      [-5.2, -1.6, 0xfacc15],
      [5.1, -1.8, 0xa855f7],
    ]) {
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.4, 10), stickMat);
      stick.position.set(lx, 1.2, lz);
      const candy = new THREE.Mesh(
        new THREE.CylinderGeometry(0.68, 0.68, 0.28, 20),
        new THREE.MeshPhysicalMaterial({ color: lc, clearcoat: 0.9 })
      );
      candy.rotation.x = Math.PI / 2;
      candy.position.set(lx, 2.6, lz);
      const swirl = new THREE.Mesh(
        new THREE.TorusGeometry(0.42, 0.06, 8, 20),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25 }),
      );
      swirl.position.set(0, 0.14, 0);
      swirl.rotation.x = Math.PI / 2;
      candy.add(swirl);
      group.add(stick, candy);
      registerProp(
        `candy-${lx}`,
        'flower',
        'Giant Rainbow Lollipop',
        candy,
        () => {
          candy.rotation.z += 1.2;
          return 'Sweet Sparkle Pop!';
        },
      );
    }
  } else {
    // Fallback meadow trees
    for (const [tx, tz, sc] of [[-5.6, -4.4, 1.25], [5.4, -4.8, 1.15]]) {
      const tree = createStorybookTree(trunkMat, leafMats[0], sc);
      tree.position.set(tx, 0, tz);
      group.add(tree);
    }
  }

  // StoryBox 3D atmosphere: glowing sun / moon orb with soft halo
  if (theme !== 'space_cosmos') {
    const orbColor = isNight ? 0xfef9c3 : timeOfDay === 'sunset' ? 0xfdba74 : 0xfef08a;
    const haloColor = isNight ? 0x93c5fd : timeOfDay === 'sunset' ? 0xf97316 : 0xfde68a;
    const skyOrb = new THREE.Mesh(
      new THREE.SphereGeometry(isNight ? 2.1 : 2.6, 20, 16),
      new THREE.MeshBasicMaterial({ color: orbColor, fog: false }),
    );
    skyOrb.position.set(isNight ? 10 : -11, isNight ? 17 : 15.5, -36);
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(isNight ? 3.5 : 4.6, 16, 12),
      new THREE.MeshBasicMaterial({ color: haloColor, transparent: true, opacity: 0.22, depthWrite: false, fog: false }),
    );
    halo.position.copy(skyOrb.position);
    group.add(skyOrb, halo);
  }

  // StoryBox 3D magical floating dust motes / fireflies / sparkle blossoms in EVERY world
  const moteCount = 34;
  const moteGeo = new THREE.OctahedronGeometry(isNight ? 0.08 : 0.065, 0);
  const moteMat = new THREE.MeshBasicMaterial({
    color: isNight ? 0xfef08a : theme === 'candy_land' ? 0xfbcfe8 : theme === 'coral' ? 0xbae6fd : 0xfffbeb,
    transparent: true,
    opacity: isNight ? 0.92 : 0.65,
  });
  const motes = new THREE.InstancedMesh(moteGeo, moteMat, moteCount);
  motes.frustumCulled = false;
  const moteSeeds = Array.from({ length: moteCount }, (_, i) => ({
    x: Math.sin(i * 2.39996) * (3.2 + (i % 6) * 1.15),
    y: 0.9 + (i % 5) * 1.15,
    z: Math.cos(i * 2.39996) * (3.0 + (i % 5) * 1.1) - 1.5,
    spd: 0.45 + (i % 4) * 0.18,
    phase: i * 1.37,
    sz: 0.7 + (i % 3) * 0.38,
  }));
  group.add(motes);
  updaters.push((elapsed) => {
    for (let i = 0; i < moteCount; i += 1) {
      const s = moteSeeds[i];
      _dummy.position.set(
        s.x + Math.sin(elapsed * s.spd + s.phase) * 0.55,
        s.y + Math.sin(elapsed * s.spd * 1.35 + s.phase) * 0.48,
        s.z + Math.cos(elapsed * s.spd * 0.8 + s.phase) * 0.45,
      );
      _dummy.rotation.set(elapsed * 0.9 + s.phase, elapsed * 1.1, 0);
      const pulse = 0.65 + Math.sin(elapsed * 3.1 + s.phase) * 0.35;
      _dummy.scale.setScalar(s.sz * pulse);
      _dummy.updateMatrix();
      motes.setMatrixAt(i, _dummy.matrix);
    }
    motes.instanceMatrix.needsUpdate = true;
  });

  return {
    group,
    interactiveProps,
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
