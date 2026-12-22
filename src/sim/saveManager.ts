import { BIKE_DEFS, TRACK_DEFS, WEAPON_DEFS } from './catalog';
import { createDefaultProfile } from './raceSim';
import type { BikeId, ProfileState, TrackId, UpgradeStat, WeaponId } from './types';

export const SAVE_VERSION = 1;
export const SAVE_KEY = 'road_fury_save_v1';
export const SAVE_BAK_KEY = 'road_fury_save_v1_bak';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface SaveEnvelope {
  version: number;
  profile: ProfileState;
}

export function createSafeBrowserStorage(getStorage?: () => StorageLike): StorageLike {
  const mem = new Map<string, string>();
  const fallback: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
  try {
    const target = getStorage
      ? getStorage()
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
    if (!target) return fallback;
    const probe = '__rf_probe__';
    target.setItem(probe, '1');
    target.removeItem(probe);
    return target;
  } catch {
    return fallback;
  }
}

function validateProfile(raw: unknown): ProfileState | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.cash !== 'number' || !Number.isFinite(o.cash) || o.cash < 0) return null;
  const base = createDefaultProfile();
  const rawUp = (o.upgrades && typeof o.upgrades === 'object' ? o.upgrades : {}) as Partial<
    Record<BikeId, Partial<Record<UpgradeStat, number>>>
  >;
  const upgrades = { ...base.upgrades };
  for (const b of BIKE_DEFS) {
    const u = rawUp[b.id];
    upgrades[b.id] = {
      engine: typeof u?.engine === 'number' ? u.engine : 0,
      handling: typeof u?.handling === 'number' ? u.handling : 0,
      armor: typeof u?.armor === 'number' ? u.armor : 0,
      nitro: typeof u?.nitro === 'number' ? u.nitro : 0,
    };
  }
  const validBikes = new Set<string>(BIKE_DEFS.map((b) => b.id));
  const validWeapons = new Set<string>(WEAPON_DEFS.map((w) => w.id));
  const validTracks = new Set<string>(TRACK_DEFS.map((t) => t.id));

  return {
    ...base,
    ...(o as Partial<ProfileState>),
    selectedBike: validBikes.has(String(o.selectedBike)) ? (o.selectedBike as BikeId) : base.selectedBike,
    selectedWeapon: validWeapons.has(String(o.selectedWeapon)) ? (o.selectedWeapon as WeaponId) : base.selectedWeapon,
    selectedTrack: validTracks.has(String(o.selectedTrack)) ? (o.selectedTrack as TrackId) : base.selectedTrack,
    upgrades,
    settings: { ...base.settings, ...(o.settings as Partial<ProfileState['settings']> | undefined) },
  };
}

export function loadProfile(storage: StorageLike): ProfileState {
  for (const key of [SAVE_KEY, SAVE_BAK_KEY]) {
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const env = JSON.parse(raw) as Partial<SaveEnvelope>;
      if (env.version && env.version <= SAVE_VERSION) {
        const p = validateProfile(env.profile);
        if (p) return p;
      }
    } catch {
      // try backup or default
    }
  }
  return createDefaultProfile();
}

export function saveProfile(storage: StorageLike, profile: ProfileState): boolean {
  try {
    const prev = storage.getItem(SAVE_KEY);
    if (prev) storage.setItem(SAVE_BAK_KEY, prev);
    const env: SaveEnvelope = { version: SAVE_VERSION, profile };
    storage.setItem(SAVE_KEY, JSON.stringify(env));
    return true;
  } catch {
    return false;
  }
}

export function clearProfile(storage: StorageLike): void {
  try {
    storage.removeItem(SAVE_KEY);
    storage.removeItem(SAVE_BAK_KEY);
  } catch {
    // ignore
  }
}
