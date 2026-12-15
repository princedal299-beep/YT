import * as THREE from 'three';
import type { CharacterKind, ChoreographyMove } from './types';

export interface CharacterRig {
  id: string;
  kind: CharacterKind;
  root: THREE.Group;
  body: THREE.Group;
  head?: THREE.Group;
  leftArm?: THREE.Object3D;
  rightArm?: THREE.Object3D;
  leftEar?: THREE.Object3D;
  rightEar?: THREE.Object3D;
  tail?: THREE.Object3D;
  wheels?: THREE.Object3D[];
  oars?: THREE.Object3D[];
  sparkles?: THREE.Object3D[];
  contactShadow: THREE.Mesh;
  homePos: THREE.Vector3;
  homeRotY: number;
  baseFloatY: number;
}

function addGlossyEyes(parent: THREE.Group, y: number, z: number, spacing: number, scale = 1) {
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: 0x111827,
    roughness: 0.08,
    metalness: 0.05,
    clearcoat: 1.0,
  });
  const catchlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const cheekMat = new THREE.MeshStandardMaterial({
    color: 0xfb7185,
    roughness: 0.85,
    metalness: 0,
  });

  const eyeGeo = new THREE.SphereGeometry(0.085 * scale, 16, 16);
  const catchGeo = new THREE.SphereGeometry(0.028 * scale, 10, 10);
  const cheekGeo = new THREE.SphereGeometry(0.095 * scale, 12, 12);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(side * spacing, y, z);
    parent.add(eye);

    const catchlight = new THREE.Mesh(catchGeo, catchlightMat);
    catchlight.position.set(side * spacing + 0.025 * scale, y + 0.03 * scale, z + 0.068 * scale);
    parent.add(catchlight);

    const cheek = new THREE.Mesh(cheekGeo, cheekMat);
    cheek.scale.set(1.2, 0.7, 0.45);
    cheek.position.set(side * (spacing + 0.12 * scale), y - 0.1 * scale, z - 0.02 * scale);
    parent.add(cheek);
  }
}

function addContactShadow(
  root: THREE.Group,
  shadowTexture: THREE.Texture,
  radius: number
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(radius * 2, radius * 2);
  const mat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    depthWrite: false,
    opacity: 0.55,
  });
  const shadow = new THREE.Mesh(geo, mat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.02;
  root.add(shadow);
  return shadow;
}

function buildBunny(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.88, metalness: 0 });
  const creamMat = new THREE.MeshStandardMaterial({ color: 0xfff7ed, roughness: 0.9, metalness: 0 });
  const pinkMat = new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.55, metalness: 0 });
  const ribbonMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4, metalness: 0.1 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.54, 24, 20), furMat);
  torso.scale.set(1, 1.15, 0.94);
  torso.position.y = 0.68;
  torso.castShadow = true;
  body.add(torso);

  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 18), creamMat);
  belly.scale.set(0.95, 1.05, 0.55);
  belly.position.set(0, 0.66, 0.27);
  body.add(belly);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.075, 12, 24), ribbonMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 1.18;
  collar.castShadow = true;
  body.add(collar);

  for (const side of [-1, 1]) {
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 14), furMat);
    foot.scale.set(0.88, 0.65, 1.45);
    foot.position.set(side * 0.26, 0.14, 0.12);
    foot.castShadow = true;
    body.add(foot);
  }

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.28, 8, 12), furMat);
  leftArm.position.set(-0.52, 0.84, 0.08);
  leftArm.rotation.z = 0.55;
  leftArm.castShadow = true;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.28, 8, 12), furMat);
  rightArm.position.set(0.52, 0.84, 0.08);
  rightArm.rotation.z = -0.55;
  rightArm.castShadow = true;
  body.add(rightArm);

  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 14), creamMat);
  tail.position.set(0, 0.48, -0.52);
  tail.castShadow = true;
  body.add(tail);

  const head = new THREE.Group();
  head.position.set(0, 1.56, 0.04);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.46, 24, 20), furMat);
  cranium.scale.set(1.06, 0.96, 0.98);
  cranium.castShadow = true;
  head.add(cranium);

  const snout = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 14), creamMat);
  snout.scale.set(1.25, 0.85, 0.9);
  snout.position.set(0, -0.08, 0.38);
  head.add(snout);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.065, 12, 12), pinkMat);
  nose.scale.set(1.25, 0.9, 0.8);
  nose.position.set(0, -0.02, 0.52);
  head.add(nose);

  addGlossyEyes(head, 0.08, 0.4, 0.19, 1);

  const makeEar = (side: number) => {
    const earGroup = new THREE.Group();
    earGroup.position.set(side * 0.22, 0.38, -0.02);
    earGroup.rotation.z = -side * 0.14;
    const outer = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.52, 8, 12), furMat);
    outer.position.y = 0.32;
    outer.scale.set(1, 1, 0.58);
    outer.castShadow = true;
    earGroup.add(outer);

    const inner = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.38, 8, 10), pinkMat);
    inner.position.set(0, 0.3, 0.05);
    inner.scale.set(1, 1, 0.4);
    earGroup.add(inner);
    return earGroup;
  };
  const leftEar = makeEar(-1);
  const rightEar = makeEar(1);
  head.add(leftEar, rightEar);

  return { body, head, leftArm, rightArm, leftEar, rightEar, tail };
}

function buildBear(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.86, metalness: 0 });
  const muzzleMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.88, metalness: 0 });
  const noseMat = new THREE.MeshPhysicalMaterial({ color: 0x3b2314, roughness: 0.2, clearcoat: 0.8 });
  const scarfMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.45, metalness: 0.05 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.62, 24, 20), furMat);
  torso.scale.set(1.05, 1.12, 0.96);
  torso.position.y = 0.74;
  torso.castShadow = true;
  body.add(torso);

  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 16), muzzleMat);
  belly.scale.set(0.95, 1.0, 0.52);
  belly.position.set(0, 0.7, 0.36);
  body.add(belly);

  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.41, 0.09, 12, 24), scarfMat);
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 1.28;
  scarf.castShadow = true;
  body.add(scarf);

  const scarfTail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 0.07), scarfMat);
  scarfTail.position.set(0.24, 1.12, 0.42);
  scarfTail.rotation.z = 0.18;
  body.add(scarfTail);

  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.24, 8, 12), furMat);
    leg.position.set(side * 0.3, 0.22, 0.05);
    leg.castShadow = true;
    body.add(leg);
  }

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.34, 8, 12), furMat);
  leftArm.position.set(-0.62, 0.92, 0.08);
  leftArm.rotation.z = 0.62;
  leftArm.castShadow = true;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.34, 8, 12), furMat);
  rightArm.position.set(0.62, 0.92, 0.08);
  rightArm.rotation.z = -0.62;
  rightArm.castShadow = true;
  body.add(rightArm);

  const head = new THREE.Group();
  head.position.set(0, 1.72, 0.05);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 20), furMat);
  cranium.castShadow = true;
  head.add(cranium);

  const snout = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 14), muzzleMat);
  snout.scale.set(1.18, 0.88, 0.95);
  snout.position.set(0, -0.09, 0.41);
  head.add(snout);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 14), noseMat);
  nose.scale.set(1.25, 0.85, 0.85);
  nose.position.set(0, 0.0, 0.59);
  head.add(nose);

  addGlossyEyes(head, 0.1, 0.43, 0.2, 1.05);

  const makeEar = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.38, 0.38, -0.02);
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 14), furMat);
    outer.scale.set(1, 1, 0.6);
    outer.castShadow = true;
    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), muzzleMat);
    inner.position.set(0, 0, 0.06);
    g.add(outer, inner);
    return g;
  };
  const leftEar = makeEar(-1);
  const rightEar = makeEar(1);
  head.add(leftEar, rightEar);

  return { body, head, leftArm, rightArm, leftEar, rightEar };
}

function buildDuck(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const featherMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.76, metalness: 0 });
  const billMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.38, metalness: 0.05 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.52, 24, 20), featherMat);
  torso.scale.set(0.96, 0.9, 1.25);
  torso.position.set(0, 0.62, -0.05);
  torso.castShadow = true;
  body.add(torso);

  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.36, 12), featherMat);
  tail.rotation.x = -0.9;
  tail.position.set(0, 0.82, -0.68);
  body.add(tail);

  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.25, 10), billMat);
    leg.position.set(side * 0.22, 0.16, 0);
    body.add(leg);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.32), billMat);
    foot.position.set(side * 0.22, 0.03, 0.08);
    foot.castShadow = true;
    body.add(foot);
  }

  const leftArm = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 14), featherMat);
  leftArm.scale.set(0.45, 0.8, 1.35);
  leftArm.position.set(-0.5, 0.68, -0.02);
  leftArm.castShadow = true;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 14), featherMat);
  rightArm.scale.set(0.45, 0.8, 1.35);
  rightArm.position.set(0.5, 0.68, -0.02);
  rightArm.castShadow = true;
  body.add(rightArm);

  const head = new THREE.Group();
  head.position.set(0, 1.28, 0.24);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.39, 22, 18), featherMat);
  cranium.castShadow = true;
  head.add(cranium);

  const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.22, 10), featherMat);
  tuft.position.set(0, 0.42, -0.04);
  tuft.rotation.x = -0.25;
  head.add(tuft);

  const bill = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), billMat);
  bill.scale.set(1.25, 0.42, 1.35);
  bill.position.set(0, -0.06, 0.42);
  bill.castShadow = true;
  head.add(bill);

  addGlossyEyes(head, 0.08, 0.32, 0.18, 0.95);

  return { body, head, leftArm, rightArm, tail };
}

function buildSheep(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const woolMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.95, metalness: 0 });
  const faceMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0 });
  const bellMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.22, metalness: 0.85 });

  const puffOffsets: [number, number, number, number][] = [
    [0, 0.78, 0, 0.56],
    [0.34, 0.82, 0.12, 0.34],
    [-0.34, 0.82, 0.12, 0.34],
    [0.28, 0.82, -0.26, 0.34],
    [-0.28, 0.82, -0.26, 0.34],
    [0, 1.04, -0.1, 0.36],
    [0, 0.74, -0.45, 0.32],
  ];
  for (const [x, y, z, r] of puffOffsets) {
    const puff = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 14), woolMat);
    puff.position.set(x, y, z);
    puff.castShadow = true;
    body.add(puff);
  }

  const legPos: [number, number][] = [
    [-0.24, 0.24],
    [0.24, 0.24],
    [-0.24, -0.24],
    [0.24, -0.24],
  ];
  for (const [lx, lz] of legPos) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.34, 8, 10), faceMat);
    leg.position.set(lx, 0.24, lz);
    leg.castShadow = true;
    body.add(leg);
  }

  const bell = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 14), bellMat);
  bell.position.set(0, 0.68, 0.56);
  body.add(bell);

  const head = new THREE.Group();
  head.position.set(0, 1.15, 0.56);
  body.add(head);

  const face = new THREE.Mesh(new THREE.SphereGeometry(0.35, 20, 16), faceMat);
  face.scale.set(0.92, 0.96, 1.15);
  face.castShadow = true;
  head.add(face);

  const topWool = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), woolMat);
  topWool.scale.set(1.15, 0.75, 1.0);
  topWool.position.set(0, 0.28, -0.02);
  head.add(topWool);

  const leftEar = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.22, 6, 10), faceMat);
  leftEar.position.set(-0.34, 0.04, -0.02);
  leftEar.rotation.z = 1.1;
  head.add(leftEar);

  const rightEar = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.22, 6, 10), faceMat);
  rightEar.position.set(0.34, 0.04, -0.02);
  rightEar.rotation.z = -1.1;
  head.add(rightEar);

  addGlossyEyes(head, 0.06, 0.34, 0.14, 0.9);

  return { body, head, leftEar, rightEar };
}

function buildFox(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.82, metalness: 0 });
  const creamMat = new THREE.MeshStandardMaterial({ color: 0xfffbeb, roughness: 0.88, metalness: 0 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.35, metalness: 0.05 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.45, 12, 16), furMat);
  torso.position.y = 0.68;
  torso.castShadow = true;
  body.add(torso);

  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.31, 16, 14), creamMat);
  chest.scale.set(0.95, 1.15, 0.58);
  chest.position.set(0, 0.72, 0.25);
  body.add(chest);

  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.24, 8, 10), darkMat);
    leg.position.set(side * 0.22, 0.2, 0.04);
    leg.castShadow = true;
    body.add(leg);
  }

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.28, 8, 10), furMat);
  leftArm.position.set(-0.42, 0.82, 0.08);
  leftArm.rotation.z = 0.58;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.28, 8, 10), furMat);
  rightArm.position.set(0.42, 0.82, 0.08);
  rightArm.rotation.z = -0.58;
  body.add(rightArm);

  const tail = new THREE.Group();
  tail.position.set(0, 0.46, -0.34);
  const tailMain = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.85, 14), furMat);
  tailMain.rotation.x = -1.15;
  tailMain.position.set(0, 0.14, -0.34);
  tailMain.castShadow = true;
  const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 12), creamMat);
  tailTip.position.set(0, 0.3, -0.7);
  tail.add(tailMain, tailTip);
  body.add(tail);

  const head = new THREE.Group();
  head.position.set(0, 1.44, 0.06);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.42, 22, 18), furMat);
  cranium.scale.set(1.1, 0.92, 0.98);
  cranium.castShadow = true;
  head.add(cranium);

  const snout = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.42, 16), creamMat);
  snout.rotation.x = Math.PI / 2;
  snout.position.set(0, -0.08, 0.44);
  head.add(snout);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 12), darkMat);
  nose.position.set(0, -0.05, 0.65);
  head.add(nose);

  addGlossyEyes(head, 0.08, 0.35, 0.18, 0.95);

  const makeEar = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.28, 0.36, -0.02);
    g.rotation.z = -side * 0.22;
    const outer = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.45, 12), furMat);
    outer.position.y = 0.2;
    outer.castShadow = true;
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 10), creamMat);
    inner.position.set(0, 0.18, 0.05);
    g.add(outer, inner);
    return g;
  };
  const leftEar = makeEar(-1);
  const rightEar = makeEar(1);
  head.add(leftEar, rightEar);

  return { body, head, leftArm, rightArm, leftEar, rightEar, tail };
}

function buildSchoolBus(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: accentHex,
    roughness: 0.28,
    metalness: 0.12,
    clearcoat: 0.65,
  });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xfef9c3, roughness: 0.45, metalness: 0.05 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x38bdf8,
    roughness: 0.12,
    metalness: 0.15,
    clearcoat: 1.0,
  });
  const bumperMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.85 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9, metalness: 0.05 });
  const hubMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.3, metalness: 0.7 });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfef08a,
    emissive: 0xfde047,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 });

  const hull = new THREE.Mesh(new THREE.BoxGeometry(1.72, 1.15, 3.0), paintMat);
  hull.position.set(0, 1.04, 0);
  hull.castShadow = true;
  hull.receiveShadow = true;
  body.add(hull);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.2, 2.84), roofMat);
  roof.position.set(0, 1.7, 0);
  roof.castShadow = true;
  body.add(roof);

  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.66, 0.75), paintMat);
  hood.position.set(0, 0.82, 1.78);
  hood.castShadow = true;
  body.add(hood);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.11, 2.98), trimMat);
  stripe.position.set(0, 0.95, 0);
  body.add(stripe);

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.48, 0.08), glassMat);
  windshield.position.set(0, 1.34, 1.5);
  body.add(windshield);

  for (const side of [-1, 1]) {
    for (const wz of [-0.9, 0, 0.9]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.68), glassMat);
      win.position.set(side * 0.85, 1.32, wz);
      body.add(win);
    }
  }

  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.16, 0.18), bumperMat);
  frontBumper.position.set(0, 0.48, 2.2);
  body.add(frontBumper);
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.16, 0.16), bumperMat);
  rearBumper.position.set(0, 0.48, -1.56);
  body.add(rearBumper);

  for (const side of [-1, 1]) {
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.08, 16), headlightMat);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(side * 0.48, 0.82, 2.16);
    body.add(lamp);
  }

  addGlossyEyes(body, 1.34, 1.54, 0.3, 0.9);

  const wheels: THREE.Object3D[] = [];
  const wheelCoords: [number, number][] = [
    [-0.86, 1.08],
    [0.86, 1.08],
    [-0.86, -0.95],
    [0.86, -0.95],
  ];
  for (const [wx, wz] of wheelCoords) {
    const wheelGroup = new THREE.Group();
    wheelGroup.position.set(wx, 0.4, wz);

    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.26, 20), tireMat);
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;
    wheelGroup.add(tire);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.28, 12), hubMat);
    hub.rotation.z = Math.PI / 2;
    wheelGroup.add(hub);

    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.34), trimMat);
    wheelGroup.add(spoke);

    body.add(wheelGroup);
    wheels.push(wheelGroup);
  }

  return { body, wheels };
}

function buildRowBoat(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.55, metalness: 0.05 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.48, metalness: 0.05 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.72, metalness: 0 });

  const hull = new THREE.Mesh(
    new THREE.SphereGeometry(1.05, 24, 16, 0, Math.PI * 2, Math.PI * 0.46, Math.PI * 0.54),
    hullMat
  );
  hull.scale.set(0.95, 0.78, 1.85);
  hull.position.y = 0.82;
  hull.castShadow = true;
  body.add(hull);

  const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.65, 0.14, 20), woodMat);
  deck.scale.set(0.95, 1, 1.8);
  deck.position.y = 0.55;
  body.add(deck);

  for (const bz of [-0.55, 0.45]) {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.1, 0.36), trimMat);
    bench.position.set(0, 0.74, bz);
    bench.castShadow = true;
    body.add(bench);
  }

  const rail = new THREE.Mesh(new THREE.TorusGeometry(0.94, 0.085, 10, 28), trimMat);
  rail.rotation.x = Math.PI / 2;
  rail.scale.set(0.96, 1.84, 1);
  rail.position.y = 0.85;
  body.add(rail);

  const oars: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const oarPivot = new THREE.Group();
    oarPivot.position.set(side * 0.9, 0.86, 0.05);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.75, 10), woodMat);
    shaft.rotation.z = side * 1.15;
    shaft.position.set(side * 0.62, -0.22, 0);
    oarPivot.add(shaft);

    const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.06, 0.18), trimMat);
    paddle.rotation.z = side * 1.15;
    paddle.position.set(side * 1.38, -0.52, 0);
    oarPivot.add(paddle);

    body.add(oarPivot);
    oars.push(oarPivot);
  }

  return { body, oars };
}

function buildHeroStar(accentHex: string): Omit<CharacterRig, 'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'> {
  const body = new THREE.Group();
  const starShape = new THREE.Shape();
  const points = 5;
  const outerR = 0.85;
  const innerR = 0.42;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (i * Math.PI) / points + Math.PI / 2;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;
    if (i === 0) starShape.moveTo(x, y);
    else starShape.lineTo(x, y);
  }
  starShape.closePath();

  const extrudeGeo = new THREE.ExtrudeGeometry(starShape, {
    depth: 0.28,
    bevelEnabled: true,
    bevelSegments: 5,
    steps: 1,
    bevelSize: 0.09,
    bevelThickness: 0.1,
  });
  extrudeGeo.center();

  const starMat = new THREE.MeshPhysicalMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.35,
    roughness: 0.24,
    metalness: 0.45,
    clearcoat: 0.7,
  });

  const starMesh = new THREE.Mesh(extrudeGeo, starMat);
  starMesh.castShadow = true;
  body.add(starMesh);

  addGlossyEyes(body, 0.06, 0.23, 0.18, 0.9);

  const sparkles: THREE.Object3D[] = [];
  const sparkleMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  for (let i = 0; i < 4; i++) {
    const sp = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), sparkleMat);
    const angle = (i / 4) * Math.PI * 2;
    sp.position.set(Math.cos(angle) * 1.15, Math.sin(angle) * 1.15, 0.05);
    body.add(sp);
    sparkles.push(sp);
  }

  return { body, sparkles };
}

export function createCharacterRig(
  id: string,
  kind: CharacterKind,
  accentColor: string,
  homePos: THREE.Vector3,
  homeRotY: number,
  shadowTexture: THREE.Texture
): CharacterRig {
  const root = new THREE.Group();
  root.position.copy(homePos);
  root.rotation.y = homeRotY;

  let parts: Omit<
    CharacterRig,
    'id' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY'
  >;

  switch (kind) {
    case 'bunny':
      parts = buildBunny(accentColor);
      break;
    case 'bear':
      parts = buildBear(accentColor);
      break;
    case 'duck':
      parts = buildDuck(accentColor);
      break;
    case 'sheep':
      parts = buildSheep(accentColor);
      break;
    case 'fox':
      parts = buildFox(accentColor);
      break;
    case 'bus':
      parts = buildSchoolBus(accentColor);
      break;
    case 'boat':
      parts = buildRowBoat(accentColor);
      break;
    case 'star':
      parts = buildHeroStar(accentColor);
      break;
  }

  const baseFloatY = kind === 'star' ? 2.55 : kind === 'boat' ? 0.12 : 0;
  parts.body.position.y = baseFloatY;
  root.add(parts.body);

  const shadowRadius = kind === 'bus' ? 1.85 : kind === 'boat' ? 1.7 : 0.85;
  const contactShadow = addContactShadow(root, shadowTexture, shadowRadius);

  return {
    id,
    kind,
    root,
    ...parts,
    contactShadow,
    homePos: homePos.clone(),
    homeRotY,
    baseFloatY,
  };
}

export function animateCharacterRig(
  rig: CharacterRig,
  move: ChoreographyMove,
  elapsed: number,
  beatHz: number,
  index: number,
  isPlaying: boolean,
  dt = 0.0333
) {
  const phase = elapsed * beatHz * Math.PI * 2 + index * 1.15;
  const amp = isPlaying ? 1 : 0.25;

  let targetY = rig.baseFloatY;
  let targetRotY = rig.homeRotY;
  let targetRotZ = 0;
  let targetRotX = 0;
  let offsetX = 0;
  let offsetZ = 0;
  let squashY = 1;
  let squashXZ = 1;

  if (move === 'bounce') {
    const hop = Math.abs(Math.sin(phase * 0.5));
    targetY = rig.baseFloatY + hop * (rig.kind === 'bus' ? 0.18 : 0.65) * amp;
    squashY = 1 + (hop - 0.3) * 0.14 * amp;
    squashXZ = 1 / Math.sqrt(squashY);
    targetRotZ = Math.sin(phase * 0.5) * 0.12 * amp;
  } else if (move === 'spin') {
    targetY = rig.baseFloatY + Math.abs(Math.sin(phase * 0.5)) * 0.35 * amp;
    targetRotY = rig.homeRotY + elapsed * (isPlaying ? 1.9 : 0.35);
  } else if (move === 'wave') {
    targetY = rig.baseFloatY + Math.sin(phase * 0.5) * 0.12 * amp;
    targetRotZ = Math.sin(phase * 0.5) * 0.16 * amp;
  } else if (move === 'parade') {
    const march = Math.sin(phase * 0.45);
    if (rig.kind === 'bus' || rig.kind === 'boat') {
      offsetZ = Math.sin(elapsed * 0.9 + index) * 1.6 * amp;
      targetY = rig.baseFloatY + Math.abs(Math.sin(phase)) * 0.08 * amp;
    } else {
      offsetX = Math.cos(elapsed * 1.1 + index * 2.1) * 0.55 * amp;
      offsetZ = Math.sin(elapsed * 1.1 + index * 2.1) * 0.55 * amp;
      targetY = rig.baseFloatY + Math.abs(march) * 0.38 * amp;
      targetRotY = rig.homeRotY + march * 0.35 * amp;
    }
  } else if (move === 'float') {
    targetY =
      rig.baseFloatY +
      (rig.kind === 'star' ? Math.sin(elapsed * 2.0) * 0.42 : Math.sin(phase * 0.4) * 0.28 + 0.18) * amp;
    targetRotZ = Math.sin(elapsed * 1.6 + index) * 0.11 * amp;
    targetRotX = Math.cos(elapsed * 1.3 + index) * 0.07 * amp;
  } else if (move === 'sleep') {
    targetY = rig.baseFloatY + Math.sin(elapsed * 1.4 + index) * 0.06 * amp;
    targetRotZ = Math.sin(elapsed * 1.2 + index) * 0.08 * amp;
    squashY = 1 + Math.sin(elapsed * 1.8) * 0.035;
  }

  rig.root.position.x = rig.homePos.x + offsetX;
  rig.root.position.z = rig.homePos.z + offsetZ;
  rig.root.rotation.y = targetRotY;

  rig.body.position.y = targetY;
  rig.body.rotation.z = targetRotZ;
  rig.body.rotation.x = targetRotX;
  rig.body.scale.set(squashXZ, squashY, squashXZ);

  const heightAbove = Math.max(0, targetY - rig.baseFloatY);
  const shadowScale = Math.max(0.55, 1 - heightAbove * 0.25);
  rig.contactShadow.scale.setScalar(shadowScale);

  if (rig.head) {
    rig.head.rotation.z = Math.sin(phase * 0.5) * 0.16 * amp;
    rig.head.rotation.x = move === 'sleep' ? 0.18 : Math.sin(phase * 0.25) * 0.1 * amp;
  }
  if (rig.leftArm && rig.rightArm) {
    const armWave = move === 'wave' ? 0.95 : 0.4;
    rig.leftArm.rotation.z = 0.58 + Math.sin(phase) * armWave * amp;
    rig.rightArm.rotation.z = -0.58 - Math.sin(phase + 0.5) * armWave * amp;
  }
  if (rig.leftEar && rig.rightEar) {
    rig.leftEar.rotation.z = 0.16 + Math.sin(phase * 0.7) * 0.18 * amp;
    rig.rightEar.rotation.z = -0.16 - Math.sin(phase * 0.7) * 0.18 * amp;
  }
  if (rig.tail) {
    rig.tail.rotation.y = Math.sin(phase * 1.2) * 0.35 * amp;
  }
  if (rig.wheels) {
    const speed = isPlaying ? (move === 'parade' ? 6.5 : 3.4) : 0.4;
    for (const w of rig.wheels) {
      w.rotation.x += speed * dt;
    }
  }
  if (rig.oars) {
    const stroke = Math.sin(elapsed * (isPlaying ? 2.6 : 0.7));
    rig.oars[0].rotation.y = stroke * 0.55;
    rig.oars[1].rotation.y = -stroke * 0.55;
    rig.oars[0].rotation.z = Math.cos(elapsed * (isPlaying ? 2.6 : 0.7)) * 0.22;
    rig.oars[1].rotation.z = -Math.cos(elapsed * (isPlaying ? 2.6 : 0.7)) * 0.22;
  }
  if (rig.sparkles) {
    rig.sparkles.forEach((sp, i) => {
      const a = elapsed * 1.6 + (i / rig.sparkles!.length) * Math.PI * 2;
      sp.position.x = Math.cos(a) * 1.22;
      sp.position.y = Math.sin(a) * 1.22;
      sp.rotation.y = elapsed * 3;
      const s = 0.75 + Math.sin(elapsed * 4 + i) * 0.35;
      sp.scale.setScalar(s);
    });
  }
}
