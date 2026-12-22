import type { BikeId, TrackId, WeaponId } from '../sim/types';

export interface LobbyPlayer {
  id: string;
  name: string;
  bikeId: BikeId;
  paintIndex: number;
  weaponId: WeaponId;
}

export interface NetRacerSnapshot {
  s: number;
  x: number;
  airHeightY?: number;
  speedKmh: number;
  leanAngle: number;
  wheelieAngle: number;
  nitroActive: boolean;
  hp: number;
  weaponId: WeaponId;
  attackSide: -1 | 0 | 1;
  attackKind: 'weapon' | 'kick';
  attackTimer: number;
  crashed: boolean;
  finished: boolean;
  finishTimeSec: number;
}

export type ClientMessage =
  | { type: 'join_quick'; name: string; bikeId: BikeId; paintIndex: number; weaponId: WeaponId; trackId: TrackId }
  | { type: 'join_room'; roomCode: string; name: string; bikeId: BikeId; paintIndex: number; weaponId: WeaponId; trackId: TrackId }
  | { type: 'start_race' }
  | { type: 'state'; snap: NetRacerSnapshot }
  | { type: 'hit'; targetId: string; side: -1 | 1; kind: 'weapon' | 'kick' }
  | { type: 'leave_room' };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; roomCode: string; trackId: TrackId; hostId: string; seed: number; players: LobbyPlayer[]; status: 'lobby' | 'racing' }
  | { type: 'lobby_update'; roomCode: string; trackId: TrackId; hostId: string; players: LobbyPlayer[]; status: 'lobby' | 'racing' }
  | { type: 'race_start'; trackId: TrackId; seed: number; players: LobbyPlayer[] }
  | { type: 'state_broadcast'; id: string; snap: NetRacerSnapshot }
  | { type: 'hit_event'; attackerId: string; targetId: string; side: -1 | 1; kind: 'weapon' | 'kick' }
  | { type: 'error'; message: string };
