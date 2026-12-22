import type { BikeId, EffectiveBikeStats, TrackId, TrafficKind, UpgradeStat, WeaponId } from './types';

// Wide open Road Rash highway: 19m total asphalt (4 wide lanes + paved combat shoulders!)
export const ROAD_HALF_WIDTH = 9.5;
export const LANE_COUNT = 4;
export const LANE_CENTERS: readonly number[] = [-6.3, -2.1, 2.1, 6.3];
export const PLAYER_HALF_WIDTH = 0.44;
export const PLAYER_HALF_LENGTH = 1.18;
export const GEAR_THRESHOLDS_KMH: readonly number[] = [0, 72, 122, 174, 228, 282];

export const PODIUM_PRIZES: readonly number[] = [2500, 1600, 1000, 700, 550, 450, 380, 320, 275, 225];
export const KNOCKOUT_BOUNTY = 350;

export interface BikeDef {
  id: BikeId;
  name: string;
  tagline: string;
  price: number;
  baseTopSpeed: number;
  baseAccel: number;
  baseHandling: number;
  baseBrakes: number;
  baseArmorHp: number;
  baseNitroBoost: number;
  statBars: { speed: number; handling: number; armor: number };
}

export const BIKE_DEFS: readonly BikeDef[] = [
  {
    id: 'street400',
    name: 'Street 400',
    tagline: 'Agile twin-cylinder streetfighter',
    price: 0,
    baseTopSpeed: 235,
    baseAccel: 36,
    baseHandling: 11.4,
    baseBrakes: 74,
    baseArmorHp: 100,
    baseNitroBoost: 68,
    statBars: { speed: 58, handling: 76, armor: 65 },
  },
  {
    id: 'chopper',
    name: 'Iron Chopper',
    tagline: 'Heavyweight chrome brawler (+25% Armor)',
    price: 1400,
    baseTopSpeed: 252,
    baseAccel: 40,
    baseHandling: 10.6,
    baseBrakes: 76,
    baseArmorHp: 128,
    baseNitroBoost: 74,
    statBars: { speed: 66, handling: 70, armor: 92 },
  },
  {
    id: 'apexR6',
    name: 'Apex R6',
    tagline: 'Razor supersport corner carver',
    price: 2800,
    baseTopSpeed: 278,
    baseAccel: 45,
    baseHandling: 13.0,
    baseBrakes: 84,
    baseArmorHp: 105,
    baseNitroBoost: 80,
    statBars: { speed: 76, handling: 92, armor: 72 },
  },
  {
    id: 'viperH2',
    name: 'Viper H2',
    tagline: 'Supercharged highway predator',
    price: 6800,
    baseTopSpeed: 318,
    baseAccel: 53,
    baseHandling: 12.6,
    baseBrakes: 90,
    baseArmorHp: 118,
    baseNitroBoost: 90,
    statBars: { speed: 88, handling: 88, armor: 84 },
  },
  {
    id: 'phantomGT',
    name: 'Phantom GT',
    tagline: 'Factory prototype track monster',
    price: 13500,
    baseTopSpeed: 356,
    baseAccel: 62,
    baseHandling: 13.6,
    baseBrakes: 98,
    baseArmorHp: 126,
    baseNitroBoost: 98,
    statBars: { speed: 96, handling: 96, armor: 90 },
  },
  {
    id: 'akiraX',
    name: 'Akira X',
    tagline: 'Cyber-armored apex hyperbike',
    price: 22000,
    baseTopSpeed: 382,
    baseAccel: 68,
    baseHandling: 14.2,
    baseBrakes: 106,
    baseArmorHp: 142,
    baseNitroBoost: 110,
    statBars: { speed: 100, handling: 100, armor: 100 },
  },
] as const;

export interface WeaponDef {
  id: WeaponId;
  name: string;
  tagline: string;
  price: number;
  damage: number;
  reachX: number; // lateral combat reach in meters
  reachZ: number; // longitudinal combat reach in meters
  knockback: number;
  swingSec: number;
  cooldownSec: number;
  colorHex: number;
}

export const WEAPON_DEFS: readonly WeaponDef[] = [
  {
    id: 'fists',
    name: 'Knuckles',
    tagline: 'Fast bare-knuckle jabs & boots',
    price: 0,
    damage: 18,
    reachX: 2.05,
    reachZ: 2.3,
    knockback: 5.5,
    swingSec: 0.28,
    cooldownSec: 0.34,
    colorHex: 0x3b4252,
  },
  {
    id: 'pipe',
    name: 'Lead Pipe',
    tagline: 'Heavy steel pipe with metallic crunch',
    price: 900,
    damage: 28,
    reachX: 2.35,
    reachZ: 2.55,
    knockback: 7.4,
    swingSec: 0.32,
    cooldownSec: 0.4,
    colorHex: 0x9aa4b2,
  },
  {
    id: 'bat',
    name: 'Bat',
    tagline: 'Massive lateral knockoff launch',
    price: 2200,
    damage: 36,
    reachX: 2.5,
    reachZ: 2.65,
    knockback: 9.8,
    swingSec: 0.35,
    cooldownSec: 0.45,
    colorHex: 0xc98a4b,
  },
  {
    id: 'chain',
    name: 'Chain',
    tagline: 'Classic Road Rash long-reach chain whip',
    price: 4500,
    damage: 44,
    reachX: 2.95,
    reachZ: 2.9,
    knockback: 8.6,
    swingSec: 0.38,
    cooldownSec: 0.48,
    colorHex: 0xd0d7e2,
  },
  {
    id: 'baton',
    name: 'Baton',
    tagline: 'High-voltage cop stunner (+stagger)',
    price: 8000,
    damage: 54,
    reachX: 2.65,
    reachZ: 2.75,
    knockback: 11.2,
    swingSec: 0.33,
    cooldownSec: 0.44,
    colorHex: 0x00e5ff,
  },
] as const;

export interface PaintDef {
  name: string;
  hex: string;
  color: number;
}

export const PAINT_DEFS: readonly PaintDef[] = [
  { name: 'Factory Finish', hex: '#F5F7FA', color: 0xffffff },
  { name: 'Crimson Fury', hex: '#E63946', color: 0xe63946 },
  { name: 'Solar Gold', hex: '#FFB703', color: 0xffb703 },
  { name: 'Electric Cyan', hex: '#00E5FF', color: 0x00e5ff },
  { name: 'Venom Lime', hex: '#84CC16', color: 0x84cc16 },
] as const;

export interface TrackDef {
  id: TrackId;
  name: string;
  subtitle: string;
  price: number;
  lengthM: number;
  hdriFile: string;
  terrainPbr: 'grass' | 'rock';
  fogColor: number;
  fogDensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPos: [number, number, number];
  envIntensity: number;
  exposure: number;
  hasOcean: boolean;
  isDusk: boolean;
  trafficDensity: number; // sparse road-rash density!
}

export const TRACK_DEFS: readonly TrackDef[] = [
  {
    id: 'pacific_coast',
    name: 'Pacific Coast Run',
    subtitle: '4.2 km · Sunlit coastal cliffs, blue ocean & sweeps',
    price: 0,
    lengthM: 4200,
    hdriFile: './hdri/coast_sky.hdr',
    terrainPbr: 'grass',
    fogColor: 0x9ec0d9,
    fogDensity: 0.0017,
    sunColor: 0xffe4b8,
    sunIntensity: 2.9,
    sunPos: [30, 26, -24],
    envIntensity: 0.78,
    exposure: 0.94,
    hasOcean: true,
    isDusk: false,
    trafficDensity: 0.55,
  },
  {
    id: 'alpine_ridge',
    name: 'Alpine Ridge Rally',
    subtitle: '4.8 km · Mountain climbs, fast S-bends & sunlit crests',
    price: 1800,
    lengthM: 4800,
    hdriFile: './hdri/alpine.hdr',
    terrainPbr: 'grass',
    fogColor: 0xaec8dc,
    fogDensity: 0.0024,
    sunColor: 0xfff3d6,
    sunIntensity: 3.2,
    sunPos: [26, 32, -22],
    envIntensity: 1.0,
    exposure: 0.98,
    hasOcean: false,
    isDusk: false,
    trafficDensity: 0.62,
  },
  {
    id: 'redline_dusk',
    name: 'Redline Canyon',
    subtitle: '5.4 km · Twilight canyon sweepers & highway cops',
    price: 4200,
    lengthM: 5400,
    hdriFile: './hdri/dusk.hdr',
    terrainPbr: 'rock',
    fogColor: 0x3b3346,
    fogDensity: 0.0034,
    sunColor: 0xff9d6e,
    sunIntensity: 2.3,
    sunPos: [-24, 12, -30],
    envIntensity: 1.15,
    exposure: 1.08,
    hasOcean: false,
    isDusk: true,
    trafficDensity: 0.72,
  },
] as const;

export interface RivalTemplate {
  name: string;
  bikeId: BikeId;
  paintIndex: number;
  suitColorHex: number;
  weaponId: WeaponId;
  aggression: number; // 0..1
  paceSkill: number; // 0.88..1.09 relative speed multiplier
}

export const RIVAL_ROSTER: readonly RivalTemplate[] = [
  { name: 'Viper', bikeId: 'viperH2', paintIndex: 4, suitColorHex: 0x65a30d, weaponId: 'chain', aggression: 0.86, paceSkill: 1.06 },
  { name: 'Crusher', bikeId: 'chopper', paintIndex: 1, suitColorHex: 0x991b1b, weaponId: 'bat', aggression: 0.94, paceSkill: 1.01 },
  { name: 'Kira', bikeId: 'apexR6', paintIndex: 3, suitColorHex: 0x0284c7, weaponId: 'pipe', aggression: 0.62, paceSkill: 1.04 },
  { name: 'Brawler', bikeId: 'chopper', paintIndex: 2, suitColorHex: 0xb45309, weaponId: 'chain', aggression: 0.92, paceSkill: 0.98 },
  { name: 'Ghost', bikeId: 'phantomGT', paintIndex: 0, suitColorHex: 0x334155, weaponId: 'baton', aggression: 0.72, paceSkill: 1.08 },
  { name: 'Diesel', bikeId: 'street400', paintIndex: 2, suitColorHex: 0xd97706, weaponId: 'pipe', aggression: 0.78, paceSkill: 0.94 },
  { name: 'Mina', bikeId: 'apexR6', paintIndex: 1, suitColorHex: 0xdb2777, weaponId: 'fists', aggression: 0.55, paceSkill: 0.97 },
  { name: 'Spike', bikeId: 'viperH2', paintIndex: 3, suitColorHex: 0x4f46e5, weaponId: 'bat', aggression: 0.84, paceSkill: 1.02 },
  { name: 'Jax', bikeId: 'street400', paintIndex: 4, suitColorHex: 0x0f766e, weaponId: 'fists', aggression: 0.48, paceSkill: 0.91 },
] as const;

export interface TrafficSpec {
  width: number;
  length: number;
  height: number;
  minSpeedKmh: number;
  maxSpeedKmh: number;
  palette: readonly number[];
}

export const TRAFFIC_SPECS: Record<TrafficKind, TrafficSpec> = {
  sedan: { width: 1.92, length: 4.5, height: 1.48, minSpeedKmh: 76, maxSpeedKmh: 102, palette: [0xcbd5e1, 0x2c5282, 0x8b2635, 0x374151] },
  coupe: { width: 1.94, length: 4.25, height: 1.32, minSpeedKmh: 92, maxSpeedKmh: 120, palette: [0xdc2626, 0xea580c, 0x0284c7, 0xf1f5f9] },
  suv: { width: 2.08, length: 4.9, height: 1.88, minSpeedKmh: 74, maxSpeedKmh: 98, palette: [0x1f2937, 0x52525b, 0x3f6212, 0xd6d3d1] },
  police: { width: 1.98, length: 4.65, height: 1.56, minSpeedKmh: 118, maxSpeedKmh: 146, palette: [0x1b2230] },
};

export const UPGRADE_META: Record<UpgradeStat, { label: string; maxLevel: number; baseCost: number; growth: number }> = {
  engine: { label: 'Engine', maxLevel: 5, baseCost: 400, growth: 1.75 },
  handling: { label: 'Handling', maxLevel: 5, baseCost: 340, growth: 1.7 },
  armor: { label: 'Armor', maxLevel: 5, baseCost: 360, growth: 1.72 },
  nitro: { label: 'Nitro', maxLevel: 5, baseCost: 380, growth: 1.74 },
};

export function getBikeDef(id: BikeId): BikeDef {
  return BIKE_DEFS.find((b) => b.id === id) ?? BIKE_DEFS[0];
}

export function getWeaponDef(id: WeaponId): WeaponDef {
  return WEAPON_DEFS.find((w) => w.id === id) ?? WEAPON_DEFS[0];
}

export function getTrackDef(id: TrackId): TrackDef {
  return TRACK_DEFS.find((t) => t.id === id) ?? TRACK_DEFS[0];
}

export function getUpgradeCost(stat: UpgradeStat, level: number): number {
  const m = UPGRADE_META[stat];
  return Math.round(m.baseCost * Math.pow(m.growth, level));
}

export function getEffectiveBikeStats(
  bikeId: BikeId,
  upgrades: Record<BikeId, Record<UpgradeStat, number>>
): EffectiveBikeStats {
  const def = getBikeDef(bikeId);
  const up = upgrades[bikeId] ?? { engine: 0, handling: 0, armor: 0, nitro: 0 };
  return {
    topSpeedKmh: def.baseTopSpeed + up.engine * 14,
    nitroBoostKmh: def.baseNitroBoost + up.nitro * 10,
    accel: def.baseAccel + up.engine * 4.5,
    brakePower: def.baseBrakes + up.handling * 6,
    steerSpeed: def.baseHandling + up.handling * 0.78,
    maxHp: def.baseArmorHp + up.armor * 18,
    nitroBurnRate: Math.max(18, 30 - up.nitro * 2.1),
    nitroChargeMult: 1 + up.nitro * 0.14,
  };
}

export function formatCash(amount: number): string {
  const n = Math.max(0, Math.floor(amount));
  if (n < 1000) return `$${n}`;
  return `$${n.toLocaleString('en-US')}`;
}

export function formatOrdinal(rank: number): string {
  const r = Math.max(1, Math.round(rank));
  if (r % 100 >= 11 && r % 100 <= 13) return `${r}th`;
  if (r % 10 === 1) return `${r}st`;
  if (r % 10 === 2) return `${r}nd`;
  if (r % 10 === 3) return `${r}rd`;
  return `${r}th`;
}
