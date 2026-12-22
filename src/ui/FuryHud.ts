import type { MultiplayerUiState } from '../net/multiplayerClient';
import {
  BIKE_DEFS,
  PAINT_DEFS,
  TRACK_DEFS,
  UPGRADE_META,
  WEAPON_DEFS,
  formatCash,
  formatOrdinal,
  getBikeDef,
  getUpgradeCost,
  getWeaponDef,
} from '../sim/catalog';
import { getLocalRacer } from '../sim/raceSim';
import type { BikeId, ProfileState, RaceState, SimEvent, TrackId, UpgradeStat, WeaponId } from '../sim/types';

export interface ActiveControls {
  gas: boolean;
  left: boolean;
  right: boolean;
  brake: boolean;
  hitL: boolean;
  hitR: boolean;
  kick: boolean;
  nitro: boolean;
}

export interface FuryHudActions {
  onStartSoloRace: () => void;
  onReturnGarage: () => void;
  onPauseToggle: () => void;
  onToggleCamera: () => void;
  onToggleMute: () => void;
  onSelectOrBuyBike: (id: BikeId) => void;
  onSelectOrBuyWeapon: (id: WeaponId) => void;
  onSelectPaint: (idx: number) => void;
  onSelectOrBuyTrack: (id: TrackId) => void;
  onBuyUpgrade: (stat: UpgradeStat) => void;
  onSetPlayerName: (name: string) => void;
  onMpQuickMatch: () => void;
  onMpJoinRoom: (roomCode: string) => void;
  onMpStartRoomRace: () => void;
  onMpLeaveRoom: () => void;
  onUpdateSettings: (patch: Partial<ProfileState['settings']>) => void;
  onResetSave: () => void;
  onTouchControl: (ctrl: keyof ActiveControls, pressed: boolean) => void;
}

export class FuryHud {
  private mpTab: 'solo' | 'online' = 'solo';
  private roomInputVal = '';
  private settingsOpen = false;
  private confirmReset = false;
  private calloutText = '';
  private calloutSub = '';
  private calloutKind: 'normal' | 'ko' | 'cyan' = 'normal';
  private calloutTimer = 0;

  private speedLinesEl!: HTMLElement;
  private dmgFxEl!: HTMLElement;
  private uiLayerEl!: HTMLElement;
  private modalRootEl!: HTMLElement;
  private lastPhase = '';
  private lastGarageKey = '';
  private lastModalKey = '';
  private modalProfileRef: ProfileState | null = null;
  private modalRaceRef: RaceState | null = null;

  // Live race DOM refs
  private rankEl: HTMLElement | null = null;
  private distEl: HTMLElement | null = null;
  private progFillEl: HTMLElement | null = null;
  private progDotsEl: HTMLElement | null = null;
  private calloutEl: HTMLElement | null = null;
  private warnLEl: HTMLElement | null = null;
  private warnREl: HTMLElement | null = null;
  private hpFillEl: HTMLElement | null = null;
  private hpTextEl: HTMLElement | null = null;
  private nitroFillEl: HTMLElement | null = null;
  private nitroTextEl: HTMLElement | null = null;
  private weaponTextEl: HTMLElement | null = null;
  private koTextEl: HTMLElement | null = null;
  private speedEl: HTMLElement | null = null;
  private gearEl: HTMLElement | null = null;
  private rpmSegs: HTMLElement[] = [];
  private ctrlBtns: Partial<Record<keyof ActiveControls, HTMLButtonElement>> = {};
  private ctrlCamBtn: HTMLButtonElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly actions: FuryHudActions
  ) {
    this.root.innerHTML = `
      <div id="canvas-host"></div>
      <div class="fx-speedlines" id="fx-speedlines"></div>
      <div class="fx-damage" id="fx-damage"></div>
      <div class="ui-layer" id="ui-layer"></div>
      <div id="modal-root"></div>
    `;
    this.speedLinesEl = this.root.querySelector('#fx-speedlines')!;
    this.dmgFxEl = this.root.querySelector('#fx-damage')!;
    this.uiLayerEl = this.root.querySelector('#ui-layer')!;
    this.modalRootEl = this.root.querySelector('#modal-root')!;
    this.bindModalListeners();
  }

  private bindModalListeners(): void {
    this.modalRootEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!btn) return;
      switch (btn.id) {
        case 'p-resume':
          this.actions.onPauseToggle();
          break;
        case 'p-garage':
        case 'fin-garage':
          this.actions.onReturnGarage();
          break;
        case 'fin-again':
          this.actions.onStartSoloRace();
          break;
        case 's-reset':
          if (!this.confirmReset) {
            this.confirmReset = true;
            this.lastModalKey = '';
            if (this.modalProfileRef) this.renderModals(this.modalProfileRef, this.modalRaceRef ?? undefined);
          } else {
            this.actions.onResetSave();
            this.settingsOpen = false;
            this.confirmReset = false;
            this.lastModalKey = '';
            this.modalRootEl.innerHTML = '';
          }
          break;
        case 's-done':
          this.settingsOpen = false;
          this.confirmReset = false;
          this.lastModalKey = '';
          this.modalRootEl.innerHTML = '';
          break;
      }
    });

    this.modalRootEl.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      if (inp.id === 's-master') this.actions.onUpdateSettings({ masterVol: Number(inp.value) });
      else if (inp.id === 's-eng') this.actions.onUpdateSettings({ engineVol: Number(inp.value) });
      else if (inp.id === 's-sfx') this.actions.onUpdateSettings({ sfxVol: Number(inp.value) });
      else if (inp.id === 's-shake') this.actions.onUpdateSettings({ shakeStrength: Number(inp.value) });
    });

    this.modalRootEl.addEventListener('change', (e) => {
      const inp = e.target as HTMLInputElement;
      if (inp.id === 's-flash') this.actions.onUpdateSettings({ reduceFlash: inp.checked });
    });
  }

  public getCanvasHost(): HTMLElement {
    return this.root.querySelector('#canvas-host')!;
  }

  public showCallout(text: string, sub = '', kind: 'normal' | 'ko' | 'cyan' = 'normal', dur = 1.2): void {
    this.calloutText = text;
    this.calloutSub = sub;
    this.calloutKind = kind;
    this.calloutTimer = dur;
  }

  public handleEvents(events: SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'countdownTick') {
        this.showCallout(String(ev.value), 'GET READY TO BRAWL', 'normal', 0.9);
      } else if (ev.type === 'raceGo') {
        this.showCallout('GO!!', 'WRECK THE PACK!', 'ko', 1.1);
      } else if (ev.type === 'meleeHit' && ev.isLocalAttacker) {
        const w = getWeaponDef(ev.weaponId);
        this.showCallout(ev.kind === 'kick' ? 'BOOT SHOVE!' : `${w.name.toUpperCase()} HIT!`, `-${ev.damage} HP`, 'normal', 0.85);
      } else if (ev.type === 'knockout' && ev.isLocalAttacker) {
        this.showCallout(
          ev.isRevenge ? `☠ REVENGE KO! ${ev.targetName.toUpperCase()}` : `KNOCKOUT! ${ev.targetName.toUpperCase()}`,
          ev.isRevenge ? '+$700 VENDETTA · FULL NITRO!' : '+$350 BOUNTY · +NITRO',
          'ko',
          1.8
        );
      } else if (ev.type === 'weaponStolen' && ev.isLocalThief) {
        this.showCallout('WEAPON STOLEN!', getWeaponDef(ev.weaponId).name.toUpperCase(), 'cyan', 1.7);
      } else if (ev.type === 'rampJump' && ev.isLocal) {
        this.showCallout('AIRTIME STUNT!', '+35% NITRO · JUMP CARS!', 'cyan', 1.25);
      } else if (ev.type === 'cratePickup' && ev.isLocal) {
        this.showCallout(`CRATE: ${getWeaponDef(ev.weaponId).name.toUpperCase()}!`, '+25 ARMOR HP RESTORED', 'cyan', 1.55);
      } else if (ev.type === 'boostPad' && ev.isLocal) {
        this.showCallout('NITRO SURGE!', '+40% NITRO · +30 KM/H', 'cyan', 1.15);
      } else if (ev.type === 'oilSlip' && ev.isLocal) {
        this.showCallout('OIL SLICK!', 'HOLD STEERING STEADY!', 'normal', 1.1);
      } else if (ev.type === 'barrelBoom') {
        if (ev.isLocal) this.showCallout('BARREL DETONATION!', 'WATCH FOR HAZARD BARRELS!', 'ko', 1.55);
      } else if (ev.type === 'crash' && ev.isLocal) {
        this.showCallout('WRECKED!', 'Recovering bike...', 'ko', 1.5);
      }
    }
  }

  public update(
    race: RaceState,
    profile: ProfileState,
    mpState: MultiplayerUiState,
    muted: boolean,
    dt: number,
    activeControls?: ActiveControls
  ): void {
    if (this.calloutTimer > 0) {
      this.calloutTimer = Math.max(0, this.calloutTimer - dt);
      if (this.calloutTimer === 0) this.calloutText = '';
    }

    const local = getLocalRacer(race);
    if (race.phase === 'racing' && !profile.settings.reduceFlash) {
      const a = Math.max(0, Math.min(0.9, (local.speedKmh - 175) / 145));
      this.speedLinesEl.style.opacity = local.nitroActive ? '0.94' : a.toFixed(2);
      this.speedLinesEl.classList.toggle('nitro', local.nitroActive);
      this.dmgFxEl.style.opacity = local.hitFlashTimer > 0 ? '0.85' : '0';
    } else {
      this.speedLinesEl.style.opacity = '0';
      this.dmgFxEl.style.opacity = '0';
    }

    if (race.phase === 'garage') {
      const gKey = JSON.stringify([
        profile.cash,
        profile.wins,
        profile.selectedBike,
        profile.ownedBikes,
        profile.selectedWeapon,
        profile.ownedWeapons,
        profile.selectedPaint,
        profile.selectedTrack,
        profile.ownedTracks,
        profile.upgrades[profile.selectedBike],
        this.mpTab,
        mpState.status,
        mpState.roomCode,
        mpState.hostId,
        mpState.players.map((p) => `${p.id}:${p.name}`),
        mpState.errorMsg,
        muted,
      ]);
      if (this.lastPhase !== 'garage' || gKey !== this.lastGarageKey) {
        this.lastPhase = 'garage';
        this.lastGarageKey = gKey;
        this.renderGarage(profile, mpState, muted);
      }
      this.renderModals(profile, race);
      return;
    }

    if (race.phase === 'countdown' || race.phase === 'racing' || race.phase === 'paused') {
      if (this.lastPhase !== 'race') {
        this.lastPhase = 'race';
        this.renderRaceShell(profile, muted);
      }
      this.updateRaceTelemetry(race, activeControls);
      this.renderModals(profile, race);
      return;
    }

    if (race.phase === 'finished') {
      if (this.lastPhase !== 'finished') {
        this.lastPhase = 'finished';
        this.uiLayerEl.innerHTML = '';
        this.lastGarageKey = '';
      }
      this.renderModals(profile, race);
    }
  }

  private renderGarage(profile: ProfileState, mp: MultiplayerUiState, muted: boolean): void {
    const up = profile.upgrades[profile.selectedBike];
    const bike = getBikeDef(profile.selectedBike);
    const spdPct = Math.min(100, bike.statBars.speed + up.engine * 4);
    const hndPct = Math.min(100, bike.statBars.handling + up.handling * 4);
    const armPct = Math.min(100, bike.statBars.armor + up.armor * 4);
    const isHost = mp.playerId !== null && mp.playerId === mp.hostId;

    this.uiLayerEl.innerHTML = `
      <div class="garage-shell">
        <div class="top-bar">
          <div>
            <h1 class="brand-title">ROAD <span>FURY</span></h1>
            <div class="brand-sub">Photorealistic 3D Highway Combat · Solo CPU Pack & Online Multiplayer</div>
          </div>
          <div class="hud-actions">
            <div class="cash-pill">${formatCash(profile.cash)} · 🏆 ${profile.wins}</div>
            <button class="icon-btn" id="btn-mute" type="button">${muted ? '🔇' : '🔊'}</button>
            <button class="icon-btn" id="btn-settings" type="button">⚙</button>
          </div>
        </div>

        <div class="garage-mid">
          <div class="mp-card interactive">
            <div class="mp-tabs">
              <button class="pill-btn ${this.mpTab === 'solo' ? 'active' : ''}" id="tab-solo" type="button">SOLO (vs 9 CPU)</button>
              <button class="pill-btn ${this.mpTab === 'online' ? 'active' : ''}" id="tab-online" type="button">ONLINE MP</button>
            </div>
            ${
              this.mpTab === 'solo'
                ? `<div style="font-size:0.76rem;color:var(--ink-muted);line-height:1.4">
                     Race 9 aggressive CPU bikers across wide curved highways. Swing weapons (<b>Q/E</b>) or boot-kick (<b>F</b>) rivals off their bikes!
                   </div>`
                : mp.status === 'lobby' && mp.roomCode
                  ? `
                    <div class="mp-badge">ROOM: ${mp.roomCode} (${mp.players.length}/10 Humans · CPU Fill)</div>
                    <div class="mp-roster">
                      ${mp.players
                        .map(
                          (p) =>
                            `<div class="mp-player-row"><span>${p.name}${p.id === mp.hostId ? ' (Host)' : ''}</span><span>${getBikeDef(p.bikeId).name}</span></div>`
                        )
                        .join('')}
                    </div>
                    <div class="mp-row">
                      ${isHost ? `<button class="pill-btn active" id="mp-start" type="button" style="flex:1">START ONLINE RACE</button>` : `<span style="font-size:0.74rem;color:var(--ink-muted)">Waiting for host to start...</span>`}
                      <button class="pill-btn" id="mp-leave" type="button">Leave</button>
                    </div>
                  `
                  : `
                    <div class="mp-row">
                      <input class="mp-input" id="mp-name" maxlength="14" value="${profile.playerName}" placeholder="Your callsign" />
                      <button class="pill-btn cyan" id="mp-quick" type="button">${mp.status === 'connecting' ? 'Joining...' : 'Quick Match'}</button>
                    </div>
                    <div class="mp-row">
                      <input class="mp-input" id="mp-code" maxlength="12" value="${this.roomInputVal}" placeholder="Room code (e.g. FURY-101)" />
                      <button class="pill-btn" id="mp-join" type="button">Join / Create</button>
                    </div>
                    ${mp.errorMsg ? `<div class="mp-err">${mp.errorMsg}</div>` : ''}
                  `
            }
          </div>
        </div>

        <div class="garage-deck">
          <div class="deck-panel interactive">
            <div class="bike-strip">
              ${BIKE_DEFS.map((b) => {
                const owned = profile.ownedBikes.includes(b.id);
                const active = profile.selectedBike === b.id;
                return `
                  <button class="chip-btn ${active ? 'active' : ''}" data-bike="${b.id}" type="button">
                    <span class="chip-name">${b.name}</span>
                    <span class="chip-sub">${owned ? (active ? 'Equipped' : 'Owned') : formatCash(b.price)}</span>
                  </button>
                `;
              }).join('')}
            </div>
            <div class="paint-row">
              <div class="swatches">
                ${PAINT_DEFS.map(
                  (p, idx) => `<button class="swatch-btn ${profile.selectedPaint === idx ? 'active' : ''}" data-paint="${idx}" style="background:${p.hex}" title="${p.name}" type="button"></button>`
                ).join('')}
              </div>
              <div class="stat-bars-mini">
                <div class="sb-row"><span>SPD</span><div class="sb-track"><div class="sb-fill" style="width:${spdPct}%"></div></div></div>
                <div class="sb-row"><span>HND</span><div class="sb-track"><div class="sb-fill hnd" style="width:${hndPct}%"></div></div></div>
                <div class="sb-row"><span>ARM</span><div class="sb-track"><div class="sb-fill arm" style="width:${armPct}%"></div></div></div>
              </div>
            </div>
            <div class="upg-grid">
              ${(['engine', 'handling', 'armor', 'nitro'] as UpgradeStat[])
                .map((st) => {
                  const m = UPGRADE_META[st];
                  const lvl = up[st];
                  const maxed = lvl >= m.maxLevel;
                  const cost = getUpgradeCost(st, lvl);
                  const canBuy = !maxed && profile.cash >= cost;
                  return `
                    <button class="upg-btn ${canBuy ? 'can-buy' : ''}" data-upg="${st}" type="button" ${canBuy ? '' : 'disabled'}>
                      <strong>${m.label} ${lvl}/${m.maxLevel}</strong>
                      <span>${maxed ? 'MAX' : formatCash(cost)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="deck-panel interactive">
            <div class="deck-label"><span>Melee Weapon</span><span>${getWeaponDef(profile.selectedWeapon).damage} DMG</span></div>
            <div class="weapon-strip">
              ${WEAPON_DEFS.map((w) => {
                const owned = profile.ownedWeapons.includes(w.id);
                const active = profile.selectedWeapon === w.id;
                return `
                  <button class="chip-btn ${active ? 'active' : ''}" data-weapon="${w.id}" type="button">
                    <span class="chip-name">${w.name}</span>
                    <span class="chip-sub">${owned ? (active ? 'Equipped' : 'Owned') : formatCash(w.price)}</span>
                  </button>
                `;
              }).join('')}
            </div>
            <div class="deck-label"><span>Race Circuit</span><span>HDRI + Curved Hills</span></div>
            <div class="track-strip">
              ${TRACK_DEFS.map((t) => {
                const owned = profile.ownedTracks.includes(t.id);
                const active = profile.selectedTrack === t.id;
                return `
                  <button class="chip-btn ${active ? 'active' : ''}" data-track="${t.id}" type="button">
                    <span class="chip-name">${t.name}</span>
                    <span class="chip-sub">${owned ? `${(t.lengthM / 1000).toFixed(1)} km` : formatCash(t.price)}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <div class="ride-cta-box interactive">
            <button class="ride-btn" id="btn-race" type="button">RACE</button>
            <div class="controls-hint">W/A/S/D Drive · Q/E Hit L/R · F Kick · Shift Nitro · C Cam</div>
          </div>
        </div>
      </div>
    `;

    this.uiLayerEl.querySelector('#btn-race')?.addEventListener('click', () => this.actions.onStartSoloRace());
    this.uiLayerEl.querySelector('#btn-mute')?.addEventListener('click', () => this.actions.onToggleMute());
    this.uiLayerEl.querySelector('#btn-settings')?.addEventListener('click', () => {
      this.settingsOpen = true;
      this.confirmReset = false;
      this.renderModals(profile);
    });
    this.uiLayerEl.querySelector('#tab-solo')?.addEventListener('click', () => {
      this.mpTab = 'solo';
      this.lastGarageKey = '';
    });
    this.uiLayerEl.querySelector('#tab-online')?.addEventListener('click', () => {
      this.mpTab = 'online';
      this.lastGarageKey = '';
    });
    this.uiLayerEl.querySelector<HTMLInputElement>('#mp-name')?.addEventListener('change', (e) => {
      this.actions.onSetPlayerName((e.target as HTMLInputElement).value.trim() || 'Rider');
    });
    this.uiLayerEl.querySelector<HTMLInputElement>('#mp-code')?.addEventListener('input', (e) => {
      this.roomInputVal = (e.target as HTMLInputElement).value;
    });
    this.uiLayerEl.querySelector('#mp-quick')?.addEventListener('click', () => this.actions.onMpQuickMatch());
    this.uiLayerEl.querySelector('#mp-join')?.addEventListener('click', () => this.actions.onMpJoinRoom(this.roomInputVal));
    this.uiLayerEl.querySelector('#mp-start')?.addEventListener('click', () => this.actions.onMpStartRoomRace());
    this.uiLayerEl.querySelector('#mp-leave')?.addEventListener('click', () => this.actions.onMpLeaveRoom());

    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-bike]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onSelectOrBuyBike(b.dataset.bike as BikeId))
    );
    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-weapon]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onSelectOrBuyWeapon(b.dataset.weapon as WeaponId))
    );
    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-paint]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onSelectPaint(Number(b.dataset.paint)))
    );
    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-track]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onSelectOrBuyTrack(b.dataset.track as TrackId))
    );
    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-upg]').forEach((b) =>
      b.addEventListener('click', () => this.actions.onBuyUpgrade(b.dataset.upg as UpgradeStat))
    );
  }

  private renderRaceShell(profile: ProfileState, muted: boolean): void {
    this.uiLayerEl.innerHTML = `
      <div class="race-shell">
        <div class="top-bar">
          <div class="rank-cluster">
            <div class="rank-row">
              <span class="rank-big" id="r-rank">10th</span>
              <span class="rank-total">/ 10</span>
              <span class="rank-total" id="r-dist" style="margin-left:8px;color:#cbd5e1">0.0 / 4.2 km</span>
            </div>
            <div class="stage-progress-bar">
              <div class="stage-progress-fill" id="r-prog-fill" style="width:0%"></div>
              <div id="r-prog-dots"></div>
            </div>
          </div>
          <div class="hud-actions">
            <button class="icon-btn cam-btn" id="btn-cam" type="button">${profile.cameraMode === 'helmet' ? 'HELMET' : 'CHASE'} (C)</button>
            <button class="icon-btn" id="btn-mute" type="button">${muted ? '🔇' : '🔊'}</button>
            <button class="icon-btn" id="btn-pause" type="button">⏸</button>
          </div>
        </div>

        <div class="callout-center" id="r-callout"></div>
        <div class="incoming-warn left" id="r-warn-l">◀ INCOMING HIT!</div>
        <div class="incoming-warn right" id="r-warn-r">INCOMING HIT! ▶</div>

        <div class="left-controls-rail interactive" aria-label="Race & combat controls">
          <button class="ctrl-btn gas" data-ctrl="gas" type="button"><span class="ctrl-ico">▲</span><span class="ctrl-lbl">GAS</span><span class="ctrl-key">W</span></button>
          <button class="ctrl-btn" data-ctrl="left" type="button"><span class="ctrl-ico">◄</span><span class="ctrl-lbl">LEFT</span><span class="ctrl-key">A</span></button>
          <button class="ctrl-btn" data-ctrl="right" type="button"><span class="ctrl-ico">►</span><span class="ctrl-lbl">RIGHT</span><span class="ctrl-key">D</span></button>
          <button class="ctrl-btn" data-ctrl="brake" type="button"><span class="ctrl-ico">▼</span><span class="ctrl-lbl">BRAKE</span><span class="ctrl-key">S</span></button>
          <button class="ctrl-btn hit" data-ctrl="hitL" type="button"><span class="ctrl-ico">🥊</span><span class="ctrl-lbl">HIT L</span><span class="ctrl-key">Q</span></button>
          <button class="ctrl-btn hit" data-ctrl="hitR" type="button"><span class="ctrl-ico">🏏</span><span class="ctrl-lbl">HIT R</span><span class="ctrl-key">E</span></button>
          <button class="ctrl-btn kick" data-ctrl="kick" type="button"><span class="ctrl-ico">🥾</span><span class="ctrl-lbl">KICK</span><span class="ctrl-key">F</span></button>
          <button class="ctrl-btn nitro" data-ctrl="nitro" type="button"><span class="ctrl-ico">⚡</span><span class="ctrl-lbl">NITRO</span><span class="ctrl-key">SHF</span></button>
          <button class="ctrl-btn" id="ctrl-cam" type="button"><span class="ctrl-ico">🎥</span><span class="ctrl-lbl">${profile.cameraMode === 'helmet' ? 'FPV' : 'CAM'}</span><span class="ctrl-key">C</span></button>
        </div>

        <div class="bottom-telemetry">
          <div class="status-box">
            <div class="bar-head"><span>ARMOR HP</span><span id="r-hp-txt">100%</span></div>
            <div class="bar-track"><div class="hp-fill" id="r-hp-fill" style="width:100%"></div></div>
            <div class="bar-head" style="color:var(--nitro-cyan)"><span>NITRO</span><span id="r-nitro-txt">50%</span></div>
            <div class="bar-track"><div class="nitro-fill" id="r-nitro-fill" style="width:50%"></div></div>
            <div class="weapon-pill"><span id="r-weapon">Knuckles</span><span id="r-kos">KOs: 0</span></div>
          </div>

          <div class="speedo-box">
            <div class="speedo-row">
              <span class="gear-badge" id="r-gear">G1</span>
              <span class="speed-num" id="r-speed">0</span>
              <span class="speed-unit">KM/H</span>
            </div>
            <div class="rpm-bar" id="r-rpm">${Array.from({ length: 12 }, () => `<span class="rpm-seg"></span>`).join('')}</div>
          </div>
        </div>
      </div>
    `;

    this.rankEl = this.uiLayerEl.querySelector('#r-rank');
    this.distEl = this.uiLayerEl.querySelector('#r-dist');
    this.progFillEl = this.uiLayerEl.querySelector('#r-prog-fill');
    this.progDotsEl = this.uiLayerEl.querySelector('#r-prog-dots');
    this.calloutEl = this.uiLayerEl.querySelector('#r-callout');
    this.warnLEl = this.uiLayerEl.querySelector('#r-warn-l');
    this.warnREl = this.uiLayerEl.querySelector('#r-warn-r');
    this.hpFillEl = this.uiLayerEl.querySelector('#r-hp-fill');
    this.hpTextEl = this.uiLayerEl.querySelector('#r-hp-txt');
    this.nitroFillEl = this.uiLayerEl.querySelector('#r-nitro-fill');
    this.nitroTextEl = this.uiLayerEl.querySelector('#r-nitro-txt');
    this.weaponTextEl = this.uiLayerEl.querySelector('#r-weapon');
    this.koTextEl = this.uiLayerEl.querySelector('#r-kos');
    this.speedEl = this.uiLayerEl.querySelector('#r-speed');
    this.gearEl = this.uiLayerEl.querySelector('#r-gear');
    this.rpmSegs = Array.from(this.uiLayerEl.querySelectorAll('#r-rpm .rpm-seg'));

    this.uiLayerEl.querySelector('#btn-cam')?.addEventListener('click', () => this.actions.onToggleCamera());
    this.uiLayerEl.querySelector('#btn-mute')?.addEventListener('click', () => this.actions.onToggleMute());
    this.uiLayerEl.querySelector('#btn-pause')?.addEventListener('click', () => this.actions.onPauseToggle());

    this.ctrlBtns = {};
    this.uiLayerEl.querySelectorAll<HTMLButtonElement>('[data-ctrl]').forEach((btn) => {
      const k = btn.dataset.ctrl as keyof ActiveControls;
      this.ctrlBtns[k] = btn;
      const down = (e: PointerEvent) => {
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        this.actions.onTouchControl(k, true);
      };
      const up = (e: Event) => {
        e.preventDefault();
        this.actions.onTouchControl(k, false);
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
    });
    this.ctrlCamBtn = this.uiLayerEl.querySelector('#ctrl-cam');
    this.ctrlCamBtn?.addEventListener('click', () => this.actions.onToggleCamera());
  }

  private updateRaceTelemetry(race: RaceState, activeControls?: ActiveControls): void {
    const local = getLocalRacer(race);
    if (this.rankEl) this.rankEl.textContent = formatOrdinal(local.rank);
    if (this.distEl) {
      this.distEl.textContent = `${(local.s / 1000).toFixed(2)} / ${(race.trackLengthM / 1000).toFixed(1)} km`;
    }
    const pct = Math.max(0, Math.min(100, (local.s / Math.max(1, race.trackLengthM)) * 100));
    if (this.progFillEl) this.progFillEl.style.width = `${pct.toFixed(1)}%`;
    if (this.progDotsEl) {
      this.progDotsEl.innerHTML = race.racers
        .map((r) => {
          const p = Math.max(0, Math.min(100, (r.s / Math.max(1, race.trackLengthM)) * 100));
          const cls = r.isLocal ? 'local' : r.isHuman ? 'human' : '';
          return `<span class="stage-dot ${cls}" style="left:${p.toFixed(1)}%"></span>`;
        })
        .join('');
    }

    if (this.calloutEl) {
      this.calloutEl.innerHTML = this.calloutText
        ? `<div class="callout-badge ${this.calloutKind === 'ko' ? 'ko' : this.calloutKind === 'cyan' ? 'cyan' : ''}">${this.calloutText}</div>${this.calloutSub ? `<div class="callout-sub">${this.calloutSub}</div>` : ''}`
        : '';
    }
    if (this.warnLEl) this.warnLEl.style.display = race.incomingWarningSide === -1 ? 'block' : 'none';
    if (this.warnREl) this.warnREl.style.display = race.incomingWarningSide === 1 ? 'block' : 'none';

    const hpPct = Math.round((local.hp / Math.max(1, local.maxHp)) * 100);
    if (this.hpFillEl && this.hpTextEl) {
      this.hpFillEl.style.width = `${hpPct}%`;
      this.hpFillEl.classList.toggle('low', hpPct < 30);
      this.hpTextEl.textContent = `${hpPct}%`;
    }
    if (this.nitroFillEl && this.nitroTextEl) {
      const n = Math.round(local.nitro);
      this.nitroFillEl.style.width = `${n}%`;
      this.nitroTextEl.textContent = `${n}%`;
    }
    if (this.weaponTextEl) this.weaponTextEl.textContent = getWeaponDef(local.weaponId).name;
    if (this.koTextEl) this.koTextEl.textContent = `KOs: ${local.knockouts}`;
    if (this.speedEl) this.speedEl.textContent = String(Math.round(local.speedKmh));
    if (this.gearEl) this.gearEl.textContent = `G${local.gear}`;

    const lit = Math.round(local.rpm01 * this.rpmSegs.length);
    this.rpmSegs.forEach((seg, i) => {
      seg.className = 'rpm-seg';
      if (i < lit) seg.classList.add(i >= 9 ? 'red' : i >= 6 ? 'mid' : 'on');
    });

    if (activeControls) {
      (Object.keys(activeControls) as Array<keyof ActiveControls>).forEach((k) => {
        this.ctrlBtns[k]?.classList.toggle('pressed', activeControls[k]);
      });
    }
  }

  public syncCameraLabel(camMode: 'chase' | 'helmet'): void {
    const btn = this.uiLayerEl.querySelector('#btn-cam');
    if (btn) btn.textContent = `${camMode === 'helmet' ? 'HELMET' : 'CHASE'} (C)`;
    const lbl = this.ctrlCamBtn?.querySelector('.ctrl-lbl');
    if (lbl) lbl.textContent = camMode === 'helmet' ? 'FPV' : 'CAM';
  }

  public syncMuteLabel(muted: boolean): void {
    const btn = this.uiLayerEl.querySelector('#btn-mute');
    if (btn) btn.textContent = muted ? '🔇' : '🔊';
  }

  private renderModals(profile: ProfileState, race?: RaceState): void {
    this.modalProfileRef = profile;
    this.modalRaceRef = race ?? null;

    if (race?.phase === 'paused') {
      const key = 'paused';
      if (this.lastModalKey === key) return;
      this.lastModalKey = key;
      this.modalRootEl.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 class="modal-title">RACE PAUSED</h2>
            <div class="btn-row">
              <button class="btn-secondary" id="p-garage" type="button">Garage</button>
              <button class="btn-primary" id="p-resume" type="button">Resume</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (race?.phase === 'finished') {
      const local = getLocalRacer(race);
      const key = `fin:${local.rank}:${race.cashAwarded}:${local.knockouts}`;
      if (this.lastModalKey === key) return;
      this.lastModalKey = key;
      const sorted = [...race.racers].sort((a, b) => a.rank - b.rank);
      this.modalRootEl.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 class="modal-title">${local.rank === 1 ? '🏆 VICTORY! 1ST PLACE' : `FINISHED ${formatOrdinal(local.rank).toUpperCase()}`}</h2>
            <div class="standings-list">
              ${sorted
                .map(
                  (r) => `
                  <div class="st-row ${r.isLocal ? 'me' : r.isHuman ? 'human' : ''}">
                    <span>${formatOrdinal(r.rank)}</span>
                    <span>${r.name}${r.isHuman && !r.isLocal ? ' [MP]' : ''}</span>
                    <span>${r.knockouts} KO</span>
                    <span>${r.finished ? `${r.finishTimeSec.toFixed(1)}s` : `${(r.s / 1000).toFixed(1)} km`}</span>
                  </div>
                `
                )
                .join('')}
            </div>
            <div class="total-banner">
              <span>Podium ${formatCash(race.podiumPrize)} + KO ${formatCash(race.koBonus)}</span>
              <span>+${formatCash(race.cashAwarded)}</span>
            </div>
            <div class="btn-row">
              <button class="btn-secondary" id="fin-garage" type="button">Garage</button>
              <button class="btn-primary" id="fin-again" type="button">Race Again</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.settingsOpen) {
      const key = `settings:${this.confirmReset}`;
      if (this.lastModalKey === key) return;
      this.lastModalKey = key;
      const s = profile.settings;
      this.modalRootEl.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card">
            <h2 class="modal-title">SETTINGS</h2>
            <label class="setting-row"><span>Master volume</span><input id="s-master" type="range" min="0" max="1" step="0.05" value="${s.masterVol}"/></label>
            <label class="setting-row"><span>Engine volume</span><input id="s-eng" type="range" min="0" max="1" step="0.05" value="${s.engineVol}"/></label>
            <label class="setting-row"><span>SFX volume</span><input id="s-sfx" type="range" min="0" max="1" step="0.05" value="${s.sfxVol}"/></label>
            <label class="setting-row"><span>Camera shake</span><input id="s-shake" type="range" min="0" max="1" step="0.05" value="${s.shakeStrength}"/></label>
            <label class="setting-row"><span>Reduce flashes</span><input id="s-flash" type="checkbox" ${s.reduceFlash ? 'checked' : ''}/></label>
            <div class="btn-row">
              <button class="btn-secondary" id="s-reset" type="button">${this.confirmReset ? 'Confirm Reset' : 'Reset Save'}</button>
              <button class="btn-primary" id="s-done" type="button">Done</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    if (this.lastModalKey !== '') {
      this.lastModalKey = '';
      this.modalRootEl.innerHTML = '';
    }
  }
}
