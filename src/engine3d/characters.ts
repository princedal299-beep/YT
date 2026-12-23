import * as THREE from 'three';
import type { CharacterKind, ChoreographyMove } from './types';

export type CharacterReactionKind = 'jump' | 'spin' | 'wave' | 'giggle';

export interface CharacterRig {
  id: string;
  name: string;
  kind: CharacterKind;
  root: THREE.Group;
  body: THREE.Group;
  head?: THREE.Group;
  leftArm?: THREE.Object3D;
  rightArm?: THREE.Object3D;
  leftLeg?: THREE.Object3D;
  rightLeg?: THREE.Object3D;
  leftEar?: THREE.Object3D;
  rightEar?: THREE.Object3D;
  tail?: THREE.Object3D;
  trunk?: THREE.Object3D;
  propeller?: THREE.Object3D;
  mouth?: THREE.Object3D;
  flame?: THREE.Object3D;
  antenna?: THREE.Object3D;
  eyelids?: THREE.Object3D[];
  wheels?: THREE.Object3D[];
  oars?: THREE.Object3D[];
  sparkles?: THREE.Object3D[];
  contactShadow: THREE.Mesh;
  homePos: THREE.Vector3;
  homeRotY: number;
  baseFloatY: number;
  reactionTimer: number;
  reactionKind: CharacterReactionKind;
  blinkOffset: number;
  hoverBoost: number;
}

type RigParts = Omit<
  CharacterRig,
  | 'id'
  | 'name'
  | 'kind'
  | 'root'
  | 'contactShadow'
  | 'homePos'
  | 'homeRotY'
  | 'baseFloatY'
  | 'reactionTimer'
  | 'reactionKind'
  | 'blinkOffset'
  | 'hoverBoost'
>;

function addGlossyEyes(
  parent: THREE.Group,
  y: number,
  z: number,
  spacing: number,
  scale = 1,
  options: { irisColor?: number; withSmile?: boolean; withEyelids?: boolean; eyelidColor?: number } = {}
): THREE.Object3D[] {
  const irisColor = options.irisColor ?? 0x111827;
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: irisColor,
    roughness: 0.08,
    metalness: 0.05,
    clearcoat: 1.0,
  });
  const pupilMat = new THREE.MeshPhysicalMaterial({
    color: 0x090d16,
    roughness: 0.05,
    clearcoat: 1.0,
  });
  const catchlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const cheekMat = new THREE.MeshStandardMaterial({
    color: 0xfb7185,
    roughness: 0.85,
    metalness: 0,
  });
  const smileMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.4,
  });
  const eyelidMat = new THREE.MeshStandardMaterial({
    color: options.eyelidColor ?? 0x1e293b,
    roughness: 0.7,
  });

  const eyeGeo = new THREE.SphereGeometry(0.088 * scale, 16, 16);
  const pupilGeo = new THREE.SphereGeometry(0.055 * scale, 12, 12);
  const catchGeo = new THREE.SphereGeometry(0.028 * scale, 10, 10);
  const catchGeo2 = new THREE.SphereGeometry(0.014 * scale, 8, 8);
  const cheekGeo = new THREE.SphereGeometry(0.095 * scale, 12, 12);
  const eyelidGeo = new THREE.SphereGeometry(0.094 * scale, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const browGeo = new THREE.CapsuleGeometry(0.016 * scale, 0.075 * scale, 4, 8);
  const browMat = new THREE.MeshStandardMaterial({
    color: options.eyelidColor ?? 0x334155,
    roughness: 0.65,
  });

  const eyelids: THREE.Object3D[] = [];

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(side * spacing, y, z);
    parent.add(eye);

    if (options.irisColor && options.irisColor !== 0x111827) {
      const pupil = new THREE.Mesh(pupilGeo, pupilMat);
      pupil.position.set(side * spacing, y, z + 0.042 * scale);
      parent.add(pupil);
    }

    const catchlight = new THREE.Mesh(catchGeo, catchlightMat);
    catchlight.position.set(side * spacing + 0.028 * scale, y + 0.032 * scale, z + 0.072 * scale);
    parent.add(catchlight);

    const catchlight2 = new THREE.Mesh(catchGeo2, catchlightMat);
    catchlight2.position.set(side * spacing - 0.022 * scale, y - 0.022 * scale, z + 0.072 * scale);
    parent.add(catchlight2);

    const brow = new THREE.Mesh(browGeo, browMat);
    brow.rotation.z = Math.PI / 2 - side * 0.14;
    brow.position.set(side * spacing, y + 0.135 * scale, z + 0.02 * scale);
    parent.add(brow);

    const cheek = new THREE.Mesh(cheekGeo, cheekMat);
    cheek.scale.set(1.25, 0.72, 0.45);
    cheek.position.set(side * (spacing + 0.125 * scale), y - 0.095 * scale, z - 0.02 * scale);
    parent.add(cheek);

    if (options.withEyelids !== false) {
      const lid = new THREE.Mesh(eyelidGeo, eyelidMat);
      lid.position.set(side * spacing, y, z);
      lid.rotation.x = -0.3;
      lid.scale.set(1.02, 0.08, 1.02);
      parent.add(lid);
      eyelids.push(lid);
    }
  }

  parent.userData.autoEyelids = eyelids;

  if (options.withSmile !== false) {
    const smile = new THREE.Mesh(
      new THREE.TorusGeometry(0.09 * scale, 0.022 * scale, 8, 16, Math.PI * 0.85),
      smileMat
    );
    smile.rotation.z = Math.PI * 1.075;
    smile.position.set(0, y - 0.12 * scale, z + 0.042 * scale);
    parent.add(smile);
    parent.userData.autoMouth = smile;
  }

  return eyelids;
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

function buildBunny(accentHex: string): RigParts {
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

function buildBear(accentHex: string): RigParts {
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

function buildDuck(accentHex: string): RigParts {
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

function buildSheep(accentHex: string): RigParts {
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

function buildFox(accentHex: string): RigParts {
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

function buildSchoolBus(accentHex: string): RigParts {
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

function buildRowBoat(accentHex: string): RigParts {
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

function buildPanda(accentHex: string): RigParts {
  const body = new THREE.Group();
  const whiteFurMat = new THREE.MeshStandardMaterial({ color: 0xfafaf9, roughness: 0.85, metalness: 0 });
  const blackFurMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78, metalness: 0.02 });
  const overallMat = new THREE.MeshStandardMaterial({ color: accentHex || '#facc15', roughness: 0.55, metalness: 0.04 });
  const strapMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.5 });
  const redStarMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.35, metalness: 0.1 });
  const buttonMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.25, metalness: 0.65 });

  // Chubby panda torso + yellow overalls
  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.58, 24, 20), overallMat);
  torso.scale.set(1.04, 1.12, 0.96);
  torso.position.y = 0.7;
  torso.castShadow = true;
  body.add(torso);

  const upperChest = new THREE.Mesh(new THREE.SphereGeometry(0.46, 20, 18), whiteFurMat);
  upperChest.scale.set(1.02, 0.72, 0.92);
  upperChest.position.set(0, 1.04, 0.02);
  upperChest.castShadow = true;
  body.add(upperChest);

  const bib = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.34, 0.12), overallMat);
  bib.position.set(0, 0.98, 0.48);
  body.add(bib);

  // Tiny red star pocket on overalls
  const starPocket = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), redStarMat);
  starPocket.scale.set(1.1, 1.1, 0.45);
  starPocket.position.set(0, 0.97, 0.55);
  body.add(starPocket);

  for (const side of [-1, 1]) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.34, 0.42), strapMat);
    strap.position.set(side * 0.2, 1.14, 0.24);
    strap.rotation.x = 0.22;
    body.add(strap);

    const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 12), buttonMat);
    btn.rotation.x = Math.PI / 2;
    btn.position.set(side * 0.17, 1.1, 0.54);
    body.add(btn);

    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.22, 8, 12), overallMat);
    leg.position.set(side * 0.27, 0.26, 0.06);
    leg.castShadow = true;
    body.add(leg);

    const paw = new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 12), blackFurMat);
    paw.scale.set(0.95, 0.68, 1.25);
    paw.position.set(side * 0.27, 0.11, 0.14);
    paw.castShadow = true;
    body.add(paw);
  }

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.3, 8, 12), blackFurMat);
  leftArm.position.set(-0.56, 0.9, 0.08);
  leftArm.rotation.z = 0.62;
  leftArm.castShadow = true;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.3, 8, 12), blackFurMat);
  rightArm.position.set(0.56, 0.9, 0.08);
  rightArm.rotation.z = -0.62;
  rightArm.castShadow = true;
  body.add(rightArm);

  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), blackFurMat);
  tail.position.set(0, 0.46, -0.54);
  body.add(tail);

  const head = new THREE.Group();
  head.position.set(0, 1.68, 0.06);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.52, 26, 22), whiteFurMat);
  cranium.scale.set(1.08, 0.95, 0.98);
  cranium.castShadow = true;
  head.add(cranium);

  // Iconic oval panda eye patches
  for (const side of [-1, 1]) {
    const patch = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 14), blackFurMat);
    patch.scale.set(0.95, 1.22, 0.45);
    patch.position.set(side * 0.2, 0.06, 0.43);
    patch.rotation.z = side * -0.22;
    head.add(patch);
  }

  const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 14), whiteFurMat);
  muzzle.scale.set(1.25, 0.85, 0.85);
  muzzle.position.set(0, -0.1, 0.44);
  head.add(muzzle);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 12), blackFurMat);
  nose.scale.set(1.3, 0.85, 0.85);
  nose.position.set(0, -0.02, 0.56);
  head.add(nose);

  const eyelids = addGlossyEyes(head, 0.07, 0.48, 0.2, 1.02, {
    irisColor: 0xd97706,
    withSmile: true,
    withEyelids: true,
    eyelidColor: 0x1e293b,
  });

  const makeEar = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.4, 0.4, -0.02);
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 14), blackFurMat);
    outer.scale.set(1, 0.95, 0.65);
    outer.castShadow = true;
    g.add(outer);
    return g;
  };
  const leftEar = makeEar(-1);
  const rightEar = makeEar(1);
  head.add(leftEar, rightEar);

  return { body, head, leftArm, rightArm, leftEar, rightEar, tail, eyelids };
}

function buildElephant(accentHex: string): RigParts {
  const body = new THREE.Group();
  const skinMat = new THREE.MeshStandardMaterial({ color: accentHex || '#7dd3fc', roughness: 0.78, metalness: 0.02 });
  const bellyMat = new THREE.MeshStandardMaterial({ color: 0xe0f2fe, roughness: 0.85 });
  const earInnerMat = new THREE.MeshStandardMaterial({ color: 0xfbcfe8, roughness: 0.78 });
  const sneakerMat = new THREE.MeshPhysicalMaterial({ color: 0xf97316, roughness: 0.4, clearcoat: 0.35 });
  const soleMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.6, 24, 20), skinMat);
  torso.scale.set(1.04, 1.08, 0.98);
  torso.position.y = 0.72;
  torso.castShadow = true;
  body.add(torso);

  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.42, 18, 16), bellyMat);
  belly.scale.set(0.95, 1.0, 0.55);
  belly.position.set(0, 0.68, 0.35);
  body.add(belly);

  // Striped orange sneakers!
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.22, 8, 12), skinMat);
    leg.position.set(side * 0.28, 0.28, 0.06);
    leg.castShadow = true;
    body.add(leg);

    const shoe = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 14), sneakerMat);
    shoe.scale.set(0.9, 0.65, 1.35);
    shoe.position.set(side * 0.28, 0.14, 0.14);
    shoe.castShadow = true;
    body.add(shoe);

    const sole = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.2, 0.06, 14), soleMat);
    sole.scale.set(0.9, 1, 1.32);
    sole.position.set(side * 0.28, 0.05, 0.14);
    body.add(sole);
  }

  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.3, 8, 12), skinMat);
  leftArm.position.set(-0.6, 0.88, 0.08);
  leftArm.rotation.z = 0.6;
  leftArm.castShadow = true;
  body.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.3, 8, 12), skinMat);
  rightArm.position.set(0.6, 0.88, 0.08);
  rightArm.rotation.z = -0.6;
  rightArm.castShadow = true;
  body.add(rightArm);

  const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.26, 6, 8), skinMat);
  tail.position.set(0, 0.56, -0.56);
  tail.rotation.x = -0.7;
  body.add(tail);

  const head = new THREE.Group();
  head.position.set(0, 1.66, 0.08);
  body.add(head);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 20), skinMat);
  cranium.scale.set(1.06, 0.96, 1.0);
  cranium.castShadow = true;
  head.add(cranium);

  // Cute hair tuft on top
  const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 10), skinMat);
  tuft.position.set(0, 0.52, 0.04);
  tuft.rotation.x = 0.18;
  head.add(tuft);

  // Articulated cute upward-curling elephant trunk
  const trunk = new THREE.Group();
  trunk.position.set(0, -0.06, 0.44);
  const seg1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.22, 8, 12), skinMat);
  seg1.rotation.x = 1.15;
  seg1.position.set(0, -0.04, 0.12);
  seg1.castShadow = true;
  const seg2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.2, 8, 12), skinMat);
  seg2.rotation.x = 0.45;
  seg2.position.set(0, -0.06, 0.29);
  seg2.castShadow = true;
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 12), earInnerMat);
  tip.position.set(0, 0.06, 0.36);
  trunk.add(seg1, seg2, tip);
  head.add(trunk);

  const eyelids = addGlossyEyes(head, 0.1, 0.44, 0.22, 1.05, {
    irisColor: 0x0f172a,
    withSmile: true,
    withEyelids: true,
    eyelidColor: 0x38bdf8,
  });

  const makeEar = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.46, 0.04, -0.05);
    const outer = new THREE.Mesh(new THREE.SphereGeometry(0.42, 18, 16), skinMat);
    outer.scale.set(0.95, 1.18, 0.22);
    outer.position.set(side * 0.18, 0, 0);
    outer.castShadow = true;

    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 14), earInnerMat);
    inner.scale.set(0.9, 1.12, 0.18);
    inner.position.set(side * 0.18, -0.02, 0.04);

    g.add(outer, inner);
    return g;
  };
  const leftEar = makeEar(-1);
  const rightEar = makeEar(1);
  head.add(leftEar, rightEar);

  return { body, head, leftArm, rightArm, leftEar, rightEar, tail, trunk, eyelids };
}

function buildSubmarine(accentHex: string): RigParts {
  const body = new THREE.Group();
  const hullMat = new THREE.MeshPhysicalMaterial({
    color: accentHex || '#38bdf8',
    roughness: 0.25,
    metalness: 0.12,
    clearcoat: 0.8,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35, metalness: 0.25 });
  const coralMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.4 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xe0f2fe,
    roughness: 0.08,
    metalness: 0.05,
    transparent: true,
    opacity: 0.55,
    clearcoat: 1.0,
  });

  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.75, 1.35, 14, 24), hullMat);
  hull.rotation.x = Math.PI / 2;
  hull.position.set(0, 1.05, 0);
  hull.castShadow = true;
  body.add(hull);

  // Rainbow glass observation dome on top
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.56, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.6), glassMat);
  dome.position.set(0, 1.62, 0.1);
  body.add(dome);

  const domeRing = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.07, 10, 24), trimMat);
  domeRing.rotation.x = Math.PI / 2;
  domeRing.position.set(0, 1.62, 0.1);
  body.add(domeRing);

  // Periscope
  const periStick = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.55, 12), coralMat);
  periStick.position.set(0, 2.25, -0.1);
  const periHead = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.22, 12), trimMat);
  periHead.rotation.x = Math.PI / 2;
  periHead.position.set(0, 2.5, -0.02);
  body.add(periStick, periHead);

  // Side portholes
  for (const side of [-1, 1]) {
    for (const pz of [-0.35, 0.35]) {
      const frame = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.04, 10, 20), trimMat);
      frame.rotation.y = Math.PI / 2;
      frame.position.set(side * 0.74, 1.05, pz);
      const pane = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.04, 16), glassMat);
      pane.rotation.z = Math.PI / 2;
      pane.position.set(side * 0.73, 1.05, pz);
      body.add(frame, pane);
    }
  }

  // Friendly smiling face on submarine nose
  const eyelids = addGlossyEyes(body, 1.14, 1.38, 0.24, 0.95, {
    withSmile: true,
    withEyelids: true,
    eyelidColor: 0x0284c7,
  });

  // Spinning rear propeller
  const propeller = new THREE.Group();
  propeller.position.set(0, 1.05, -1.52);
  const hub = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), trimMat);
  propeller.add(hub);
  for (let b = 0; b < 3; b++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.52, 0.05), coralMat);
    const a = (b / 3) * Math.PI * 2;
    blade.rotation.z = a;
    blade.position.set(-Math.sin(a) * 0.26, Math.cos(a) * 0.26, 0);
    propeller.add(blade);
  }
  body.add(propeller);

  return { body, propeller, eyelids };
}

function buildHeroStar(accentHex: string): RigParts {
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

  const eyelids = addGlossyEyes(body, 0.06, 0.23, 0.18, 0.9, {
    withSmile: true,
    withEyelids: true,
    eyelidColor: 0xeab308,
  });

  const sparkles: THREE.Object3D[] = [];
  const sparkleMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  for (let i = 0; i < 6; i++) {
    const sp = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), sparkleMat);
    const angle = (i / 6) * Math.PI * 2;
    sp.position.set(Math.cos(angle) * 1.15, Math.sin(angle) * 1.15, 0.05);
    body.add(sp);
    sparkles.push(sp);
  }

  return { body, sparkles, eyelids };
}

function buildHumanBoy(accentHex: string): RigParts {
  const body = new THREE.Group();
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfcd5b5, roughness: 0.65 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.75 });
  const jeansMat = new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.85 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.45 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x451a03, roughness: 0.82 });
  const capMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });

  const makeLeg = (x: number) => {
    const legGroup = new THREE.Group();
    legGroup.position.set(x, 0.56, 0);
    const pant = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.28, 8, 12), jeansMat);
    pant.position.y = -0.18;
    pant.castShadow = true;
    const shoe = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), shoeMat);
    shoe.scale.set(0.95, 0.65, 1.45);
    shoe.position.set(0, -0.45, 0.07);
    shoe.castShadow = true;
    legGroup.add(pant, shoe);
    body.add(legGroup);
    return legGroup;
  };
  const leftLeg = makeLeg(-0.2);
  const rightLeg = makeLeg(0.2);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.34, 12, 16), shirtMat);
  torso.position.y = 0.88;
  torso.castShadow = true;
  const overall = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.42, 0.44), jeansMat);
  overall.position.set(0, 0.72, 0.04);
  body.add(torso, overall);

  const makeArm = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.42, 1.08, 0);
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.28, 8, 12), shirtMat);
    sleeve.position.set(side * 0.06, -0.16, 0);
    sleeve.rotation.z = -side * 0.28;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), skinMat);
    hand.position.set(side * 0.14, -0.34, 0.04);
    g.add(sleeve, hand);
    body.add(g);
    return g;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  const head = new THREE.Group();
  head.position.set(0, 1.56, 0.02);
  body.add(head);
  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.44, 24, 20), skinMat);
  cranium.castShadow = true;
  head.add(cranium);
  for (const [hx, hy, hz, r] of [[0, 0.36, -0.05, 0.36], [-0.24, 0.26, -0.12, 0.24], [0.24, 0.26, -0.12, 0.24]]) {
    const h = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 12), hairMat);
    h.position.set(hx, hy, hz);
    head.add(h);
  }
  const capDome = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.48), capMat);
  capDome.position.set(0, 0.1, -0.02);
  capDome.rotation.x = -0.18;
  const capBrim = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.46, 0.06, 16, 1, false, -0.9, 1.8), capMat);
  capBrim.position.set(0, 0.16, 0.26);
  head.add(capDome, capBrim);

  const mouth = new THREE.Mesh(
    new THREE.TorusGeometry(0.09, 0.026, 8, 16, Math.PI),
    new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.4 })
  );
  mouth.rotation.z = Math.PI;
  mouth.position.set(0, -0.1, 0.42);
  head.add(mouth);

  const eyelids = addGlossyEyes(head, 0.05, 0.4, 0.17, 1.0, { withSmile: false, eyelidColor: 0xfcd5b5 });
  return { body, head, leftArm, rightArm, leftLeg, rightLeg, mouth, eyelids };
}

function buildHumanGirl(accentHex: string): RigParts {
  const body = new THREE.Group();
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfde2c8, roughness: 0.65 });
  const dressMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.72 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0x8b5cf6, roughness: 0.4 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x713f12, roughness: 0.8 });
  const bowMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.4 });

  const makeLeg = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0.52, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.26, 8, 12), skinMat);
    leg.position.y = -0.16;
    const shoe = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), shoeMat);
    shoe.scale.set(0.95, 0.65, 1.4);
    shoe.position.set(0, -0.41, 0.06);
    g.add(leg, shoe);
    body.add(g);
    return g;
  };
  const leftLeg = makeLeg(-0.19);
  const rightLeg = makeLeg(0.19);

  const skirt = new THREE.Mesh(new THREE.ConeGeometry(0.52, 0.68, 22), dressMat);
  skirt.position.y = 0.76;
  skirt.castShadow = true;
  const upper = new THREE.Mesh(new THREE.SphereGeometry(0.32, 18, 16), dressMat);
  upper.position.y = 1.04;
  body.add(skirt, upper);

  const makeArm = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.36, 1.1, 0);
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.28, 8, 12), skinMat);
    arm.position.set(side * 0.06, -0.16, 0);
    arm.rotation.z = -side * 0.3;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), skinMat);
    hand.position.set(side * 0.14, -0.34, 0.04);
    g.add(arm, hand);
    body.add(g);
    return g;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  const head = new THREE.Group();
  head.position.set(0, 1.56, 0.02);
  body.add(head);
  head.add(new THREE.Mesh(new THREE.SphereGeometry(0.43, 24, 20), skinMat));
  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.56), hairMat);
  hairCap.position.set(0, 0.05, -0.04);
  hairCap.rotation.x = -0.22;
  head.add(hairCap);

  const makePigtail = (side: number) => {
    const g = new THREE.Group();
    g.position.set(side * 0.42, 0.22, -0.06);
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.19, 14, 14), hairMat);
    bun.position.set(side * 0.08, -0.06, 0);
    const drop = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.32, 12), hairMat);
    drop.position.set(side * 0.14, -0.26, 0);
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.035, 8, 16), bowMat);
    bow.position.set(side * 0.02, 0.06, 0.05);
    g.add(bun, drop, bow);
    return g;
  };
  const leftEar = makePigtail(-1);
  const rightEar = makePigtail(1);
  head.add(leftEar, rightEar);

  const mouth = new THREE.Mesh(
    new THREE.TorusGeometry(0.085, 0.025, 8, 16, Math.PI),
    new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.4 })
  );
  mouth.rotation.z = Math.PI;
  mouth.position.set(0, -0.1, 0.41);
  head.add(mouth);

  const eyelids = addGlossyEyes(head, 0.04, 0.39, 0.16, 0.98, { withSmile: false, eyelidColor: 0xfde2c8 });
  return { body, head, leftArm, rightArm, leftLeg, rightLeg, leftEar, rightEar, mouth, eyelids };
}

function buildDino(accentHex: string): RigParts {
  const body = new THREE.Group();
  const scaleMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.72 });
  const bellyMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.8 });
  const spikeMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.5 });

  const makeLeg = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0.46, 0.04);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.24, 8, 12), scaleMat);
    thigh.position.y = -0.22;
    g.add(thigh);
    body.add(g);
    return g;
  };
  const leftLeg = makeLeg(-0.26);
  const rightLeg = makeLeg(0.26);

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.56, 22, 18), scaleMat);
  torso.scale.set(0.95, 1.12, 1.08);
  torso.position.y = 0.78;
  torso.castShadow = true;
  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.42, 18, 16), bellyMat);
  belly.scale.set(0.9, 1.0, 0.55);
  belly.position.set(0, 0.74, 0.34);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.9, 14), scaleMat);
  tail.rotation.x = -1.2;
  tail.position.set(0, 0.56, -0.68);
  body.add(torso, belly, tail);

  for (let s = 0; s < 3; s += 1) {
    const sp = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.22, 10), spikeMat);
    sp.position.set(0, 1.18 - s * 0.22, -0.38 - s * 0.14);
    sp.rotation.x = -0.65;
    body.add(sp);
  }
  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.18, 6, 10), scaleMat);
  leftArm.position.set(-0.46, 0.9, 0.24);
  leftArm.rotation.z = 0.65;
  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.18, 6, 10), scaleMat);
  rightArm.position.set(0.46, 0.9, 0.24);
  rightArm.rotation.z = -0.65;
  body.add(leftArm, rightArm);

  const head = new THREE.Group();
  head.position.set(0, 1.56, 0.18);
  body.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.44, 22, 18), scaleMat);
  skull.scale.set(1.0, 0.95, 1.24);
  head.add(skull);

  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.025, 8, 16, Math.PI), new THREE.MeshStandardMaterial({ color: 0xe11d48 }));
  mouth.rotation.z = Math.PI;
  mouth.position.set(0, -0.08, 0.49);
  head.add(mouth);

  const eyelids = addGlossyEyes(head, 0.08, 0.48, 0.19, 1.0, { withSmile: false, eyelidColor: 0x16a34a });
  return { body, head, leftArm, rightArm, leftLeg, rightLeg, tail, mouth, eyelids };
}

function buildRobot(accentHex: string): RigParts {
  const body = new THREE.Group();
  const metalMat = new THREE.MeshPhysicalMaterial({ color: accentHex, roughness: 0.22, metalness: 0.55, clearcoat: 0.8 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.3 });
  const glowMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfbbf24, emissiveIntensity: 0.9 });

  const makeLeg = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0.44, 0);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.4, 14), trimMat);
    leg.position.y = -0.22;
    g.add(leg);
    body.add(g);
    return g;
  };
  const leftLeg = makeLeg(-0.22);
  const rightLeg = makeLeg(0.22);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.86, 0.68), metalMat);
  torso.position.y = 0.9;
  const heart = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), glowMat);
  heart.position.set(0, 0.92, 0.37);
  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.32, 8, 12), trimMat);
  leftArm.position.set(-0.56, 0.94, 0.04);
  leftArm.rotation.z = 0.5;
  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.32, 8, 12), trimMat);
  rightArm.position.set(0.56, 0.94, 0.04);
  rightArm.rotation.z = -0.5;
  body.add(torso, heart, leftArm, rightArm);

  const head = new THREE.Group();
  head.position.set(0, 1.66, 0);
  body.add(head);
  head.add(new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.62, 0.66), metalMat));

  const antenna = new THREE.Group();
  antenna.position.set(0, 0.32, 0);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.28, 8), trimMat);
  stem.position.y = 0.14;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), glowMat);
  bulb.position.y = 0.3;
  antenna.add(stem, bulb);
  head.add(antenna);

  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.025, 8, 16, Math.PI), glowMat);
  mouth.rotation.z = Math.PI;
  mouth.position.set(0, -0.09, 0.34);
  head.add(mouth);

  const eyelids = addGlossyEyes(head, 0.05, 0.34, 0.18, 0.95, { withSmile: false, irisColor: 0x0ea5e9, eyelidColor: 0x0284c7 });
  return { body, head, leftArm, rightArm, leftLeg, rightLeg, antenna, mouth, eyelids };
}

function buildRocket(accentHex: string): RigParts {
  const body = new THREE.Group();
  const hullMat = new THREE.MeshPhysicalMaterial({ color: 0xf8fafc, roughness: 0.25, metalness: 0.2, clearcoat: 0.85 });
  const finMat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.35 });
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, roughness: 0.1, clearcoat: 1.0 });
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });

  const fus = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 0.95, 16, 24), hullMat);
  fus.position.y = 1.15;
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.68, 22), finMat);
  cone.position.y = 1.98;
  body.add(fus, cone);

  for (let i = 0; i < 3; i += 1) {
    const a = (i * Math.PI * 2) / 3;
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.56, 0.44), finMat);
    fin.position.set(Math.sin(a) * 0.54, 0.52, Math.cos(a) * 0.54);
    fin.rotation.y = a;
    body.add(fin);
  }
  const porthole = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 20), glassMat);
  porthole.rotation.x = Math.PI / 2;
  porthole.position.set(0, 1.32, 0.5);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.65, 14), flameMat);
  flame.rotation.x = Math.PI;
  flame.position.y = 0.05;
  body.add(porthole, flame);

  const eyelids = addGlossyEyes(body, 1.34, 0.57, 0.16, 0.85, { withSmile: true, eyelidColor: 0x38bdf8 });
  return { body, flame, eyelids };
}

export function triggerCharacterReaction(rig: CharacterRig, kind?: CharacterReactionKind) {
  const choices: CharacterReactionKind[] = ['jump', 'spin', 'wave', 'giggle'];
  rig.reactionKind = kind ?? choices[Math.floor(Math.random() * choices.length)];
  rig.reactionTimer = 1.1;
}

export function createCharacterRig(
  id: string,
  name: string,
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
    'id' | 'name' | 'kind' | 'root' | 'contactShadow' | 'homePos' | 'homeRotY' | 'baseFloatY' | 'reactionTimer' | 'reactionKind' | 'blinkOffset' | 'hoverBoost'
  >;

  switch (kind) {
    case 'boy':
      parts = buildHumanBoy(accentColor);
      break;
    case 'girl':
      parts = buildHumanGirl(accentColor);
      break;
    case 'dino':
      parts = buildDino(accentColor);
      break;
    case 'robot':
      parts = buildRobot(accentColor);
      break;
    case 'rocket':
      parts = buildRocket(accentColor);
      break;
    case 'panda':
      parts = buildPanda(accentColor);
      break;
    case 'elephant':
      parts = buildElephant(accentColor);
      break;
    case 'submarine':
      parts = buildSubmarine(accentColor);
      break;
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

  const baseFloatY =
    kind === 'star' ? 2.45 : kind === 'rocket' ? 0.65 : kind === 'boat' ? 0.12 : kind === 'submarine' ? 0.35 : 0;
  parts.body.position.y = baseFloatY;
  root.add(parts.body);

  root.traverse((obj) => {
    obj.userData.characterId = id;
    obj.userData.characterName = name;
  });

  const shadowRadius = kind === 'bus' || kind === 'submarine' ? 1.85 : kind === 'boat' ? 1.7 : 0.85;
  const contactShadow = addContactShadow(root, shadowTexture, shadowRadius);

  // Ensure every character built with addGlossyEyes receives live blinking & singing lip-sync
  if (!parts.mouth) {
    parts.mouth =
      (parts.head?.userData?.autoMouth as THREE.Object3D | undefined) ||
      (parts.body.userData?.autoMouth as THREE.Object3D | undefined);
  }
  if (!parts.eyelids || parts.eyelids.length === 0) {
    parts.eyelids =
      (parts.head?.userData?.autoEyelids as THREE.Object3D[] | undefined) ||
      (parts.body.userData?.autoEyelids as THREE.Object3D[] | undefined);
  }

  return {
    id,
    name,
    kind,
    root,
    ...parts,
    contactShadow,
    homePos: homePos.clone(),
    homeRotY,
    baseFloatY,
    reactionTimer: 0,
    reactionKind: 'jump',
    blinkOffset: Math.random() * 5,
    hoverBoost: 0,
  };
}

export function animateCharacterRig(
  rig: CharacterRig,
  move: ChoreographyMove,
  elapsed: number,
  beatHz: number,
  index: number,
  isPlaying: boolean,
  dt = 0.0333,
  speechEnergy = -1
) {
  const phase = elapsed * beatHz * Math.PI * 2 + index * 1.15;
  const amp = isPlaying ? 1 : 0.3;
  const hasRealSpeech = speechEnergy >= 0;
  const clampedSpeech = hasRealSpeech ? Math.min(1, Math.max(0, speechEnergy)) : 0;

  if (rig.reactionTimer > 0) {
    rig.reactionTimer = Math.max(0, rig.reactionTimer - dt);
  }
  const reactProgress = rig.reactionTimer > 0 ? 1 - rig.reactionTimer / 1.1 : 0;
  const reactArc = rig.reactionTimer > 0 ? Math.sin(reactProgress * Math.PI) : 0;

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
    targetY = rig.baseFloatY + hop * (rig.kind === 'bus' ? 0.18 : 0.62) * amp;
    squashY = 1 + (hop - 0.3) * 0.16 * amp;
    squashXZ = 1 / Math.sqrt(squashY);
    targetRotZ = Math.sin(phase * 0.5) * 0.12 * amp;
  } else if (move === 'spin') {
    targetY = rig.baseFloatY + Math.abs(Math.sin(phase * 0.5)) * 0.35 * amp;
    targetRotY = rig.homeRotY + elapsed * (isPlaying ? 1.85 : 0.35);
  } else if (move === 'wave') {
    targetY = rig.baseFloatY + Math.sin(phase * 0.5) * 0.14 * amp;
    targetRotZ = Math.sin(phase * 0.5) * 0.16 * amp;
  } else if (move === 'parade') {
    const march = Math.sin(phase * 0.45);
    if (rig.kind === 'bus' || rig.kind === 'boat' || rig.kind === 'submarine') {
      offsetZ = Math.sin(elapsed * 0.9 + index) * 1.5 * amp;
      targetY = rig.baseFloatY + Math.abs(Math.sin(phase)) * 0.12 * amp;
    } else {
      offsetX = Math.cos(elapsed * 1.1 + index * 2.1) * 0.55 * amp;
      offsetZ = Math.sin(elapsed * 1.1 + index * 2.1) * 0.55 * amp;
      targetY = rig.baseFloatY + Math.abs(march) * 0.38 * amp;
      targetRotY = rig.homeRotY + march * 0.35 * amp;
    }
  } else if (move === 'float') {
    targetY =
      rig.baseFloatY +
      (rig.kind === 'star' || rig.kind === 'submarine'
        ? Math.sin(elapsed * 2.0 + index) * 0.42
        : Math.sin(phase * 0.4) * 0.28 + 0.18) *
        amp;
    targetRotZ = Math.sin(elapsed * 1.6 + index) * 0.11 * amp;
    targetRotX = Math.cos(elapsed * 1.3 + index) * 0.07 * amp;
  } else if (move === 'sleep') {
    targetY = rig.baseFloatY + Math.sin(elapsed * 1.4 + index) * 0.06 * amp;
    targetRotZ = Math.sin(elapsed * 1.2 + index) * 0.08 * amp;
    squashY = 1 + Math.sin(elapsed * 1.8) * 0.04;
  }

  // Gentle organic singing pulse when real voice energy peaks
  if (hasRealSpeech && isPlaying && clampedSpeech > 0.12) {
    squashY *= 1 + clampedSpeech * 0.045;
    squashXZ = 1 / Math.sqrt(squashY);
  }

  // Interactive click reaction overlay!
  if (rig.reactionTimer > 0) {
    if (rig.reactionKind === 'jump') {
      targetY += reactArc * 1.15;
      squashY *= 1 + reactArc * 0.22;
      squashXZ = 1 / Math.sqrt(squashY);
    } else if (rig.reactionKind === 'spin') {
      targetY += reactArc * 0.7;
      targetRotY += reactProgress * Math.PI * 2;
    } else if (rig.reactionKind === 'wave') {
      targetY += reactArc * 0.45;
      targetRotZ += Math.sin(reactProgress * Math.PI * 6) * 0.24;
    } else {
      squashY *= 1 + Math.sin(reactProgress * Math.PI * 4) * 0.14;
      squashXZ = 1 / Math.sqrt(squashY);
    }
  }

  const hoverScale = 1 + rig.hoverBoost * 0.08;
  rig.root.position.x = rig.homePos.x + offsetX;
  rig.root.position.z = rig.homePos.z + offsetZ;
  rig.root.rotation.y = targetRotY;

  rig.body.position.y = targetY;
  rig.body.rotation.z = targetRotZ;
  rig.body.rotation.x = targetRotX;
  rig.body.scale.set(squashXZ * hoverScale, squashY * hoverScale, squashXZ * hoverScale);

  const heightAbove = Math.max(0, targetY - rig.baseFloatY);
  const shadowScale = Math.max(0.55, 1 - heightAbove * 0.25);
  rig.contactShadow.scale.setScalar(shadowScale);

  if (rig.head) {
    const vocalNod = hasRealSpeech && isPlaying ? clampedSpeech * 0.09 * Math.sin(elapsed * 8.5 + index) : 0;
    rig.head.rotation.z =
      Math.sin(phase * 0.5) * 0.15 * amp +
      vocalNod +
      (rig.reactionTimer > 0 ? Math.sin(reactProgress * Math.PI * 4) * 0.18 : 0);
    rig.head.rotation.x =
      move === 'sleep' ? 0.18 : Math.sin(phase * 0.25) * 0.1 * amp + (hasRealSpeech && isPlaying ? clampedSpeech * 0.08 : 0);
  }
  if (rig.mouth) {
    const talkScaleY = hasRealSpeech && isPlaying
      ? 0.7 + clampedSpeech * 1.65
      : isPlaying
        ? 0.75 + Math.abs(Math.sin(elapsed * 8.8 + index * 2.1)) * 1.05
        : 0.72;
    const talkScaleX = hasRealSpeech && isPlaying ? 0.96 + clampedSpeech * 0.18 : 1.0;
    rig.mouth.scale.set(talkScaleX, talkScaleY, 1);
  }
  if (rig.leftLeg && rig.rightLeg) {
    const stride = isPlaying ? (move === 'parade' ? 0.68 : 0.42) : 0.08;
    rig.leftLeg.rotation.x = Math.sin(phase) * stride;
    rig.rightLeg.rotation.x = -Math.sin(phase) * stride;
  }
  if (rig.flame) {
    rig.flame.scale.set(1, 0.8 + Math.sin(elapsed * 22) * 0.28, 1);
  }
  if (rig.antenna) {
    rig.antenna.rotation.z = Math.sin(elapsed * 4.5) * 0.22;
  }
  if (rig.leftArm && rig.rightArm) {
    const armWave = move === 'wave' || rig.reactionTimer > 0 ? 1.05 : 0.42;
    const armSpeed = rig.reactionTimer > 0 ? phase * 2.2 : phase;
    rig.leftArm.rotation.z = 0.58 + Math.sin(armSpeed) * armWave * (rig.reactionTimer > 0 ? 1 : amp);
    rig.rightArm.rotation.z = -0.58 - Math.sin(armSpeed + 0.5) * armWave * (rig.reactionTimer > 0 ? 1 : amp);
  }
  if (rig.leftEar && rig.rightEar) {
    const earScale = rig.kind === 'elephant' ? 0.28 : 0.18;
    rig.leftEar.rotation.z = (rig.kind === 'elephant' ? 0.05 : 0.16) + Math.sin(phase * 0.7) * earScale * amp;
    rig.rightEar.rotation.z = (rig.kind === 'elephant' ? -0.05 : -0.16) - Math.sin(phase * 0.7) * earScale * amp;
    if (rig.kind === 'elephant') {
      rig.leftEar.rotation.y = Math.sin(phase * 0.8) * 0.26 * (rig.reactionTimer > 0 ? 1.5 : amp);
      rig.rightEar.rotation.y = -Math.sin(phase * 0.8) * 0.26 * (rig.reactionTimer > 0 ? 1.5 : amp);
    }
  }
  if (rig.trunk) {
    rig.trunk.rotation.x = Math.sin(phase * 0.65) * 0.2 * amp - reactArc * 0.48;
  }
  if (rig.propeller) {
    rig.propeller.rotation.z += (isPlaying ? 9.5 : 2.5) * dt;
  }
  if (rig.eyelids && rig.eyelids.length > 0) {
    const blinkCycle = (elapsed + rig.blinkOffset) % 3.8;
    const isBlinking = move === 'sleep' || (blinkCycle > 3.62 && blinkCycle < 3.78);
    const lidScaleY = isBlinking ? 1.08 : 0.08;
    for (const lid of rig.eyelids) {
      lid.scale.y = lidScaleY;
    }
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
      const rad = 1.22 + reactArc * 0.45;
      sp.position.x = Math.cos(a) * rad;
      sp.position.y = Math.sin(a) * rad;
      sp.rotation.y = elapsed * 3;
      const s = 0.75 + Math.sin(elapsed * 4 + i) * 0.35 + reactArc * 0.4;
      sp.scale.setScalar(s);
    });
  }
}
