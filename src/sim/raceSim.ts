import {
  BIKE_DEFS,
  GEAR_THRESHOLDS_KMH,
  KNOCKOUT_BOUNTY,
  LANE_CENTERS,
  PLAYER_HALF_LENGTH,
  PLAYER_HALF_WIDTH,
  PODIUM_PRIZES,
  RIVAL_ROSTER,
  ROAD_HALF_WIDTH,
  TRAFFIC_SPECS,
  getBikeDef,
  getEffectiveBikeStats,
  getTrackDef,
  getWeaponDef,
} from './catalog';
import { sampleCurvatureAt } from './trackSpline';
import type {
  BikeId,
  EffectiveBikeStats,
  FeatureKind,
  ProfileState,
  RaceInput,
  RaceState,
  RacerState,
  SimEvent,
  TrackId,
  TrafficKind,
  WeaponId,
} from './types';

export const CRASH_RECOVERY_SEC = 1.85;
export const KICK_DAMAGE = 24;
export const KICK_KNOCKBACK = 10.8;
export const KICK_REACH_X = 2.35;
export const KICK_REACH_Z = 2.45;
export const MAX_RACERS = 10;

function rand(state: RaceState): number {
  let t = (state.rngState + 0x6d2b79f5) | 0;
  state.rngState = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

function pickGear(speedKmh: number): { gear: number; rpm01: number } {
  let gear = 1;
  for (let i = 1; i < GEAR_THRESHOLDS_KMH.length; i++) {
    if (speedKmh >= GEAR_THRESHOLDS_KMH[i]) gear = i + 1;
    else break;
  }
  const min = GEAR_THRESHOLDS_KMH[gear - 1];
  const max = gear < GEAR_THRESHOLDS_KMH.length ? GEAR_THRESHOLDS_KMH[gear] : 395;
  const raw = (speedKmh - min) / Math.max(20, max - min);
  return { gear, rpm01: Math.max(0.15, Math.min(1, raw * 0.92 + 0.08)) };
}

export function createDefaultProfile(): ProfileState {
  const upgrades = {} as ProfileState['upgrades'];
  for (const b of BIKE_DEFS) {
    upgrades[b.id] = { engine: 0, handling: 0, armor: 0, nitro: 0 };
  }
  return {
    playerName: 'Rider',
    cash: 0,
    wins: 0,
    totalKnockouts: 0,
    ownedBikes: ['street400'],
    selectedBike: 'street400',
    selectedPaint: 1,
    ownedWeapons: ['fists'],
    selectedWeapon: 'fists',
    ownedTracks: ['pacific_coast'],
    selectedTrack: 'pacific_coast',
    cameraMode: 'chase',
    upgrades,
    settings: {
      masterVol: 0.72,
      engineVol: 0.65,
      sfxVol: 0.85,
      shakeStrength: 0.85,
      reduceFlash: false,
    },
  };
}

function makeRacer(opts: {
  id: string;
  name: string;
  isLocal: boolean;
  isHuman: boolean;
  bikeId: BikeId;
  paintIndex: number;
  suitColorHex: number;
  weaponId: WeaponId;
  s: number;
  x: number;
  maxHp: number;
  aiAggression?: number;
  aiPaceSkill?: number;
}): RacerState {
  return {
    id: opts.id,
    name: opts.name,
    isLocal: opts.isLocal,
    isHuman: opts.isHuman,
    bikeId: opts.bikeId,
    paintIndex: opts.paintIndex,
    suitColorHex: opts.suitColorHex,
    weaponId: opts.weaponId,
    s: opts.s,
    x: opts.x,
    airHeightY: 0,
    airVelY: 0,
    oilSlipTimer: 0,
    speedKmh: 0,
    lateralVel: 0,
    leanAngle: 0,
    steerSmoothed: 0,
    wheelieAngle: 0,
    wheelieActive: false,
    suspensionPitch: 0,
    gear: 1,
    rpm01: 0.18,
    nitro: 50,
    nitroActive: false,
    braking: false,
    hp: opts.maxHp,
    maxHp: opts.maxHp,
    stamina: 100,
    isNemesis: false,
    attackSide: 0,
    attackKind: 'weapon',
    attackTimer: 0,
    attackDuration: 0.3,
    attackHitApplied: false,
    attackCooldown: 0,
    windupSide: 0,
    windupTimer: 0,
    hitFlashTimer: 0,
    knockbackVx: 0,
    crashed: false,
    crashTimer: 0,
    crashSpin: 0,
    crashPitch: 0,
    crashRoll: 0,
    crashVx: 0,
    riderEjectX: 0,
    riderEjectY: 0,
    riderEjectZ: 0,
    riderEjectVx: 0,
    riderEjectVy: 0,
    riderEjectVz: 0,
    riderTumbleX: 0,
    riderTumbleY: 0,
    riderTumbleZ: 0,
    ghostTimer: 0,
    finished: false,
    finishTimeSec: 0,
    knockouts: 0,
    revengeKos: 0,
    rank: 1,
    aiAggression: opts.aiAggression ?? 0.65,
    aiPaceSkill: opts.aiPaceSkill ?? 1.0,
    aiTargetX: opts.x,
    aiDecisionTimer: 0.6,
  };
}

export interface RemoteRacerInit {
  id: string;
  name: string;
  bikeId: BikeId;
  paintIndex: number;
  weaponId: WeaponId;
}

export function createRace(
  profile: ProfileState,
  opts?: {
    trackId?: TrackId;
    phase?: RaceState['phase'];
    seed?: number;
    isMultiplayer?: boolean;
    roomCode?: string | null;
    localRacerId?: string;
    remoteHumans?: RemoteRacerInit[];
  }
): RaceState {
  const trackId = opts?.trackId ?? profile.selectedTrack;
  const track = getTrackDef(trackId);
  const localId = opts?.localRacerId ?? 'local';
  const localStats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const raceSeed = opts?.seed ?? ((Date.now() ^ Math.floor(Math.random() * 1_000_000)) & 0x7fffffff);

  const racers: RacerState[] = [];
  const gridSlots: Array<{ s: number; x: number }> = [
    { s: 0, x: -3.4 },
    { s: 5, x: 3.4 },
    { s: 10, x: -5.4 },
    { s: 15, x: 0.0 },
    { s: 20, x: 5.4 },
    { s: 25, x: -3.2 },
    { s: 30, x: 3.2 },
    { s: 35, x: -5.2 },
    { s: 40, x: 0.0 },
    { s: 45, x: 5.2 },
  ];

  const localSlot = gridSlots[0];
  racers.push(
    makeRacer({
      id: localId,
      name: profile.playerName || 'Rider',
      isLocal: true,
      isHuman: true,
      bikeId: profile.selectedBike,
      paintIndex: profile.selectedPaint,
      suitColorHex: 0xdc2626,
      weaponId: profile.selectedWeapon,
      s: localSlot.s,
      x: localSlot.x,
      maxHp: localStats.maxHp,
    })
  );

  const remoteHumans = opts?.remoteHumans ?? [];
  let slotIdx = 1;
  for (const h of remoteHumans) {
    if (h.id === localId || slotIdx >= MAX_RACERS) continue;
    const slot = gridSlots[slotIdx++];
    const def = getBikeDef(h.bikeId);
    racers.push(
      makeRacer({
        id: h.id,
        name: h.name,
        isLocal: false,
        isHuman: true,
        bikeId: h.bikeId,
        paintIndex: h.paintIndex,
        suitColorHex: 0x0ea5e9,
        weaponId: h.weaponId,
        s: slot.s,
        x: slot.x,
        maxHp: def.baseArmorHp,
      })
    );
  }

  let rosterIdx = 0;
  while (racers.length < MAX_RACERS && rosterIdx < RIVAL_ROSTER.length) {
    const r = RIVAL_ROSTER[rosterIdx++];
    const slot = gridSlots[slotIdx % gridSlots.length];
    slotIdx++;
    const def = getBikeDef(r.bikeId);
    racers.push(
      makeRacer({
        id: `cpu_${rosterIdx}`,
        name: r.name,
        isLocal: false,
        isHuman: false,
        bikeId: r.bikeId,
        paintIndex: r.paintIndex,
        suitColorHex: r.suitColorHex,
        weaponId: r.weaponId,
        s: slot.s,
        x: slot.x,
        maxHp: def.baseArmorHp,
        aiAggression: r.aggression,
        aiPaceSkill: r.paceSkill,
      })
    );
  }

  const state: RaceState = {
    phase: opts?.phase ?? 'countdown',
    isMultiplayer: Boolean(opts?.isMultiplayer),
    roomCode: opts?.roomCode ?? null,
    trackId,
    trackLengthM: track.lengthM,
    countdownSec: 3.0,
    lastCountdownInt: 4,
    elapsedSec: 0,
    racers,
    localRacerId: localId,
    traffic: [],
    features: [],
    nextTrafficId: 1,
    nextFeatureId: 1,
    trafficSpawnCursorS: 175,
    featureSpawnCursorS: 88,
    rngState: raceSeed,
    worldSeed: raceSeed,
    topSpeedKmh: 0,
    cashAwarded: 0,
    podiumPrize: 0,
    koBonus: 0,
    hitStopTimer: 0,
    slowMoTimer: 0,
    incomingWarningSide: 0,
  };

  seedSparseTrafficAhead(state, 0);
  seedTrackFeaturesAhead(state, 0);
  updateRankings(state);
  return state;
}

export function getLocalRacer(race: RaceState): RacerState {
  return race.racers.find((r) => r.id === race.localRacerId) ?? race.racers[0];
}

function seedSparseTrafficAhead(race: RaceState, refS: number): void {
  const track = getTrackDef(race.trackId);
  const horizonS = Math.min(race.trackLengthM - 120, refS + 320);

  while (race.trafficSpawnCursorS < horizonS) {
    const gap = (96 + rand(race) * 86) / Math.max(0.35, track.trafficDensity);
    const spawnS = race.trafficSpawnCursorS;
    race.trafficSpawnCursorS += gap;

    const lane = Math.floor(rand(race) * LANE_CENTERS.length);
    const oncoming = lane < 2 && rand(race) < 0.72;
    const roll = rand(race);
    const kind: TrafficKind =
      roll < 0.14 && !oncoming ? 'police' : roll < 0.44 ? 'sedan' : roll < 0.74 ? 'coupe' : 'suv';
    const spec = TRAFFIC_SPECS[kind];
    const speedKmh = spec.minSpeedKmh + rand(race) * (spec.maxSpeedKmh - spec.minSpeedKmh);
    const colorHex = spec.palette[Math.floor(rand(race) * spec.palette.length)];

    race.traffic.push({
      id: race.nextTrafficId++,
      kind,
      s: spawnS,
      x: LANE_CENTERS[lane] + (rand(race) - 0.5) * 0.55,
      lane,
      speedKmh,
      oncoming,
      width: spec.width,
      length: spec.length,
      height: spec.height,
      colorHex,
    });
  }
}

function seedTrackFeaturesAhead(race: RaceState, refS: number): void {
  const horizonS = Math.min(race.trackLengthM - 150, refS + 340);
  const weapons: WeaponId[] = ['pipe', 'bat', 'chain', 'baton'];

  while (race.featureSpawnCursorS < horizonS) {
    const spawnS = race.featureSpawnCursorS;
    race.featureSpawnCursorS += 78 + rand(race) * 85;

    const r = rand(race);
    let kind: FeatureKind;
    let width = 2.6;
    let length = 5.4;
    let rewardWeapon: WeaponId | undefined;

    if (r < 0.28) {
      kind = 'ramp';
      width = 3.2;
      length = 7.2;
    } else if (r < 0.50) {
      kind = 'boost';
      width = 2.8;
      length = 7.0;
    } else if (r < 0.70) {
      kind = 'crate';
      width = 1.6;
      length = 1.6;
      rewardWeapon = weapons[Math.floor(rand(race) * weapons.length)];
    } else if (r < 0.86) {
      kind = 'oil';
      width = 3.4;
      length = 6.2;
    } else {
      kind = 'barrel';
      width = 1.3;
      length = 1.3;
    }

    const x = (rand(race) * 2 - 1) * (ROAD_HALF_WIDTH - 2.3);
    race.features.push({
      id: race.nextFeatureId++,
      kind,
      s: spawnS,
      x,
      width,
      length,
      consumed: false,
      rewardWeapon,
    });
  }
}

export function triggerCrash(
  race: RaceState,
  racer: RacerState,
  lateralDir: number,
  events: SimEvent[],
  attacker?: RacerState
): void {
  if (racer.crashed) return;
  racer.crashed = true;
  racer.crashTimer = CRASH_RECOVERY_SEC;
  racer.airHeightY = 0;
  racer.airVelY = 0;
  racer.oilSlipTimer = 0;
  racer.nitroActive = false;
  racer.wheelieActive = false;
  racer.attackSide = 0;
  racer.attackTimer = 0;
  racer.windupSide = 0;
  racer.windupTimer = 0;
  racer.crashSpin = 0;
  racer.crashPitch = 0;
  racer.crashRoll = 0;
  racer.crashVx = (lateralDir >= 0 ? 1 : -1) * 5.2;

  // Grounded realistic ragdoll ejection (arcs briefly, hits asphalt in ~0.42s, skids safely inside highway!)
  racer.riderEjectX = 0;
  racer.riderEjectY = 1.05;
  racer.riderEjectZ = -0.2;
  racer.riderEjectVx = (lateralDir >= 0 ? 1 : -1) * (2.2 + rand(race) * 1.8);
  racer.riderEjectVy = 3.8 + Math.min(1.6, racer.speedKmh / 140);
  racer.riderEjectVz = -(7.5 + racer.speedKmh * 0.042);
  racer.riderTumbleX = 0;
  racer.riderTumbleY = 0;
  racer.riderTumbleZ = 0;

  events.push({ type: 'crash', racerId: racer.id, isLocal: racer.isLocal, speedKmh: Math.round(racer.speedKmh) });
  if (attacker && attacker.id !== racer.id) {
    const isRevenge = racer.isNemesis && attacker.isLocal;
    if (isRevenge) {
      racer.isNemesis = false;
      attacker.revengeKos += 1;
      attacker.nitro = 100;
    } else {
      attacker.nitro = Math.min(100, attacker.nitro + 35);
    }
    attacker.knockouts += 1;
    events.push({
      type: 'knockout',
      attackerId: attacker.id,
      targetId: racer.id,
      targetName: racer.name,
      isLocalAttacker: attacker.isLocal,
      isRevenge,
    });
    if (attacker.isLocal) {
      race.hitStopTimer = 0.075;
      race.slowMoTimer = 0.42; // Brief cinematic Road Rash slow-mo KO pulse!
    }
  } else if (racer.isLocal) {
    race.hitStopTimer = 0.055;
  }
}

export function applyIncomingMeleeHit(
  race: RaceState,
  attacker: RacerState,
  target: RacerState,
  side: -1 | 1,
  kind: 'weapon' | 'kick',
  events: SimEvent[]
): boolean {
  if (target.crashed || target.ghostTimer > 0 || target.finished) return false;
  const wDef = getWeaponDef(attacker.weaponId);
  const dmg = kind === 'kick' ? KICK_DAMAGE : wDef.damage;
  const kb = kind === 'kick' ? KICK_KNOCKBACK : wDef.knockback;

  // Mark rival as Nemesis (2x revenge bounty!) when they hit the local player!
  if (target.isLocal && !attacker.isLocal) {
    attacker.isNemesis = true;
  }

  // Counter-hitting an enemy mid-windup steals their weapon!
  if (target.windupTimer > 0 && target.weaponId !== 'fists' && attacker.weaponId !== target.weaponId) {
    const stolen = target.weaponId;
    attacker.weaponId = stolen;
    target.weaponId = 'fists';
    target.windupTimer = 0;
    target.windupSide = 0;
    events.push({ type: 'weaponStolen', thiefId: attacker.id, weaponId: stolen, isLocalThief: attacker.isLocal });
  }

  target.hp = Math.max(0, target.hp - dmg);
  target.hitFlashTimer = 0.25;
  target.knockbackVx += side * kb;
  target.speedKmh = Math.max(65, target.speedKmh - (kind === 'kick' ? 14 : 20));
  attacker.nitro = Math.min(100, attacker.nitro + 12);

  events.push({
    type: 'meleeHit',
    attackerId: attacker.id,
    targetId: target.id,
    damage: dmg,
    side,
    kind,
    weaponId: attacker.weaponId,
    isLocalAttacker: attacker.isLocal,
    isLocalTarget: target.isLocal,
  });

  if (attacker.isLocal || target.isLocal) {
    race.hitStopTimer = Math.max(race.hitStopTimer, 0.05);
  }

  if (target.hp <= 0) {
    triggerCrash(race, target, side, events, attacker);
  }
  return true;
}

function startAttack(racer: RacerState, side: -1 | 1, kind: 'weapon' | 'kick', events: SimEvent[]): void {
  if (racer.crashed || racer.attackTimer > 0 || racer.attackCooldown > 0 || racer.stamina < 16) return;
  const wDef = getWeaponDef(racer.weaponId);
  racer.attackSide = side;
  racer.attackKind = kind;
  racer.attackDuration = kind === 'kick' ? 0.3 : wDef.swingSec;
  racer.attackTimer = racer.attackDuration;
  racer.attackHitApplied = false;
  racer.attackCooldown = kind === 'kick' ? 0.38 : wDef.cooldownSec;
  racer.stamina = Math.max(0, racer.stamina - (kind === 'kick' ? 22 : 18));
  racer.windupSide = 0;
  racer.windupTimer = 0;

  events.push({
    type: 'attackSwing',
    attackerId: racer.id,
    side,
    kind,
    weaponId: racer.weaponId,
  });
}

function updateRankings(race: RaceState): void {
  const sorted = [...race.racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTimeSec - b.finishTimeSec;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.s - a.s;
  });
  sorted.forEach((r, idx) => {
    r.rank = idx + 1;
  });
}

function stepRacerPhysics(
  race: RaceState,
  r: RacerState,
  input: RaceInput,
  stats: EffectiveBikeStats,
  dt: number,
  events: SimEvent[]
): void {
  if (r.ghostTimer > 0) r.ghostTimer = Math.max(0, r.ghostTimer - dt);
  if (r.hitFlashTimer > 0) r.hitFlashTimer = Math.max(0, r.hitFlashTimer - dt);
  if (r.attackCooldown > 0) r.attackCooldown = Math.max(0, r.attackCooldown - dt);
  if (r.oilSlipTimer > 0) r.oilSlipTimer = Math.max(0, r.oilSlipTimer - dt);
  r.stamina = Math.min(100, r.stamina + 26 * dt);

  if (r.crashed) {
    r.crashTimer -= dt;
    r.crashSpin += dt * 6.4;
    r.crashPitch = damp(r.crashPitch, 0.34, 5, dt);
    r.crashRoll = Math.min(1.42, r.crashRoll + dt * 5.4);
    r.crashVx *= Math.exp(-2.4 * dt);
    r.x = Math.max(-ROAD_HALF_WIDTH + 0.65, Math.min(ROAD_HALF_WIDTH - 0.65, r.x + r.crashVx * dt));
    r.speedKmh = Math.max(0, r.speedKmh - 145 * dt);
    r.s += (r.speedKmh / 3.6) * dt * 0.42;

    // Grounded ragdoll bounce clamped strictly inside the highway deck (never floats or gets stuck off-road!)
    r.riderEjectVy -= 26.0 * dt;
    r.riderEjectX += r.riderEjectVx * dt;
    const absRiderX = r.x + r.riderEjectX;
    const maxRiderX = ROAD_HALF_WIDTH - 0.55;
    if (Math.abs(absRiderX) > maxRiderX) {
      r.riderEjectX = Math.sign(absRiderX) * maxRiderX - r.x;
      r.riderEjectVx *= -0.35;
    }
    r.riderEjectY += r.riderEjectVy * dt;
    r.riderEjectZ += r.riderEjectVz * dt;
    if (r.riderEjectY <= 0.24) {
      r.riderEjectY = 0.24;
      if (r.riderEjectVy < -1.0) {
        r.riderEjectVy = Math.abs(r.riderEjectVy) * 0.28;
        r.riderEjectVx *= 0.65;
        r.riderEjectVz *= 0.65;
      } else {
        r.riderEjectVy = 0;
        r.riderEjectVx *= Math.exp(-4.5 * dt);
        r.riderEjectVz *= Math.exp(-4.5 * dt);
      }
    }
    const tumbleScale = r.riderEjectY > 0.28 ? 1.0 : 0.22;
    r.riderTumbleX += 8.6 * tumbleScale * dt;
    r.riderTumbleY += 4.8 * tumbleScale * dt;
    r.riderTumbleZ += 6.2 * tumbleScale * dt;

    if (r.crashTimer <= 0) {
      r.crashed = false;
      r.hp = r.maxHp;
      r.ghostTimer = 2.2;
      r.speedKmh = 98;
      r.lateralVel = 0;
      r.knockbackVx = 0;
      r.leanAngle = 0;
      r.wheelieAngle = 0;
      r.crashSpin = 0;
      r.crashPitch = 0;
      r.crashRoll = 0;
      r.riderEjectX = 0;
      r.riderEjectY = 0;
      r.riderEjectZ = 0;
      r.x = Math.max(-ROAD_HALF_WIDTH + 2.2, Math.min(ROAD_HALF_WIDTH - 2.2, r.x));
    }
    return;
  }

  // Airborne stunt ramp jump physics!
  if (r.airHeightY > 0 || r.airVelY > 0) {
    r.airVelY -= 21.0 * dt;
    r.airHeightY += r.airVelY * dt;
    if (r.airHeightY <= 0) {
      r.airHeightY = 0;
      r.airVelY = 0;
      r.suspensionPitch = -0.11; // Fork compression on ramp landing!
    }
  }

  if (input.attackLeft) startAttack(r, -1, 'weapon', events);
  else if (input.attackRight) startAttack(r, 1, 'weapon', events);
  else if (input.kick) {
    let bestSide: -1 | 1 = 1;
    let bestDist = 999;
    for (const o of race.racers) {
      if (o.id === r.id || o.crashed || Math.abs(o.s - r.s) > 4.5) continue;
      const dx = o.x - r.x;
      if (Math.abs(dx) < bestDist) {
        bestDist = Math.abs(dx);
        bestSide = dx < 0 ? -1 : 1;
      }
    }
    startAttack(r, bestSide, 'kick', events);
  }

  if (r.attackTimer > 0) {
    r.attackTimer = Math.max(0, r.attackTimer - dt);
    const progress = 1 - r.attackTimer / Math.max(0.05, r.attackDuration);
    if (!r.attackHitApplied && progress >= 0.42 && r.attackSide !== 0) {
      r.attackHitApplied = true;
      const wDef = getWeaponDef(r.weaponId);
      const reachX = r.attackKind === 'kick' ? KICK_REACH_X : wDef.reachX;
      const reachZ = r.attackKind === 'kick' ? KICK_REACH_Z : wDef.reachZ;
      for (const target of race.racers) {
        if (target.id === r.id || target.crashed || target.ghostTimer > 0) continue;
        const dx = target.x - r.x;
        const ds = Math.abs(target.s - r.s);
        const onCorrectSide = r.attackSide === 1 ? dx > -0.25 && dx <= reachX : dx < 0.25 && dx >= -reachX;
        if (onCorrectSide && ds <= reachZ && Math.abs(target.airHeightY - r.airHeightY) < 1.6) {
          applyIncomingMeleeHit(race, r, target, r.attackSide, r.attackKind, events);
          break;
        }
      }
    }
    if (r.attackTimer === 0) r.attackSide = 0;
  }

  const wasNitro = r.nitroActive;
  r.nitroActive = input.nitro && r.nitro > (wasNitro ? 0.5 : 8) && !input.brake;
  if (r.nitroActive) {
    if (!wasNitro && r.isLocal) events.push({ type: 'nitroStart' });
    r.nitro = Math.max(0, r.nitro - stats.nitroBurnRate * dt);
  } else if (r.speedKmh > 150) {
    r.nitro = Math.min(100, r.nitro + (r.speedKmh - 150) * 0.022 * stats.nitroChargeMult * dt);
  }

  const targetCap = stats.topSpeedKmh + (r.nitroActive ? stats.nitroBoostKmh : 0);
  r.braking = input.brake;
  if (input.brake) {
    r.speedKmh = Math.max(72, r.speedKmh - stats.brakePower * dt);
  } else if (input.throttle || r.nitroActive) {
    const ratio = Math.min(1, r.speedKmh / Math.max(1, targetCap));
    const pull = r.nitroActive ? 1.55 : Math.max(0.28, 1 - ratio * 0.68);
    r.speedKmh = Math.min(targetCap, r.speedKmh + stats.accel * pull * dt);
  } else {
    const coastFloor = 108;
    if (r.speedKmh > coastFloor) r.speedKmh = Math.max(coastFloor, r.speedKmh - 20 * dt);
    else r.speedKmh = Math.min(coastFloor, r.speedKmh + 22 * dt);
  }

  if (r.isLocal && r.speedKmh > race.topSpeedKmh) race.topSpeedKmh = r.speedKmh;

  const prevGear = r.gear;
  const g = pickGear(r.speedKmh);
  r.gear = g.gear;
  r.rpm01 = g.rpm01;
  if (r.isLocal && r.gear > prevGear) {
    r.suspensionPitch = Math.max(r.suspensionPitch, 0.055);
    events.push({ type: 'gearShift', gear: r.gear });
  }

  r.wheelieActive = input.wheelie && r.speedKmh >= 100 && !input.brake && r.airHeightY <= 0.05;
  const airPitch = r.airHeightY > 0.05 ? Math.max(-0.22, Math.min(0.45, r.airVelY * 0.045)) : 0;
  r.wheelieAngle = damp(r.wheelieAngle, r.airHeightY > 0.05 ? airPitch : r.wheelieActive ? 0.44 : 0, 8.5, dt);
  const targetSusp = input.brake ? -0.1 : r.nitroActive ? 0.075 : input.throttle ? 0.03 : 0;
  r.suspensionPitch = damp(r.suspensionPitch, targetSusp, input.brake ? 11 : 7.5, dt);

  // Oil slick fishtail wobble!
  const oilWobble = r.oilSlipTimer > 0 ? Math.sin(race.elapsedSec * 22 + r.s) * 0.95 : 0;
  const steerClamped = Math.max(-1, Math.min(1, input.steer + oilWobble));
  r.steerSmoothed = damp(r.steerSmoothed, steerClamped, 11.5, dt);
  const targetLean = -r.steerSmoothed * 0.62 * (r.wheelieActive ? 0.6 : 1);
  r.leanAngle = damp(r.leanAngle, targetLean, Math.abs(steerClamped) > 0.05 ? 10.5 : 12.5, dt);

  const curvature = sampleCurvatureAt(race.trackId, r.s);
  const speedMs = r.speedKmh / 3.6;
  const centrifugal = r.airHeightY > 0.2 ? 0 : -curvature * speedMs * speedMs * 0.032;
  const leanDrive = -Math.sin(r.leanAngle) * stats.steerSpeed * 1.75;
  r.knockbackVx *= Math.exp(-5.2 * dt);
  r.lateralVel = damp(r.lateralVel, leanDrive + centrifugal, 10.5, dt);
  r.x += (r.lateralVel + r.knockbackVx) * dt;

  const maxX = ROAD_HALF_WIDTH - PLAYER_HALF_WIDTH - 0.16;
  if (Math.abs(r.x) > maxX) {
    const hardShove = Math.abs(r.knockbackVx) > 5.8;
    const wallSide = r.x > 0 ? 1 : -1;
    r.x = wallSide * maxX;
    r.lateralVel = -wallSide * 1.4;
    r.knockbackVx = -wallSide * 1.6;
    if (hardShove && r.ghostTimer <= 0) {
      r.hp = Math.max(0, r.hp - 28);
      if (r.hp <= 0) {
        const nearbyAttacker = race.racers.find(
          (o) => o.id !== r.id && !o.crashed && Math.abs(o.s - r.s) < 6 && Math.abs(o.x - r.x) < 4
        );
        triggerCrash(race, r, -wallSide, events, nearbyAttacker);
        return;
      }
    }
  }

  r.s += speedMs * dt;

  if (!r.finished && r.s >= race.trackLengthM) {
    r.finished = true;
    r.finishTimeSec = race.elapsedSec;
    updateRankings(race);
    if (r.isLocal && race.phase === 'racing') {
      race.phase = 'finished';
      const podiumPrize = PODIUM_PRIZES[Math.min(PODIUM_PRIZES.length - 1, Math.max(0, r.rank - 1))];
      const koBonus = (r.knockouts + r.revengeKos) * KNOCKOUT_BOUNTY;
      race.podiumPrize = podiumPrize;
      race.koBonus = koBonus;
      race.cashAwarded = podiumPrize + koBonus;
      events.push({
        type: 'raceFinish',
        rank: r.rank,
        timeSec: r.finishTimeSec,
        totalCash: race.cashAwarded,
        podiumPrize,
        koBonus,
      });
    }
  }
}

function buildCpuInput(race: RaceState, cpu: RacerState, local: RacerState, dt: number, events: SimEvent[]): RaceInput {
  cpu.aiDecisionTimer -= dt;
  const input: RaceInput = {
    throttle: true,
    brake: false,
    steer: 0,
    wheelie: false,
    nitro: false,
    attackLeft: false,
    attackRight: false,
    kick: false,
  };
  if (cpu.crashed) return input;

  const relToLocal = cpu.s - local.s;
  const rubber = relToLocal < -65 ? 1.14 : relToLocal > 95 ? 0.86 : 1.0;
  const targetCruise = Math.min(340, (220 + cpu.aiPaceSkill * 36) * rubber);
  if (cpu.speedKmh > targetCruise + 12) input.throttle = false;
  if (relToLocal < -35 && cpu.nitro > 45 && rand(race) < 0.03) input.nitro = true;

  let avoidX: number | null = null;
  for (const v of race.traffic) {
    const ahead = v.s - cpu.s;
    if (ahead > -2 && ahead < 44 && Math.abs(v.x - cpu.x) < v.width * 0.72 + 1.15) {
      avoidX = v.x > 0 ? v.x - 3.6 : v.x + 3.6;
      break;
    }
  }

  let fightTarget: RacerState | null = null;
  let bestFightDist = 9;
  for (const o of race.racers) {
    if (o.id === cpu.id || o.crashed || o.ghostTimer > 0) continue;
    const ds = Math.abs(o.s - cpu.s);
    if (ds < bestFightDist) {
      bestFightDist = ds;
      fightTarget = o;
    }
  }

  if (avoidX !== null) {
    cpu.aiTargetX = Math.max(-ROAD_HALF_WIDTH + 1.2, Math.min(ROAD_HALF_WIDTH - 1.2, avoidX));
  } else if (fightTarget && cpu.aiAggression > 0.5 && Math.abs(fightTarget.s - cpu.s) < 6) {
    const side = cpu.x <= fightTarget.x ? -1 : 1;
    cpu.aiTargetX = Math.max(-ROAD_HALF_WIDTH + 1.5, Math.min(ROAD_HALF_WIDTH - 1.5, fightTarget.x + side * 1.45));
  } else if (cpu.aiDecisionTimer <= 0) {
    cpu.aiDecisionTimer = 1.2 + rand(race) * 1.8;
    const lane = Math.floor(rand(race) * LANE_CENTERS.length);
    cpu.aiTargetX = LANE_CENTERS[lane] + (rand(race) - 0.5) * 1.4;
  }

  const dxTarget = cpu.aiTargetX - cpu.x;
  if (Math.abs(dxTarget) > 0.28) input.steer = Math.max(-1, Math.min(1, dxTarget * 0.65));

  if (cpu.windupTimer > 0) {
    cpu.windupTimer -= dt;
    if (cpu.windupTimer <= 0 && cpu.windupSide !== 0) {
      const side = cpu.windupSide;
      cpu.windupSide = 0;
      startAttack(cpu, side, rand(race) < 0.28 ? 'kick' : 'weapon', events);
    }
  } else if (fightTarget && cpu.attackCooldown <= 0 && cpu.stamina >= 25) {
    const dx = fightTarget.x - cpu.x;
    const ds = Math.abs(fightTarget.s - cpu.s);
    if (ds < 2.2 && Math.abs(dx) < 2.4 && rand(race) < cpu.aiAggression * 1.6 * dt) {
      cpu.windupSide = dx >= 0 ? 1 : -1;
      cpu.windupTimer = 0.46;
    }
  }

  return input;
}

export function stepRace(
  race: RaceState,
  localInput: RaceInput,
  localStats: EffectiveBikeStats,
  rawDt: number
): SimEvent[] {
  const baseDt = Math.max(0, Math.min(0.05, rawDt));
  const events: SimEvent[] = [];

  if (race.phase === 'paused' || race.phase === 'garage') return events;

  if (race.hitStopTimer > 0) {
    race.hitStopTimer = Math.max(0, race.hitStopTimer - baseDt);
    return events;
  }

  // Smooth brief slow-mo cinematic time dilation on a clean Knockout!
  let dt = baseDt;
  if (race.slowMoTimer > 0) {
    race.slowMoTimer = Math.max(0, race.slowMoTimer - baseDt);
    dt = baseDt * 0.38;
  }

  if (race.phase === 'countdown') {
    race.countdownSec -= dt;
    const curInt = Math.ceil(race.countdownSec);
    if (curInt < race.lastCountdownInt && curInt >= 1) {
      race.lastCountdownInt = curInt;
      events.push({ type: 'countdownTick', value: curInt });
    }
    if (race.countdownSec <= 0) {
      race.phase = 'racing';
      events.push({ type: 'raceGo' });
    }
    return events;
  }

  race.elapsedSec += dt;
  const local = getLocalRacer(race);

  seedSparseTrafficAhead(race, local.s);
  seedTrackFeaturesAhead(race, local.s);
  for (const v of race.traffic) {
    const dir = v.oncoming ? -1 : 1;
    v.s += dir * (v.speedKmh / 3.6) * dt;
  }
  race.traffic = race.traffic.filter((v) => v.s > local.s - 90 && v.s < local.s + 380);
  race.features = race.features.filter((f) => f.s > local.s - 50 && f.s < local.s + 380);

  for (const r of race.racers) {
    if (r.isLocal) {
      const effInput: RaceInput =
        race.phase === 'finished'
          ? { throttle: false, brake: true, steer: 0, wheelie: false, nitro: false, attackLeft: false, attackRight: false, kick: false }
          : localInput;
      stepRacerPhysics(race, r, effInput, localStats, dt, events);
    } else if (!r.isHuman) {
      const def = getBikeDef(r.bikeId);
      const cpuStats: EffectiveBikeStats = {
        topSpeedKmh: def.baseTopSpeed * r.aiPaceSkill,
        nitroBoostKmh: def.baseNitroBoost,
        accel: def.baseAccel * r.aiPaceSkill,
        brakePower: def.baseBrakes,
        steerSpeed: def.baseHandling,
        maxHp: def.baseArmorHp,
        nitroBurnRate: 28,
        nitroChargeMult: 1.0,
      };
      const cpuInput = buildCpuInput(race, r, local, dt, events);
      stepRacerPhysics(race, r, cpuInput, cpuStats, dt, events);
    } else {
      if (r.hitFlashTimer > 0) r.hitFlashTimer = Math.max(0, r.hitFlashTimer - dt);
      if (r.attackTimer > 0) {
        r.attackTimer = Math.max(0, r.attackTimer - dt);
        if (r.attackTimer === 0) r.attackSide = 0;
      }
      if (!r.crashed) r.s += (r.speedKmh / 3.6) * dt;
    }
  }

  // Interactive Road Features: Jump Ramps, Weapon Crates, Boost Pads, Oil Slicks & Explosive Barrels!
  for (const r of race.racers) {
    if (r.crashed || (r.isHuman && !r.isLocal)) continue;
    for (const f of race.features) {
      if (f.consumed) continue;
      if (Math.abs(r.x - f.x) < f.width * 0.5 + PLAYER_HALF_WIDTH && Math.abs(r.s - f.s) < f.length * 0.5 + PLAYER_HALF_LENGTH) {
        if (f.kind === 'ramp' && r.airHeightY < 0.35 && r.speedKmh > 95) {
          r.airVelY = 7.4 + Math.min(3.4, r.speedKmh * 0.015);
          r.airHeightY = 0.25;
          r.nitro = Math.min(100, r.nitro + 35);
          r.speedKmh += 22;
          events.push({ type: 'rampJump', racerId: r.id, isLocal: r.isLocal });
        } else if (f.kind === 'boost' && r.airHeightY < 0.6) {
          f.consumed = true;
          r.nitro = Math.min(100, r.nitro + 40);
          r.speedKmh += 30;
          events.push({ type: 'boostPad', racerId: r.id, isLocal: r.isLocal });
        } else if (f.kind === 'crate' && r.airHeightY < 1.2) {
          f.consumed = true;
          const reward = f.rewardWeapon ?? 'chain';
          r.weaponId = reward;
          r.hp = Math.min(r.maxHp, r.hp + 25);
          events.push({ type: 'cratePickup', racerId: r.id, weaponId: reward, isLocal: r.isLocal });
        } else if (f.kind === 'oil' && r.airHeightY < 0.35 && r.ghostTimer <= 0 && r.oilSlipTimer <= 0) {
          r.oilSlipTimer = 0.85;
          events.push({ type: 'oilSlip', racerId: r.id, isLocal: r.isLocal });
        } else if (f.kind === 'barrel' && r.airHeightY < 1.1 && r.ghostTimer <= 0) {
          f.consumed = true;
          const shover =
            Math.abs(r.knockbackVx) > 2.2
              ? race.racers.find((o) => o.id !== r.id && !o.crashed && Math.abs(o.s - r.s) < 8)
              : undefined;
          events.push({ type: 'barrelBoom', racerId: r.id, x: f.x, s: f.s, isLocal: r.isLocal });
          triggerCrash(race, r, r.x >= f.x ? 1 : -1, events, shover);
        }
      }
    }
  }

  // Bike-to-bike rubbing separation
  for (let i = 0; i < race.racers.length; i++) {
    const a = race.racers[i];
    if (a.crashed) continue;
    for (let j = i + 1; j < race.racers.length; j++) {
      const b = race.racers[j];
      if (b.crashed) continue;
      if (Math.abs(a.airHeightY - b.airHeightY) > 1.4) continue;
      const ds = Math.abs(a.s - b.s);
      const dx = b.x - a.x;
      const minLat = PLAYER_HALF_WIDTH * 2 + 0.14;
      if (ds < PLAYER_HALF_LENGTH * 1.75 && Math.abs(dx) < minLat) {
        const pushDir = dx >= 0 ? 1 : -1;
        const overlap = (minLat - Math.abs(dx)) * 0.5;
        if (!a.isHuman || a.isLocal) a.x -= pushDir * overlap;
        if (!b.isHuman || b.isLocal) b.x += pushDir * overlap;
      }
    }
  }

  // Bike-vs-Civilian Traffic (jumping over cars via ramps clears them cleanly!)
  for (const r of race.racers) {
    if (r.crashed || r.ghostTimer > 0 || (r.isHuman && !r.isLocal)) continue;
    for (const v of race.traffic) {
      if (r.airHeightY > v.height * 0.88) continue; // Jump cleanly over cars!
      const dx = Math.abs(r.x - v.x);
      const ds = Math.abs(r.s - v.s);
      if (dx < PLAYER_HALF_WIDTH * 0.85 + (v.width / 2) * 0.9 && ds < PLAYER_HALF_LENGTH * 0.85 + (v.length / 2) * 0.88) {
        const recentShover =
          Math.abs(r.knockbackVx) > 2.2
            ? race.racers.find((o) => o.id !== r.id && !o.crashed && Math.abs(o.s - r.s) < 8)
            : undefined;
        triggerCrash(race, r, r.x >= v.x ? 1 : -1, events, recentShover);
        break;
      }
    }
  }

  let warnSide: -1 | 0 | 1 = 0;
  for (const r of race.racers) {
    if (r.id === local.id || r.crashed || r.windupTimer <= 0) continue;
    const ds = Math.abs(r.s - local.s);
    const dx = r.x - local.x;
    if (ds < 4.5 && Math.abs(dx) < 4.0) {
      warnSide = dx < 0 ? -1 : 1;
      break;
    }
  }
  race.incomingWarningSide = warnSide;

  updateRankings(race);
  return events;
}
