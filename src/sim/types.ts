export type TrackId = 'pacific_coast' | 'alpine_ridge' | 'redline_dusk';

export type BikeId = 'street400' | 'chopper' | 'apexR6' | 'viperH2' | 'phantomGT' | 'akiraX';

export type WeaponId = 'fists' | 'pipe' | 'bat' | 'chain' | 'baton';

export type UpgradeStat = 'engine' | 'handling' | 'armor' | 'nitro';

export type CameraMode = 'chase' | 'helmet';

export type RacePhase = 'garage' | 'countdown' | 'racing' | 'paused' | 'finished';

export type TrafficKind = 'sedan' | 'coupe' | 'suv' | 'police';

export type FeatureKind = 'ramp' | 'crate' | 'boost' | 'oil' | 'barrel';

export interface TrackFeature {
  id: number;
  kind: FeatureKind;
  s: number;
  x: number;
  width: number;
  length: number;
  consumed: boolean;
  rewardWeapon?: WeaponId;
}

export interface RacerState {
  id: string;
  name: string;
  isLocal: boolean;
  isHuman: boolean;
  bikeId: BikeId;
  paintIndex: number;
  suitColorHex: number;
  weaponId: WeaponId;
  // Track-space position: s = meters from start line, x = lateral offset (-ROAD_HALF_WIDTH..+ROAD_HALF_WIDTH)
  s: number;
  x: number;
  airHeightY: number;
  airVelY: number;
  oilSlipTimer: number;
  speedKmh: number;
  lateralVel: number;
  leanAngle: number;
  steerSmoothed: number;
  wheelieAngle: number;
  wheelieActive: boolean;
  suspensionPitch: number;
  gear: number;
  rpm01: number;
  nitro: number;
  nitroActive: boolean;
  braking: boolean;
  // Road Rash combat state
  hp: number;
  maxHp: number;
  stamina: number;
  isNemesis: boolean;
  attackSide: -1 | 0 | 1;
  attackKind: 'weapon' | 'kick';
  attackTimer: number;
  attackDuration: number;
  attackHitApplied: boolean;
  attackCooldown: number;
  windupSide: -1 | 0 | 1;
  windupTimer: number;
  hitFlashTimer: number;
  knockbackVx: number;
  // Crash & ragdoll knockoff state
  crashed: boolean;
  crashTimer: number;
  crashSpin: number;
  crashPitch: number;
  crashRoll: number;
  crashVx: number;
  riderEjectX: number;
  riderEjectY: number;
  riderEjectZ: number;
  riderEjectVx: number;
  riderEjectVy: number;
  riderEjectVz: number;
  riderTumbleX: number;
  riderTumbleY: number;
  riderTumbleZ: number;
  ghostTimer: number;
  // Race progress
  finished: boolean;
  finishTimeSec: number;
  knockouts: number;
  revengeKos: number;
  rank: number;
  // CPU AI tuning
  aiAggression: number;
  aiPaceSkill: number;
  aiTargetX: number;
  aiDecisionTimer: number;
}

export interface CivilianVehicle {
  id: number;
  kind: TrafficKind;
  s: number;
  x: number;
  lane: number;
  speedKmh: number;
  oncoming: boolean;
  width: number;
  length: number;
  height: number;
  colorHex: number;
}

export interface RaceInput {
  throttle: boolean;
  brake: boolean;
  steer: number; // -1..1
  wheelie: boolean;
  nitro: boolean;
  attackLeft: boolean;
  attackRight: boolean;
  kick: boolean;
}

export interface EffectiveBikeStats {
  topSpeedKmh: number;
  nitroBoostKmh: number;
  accel: number;
  brakePower: number;
  steerSpeed: number;
  maxHp: number;
  nitroBurnRate: number;
  nitroChargeMult: number;
}

export interface AudioFeelSettings {
  masterVol: number;
  engineVol: number;
  sfxVol: number;
  shakeStrength: number;
  reduceFlash: boolean;
}

export interface ProfileState {
  playerName: string;
  cash: number;
  wins: number;
  totalKnockouts: number;
  ownedBikes: BikeId[];
  selectedBike: BikeId;
  selectedPaint: number;
  ownedWeapons: WeaponId[];
  selectedWeapon: WeaponId;
  ownedTracks: TrackId[];
  selectedTrack: TrackId;
  cameraMode: CameraMode;
  upgrades: Record<BikeId, Record<UpgradeStat, number>>;
  settings: AudioFeelSettings;
}

export interface RaceState {
  phase: RacePhase;
  isMultiplayer: boolean;
  roomCode: string | null;
  trackId: TrackId;
  trackLengthM: number;
  countdownSec: number;
  lastCountdownInt: number;
  elapsedSec: number;
  racers: RacerState[];
  localRacerId: string;
  traffic: CivilianVehicle[];
  features: TrackFeature[];
  nextTrafficId: number;
  nextFeatureId: number;
  trafficSpawnCursorS: number;
  featureSpawnCursorS: number;
  rngState: number;
  worldSeed: number;
  topSpeedKmh: number;
  cashAwarded: number;
  podiumPrize: number;
  koBonus: number;
  hitStopTimer: number;
  slowMoTimer: number;
  incomingWarningSide: -1 | 0 | 1;
}

export type SimEvent =
  | { type: 'countdownTick'; value: number }
  | { type: 'raceGo' }
  | { type: 'gearShift'; gear: number }
  | { type: 'nitroStart' }
  | { type: 'attackSwing'; attackerId: string; side: -1 | 1; kind: 'weapon' | 'kick'; weaponId: WeaponId }
  | { type: 'meleeHit'; attackerId: string; targetId: string; damage: number; side: -1 | 1; kind: 'weapon' | 'kick'; weaponId: WeaponId; isLocalAttacker: boolean; isLocalTarget: boolean }
  | { type: 'knockout'; attackerId: string; targetId: string; targetName: string; isLocalAttacker: boolean; isRevenge: boolean }
  | { type: 'weaponStolen'; thiefId: string; weaponId: WeaponId; isLocalThief: boolean }
  | { type: 'rampJump'; racerId: string; isLocal: boolean }
  | { type: 'cratePickup'; racerId: string; weaponId: WeaponId; isLocal: boolean }
  | { type: 'boostPad'; racerId: string; isLocal: boolean }
  | { type: 'oilSlip'; racerId: string; isLocal: boolean }
  | { type: 'barrelBoom'; racerId: string; x: number; s: number; isLocal: boolean }
  | { type: 'crash'; racerId: string; isLocal: boolean; speedKmh: number }
  | { type: 'raceFinish'; rank: number; timeSec: number; totalCash: number; podiumPrize: number; koBonus: number };
