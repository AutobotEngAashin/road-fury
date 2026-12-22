import '@fontsource/chakra-petch/latin-600.css';
import '@fontsource/chakra-petch/latin-700.css';
import '@fontsource/chakra-petch/latin-700-italic.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './ui/styles.css';
import { FuryAudio } from './audio/furyAudio';
import { MultiplayerClient, type MultiplayerUiState } from './net/multiplayerClient';
import { RoadFuryRenderer } from './render/RoadFuryRenderer';
import { getBikeDef, getEffectiveBikeStats, getTrackDef, getUpgradeCost, getWeaponDef } from './sim/catalog';
import { applyIncomingMeleeHit, createRace, getLocalRacer, stepRace } from './sim/raceSim';
import { clearProfile, createSafeBrowserStorage, loadProfile, saveProfile } from './sim/saveManager';
import type { BikeId, RaceInput, RaceState, TrackId, UpgradeStat, WeaponId } from './sim/types';
import { FuryHud, type ActiveControls } from './ui/FuryHud';

function bootstrap(): void {
  const appEl = document.querySelector<HTMLElement>('#app');
  if (!appEl) throw new Error('Missing #app');
  appEl.addEventListener('contextmenu', (e) => e.preventDefault());

  const storage = createSafeBrowserStorage();
  const audio = new FuryAudio();
  let profile = loadProfile(storage);
  audio.applySettings(profile.settings);

  let race: RaceState = createRace(profile, { phase: 'garage' });

  const keys = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    wheelie: false,
    nitro: false,
    hitL: false,
    hitR: false,
    kick: false,
  };
  const touch: ActiveControls = {
    gas: false,
    left: false,
    right: false,
    brake: false,
    hitL: false,
    hitR: false,
    kick: false,
    nitro: false,
  };
  const clearInputs = () => {
    keys.throttle = keys.brake = keys.left = keys.right = keys.wheelie = keys.nitro = keys.hitL = keys.hitR = keys.kick = false;
    touch.gas = touch.left = touch.right = touch.brake = touch.hitL = touch.hitR = touch.kick = touch.nitro = false;
  };

  const commit = () => saveProfile(storage, profile);

  let hud!: FuryHud;
  let renderer!: RoadFuryRenderer;

  const resolveWsUrl = (): string => {
    const queryWs = new URLSearchParams(window.location.search).get('ws')?.trim();
    if (queryWs && (queryWs.startsWith('wss://') || queryWs.startsWith('ws://'))) return queryWs;
    const envWs = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
    if (envWs) return envWs;
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return 'ws://localhost:8080';
    if (host.endsWith('.workers.dev')) return `wss://${window.location.host}/ws`;
    return 'wss://road-fury-mp.autobotengaashin.workers.dev/ws';
  };
  const wsUrl = resolveWsUrl();
  let mpState: MultiplayerUiState = {
    status: 'disconnected',
    playerId: null,
    roomCode: null,
    hostId: null,
    trackId: null,
    players: [],
    errorMsg: '',
  };

  const mp = new MultiplayerClient(wsUrl, {
    onStatusChange: (s) => {
      mpState = s;
    },
    onRaceStart: ({ playerId, roomCode, trackId, seed, players }) => {
      audio.unlock();
      clearInputs();
      race = createRace(profile, {
        trackId,
        phase: 'countdown',
        seed,
        isMultiplayer: true,
        roomCode,
        localRacerId: playerId,
        remoteHumans: players,
      });
    },
    onRemoteState: (id, snap) => {
      const target = race.racers.find((r) => r.id === id);
      if (!target || target.isLocal) return;
      target.s = snap.s;
      target.x = snap.x;
      target.airHeightY = snap.airHeightY ?? 0;
      target.speedKmh = snap.speedKmh;
      target.leanAngle = snap.leanAngle;
      target.wheelieAngle = snap.wheelieAngle;
      target.nitroActive = snap.nitroActive;
      target.hp = snap.hp;
      target.weaponId = snap.weaponId;
      target.attackSide = snap.attackSide;
      target.attackKind = snap.attackKind;
      target.attackTimer = snap.attackTimer;
      target.crashed = snap.crashed;
      target.finished = snap.finished;
      target.finishTimeSec = snap.finishTimeSec;
    },
    onRemoteHit: (attackerId, targetId, side, kind) => {
      const attacker = race.racers.find((r) => r.id === attackerId);
      const target = race.racers.find((r) => r.id === targetId);
      if (!attacker || !target) return;
      const evs: Parameters<typeof hud.handleEvents>[0] = [];
      applyIncomingMeleeHit(race, attacker, target, side, kind, evs);
      if (evs.length > 0) {
        renderer.handleEvents(evs, race);
        hud.handleEvents(evs);
        audio.playMeleeHit(attacker.weaponId, target.crashed);
      }
    },
  });

  const startSoloRace = () => {
    audio.unlock();
    clearInputs();
    mp.disconnect(true);
    race = createRace(profile, { phase: 'countdown', isMultiplayer: false });
  };

  const returnGarage = () => {
    clearInputs();
    mp.disconnect(true);
    race = createRace(profile, { phase: 'garage' });
  };

  const togglePause = () => {
    if (race.phase === 'racing') {
      race.phase = 'paused';
      clearInputs();
    } else if (race.phase === 'paused') {
      race.phase = 'racing';
    }
  };

  const toggleCamera = () => {
    profile.cameraMode = profile.cameraMode === 'chase' ? 'helmet' : 'chase';
    hud.syncCameraLabel(profile.cameraMode);
    commit();
  };

  hud = new FuryHud(appEl, {
    onStartSoloRace: startSoloRace,
    onReturnGarage: returnGarage,
    onPauseToggle: togglePause,
    onToggleCamera: toggleCamera,
    onToggleMute: () => {
      audio.unlock();
      hud.syncMuteLabel(audio.toggleMute());
    },
    onSelectOrBuyBike: (id: BikeId) => {
      audio.unlock();
      if (profile.ownedBikes.includes(id)) {
        profile.selectedBike = id;
      } else {
        const def = getBikeDef(id);
        if (profile.cash >= def.price) {
          profile.cash -= def.price;
          profile.ownedBikes.push(id);
          profile.selectedBike = id;
        }
      }
      getLocalRacer(race).bikeId = profile.selectedBike;
      commit();
    },
    onSelectOrBuyWeapon: (id: WeaponId) => {
      audio.unlock();
      if (profile.ownedWeapons.includes(id)) {
        profile.selectedWeapon = id;
      } else {
        const def = getWeaponDef(id);
        if (profile.cash >= def.price) {
          profile.cash -= def.price;
          profile.ownedWeapons.push(id);
          profile.selectedWeapon = id;
        }
      }
      getLocalRacer(race).weaponId = profile.selectedWeapon;
      commit();
    },
    onSelectPaint: (idx: number) => {
      audio.unlock();
      profile.selectedPaint = idx;
      getLocalRacer(race).paintIndex = idx;
      commit();
    },
    onSelectOrBuyTrack: (id: TrackId) => {
      audio.unlock();
      if (profile.ownedTracks.includes(id)) {
        profile.selectedTrack = id;
      } else {
        const def = getTrackDef(id);
        if (profile.cash >= def.price) {
          profile.cash -= def.price;
          profile.ownedTracks.push(id);
          profile.selectedTrack = id;
        }
      }
      race.trackId = profile.selectedTrack;
      commit();
    },
    onBuyUpgrade: (stat: UpgradeStat) => {
      audio.unlock();
      const cur = profile.upgrades[profile.selectedBike][stat];
      const cost = getUpgradeCost(stat, cur);
      if (cur < 5 && profile.cash >= cost) {
        profile.cash -= cost;
        profile.upgrades[profile.selectedBike][stat] = cur + 1;
        commit();
      }
    },
    onSetPlayerName: (name) => {
      profile.playerName = name.slice(0, 14) || 'Rider';
      commit();
    },
    onMpQuickMatch: () => {
      audio.unlock();
      mp.joinQuickMatch({
        name: profile.playerName,
        bikeId: profile.selectedBike,
        paintIndex: profile.selectedPaint,
        weaponId: profile.selectedWeapon,
        trackId: profile.selectedTrack,
      });
    },
    onMpJoinRoom: (roomCode) => {
      audio.unlock();
      mp.joinRoom({
        roomCode,
        name: profile.playerName,
        bikeId: profile.selectedBike,
        paintIndex: profile.selectedPaint,
        weaponId: profile.selectedWeapon,
        trackId: profile.selectedTrack,
      });
    },
    onMpStartRoomRace: () => mp.startRoomRace(),
    onMpLeaveRoom: () => mp.disconnect(true),
    onUpdateSettings: (patch) => {
      profile.settings = { ...profile.settings, ...patch };
      audio.applySettings(profile.settings);
      commit();
    },
    onResetSave: () => {
      clearProfile(storage);
      profile = loadProfile(storage);
      race = createRace(profile, { phase: 'garage' });
      commit();
    },
    onTouchControl: (ctrl, pressed) => {
      audio.unlock();
      touch[ctrl] = pressed;
    },
  });

  renderer = new RoadFuryRenderer(hud.getCanvasHost());

  window.addEventListener(
    'keydown',
    (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT') return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (e.repeat && ['KeyC', 'Escape', 'KeyP', 'KeyQ', 'KeyE', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'].includes(e.code)) return;

      if (e.code === 'KeyW' || e.code === 'ArrowUp') keys.throttle = true;
      else if (e.code === 'KeyS' || e.code === 'ArrowDown') keys.brake = true;
      else if (e.code === 'KeyA' || e.code === 'ArrowLeft') keys.left = true;
      else if (e.code === 'KeyD' || e.code === 'ArrowRight') keys.right = true;
      else if (e.code === 'Space') {
        if (race.phase === 'garage') startSoloRace();
        else keys.wheelie = true;
      } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.nitro = true;
      else if (e.code === 'KeyQ' || e.code === 'KeyJ') keys.hitL = true;
      else if (e.code === 'KeyE' || e.code === 'KeyL') keys.hitR = true;
      else if (e.code === 'KeyF' || e.code === 'KeyK') keys.kick = true;
      else if (e.code === 'KeyC') toggleCamera();
      else if (e.code === 'Escape' || e.code === 'KeyP') togglePause();
    },
    { passive: false }
  );

  window.addEventListener('keyup', (e) => {
    if (e.code === 'KeyW' || e.code === 'ArrowUp') keys.throttle = false;
    else if (e.code === 'KeyS' || e.code === 'ArrowDown') keys.brake = false;
    else if (e.code === 'KeyA' || e.code === 'ArrowLeft') keys.left = false;
    else if (e.code === 'KeyD' || e.code === 'ArrowRight') keys.right = false;
    else if (e.code === 'Space') keys.wheelie = false;
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.nitro = false;
    else if (e.code === 'KeyQ' || e.code === 'KeyJ') keys.hitL = false;
    else if (e.code === 'KeyE' || e.code === 'KeyL') keys.hitR = false;
    else if (e.code === 'KeyF' || e.code === 'KeyK') keys.kick = false;
  });
  window.addEventListener('blur', clearInputs);
  document.addEventListener('visibilitychange', () => {
    const hidden = document.visibilityState === 'hidden';
    audio.setTabHidden(hidden);
    if (hidden) {
      clearInputs();
      if (race.phase === 'racing' && !race.isMultiplayer) race.phase = 'paused';
      commit();
    }
  });

  let lastMs = performance.now();
  const loop = (nowMs: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
    lastMs = nowMs;

    const steer = (keys.right || touch.right ? 1 : 0) - (keys.left || touch.left ? 1 : 0);
    const input: RaceInput = {
      throttle: keys.throttle || touch.gas,
      brake: keys.brake || touch.brake,
      steer,
      wheelie: keys.wheelie,
      nitro: keys.nitro || touch.nitro,
      attackLeft: keys.hitL || touch.hitL,
      attackRight: keys.hitR || touch.hitR,
      kick: keys.kick || touch.kick,
    };

    const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
    const events = stepRace(race, input, stats, dt);

    if (events.length > 0) {
      renderer.handleEvents(events, race);
      hud.handleEvents(events);
      for (const ev of events) {
        if (ev.type === 'countdownTick') audio.playCountdown(false);
        else if (ev.type === 'raceGo') audio.playCountdown(true);
        else if (ev.type === 'gearShift') audio.playGearShift();
        else if (ev.type === 'nitroStart') audio.playNitroStart();
        else if (ev.type === 'attackSwing' && ev.attackerId === race.localRacerId) audio.playSwing(ev.weaponId);
        else if (ev.type === 'meleeHit') {
          if (ev.isLocalAttacker || ev.isLocalTarget) audio.playMeleeHit(ev.weaponId, false);
          // Relay PvP melee hit to remote online human opponent!
          const target = race.racers.find((r) => r.id === ev.targetId);
          if (race.isMultiplayer && ev.isLocalAttacker && target?.isHuman && !target.isLocal) {
            mp.sendMeleeHit(target.id, ev.side, ev.kind);
          }
        } else if (ev.type === 'knockout' && ev.isLocalAttacker) {
          audio.playMeleeHit(getLocalRacer(race).weaponId, true);
        } else if (ev.type === 'rampJump' && ev.isLocal) {
          audio.playBoost();
        } else if (ev.type === 'boostPad' && ev.isLocal) {
          audio.playBoost();
        } else if (ev.type === 'cratePickup' && ev.isLocal) {
          audio.playPickup();
        } else if (ev.type === 'barrelBoom') {
          audio.playExplosion();
        } else if (ev.type === 'crash' && ev.isLocal) {
          audio.playCrash();
        } else if (ev.type === 'raceFinish') {
          profile.cash += ev.totalCash;
          if (ev.rank === 1) profile.wins += 1;
          profile.totalKnockouts += getLocalRacer(race).knockouts;
          commit();
        }
      }
    }

    // Stream local racer snapshot at 20 Hz when in online multiplayer
    const local = getLocalRacer(race);
    if (race.isMultiplayer && (race.phase === 'racing' || race.phase === 'finished')) {
      mp.sendStateThrottled(
        {
          s: local.s,
          x: local.x,
          airHeightY: local.airHeightY,
          speedKmh: local.speedKmh,
          leanAngle: local.leanAngle,
          wheelieAngle: local.wheelieAngle,
          nitroActive: local.nitroActive,
          hp: local.hp,
          weaponId: local.weaponId,
          attackSide: local.attackSide,
          attackKind: local.attackKind,
          attackTimer: local.attackTimer,
          crashed: local.crashed,
          finished: local.finished,
          finishTimeSec: local.finishTimeSec,
        },
        nowMs
      );
    }

    audio.updateEngine(race.phase === 'racing' && !local.crashed, local.rpm01, local.gear, local.nitroActive);
    renderer.render(race, profile.cameraMode, profile.settings.shakeStrength, dt, nowMs / 1000);
    hud.update(race, profile, mpState, audio.isMuted(), dt, {
      gas: input.throttle,
      left: keys.left || touch.left,
      right: keys.right || touch.right,
      brake: input.brake,
      hitL: input.attackLeft,
      hitR: input.attackRight,
      kick: input.kick,
      nitro: input.nitro,
    });

    requestAnimationFrame(loop);
  };

  requestAnimationFrame(loop);
}

bootstrap();
