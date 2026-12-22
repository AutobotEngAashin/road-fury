import * as THREE from 'three';
import { PAINT_DEFS, TRAFFIC_SPECS } from '../sim/catalog';
import type { BikeId, TrafficKind, WeaponId } from '../sim/types';
import { createBikeDashTexture, createNameplateCanvas, createRiderLeatherTexture } from './textures';

export interface BikeRiderPose {
  gripX: number;
  gripY: number;
  gripZ: number;
  seatYOffset: number;
  seatZOffset: number;
  fpvEyeY: number;
  fpvDashY: number;
  fpvDashZ: number;
}

export const BIKE_RIDER_POSES: Record<BikeId, BikeRiderPose> = {
  street400: { gripX: 0.5, gripY: 1.03, gripZ: -0.95, seatYOffset: 0.0, seatZOffset: 0.0, fpvEyeY: 1.73, fpvDashY: 1.09, fpvDashZ: -1.16 },
  chopper: { gripX: 0.43, gripY: 1.3, gripZ: -0.85, seatYOffset: -0.14, seatZOffset: 0.04, fpvEyeY: 1.76, fpvDashY: 1.08, fpvDashZ: -1.22 },
  apexR6: { gripX: 0.44, gripY: 0.91, gripZ: -1.08, seatYOffset: 0.05, seatZOffset: 0.0, fpvEyeY: 1.86, fpvDashY: 1.22, fpvDashZ: -1.18 },
  viperH2: { gripX: 0.41, gripY: 0.91, gripZ: -1.04, seatYOffset: 0.05, seatZOffset: 0.0, fpvEyeY: 1.88, fpvDashY: 1.24, fpvDashZ: -1.18 },
  phantomGT: { gripX: 0.43, gripY: 1.0, gripZ: -1.12, seatYOffset: 0.08, seatZOffset: 0.0, fpvEyeY: 1.98, fpvDashY: 1.34, fpvDashZ: -1.18 },
  akiraX: { gripX: 0.31, gripY: 0.62, gripZ: -0.86, seatYOffset: -0.06, seatZOffset: 0.0, fpvEyeY: 1.52, fpvDashY: 0.88, fpvDashZ: -1.18 },
};

// Shared pebbled leather normal map for realistic armored racing suit grain
let sharedLeatherNormal: THREE.Texture | null = null;
function getLeatherNormalMap(): THREE.Texture {
  if (!sharedLeatherNormal) {
    sharedLeatherNormal = new THREE.TextureLoader().load('./pbr/asphalt_nor.jpg');
    sharedLeatherNormal.wrapS = THREE.RepeatWrapping;
    sharedLeatherNormal.wrapT = THREE.RepeatWrapping;
    sharedLeatherNormal.repeat.set(5, 5);
    sharedLeatherNormal.colorSpace = THREE.NoColorSpace;
  }
  return sharedLeatherNormal;
}

export interface ArmIkRig {
  upperMesh: THREE.Mesh;
  elbowMesh: THREE.Group;
  forearmMesh: THREE.Mesh;
  handGroup: THREE.Group;
  weaponAnchor: THREE.Group;
  upperLen: number;
  foreLen: number;
}

const _up = new THREE.Vector3(0, 1, 0);
const _toT = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _bend = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _segDir = new THREE.Vector3();

export function solveArmIK(
  arm: ArmIkRig,
  shoulder: THREE.Vector3,
  target: THREE.Vector3,
  side: -1 | 1
): void {
  _toT.subVectors(target, shoulder);
  const rawDist = _toT.length();
  const safeDist = Math.max(0.08, rawDist);
  _dir.copy(_toT).divideScalar(Math.max(rawDist, 1e-4));

  const maxReach = arm.upperLen + arm.foreLen - 0.005;
  if (safeDist >= maxReach) {
    const scale = safeDist / (arm.upperLen + arm.foreLen);
    _elbow.copy(shoulder).addScaledVector(_dir, arm.upperLen * scale);
  } else {
    _pole.set(side * 0.74, -0.66, 0.2).normalize();
    _bend.copy(_pole).addScaledVector(_dir, -_pole.dot(_dir));
    if (_bend.lengthSq() < 1e-5) _bend.set(side, 0, 0);
    _bend.normalize();
    const a = (arm.upperLen * arm.upperLen - arm.foreLen * arm.foreLen + safeDist * safeDist) / (2 * safeDist);
    const h = Math.sqrt(Math.max(0, arm.upperLen * arm.upperLen - a * a));
    _elbow.copy(shoulder).addScaledVector(_dir, a).addScaledVector(_bend, h);
  }

  _mid.addVectors(shoulder, _elbow).multiplyScalar(0.5);
  _seg.subVectors(_elbow, shoulder);
  const uDist = Math.max(0.01, _seg.length());
  _segDir.copy(_seg).divideScalar(uDist);
  arm.upperMesh.position.copy(_mid);
  // Slight length overlap (+8%) prevents any gap at shoulder or elbow!
  arm.upperMesh.scale.set(1, (uDist / arm.upperLen) * 1.08, 1);
  arm.upperMesh.quaternion.setFromUnitVectors(_up, _segDir);

  arm.elbowMesh.position.copy(_elbow);
  arm.elbowMesh.quaternion.setFromUnitVectors(_up, _segDir);

  _mid.addVectors(_elbow, target).multiplyScalar(0.5);
  _seg.subVectors(target, _elbow);
  const fDist = Math.max(0.01, _seg.length());
  _segDir.copy(_seg).divideScalar(fDist);
  arm.forearmMesh.position.copy(_mid);
  arm.forearmMesh.scale.set(1, (fDist / arm.foreLen) * 1.06, 1);
  arm.forearmMesh.quaternion.setFromUnitVectors(_up, _segDir);

  arm.handGroup.position.copy(target);
  arm.handGroup.quaternion.setFromUnitVectors(_up, _segDir);
}

export function buildWeaponMesh(weaponId: WeaponId): THREE.Group {
  const g = new THREE.Group();
  if (weaponId === 'fists') return g;

  const steelMat = new THREE.MeshStandardMaterial({ color: 0xd1d8e0, roughness: 0.22, metalness: 0.92 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.85, metalness: 0.08 });

  if (weaponId === 'pipe') {
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.8, 10), steelMat);
    shaft.position.set(0, 0.38, 0);
    shaft.castShadow = true;
    g.add(shaft);
    const tape = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.17, 8), gripMat);
    tape.position.set(0, 0.06, 0);
    g.add(tape);
  } else if (weaponId === 'bat') {
    const woodMat = new THREE.MeshStandardMaterial({ color: 0xc48b4d, roughness: 0.52, metalness: 0.08 });
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.019, 0.86, 12), woodMat);
    barrel.position.set(0, 0.4, 0);
    barrel.castShadow = true;
    g.add(barrel);
    const wrap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.22, 8), gripMat);
    wrap.position.set(0, 0.08, 0);
    g.add(wrap);
  } else if (weaponId === 'chain') {
    for (let i = 0; i < 8; i++) {
      const link = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.014, 6, 10), steelMat);
      link.position.set(0, 0.08 + i * 0.11, 0);
      link.rotation.y = i % 2 === 0 ? 0 : Math.PI / 2;
      link.castShadow = true;
      g.add(link);
    }
  } else if (weaponId === 'baton') {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.66, 10), gripMat);
    body.position.set(0, 0.31, 0);
    g.add(body);
    const tip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 0.22, 10),
      new THREE.MeshStandardMaterial({ color: 0x00e5ff, emissive: 0x00e5ff, emissiveIntensity: 3.4, roughness: 0.15 })
    );
    tip.position.set(0, 0.67, 0);
    g.add(tip);
  }

  return g;
}

export interface RacerMeshRig {
  root: THREE.Group;
  pitchPivot: THREE.Group;
  modelSlot: THREE.Group;
  fallbackGroup: THREE.Group;
  loadedBikeId: BikeId | null;
  riderRoot: THREE.Group;
  riderTorso: THREE.Group;
  riderHelmet: THREE.Group;
  leftArmIk: ArmIkRig;
  rightArmIk: ArmIkRig;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  accentMats: THREE.MeshPhysicalMaterial[];
  nitroFlames: THREE.Group;
  dashGroup?: THREE.Group;
  updateDash?: (speedKmh: number, gear: number, rpm01: number, nitro: number) => void;
  nameplate?: THREE.Sprite;
  updateNameplate?: (name: string, hp01: number, isHuman: boolean, rank: number, isNemesis: boolean) => void;
  activeWeaponMeshL: THREE.Group | null;
  activeWeaponMeshR: THREE.Group | null;
  activeWeaponId: WeaponId;
}

export function createRacerMeshRig(opts: {
  isLocal: boolean;
  suitColorHex: number;
  paintIndex: number;
  numberLabel: string;
}): RacerMeshRig {
  const root = new THREE.Group();
  const pitchPivot = new THREE.Group();
  pitchPivot.position.set(0, 0.34, 0.68);
  root.add(pitchPivot);

  const modelSlot = new THREE.Group();
  modelSlot.position.set(0, -0.34, -0.68);
  pitchPivot.add(modelSlot);

  const fallbackGroup = new THREE.Group();
  const fbBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.54, 1.85),
    new THREE.MeshStandardMaterial({ color: opts.suitColorHex, roughness: 0.35, metalness: 0.5 })
  );
  fbBody.position.set(0, 0.42, -0.72);
  fbBody.castShadow = true;
  fallbackGroup.add(fbBody);
  pitchPivot.add(fallbackGroup);

  const paintHex = PAINT_DEFS[opts.paintIndex % PAINT_DEFS.length].color;
  const accentHex = opts.isLocal ? (opts.paintIndex === 0 ? 0xe63946 : paintHex) : opts.suitColorHex;
  const accentCss = `#${accentHex.toString(16).padStart(6, '0')}`;

  const leatherNormal = getLeatherNormalMap();
  const suitMat = new THREE.MeshStandardMaterial({
    color: 0x191d26,
    normalMap: leatherNormal,
    normalScale: new THREE.Vector2(0.26, 0.26),
    roughness: 0.52,
    metalness: 0.14,
  });
  const kevlarMat = new THREE.MeshStandardMaterial({
    color: 0x262c38,
    normalMap: leatherNormal,
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughness: 0.68,
    metalness: 0.08,
  });
  const bootMat = new THREE.MeshStandardMaterial({
    color: 0x101319,
    normalMap: leatherNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.34,
    metalness: 0.38,
  });
  const carbonArmorMat = new THREE.MeshPhysicalMaterial({
    color: 0x1b202a,
    roughness: 0.24,
    metalness: 0.55,
    clearcoat: 0.72,
    clearcoatRoughness: 0.18,
  });
  const helmetMat = new THREE.MeshPhysicalMaterial({
    color: accentHex,
    roughness: 0.16,
    metalness: 0.22,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
  });
  const accentTrimMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    roughness: 0.42,
    metalness: 0.16,
  });
  const visorMat = new THREE.MeshPhysicalMaterial({
    color: 0x050911,
    roughness: 0.04,
    metalness: 0.85,
    clearcoat: 1.0,
  });

  // Twin Nitro Exhaust Plumes
  const nitroFlames = new THREE.Group();
  nitroFlames.visible = false;
  [-0.22, 0.22].forEach((ex) => {
    const outer = new THREE.Mesh(
      new THREE.ConeGeometry(0.11, 1.15, 10),
      new THREE.MeshBasicMaterial({ color: 0x22f0ff, transparent: true, opacity: 0.9 })
    );
    outer.rotation.x = Math.PI / 2;
    outer.position.set(ex, 0.42, 0.88);
    nitroFlames.add(outer);
    const core = new THREE.Mesh(
      new THREE.ConeGeometry(0.052, 0.68, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.98 })
    );
    core.rotation.x = Math.PI / 2;
    core.position.set(ex, 0.42, 0.66);
    nitroFlames.add(core);
  });
  pitchPivot.add(nitroFlames);

  // =========================================================================
  // SCULPTED ANATOMICAL MOTOGP / ROAD RASH BIKER RIG (ZERO STICKMAN LOOK!)
  // =========================================================================
  const riderRoot = new THREE.Group();
  pitchPivot.add(riderRoot);

  // Broad muscular pelvis / leather race pants seat (zero hip gaps)
  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.185, 16, 12), suitMat);
  pelvis.scale.set(1.16, 0.86, 1.08);
  pelvis.position.set(0, 0.62, -0.4);
  pelvis.castShadow = true;
  riderRoot.add(pelvis);

  // Armored hip plates blending pelvis into thighs
  [-0.17, 0.17].forEach((hx) => {
    const hipPad = new THREE.Mesh(new THREE.SphereGeometry(0.105, 12, 10), kevlarMat);
    hipPad.scale.set(0.75, 0.95, 1.25);
    hipPad.position.set(hx, 0.6, -0.42);
    hipPad.castShadow = true;
    riderRoot.add(hipPad);
  });

  // Tapered leather waist / racing kidney belt
  const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.182, 0.13, 16), suitMat);
  waist.scale.set(1.14, 1, 0.82);
  waist.position.set(0, 0.71, -0.41);
  waist.castShadow = true;
  riderRoot.add(waist);

  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.158, 0.022, 8, 18), accentTrimMat);
  belt.rotation.x = Math.PI / 2;
  belt.scale.set(1.22, 0.86, 1);
  belt.position.set(0, 0.7, -0.41);
  riderRoot.add(belt);

  // Articulated Muscular Torso
  const riderTorso = new THREE.Group();
  riderTorso.position.set(0, 0.71, -0.41);
  riderRoot.add(riderTorso);

  // Athletic V-tapered leather jacket torso (broad lats/chest narrowing smoothly to waist!)
  const torsoCore = new THREE.Mesh(new THREE.CylinderGeometry(0.228, 0.166, 0.44, 18), suitMat);
  torsoCore.scale.set(1.16, 1.0, 0.74);
  torsoCore.position.set(0, 0.21, -0.1);
  torsoCore.rotation.x = -0.46;
  torsoCore.castShadow = true;
  riderTorso.add(torsoCore);

  // Sculpted upper chest / broad pectorals & trapezius block
  const upperChest = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 14), suitMat);
  upperChest.scale.set(1.38, 0.74, 0.84);
  upperChest.position.set(0, 0.35, -0.185);
  upperChest.rotation.x = -0.32;
  upperChest.castShadow = true;
  riderTorso.add(upperChest);

  // Contrast side-rib kevlar panels for authentic MotoGP leather jacket contours
  [-0.19, 0.19].forEach((rx) => {
    const lat = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.22, 6, 10), kevlarMat);
    lat.position.set(rx, 0.22, -0.12);
    lat.rotation.x = -0.46;
    lat.rotation.z = rx > 0 ? -0.14 : 0.14;
    lat.castShadow = true;
    riderTorso.add(lat);
  });

  // Back jacket stitched leather panel with racer number & brand chevron
  const backTex = createRiderLeatherTexture(accentCss, opts.numberLabel);
  const backMat = new THREE.MeshStandardMaterial({
    map: backTex,
    normalMap: leatherNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.46,
    metalness: 0.18,
  });
  const backPanel = new THREE.Mesh(new THREE.CylinderGeometry(0.222, 0.165, 0.4, 16, 1, true, -Math.PI * 0.44, Math.PI * 0.88), backMat);
  backPanel.scale.set(1.17, 1.0, 0.77);
  backPanel.position.set(0, 0.205, -0.095);
  backPanel.rotation.x = -0.46;
  riderTorso.add(backPanel);

  // Contoured black-leather MotoGP aero speed hump with subtle accent center pinstripe!
  const hump = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 12), suitMat);
  hump.scale.set(0.84, 1.52, 0.68);
  hump.position.set(0, 0.305, -0.015);
  hump.rotation.x = -0.46;
  hump.castShadow = true;
  riderTorso.add(hump);

  const humpStripe = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.24, 0.025), accentTrimMat);
  humpStripe.position.set(0, 0.31, 0.052);
  humpStripe.rotation.x = -0.46;
  riderTorso.add(humpStripe);

  for (let s = 0; s < 3; s++) {
    const spineSeg = new THREE.Mesh(new THREE.BoxGeometry(0.11 - s * 0.012, 0.055, 0.045), carbonArmorMat);
    spineSeg.position.set(0, 0.15 - s * 0.055, 0.055 - s * 0.022);
    spineSeg.rotation.x = -0.46;
    riderTorso.add(spineSeg);
  }

  // Broad muscular deltoid shoulder cups + matte carbon MotoGP shoulder armor
  [-1, 1].forEach((side) => {
    const deltoid = new THREE.Mesh(new THREE.SphereGeometry(0.112, 14, 12), suitMat);
    deltoid.scale.set(0.98, 0.96, 1.12);
    deltoid.position.set(side * 0.24, 0.355, -0.195);
    deltoid.castShadow = true;
    riderTorso.add(deltoid);

    const armorCup = new THREE.Mesh(new THREE.SphereGeometry(0.082, 12, 10), carbonArmorMat);
    armorCup.scale.set(0.84, 0.74, 1.06);
    armorCup.position.set(side * 0.275, 0.372, -0.195);
    riderTorso.add(armorCup);

    const trimStrip = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.055, 0.085), accentTrimMat);
    trimStrip.position.set(side * 0.318, 0.365, -0.2);
    riderTorso.add(trimStrip);
  });

  // Heavy padded collar + neck base
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.098, 0.125, 0.095, 14), suitMat);
  collar.position.set(0, 0.44, -0.225);
  collar.rotation.x = -0.28;
  riderTorso.add(collar);

  // Pro Aerodynamic Full-Face Racing Helmet
  const riderHelmet = new THREE.Group();
  riderHelmet.position.set(0, 0.565, -0.26);
  riderTorso.add(riderHelmet);

  const helmetShell = new THREE.Mesh(new THREE.SphereGeometry(0.182, 24, 18), helmetMat);
  helmetShell.scale.set(0.94, 0.98, 1.18);
  helmetShell.castShadow = true;
  riderHelmet.add(helmetShell);

  // Sculpted wrap-around chin bar (curved cylinder instead of boxy cube!)
  const chinGuard = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.122, 0.095, 16, 1, false, Math.PI * 0.55, Math.PI * 0.9), helmetMat);
  chinGuard.position.set(0, -0.072, -0.075);
  chinGuard.scale.set(1.02, 1, 1.28);
  chinGuard.castShadow = true;
  riderHelmet.add(chinGuard);

  const chinVent = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.035, 0.045), carbonArmorMat);
  chinVent.position.set(0, -0.08, -0.215);
  riderHelmet.add(chinVent);

  // Deep wrap-around dark iridium visor + matte rubber eye-port seal
  const visor = new THREE.Mesh(
    new THREE.SphereGeometry(0.178, 20, 14, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.28, Math.PI * 0.31),
    visorMat
  );
  visor.scale.set(0.96, 0.98, 1.12);
  visor.position.set(0, 0.012, -0.036);
  visor.rotation.y = Math.PI;
  riderHelmet.add(visor);

  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.016, 8, 18, Math.PI * 0.76), accentTrimMat);
  stripe.rotation.y = Math.PI / 2;
  stripe.rotation.z = Math.PI * 0.12;
  stripe.scale.set(1.14, 0.98, 1.08);
  riderHelmet.add(stripe);

  // Rear carbon MotoGP helmet aero wing
  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.028, 0.088), carbonArmorMat);
  spoiler.position.set(0, 0.048, 0.195);
  spoiler.rotation.x = -0.24;
  riderHelmet.add(spoiler);

  // =========================================================================
  // MUSCULAR SMOOTH 2-BONE IK ARMS (Rounded Leather Sleeves + Carbon Armor)
  // =========================================================================
  const makeArmIk = (): ArmIkRig => {
    // Rounded muscular leather upper arm (no hard flat cylinder edges!)
    const upperMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.22, 8, 14), suitMat);
    upperMesh.castShadow = true;
    riderRoot.add(upperMesh);

    const elbowMesh = new THREE.Group();
    const elbowCore = new THREE.Mesh(new THREE.SphereGeometry(0.074, 12, 10), suitMat);
    elbowCore.castShadow = true;
    elbowMesh.add(elbowCore);
    const elbowPad = new THREE.Mesh(new THREE.SphereGeometry(0.054, 10, 8), carbonArmorMat);
    elbowPad.scale.set(0.95, 1.28, 0.65);
    elbowPad.position.set(0, 0, 0.044);
    elbowMesh.add(elbowPad);
    riderRoot.add(elbowMesh);

    // Rounded muscular armored forearm sleeve
    const forearmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.066, 0.22, 8, 14), suitMat);
    forearmMesh.castShadow = true;
    riderRoot.add(forearmMesh);

    // Contoured MotoGP racing gauntlet glove
    const handGroup = new THREE.Group();
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.09, 10), bootMat);
    cuff.position.set(0, -0.045, 0);
    handGroup.add(cuff);
    const glove = new THREE.Mesh(new THREE.BoxGeometry(0.096, 0.082, 0.118), bootMat);
    glove.position.set(0, 0.015, 0);
    glove.castShadow = true;
    handGroup.add(glove);
    const knuckle = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.032, 0.052), carbonArmorMat);
    knuckle.position.set(0, 0.025, -0.042);
    handGroup.add(knuckle);

    const weaponAnchor = new THREE.Group();
    weaponAnchor.position.set(0, 0.05, 0);
    weaponAnchor.visible = false;
    handGroup.add(weaponAnchor);

    riderRoot.add(handGroup);
    return { upperMesh, elbowMesh, forearmMesh, handGroup, weaponAnchor, upperLen: 0.34, foreLen: 0.34 };
  };
  const leftArmIk = makeArmIk();
  const rightArmIk = makeArmIk();

  // =========================================================================
  // MUSCULAR ARMORED LEGS & TALL MOTOGP RACING BOOTS
  // =========================================================================
  const makeLeg = (side: -1 | 1): THREE.Group => {
    const legRoot = new THREE.Group();
    legRoot.position.set(side * 0.165, 0.62, -0.41);

    // Heavy muscular rounded thigh seated firmly in the pelvis
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.24, 8, 14), suitMat);
    thigh.position.set(side * 0.058, -0.09, -0.17);
    thigh.rotation.x = 1.06;
    thigh.rotation.z = side * -0.22;
    thigh.castShadow = true;
    legRoot.add(thigh);

    // Outer thigh subtle leather accent stripe
    const thighStripe = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.24, 0.052), accentTrimMat);
    thighStripe.position.set(side * 0.145, -0.095, -0.18);
    thighStripe.rotation.x = 1.06;
    thighStripe.rotation.z = side * -0.22;
    legRoot.add(thighStripe);

    // Armored knee cap + dark carbon MotoGP knee puck slider
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), suitMat);
    knee.position.set(side * 0.096, -0.17, -0.345);
    knee.castShadow = true;
    legRoot.add(knee);

    const slider = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.105, 0.118), carbonArmorMat);
    slider.position.set(side * 0.164, -0.17, -0.355);
    slider.rotation.y = side * -0.22;
    legRoot.add(slider);

    // Muscular armored calf & tall boot shin plate
    const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.22, 8, 12), suitMat);
    shin.position.set(side * 0.088, -0.32, -0.235);
    shin.rotation.x = -0.6;
    shin.castShadow = true;
    legRoot.add(shin);

    const shinGuard = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.22, 0.048), carbonArmorMat);
    shinGuard.position.set(side * 0.09, -0.31, -0.285);
    shinGuard.rotation.x = -0.6;
    legRoot.add(shinGuard);

    // Tall contoured MotoGP racing boot
    const bootUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.076, 0.08, 0.16, 10), bootMat);
    bootUpper.position.set(side * 0.088, -0.39, -0.19);
    bootUpper.rotation.x = -0.32;
    bootUpper.castShadow = true;
    legRoot.add(bootUpper);

    const bootFoot = new THREE.Mesh(new THREE.BoxGeometry(0.128, 0.105, 0.26), bootMat);
    bootFoot.position.set(side * 0.088, -0.455, -0.2);
    bootFoot.castShadow = true;
    legRoot.add(bootFoot);

    const toeSlider = new THREE.Mesh(new THREE.BoxGeometry(0.132, 0.045, 0.068), carbonArmorMat);
    toeSlider.position.set(side * 0.088, -0.475, -0.31);
    legRoot.add(toeSlider);

    riderRoot.add(legRoot);
    return legRoot;
  };
  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);

  // Local player only: compact Helmet FPV TFT dash
  let dashGroup: THREE.Group | undefined;
  let updateDash: RacerMeshRig['updateDash'];
  if (opts.isLocal) {
    const { ctx: dCtx, texture: dTex } = createBikeDashTexture();
    dashGroup = new THREE.Group();
    dashGroup.position.set(0, 1.09, -1.16);
    dashGroup.rotation.x = -0.35;
    dashGroup.visible = false;
    pitchPivot.add(dashGroup);

    dashGroup.add(new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.115, 0.022), carbonArmorMat));
    const dashPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.098), new THREE.MeshBasicMaterial({ map: dTex }));
    dashPlane.position.set(0, 0, 0.014);
    dashGroup.add(dashPlane);

    let lastKey = '';
    updateDash = (speedKmh, gear, rpm01, nitro) => {
      const k = `${Math.round(speedKmh)}|${gear}|${Math.round(rpm01 * 12)}|${Math.round(nitro / 5)}`;
      if (k === lastKey) return;
      lastKey = k;
      dCtx.fillStyle = '#071018';
      dCtx.fillRect(0, 0, 256, 128);
      dCtx.strokeStyle = '#ff6b00';
      dCtx.lineWidth = 4;
      dCtx.strokeRect(4, 4, 248, 120);
      const lit = Math.round(rpm01 * 12);
      for (let i = 0; i < 12; i++) {
        dCtx.fillStyle = i < lit ? (i >= 9 ? '#ff3b47' : i >= 6 ? '#facc15' : '#4ade80') : '#1c2b3a';
        dCtx.fillRect(16 + i * 19, 14, 15, 16);
      }
      dCtx.fillStyle = '#f8fbff';
      dCtx.font = 'italic bold 58px "Chakra Petch", sans-serif';
      dCtx.textAlign = 'center';
      dCtx.fillText(String(Math.round(speedKmh)), 104, 78);
      dCtx.font = 'bold 17px "Chakra Petch", sans-serif';
      dCtx.fillStyle = '#ffb020';
      dCtx.fillText('KM/H', 104, 97);
      dCtx.fillStyle = '#ff6b00';
      dCtx.fillRect(188, 42, 50, 54);
      dCtx.fillStyle = '#140800';
      dCtx.font = 'bold 38px "Chakra Petch", sans-serif';
      dCtx.fillText(String(gear), 213, 82);
      dCtx.fillStyle = '#1c2b3a';
      dCtx.fillRect(16, 108, 224, 8);
      dCtx.fillStyle = '#00e5ff';
      dCtx.fillRect(16, 108, (224 * Math.max(0, Math.min(100, nitro))) / 100, 8);
      dTex.needsUpdate = true;
    };
    updateDash(0, 1, 0.2, 50);
  }

  // Rival / Remote Human floating nameplate + live HP bar + Nemesis 2x Vendetta badge!
  let nameplate: THREE.Sprite | undefined;
  let updateNameplate: RacerMeshRig['updateNameplate'];
  if (!opts.isLocal) {
    const { ctx: nCtx, texture: nTex } = createNameplateCanvas();
    const sMat = new THREE.SpriteMaterial({ map: nTex, transparent: true, depthTest: false });
    nameplate = new THREE.Sprite(sMat);
    nameplate.scale.set(2.25, 0.62, 1);
    nameplate.position.set(0, 2.32, -0.3);
    root.add(nameplate);

    let lastTag = '';
    updateNameplate = (name, hp01, isHuman, rank, isNemesis) => {
      const k = `${name}|${Math.round(hp01 * 20)}|${isHuman}|${rank}|${isNemesis}`;
      if (k === lastTag) return;
      lastTag = k;
      nCtx.clearRect(0, 0, 256, 72);
      nCtx.fillStyle = isNemesis ? 'rgba(64, 8, 16, 0.86)' : 'rgba(10, 14, 22, 0.74)';
      nCtx.fillRect(10, 6, 236, 60);
      nCtx.strokeStyle = isNemesis ? '#ff2a3c' : isHuman ? '#00e5ff' : 'rgba(255,255,255,0.28)';
      nCtx.lineWidth = isNemesis ? 4 : 3;
      nCtx.strokeRect(10, 6, 236, 60);
      nCtx.fillStyle = isNemesis ? '#ff6b78' : isHuman ? '#67f3ff' : '#f8fafc';
      nCtx.font = 'bold 22px "Chakra Petch", sans-serif';
      nCtx.textAlign = 'center';
      const label = isNemesis
        ? `☠ NEMESIS ${name.toUpperCase()} 2×`
        : `#${rank} ${name}${isHuman ? ' ★' : ''}`;
      nCtx.fillText(label, 128, 35);
      nCtx.fillStyle = 'rgba(255,255,255,0.16)';
      nCtx.fillRect(24, 46, 208, 11);
      nCtx.fillStyle = isNemesis ? '#ff3b47' : hp01 > 0.5 ? '#22c55e' : hp01 > 0.25 ? '#f59e0b' : '#ef4444';
      nCtx.fillRect(24, 46, Math.max(0, Math.min(208, 208 * hp01)), 11);
      nTex.needsUpdate = true;
    };
  }

  return {
    root,
    pitchPivot,
    modelSlot,
    fallbackGroup,
    loadedBikeId: null,
    riderRoot,
    riderTorso,
    riderHelmet,
    leftArmIk,
    rightArmIk,
    leftLeg,
    rightLeg,
    accentMats: [helmetMat],
    nitroFlames,
    dashGroup,
    updateDash,
    nameplate,
    updateNameplate,
    activeWeaponMeshL: null,
    activeWeaponMeshR: null,
    activeWeaponId: 'fists',
  };
}

export function syncRigWeapon(rig: RacerMeshRig, weaponId: WeaponId): void {
  if (rig.activeWeaponId === weaponId) return;
  rig.activeWeaponId = weaponId;
  while (rig.leftArmIk.weaponAnchor.children.length > 0) {
    rig.leftArmIk.weaponAnchor.remove(rig.leftArmIk.weaponAnchor.children[0]);
  }
  while (rig.rightArmIk.weaponAnchor.children.length > 0) {
    rig.rightArmIk.weaponAnchor.remove(rig.rightArmIk.weaponAnchor.children[0]);
  }
  rig.activeWeaponMeshL = buildWeaponMesh(weaponId);
  rig.activeWeaponMeshR = buildWeaponMesh(weaponId);
  rig.leftArmIk.weaponAnchor.add(rig.activeWeaponMeshL);
  rig.rightArmIk.weaponAnchor.add(rig.activeWeaponMeshR);
}

export interface CivilianMeshRig {
  root: THREE.Group;
  kind: TrafficKind;
  modelSlot: THREE.Group;
  fallbackGroup: THREE.Group;
  hasGlb: boolean;
  sirenRed?: THREE.MeshStandardMaterial;
  sirenBlue?: THREE.MeshStandardMaterial;
}

export function createCivilianRig(kind: TrafficKind, colorHex: number): CivilianMeshRig {
  const root = new THREE.Group();
  const fallbackGroup = new THREE.Group();
  const spec = TRAFFIC_SPECS[kind];
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(spec.width, spec.height * 0.72, spec.length),
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.25, metalness: 0.55 })
  );
  body.position.set(0, spec.height * 0.45, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  fallbackGroup.add(body);
  root.add(fallbackGroup);

  const modelSlot = new THREE.Group();
  root.add(modelSlot);

  let sirenRed: THREE.MeshStandardMaterial | undefined;
  let sirenBlue: THREE.MeshStandardMaterial | undefined;
  if (kind === 'police') {
    sirenRed = new THREE.MeshStandardMaterial({ color: 0xff2233, emissive: 0xff1122, emissiveIntensity: 3.8 });
    sirenBlue = new THREE.MeshStandardMaterial({ color: 0x2299ff, emissive: 0x1188ff, emissiveIntensity: 3.8 });
    const redPod = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.22), sirenRed);
    redPod.position.set(-0.34, 1.62, 0.05);
    root.add(redPod);
    const bluePod = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.22), sirenBlue);
    bluePod.position.set(0.34, 1.62, 0.05);
    root.add(bluePod);
  }

  return { root, kind, modelSlot, fallbackGroup, hasGlb: false, sirenRed, sirenBlue };
}
