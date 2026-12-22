import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { PAINT_DEFS, getTrackDef } from '../sim/catalog';
import { getLocalRacer } from '../sim/raceSim';
import { sampleRelativeTrack } from '../sim/trackSpline';
import type { CameraMode, FeatureKind, RaceState, RacerState, SimEvent, TrackId, TrafficKind } from '../sim/types';
import { buildCurvedHighwayWorld, type CurvedHighwayWorld } from './curvedWorldBuilder';
import { ModelLibrary } from './modelLibrary';
import {
  BIKE_RIDER_POSES,
  createCivilianRig,
  createRacerMeshRig,
  solveArmIK,
  syncRigWeapon,
  type CivilianMeshRig,
  type RacerMeshRig,
} from './racerRigFactory';
import { createGlowSpriteTexture } from './textures';

interface PooledSpark {
  mesh: THREE.Sprite;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  active: boolean;
}

interface FeatureRig {
  root: THREE.Group;
  kind: FeatureKind;
  spinTarget?: THREE.Object3D;
  barrelSlot?: THREE.Group;
  barrelFallback?: THREE.Mesh;
  barrelLoaded?: boolean;
}

function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

function createChevronTexture(primaryHex: string, bgHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 256, 512);
  ctx.fillStyle = primaryHex;
  for (let y = 24; y < 512; y += 92) {
    ctx.beginPath();
    ctx.moveTo(26, y + 54);
    ctx.lineTo(128, y);
    ctx.lineTo(230, y + 54);
    ctx.lineTo(230, y + 80);
    ctx.lineTo(128, y + 26);
    ctx.lineTo(26, y + 80);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Orient each Poly Haven pure-sky HDRI so the glowing sun/sunset disc shines ahead down the highway!
const HDRI_YAW_RAD: Record<TrackId, number> = {
  pacific_coast: 0.72, // evening_road_01_puresky golden sunset over Pacific coast
  alpine_ridge: 1.25,  // hausdorf_clear_sky crisp sunlight ahead
  redline_dusk: -0.65, // industrial_sunset_02_puresky fiery twilight horizon ahead
};

export class RoadFuryRenderer {
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private hdrLoader = new HDRLoader();
  private hdrCache = new Map<string, THREE.DataTexture>();
  private world: CurvedHighwayWorld;
  private activeTrackId: TrackId = 'pacific_coast';
  private modelLib = new ModelLibrary();

  private racerRigs = new Map<string, RacerMeshRig>();
  private activeTraffic = new Map<number, CivilianMeshRig>();
  private spareTraffic: Record<TrafficKind, CivilianMeshRig[]> = {
    sedan: [],
    coupe: [],
    suv: [],
    police: [],
  };
  private activeFeatures = new Map<number, FeatureRig>();
  private spareFeatures: Record<FeatureKind, FeatureRig[]> = {
    ramp: [],
    crate: [],
    boost: [],
    oil: [],
    barrel: [],
  };

  private rampTex: THREE.CanvasTexture;
  private boostTex: THREE.CanvasTexture;
  private sparks: PooledSpark[] = [];
  private glowTex: THREE.CanvasTexture;
  private resizeObserver: ResizeObserver;

  private trauma = 0;
  private shakeClock = 0;
  private garageOrbitAngle = 0.72;
  private camX = 0;
  private camY = 2.35;
  private camZ = 5.6;
  private camRoll = 0;
  private camFov = 64;

  // Scratch vectors for zero-GC 2-bone Arm IK
  private _sL = new THREE.Vector3();
  private _sR = new THREE.Vector3();
  private _gL = new THREE.Vector3();
  private _gR = new THREE.Vector3();

  constructor(private readonly container: HTMLElement) {
    const w = Math.max(1, container.clientWidth || 1280);
    const h = Math.max(1, container.clientHeight || 720);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setSize(w, h);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, w / h, 0.12, 420);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // High bloom threshold (2.4) so ONLY true glowing emissives (nitro, sirens, sparks, boost pads) bloom — never the sky or helmets!
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.14, 0.28, 2.4);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.rampTex = createChevronTexture('#ffae00', '#232833');
    this.boostTex = createChevronTexture('#00f0ff', '#072235');

    const initTrack = getTrackDef('pacific_coast');
    this.world = buildCurvedHighwayWorld(initTrack);
    this.scene.add(this.world.group);
    this.applyTrackAtmosphere(initTrack.id);

    // Preload all bikes, sparse traffic vehicles & real Poly Haven photogrammetry environment GLBs
    (['street400', 'chopper', 'apexR6', 'viperH2', 'phantomGT', 'akiraX'] as const).forEach((b) => {
      void this.modelLib.load(b);
    });
    (['sedan', 'coupe', 'suv', 'police'] as TrafficKind[]).forEach((k) => {
      void this.modelLib.load(k).then((tpl) => {
        if (!tpl) return;
        for (const rig of this.activeTraffic.values()) {
          if (rig.kind === k) this.attachCivilianGlb(rig);
        }
      });
    });
    (['island_tree', 'fir_tree', 'coast_rock', 'boulder', 'barrier', 'barrel', 'streetlight'] as const).forEach((p) => {
      void this.modelLib.load(p).then((tpl) => {
        if (!tpl) return;
        this.world.attachGlbProps(this.modelLib);
        if (p === 'barrel') {
          for (const rig of this.activeFeatures.values()) {
            if (rig.kind === 'barrel') this.attachBarrelGlb(rig);
          }
        }
      });
    });

    // Reusable additive combat, explosion & crash spark pool
    this.glowTex = createGlowSpriteTexture();
    for (let i = 0; i < 110; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.glowTex,
        color: 0xffaa33,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      this.scene.add(sp);
      this.sparks.push({ mesh: sp, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, active: false });
    }

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  public resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
  }

  private applyTrackAtmosphere(trackId: TrackId): void {
    const def = getTrackDef(trackId);
    this.scene.fog = new THREE.FogExp2(def.fogColor, def.fogDensity);
    this.renderer.toneMappingExposure = def.exposure;
    this.scene.environmentIntensity = def.envIntensity;
    this.scene.backgroundIntensity = trackId === 'redline_dusk' ? 0.92 : 0.82;
    const yaw = HDRI_YAW_RAD[trackId] ?? 0;
    this.scene.backgroundRotation.set(0, yaw, 0);
    this.scene.environmentRotation.set(0, yaw, 0);

    const cached = this.hdrCache.get(def.hdriFile);
    if (cached) {
      this.scene.environment = cached;
      this.scene.background = cached;
      this.scene.backgroundBlurriness = 0.02;
      return;
    }

    this.scene.background = new THREE.Color(def.fogColor);
    this.hdrLoader.load(
      def.hdriFile,
      (hdr) => {
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        this.hdrCache.set(def.hdriFile, hdr);
        if (this.activeTrackId === trackId) {
          this.scene.environment = hdr;
          this.scene.background = hdr;
          this.scene.backgroundBlurriness = 0.02;
        }
      },
      undefined,
      () => {
        // Fallback already active
      }
    );
  }

  public setTrack(trackId: TrackId): void {
    if (trackId === this.activeTrackId) return;
    this.activeTrackId = trackId;
    this.scene.remove(this.world.group);
    this.world.dispose();
    const def = getTrackDef(trackId);
    this.world = buildCurvedHighwayWorld(def);
    this.world.attachGlbProps(this.modelLib);
    this.scene.add(this.world.group);
    this.applyTrackAtmosphere(trackId);
  }

  public handleEvents(events: SimEvent[], race: RaceState): void {
    const local = getLocalRacer(race);
    for (const ev of events) {
      if (ev.type === 'meleeHit') {
        const target = race.racers.find((r) => r.id === ev.targetId);
        if (target) {
          const relForward = target.s - local.s;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          const col = ev.weaponId === 'baton' ? 0x00e5ff : 0xffbe33;
          this.emitSparks(sp.offsetX + target.x, sp.offsetY + target.airHeightY + 1.05, -relForward, 22, col);
        }
        if (ev.isLocalAttacker || ev.isLocalTarget) {
          this.trauma = Math.min(1, this.trauma + 0.58);
        }
      } else if (ev.type === 'knockout') {
        const target = race.racers.find((r) => r.id === ev.targetId);
        if (target) {
          const relForward = target.s - local.s;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          this.emitSparks(
            sp.offsetX + target.x,
            sp.offsetY + 0.9,
            -relForward,
            ev.isRevenge ? 48 : 34,
            ev.isRevenge ? 0xff2244 : 0xff5511
          );
        }
        if (ev.isLocalAttacker) this.trauma = Math.min(1, this.trauma + (ev.isRevenge ? 1.0 : 0.85));
      } else if (ev.type === 'crash') {
        const crashed = race.racers.find((r) => r.id === ev.racerId);
        if (crashed) {
          const relForward = crashed.s - local.s;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          this.emitSparks(sp.offsetX + crashed.x, sp.offsetY + 0.5, -relForward, 32, 0xff6b00);
        }
        if (ev.isLocal) this.trauma = 1.0;
      } else if (ev.type === 'barrelBoom') {
        const relForward = ev.s - local.s;
        const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
        this.emitSparks(sp.offsetX + ev.x, sp.offsetY + 0.9, -relForward, 50, 0xff3b00);
        if (ev.isLocal || Math.abs(relForward) < 25) this.trauma = Math.min(1, this.trauma + 0.82);
      } else if (ev.type === 'rampJump') {
        const jumper = race.racers.find((r) => r.id === ev.racerId);
        if (jumper) {
          const relForward = jumper.s - local.s;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          this.emitSparks(sp.offsetX + jumper.x, sp.offsetY + 0.6, -relForward, 18, 0xffcc22);
        }
        if (ev.isLocal) this.trauma = Math.min(1, this.trauma + 0.3);
      } else if (ev.type === 'boostPad' || ev.type === 'cratePickup') {
        const racer = race.racers.find((r) => r.id === ev.racerId);
        if (racer) {
          const relForward = racer.s - local.s;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          this.emitSparks(
            sp.offsetX + racer.x,
            sp.offsetY + 0.8,
            -relForward,
            22,
            ev.type === 'boostPad' ? 0x00f0ff : 0xff9d00
          );
        }
        if (ev.isLocal) this.trauma = Math.min(1, this.trauma + 0.25);
      } else if (ev.type === 'nitroStart') {
        this.trauma = Math.min(1, this.trauma + 0.24);
      } else if (ev.type === 'gearShift') {
        this.trauma = Math.min(1, this.trauma + 0.08);
      }
    }
  }

  private emitSparks(x: number, y: number, z: number, count: number, colorHex: number): void {
    let n = 0;
    for (const s of this.sparks) {
      if (s.active) continue;
      s.active = true;
      s.life = 0;
      s.maxLife = 0.28 + Math.random() * 0.38;
      s.vx = (Math.random() - 0.5) * 12;
      s.vy = 2.4 + Math.random() * 6.5;
      s.vz = 4 + Math.random() * 14;
      s.mesh.position.set(x, y, z);
      s.mesh.scale.setScalar(0.35 + Math.random() * 0.48);
      (s.mesh.material as THREE.SpriteMaterial).color.setHex(colorHex);
      (s.mesh.material as THREE.SpriteMaterial).opacity = 1;
      s.mesh.visible = true;
      n++;
      if (n >= count) break;
    }
  }

  private createFeatureRig(kind: FeatureKind): FeatureRig {
    const root = new THREE.Group();

    if (kind === 'ramp') {
      // Angled heavy steel stunt launch ramp with glowing amber launch chevrons!
      const steelMat = new THREE.MeshStandardMaterial({ color: 0x2c3340, roughness: 0.42, metalness: 0.72 });
      const deckMat = new THREE.MeshStandardMaterial({
        map: this.rampTex,
        emissiveMap: this.rampTex,
        emissive: 0xff9900,
        emissiveIntensity: 0.65,
        roughness: 0.5,
      });
      const deck = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.22, 6.8), [
        steelMat,
        steelMat,
        deckMat,
        steelMat,
        steelMat,
        steelMat,
      ]);
      deck.position.set(0, 0.72, 0);
      deck.rotation.x = 0.24; // rises cleanly as bike rides toward -Z!
      deck.castShadow = true;
      deck.receiveShadow = true;
      root.add(deck);

      [-1.45, 1.45].forEach((rx) => {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.45, 0.35), steelMat);
        strut.position.set(rx, 0.72, -3.1);
        strut.castShadow = true;
        root.add(strut);
      });
      return { root, kind };
    }

    if (kind === 'boost') {
      // Glowing electric-cyan highway nitro charge strip!
      const padMat = new THREE.MeshBasicMaterial({
        map: this.boostTex,
        transparent: true,
        opacity: 0.92,
      });
      const pad = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 7.0), padMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.y = 0.045;
      root.add(pad);
      return { root, kind };
    }

    if (kind === 'crate') {
      // Hovering glowing Mystery Weapon Crate (smash to equip Pipe/Bat/Chain/Baton + Heal!)
      const boxGroup = new THREE.Group();
      boxGroup.position.y = 0.95;
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.15, 1.15, 1.15),
        new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.38, metalness: 0.45 })
      );
      body.castShadow = true;
      boxGroup.add(body);
      const trim = new THREE.Mesh(
        new THREE.BoxGeometry(1.22, 0.24, 1.22),
        new THREE.MeshStandardMaterial({ color: 0xffd000, emissive: 0xff9900, emissiveIntensity: 2.2 })
      );
      boxGroup.add(trim);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.88, 0.06, 8, 20),
        new THREE.MeshBasicMaterial({ color: 0xffae00 })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -0.82;
      root.add(ring);
      root.add(boxGroup);
      return { root, kind, spinTarget: boxGroup };
    }

    if (kind === 'oil') {
      // Iridescent glossy black highway oil slick!
      const slick = new THREE.Mesh(
        new THREE.CircleGeometry(2.2, 18),
        new THREE.MeshPhysicalMaterial({
          color: 0x090b12,
          roughness: 0.04,
          metalness: 0.72,
          clearcoat: 1.0,
          clearcoatRoughness: 0.02,
          transparent: true,
          opacity: 0.88,
        })
      );
      slick.rotation.x = -Math.PI / 2;
      slick.scale.set(0.82, 1.48, 1);
      slick.position.y = 0.035;
      root.add(slick);
      return { root, kind };
    }

    // Explosive Red Hazard Barrel (uses real Poly Haven barrel.glb tinted hazard red!)
    const barrelSlot = new THREE.Group();
    root.add(barrelSlot);
    const barrelFallback = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.36, 1.1, 14),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.35, metalness: 0.55 })
    );
    barrelFallback.position.y = 0.55;
    barrelFallback.castShadow = true;
    root.add(barrelFallback);

    // Glowing danger ring at base so player can clearly spot & kick rivals into barrels!
    const warnRing = new THREE.Mesh(
      new THREE.RingGeometry(0.48, 0.62, 18),
      new THREE.MeshBasicMaterial({ color: 0xff3b3b, side: THREE.DoubleSide })
    );
    warnRing.rotation.x = -Math.PI / 2;
    warnRing.position.y = 0.04;
    root.add(warnRing);

    const rig: FeatureRig = { root, kind, barrelSlot, barrelFallback, barrelLoaded: false };
    this.attachBarrelGlb(rig);
    return rig;
  }

  private attachBarrelGlb(rig: FeatureRig): void {
    if (rig.barrelLoaded || !rig.barrelSlot || !this.modelLib.isLoaded('barrel')) return;
    const inst = this.modelLib.instantiate('barrel', true);
    if (!inst) return;
    // Tint photogrammetry barrel hazard crimson so explosive barrels pop clearly on asphalt!
    inst.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            (mat as THREE.MeshStandardMaterial).color.setHex(0xef4444);
          }
        }
      }
    });
    rig.barrelSlot.add(inst);
    if (rig.barrelFallback) rig.barrelFallback.visible = false;
    rig.barrelLoaded = true;
  }

  private ensureRacerRig(r: RacerState, idx: number): RacerMeshRig {
    let rig = this.racerRigs.get(r.id);
    if (!rig) {
      rig = createRacerMeshRig({
        isLocal: r.isLocal,
        suitColorHex: r.suitColorHex,
        paintIndex: r.paintIndex,
        numberLabel: String(idx + 1).padStart(2, '0'),
      });
      this.scene.add(rig.root);
      this.racerRigs.set(r.id, rig);
    }

    if (rig.loadedBikeId !== r.bikeId && this.modelLib.isLoaded(r.bikeId)) {
      const inst = this.modelLib.instantiate(r.bikeId, true);
      if (inst) {
        while (rig.modelSlot.children.length > 0) rig.modelSlot.remove(rig.modelSlot.children[0]);
        rig.modelSlot.add(inst);
        rig.loadedBikeId = r.bikeId;
        rig.fallbackGroup.visible = false;
      }
    }

    const paint = PAINT_DEFS[r.paintIndex % PAINT_DEFS.length];
    const accentHex = r.isLocal ? (r.paintIndex === 0 ? 0xe63946 : paint.color) : r.suitColorHex;
    for (const m of rig.accentMats) m.color.setHex(r.hitFlashTimer > 0 ? 0xffffff : accentHex);
    rig.modelSlot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            (m as THREE.MeshStandardMaterial).color.setHex(r.paintIndex === 0 ? 0xffffff : paint.color);
          }
        }
      }
    });

    syncRigWeapon(rig, r.weaponId);
    return rig;
  }

  // CRITICAL BUG FIX: Always guarantee detached crashed riders return cleanly to pitchPivot when hidden!
  private safelyHideRig(rig: RacerMeshRig): void {
    rig.root.visible = false;
    if (rig.riderRoot.parent !== rig.pitchPivot) {
      rig.pitchPivot.add(rig.riderRoot);
    }
    rig.riderRoot.visible = false;
  }

  private attachCivilianGlb(rig: CivilianMeshRig): void {
    if (rig.hasGlb) return;
    const inst = this.modelLib.instantiate(rig.kind, false);
    if (!inst) return;
    rig.modelSlot.add(inst);
    rig.hasGlb = true;
    rig.fallbackGroup.visible = false;
  }

  private animateRacerRig(
    rig: RacerMeshRig,
    r: RacerState,
    worldX: number,
    worldY: number,
    worldZ: number,
    inHelmetCam: boolean,
    isGarage: boolean,
    nowSec: number
  ): void {
    const pose = BIKE_RIDER_POSES[r.bikeId] ?? BIKE_RIDER_POSES.street400;
    const bikeY = worldY + (isGarage ? 0 : r.airHeightY);
    rig.root.position.set(worldX, bikeY, worldZ);

    const hideRider = r.isLocal && inHelmetCam && !r.crashed;
    rig.riderRoot.visible = !hideRider;
    if (rig.dashGroup) {
      rig.dashGroup.visible = r.isLocal && inHelmetCam && !r.crashed;
      rig.dashGroup.position.set(0, pose.fpvDashY, pose.fpvDashZ);
    }
    if (rig.updateDash && r.isLocal) {
      rig.updateDash(r.speedKmh, r.gear, r.rpm01, r.nitro);
    }
    if (rig.nameplate && rig.updateNameplate) {
      // Only display rival nameplate ahead of chase camera (never right beside lens where it blows up!)
      const inFrontRange = worldZ < -2.2 && worldZ > -52;
      rig.nameplate.visible = !isGarage && !r.crashed && inFrontRange;
      if (rig.nameplate.visible) {
        const dist = Math.abs(worldZ);
        const sScale = Math.min(1.0, Math.max(0.45, dist / 14));
        rig.nameplate.scale.set(2.25 * sScale, 0.62 * sScale, 1);
        rig.updateNameplate(r.name, r.hp / Math.max(1, r.maxHp), r.isHuman, r.rank, r.isNemesis);
      }
    }

    const reattachRider = (leanShiftX: number) => {
      if (rig.riderRoot.parent !== rig.pitchPivot) rig.pitchPivot.add(rig.riderRoot);
      rig.riderRoot.position.set(leanShiftX, pose.seatYOffset, pose.seatZOffset);
      rig.riderRoot.rotation.set(0, 0, 0);
      rig.leftLeg.rotation.set(0, 0, 0);
      rig.rightLeg.rotation.set(0, 0, 0);
    };

    if (r.crashed && !isGarage) {
      rig.root.visible = true;
      rig.root.rotation.set(r.crashPitch, r.crashSpin * 0.45, r.crashRoll);
      rig.root.position.y = worldY + 0.22;
      rig.nitroFlames.visible = false;
      rig.leftArmIk.weaponAnchor.visible = false;
      rig.rightArmIk.weaponAnchor.visible = false;

      if (rig.riderRoot.parent !== this.scene) this.scene.add(rig.riderRoot);
      rig.riderRoot.visible = true;
      rig.riderRoot.position.set(
        worldX + r.riderEjectX,
        worldY + Math.max(0.24, r.riderEjectY),
        worldZ + r.riderEjectZ
      );
      rig.riderRoot.rotation.set(r.riderTumbleX, r.riderTumbleY, r.riderTumbleZ);

      const flail = Math.sin(nowSec * 16) * 0.48;
      rig.riderTorso.updateMatrix();
      this._sL.set(-0.245, 0.36, -0.195).applyMatrix4(rig.riderTorso.matrix);
      this._sR.set(0.245, 0.36, -0.195).applyMatrix4(rig.riderTorso.matrix);
      this._gL.set(-0.56, 0.92 + flail * 0.32, -0.35 + flail * 0.22);
      this._gR.set(0.56, 0.92 - flail * 0.32, -0.35 - flail * 0.22);
      solveArmIK(rig.leftArmIk, this._sL, this._gL, -1);
      solveArmIK(rig.rightArmIk, this._sR, this._gR, 1);
      rig.leftLeg.rotation.set(-flail * 0.65, 0, -0.22);
      rig.rightLeg.rotation.set(flail * 0.65, 0, 0.22);
      return;
    }

    const leanShiftX = isGarage ? 0 : -r.leanAngle * 0.24;
    reattachRider(leanShiftX);
    rig.root.rotation.set(0, 0, isGarage ? 0 : r.leanAngle);
    rig.pitchPivot.rotation.set(isGarage ? 0 : r.wheelieAngle + r.suspensionPitch, 0, 0);

    const tuckAmt = isGarage ? 0 : r.nitroActive ? 1.0 : Math.max(0, Math.min(1, (r.speedKmh - 140) / 70));
    const torsoPitch = r.wheelieActive ? 0.22 : -(0.08 + tuckAmt * 0.3);
    const swingProgress = r.attackTimer > 0 ? 1 - r.attackTimer / Math.max(0.05, r.attackDuration) : 0;
    const swingArc = r.attackTimer > 0 ? Math.sin(swingProgress * Math.PI) : 0;
    const torsoTwistY =
      r.attackTimer > 0 && r.attackKind === 'weapon'
        ? -r.attackSide * swingArc * 0.42
        : r.windupTimer > 0
          ? r.windupSide * 0.28
          : 0;

    rig.riderTorso.rotation.set(
      isGarage ? -0.06 + Math.sin(nowSec * 1.4) * 0.015 : torsoPitch,
      torsoTwistY,
      isGarage ? 0 : r.leanAngle * 0.32
    );
    rig.riderHelmet.rotation.set(
      isGarage ? 0.04 : r.wheelieActive ? -0.14 : tuckAmt * 0.24,
      isGarage ? Math.sin(nowSec * 0.7) * 0.16 : -r.leanAngle * 0.42 + torsoTwistY * 0.6,
      0
    );

    if (r.attackTimer > 0 && r.attackKind === 'kick') {
      if (r.attackSide === -1) rig.leftLeg.rotation.set(-0.35 * swingArc, 0, -1.18 * swingArc);
      if (r.attackSide === 1) rig.rightLeg.rotation.set(-0.35 * swingArc, 0, 1.18 * swingArc);
    } else if (!isGarage) {
      rig.leftLeg.rotation.z = -Math.max(0, r.leanAngle) * 0.72;
      rig.rightLeg.rotation.z = -Math.min(0, r.leanAngle) * 0.72;
    }

    // Solve 2-Bone Muscular Arm IK from broader sculpted shoulders!
    rig.riderTorso.updateMatrix();
    this._sL.set(-0.245, 0.36, -0.195).applyMatrix4(rig.riderTorso.matrix);
    this._sR.set(0.245, 0.36, -0.195).applyMatrix4(rig.riderTorso.matrix);

    const rx = rig.riderRoot.position.x;
    const ry = rig.riderRoot.position.y;
    const rz = rig.riderRoot.position.z;
    this._gL.set(-pose.gripX - rx, pose.gripY - ry, pose.gripZ - rz);
    this._gR.set(pose.gripX - rx, pose.gripY - ry, pose.gripZ - rz);

    const showL = (r.attackTimer > 0 && r.attackKind === 'weapon' && r.attackSide === -1) || (r.windupTimer > 0 && r.windupSide === -1);
    const showR =
      (r.attackTimer > 0 && r.attackKind === 'weapon' && r.attackSide === 1) ||
      (r.windupTimer > 0 && r.windupSide === 1) ||
      (isGarage && r.weaponId !== 'fists');

    rig.leftArmIk.weaponAnchor.visible = showL && r.weaponId !== 'fists';
    rig.rightArmIk.weaponAnchor.visible = showR && r.weaponId !== 'fists';

    if (r.attackTimer > 0 && r.attackKind === 'weapon') {
      const strikeTarget = r.attackSide === -1 ? this._gL : this._gR;
      const sx = r.attackSide;
      const reachOut = 0.56 + swingArc * 0.42;
      const liftY = 1.15 + Math.cos(swingProgress * Math.PI) * 0.35;
      const fwdZ = -0.58 - Math.sin(swingProgress * Math.PI) * 0.32;
      strikeTarget.set(sx * reachOut, liftY, fwdZ);
    } else if (r.windupTimer > 0) {
      const windTarget = r.windupSide === -1 ? this._gL : this._gR;
      windTarget.set(r.windupSide * 0.52, 1.48, -0.45);
    }

    solveArmIK(rig.leftArmIk, this._sL, this._gL, -1);
    solveArmIK(rig.rightArmIk, this._sR, this._gR, 1);

    rig.nitroFlames.visible = !isGarage && r.nitroActive;
    if (rig.nitroFlames.visible) {
      rig.nitroFlames.scale.set(1, 1, 0.86 + Math.random() * 0.42);
    }

    const ghostBlink = r.ghostTimer > 0 && Math.floor(nowSec * 14) % 2 === 0;
    rig.root.visible = !(ghostBlink && !isGarage);
  }

  public render(race: RaceState, cameraMode: CameraMode, shakeStrength: number, dt: number, nowSec: number): void {
    this.setTrack(race.trackId);
    const local = getLocalRacer(race);
    const isGarage = race.phase === 'garage';
    const refS = isGarage ? nowSec * 12 : local.s;

    // Update curved & hilly PBR highway + non-repeating seeded scenic chunks!
    this.world.updateSpline(refS, race.trackLengthM, race.worldSeed);

    const tDef = getTrackDef(race.trackId);
    this.world.sunLight.position.set(local.x + tDef.sunPos[0], tDef.sunPos[1], tDef.sunPos[2]);
    this.world.sunLight.target.position.set(local.x, 0, -16);
    this.world.sunLight.target.updateMatrixWorld();

    const inHelmetCam = cameraMode === 'helmet' && (race.phase === 'racing' || race.phase === 'countdown');
    const seenIds = new Set<string>();

    // Render all 10 racers (and guarantee zero orphaned detached riders!)
    race.racers.forEach((r, idx) => {
      if (isGarage && !r.isLocal) return;
      seenIds.add(r.id);
      const rig = this.ensureRacerRig(r, idx);
      if (isGarage) {
        rig.root.visible = true;
        this.animateRacerRig(rig, r, 0, 0, 0, false, true, nowSec);
      } else {
        const relForward = r.s - local.s;
        const visibleRange = relForward > -26 && relForward < 255;
        if (!visibleRange) {
          this.safelyHideRig(rig);
        } else {
          rig.root.visible = true;
          const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
          this.animateRacerRig(rig, r, sp.offsetX + r.x, sp.offsetY, -relForward, inHelmetCam, false, nowSec);
        }
      }
    });

    for (const [id, rig] of this.racerRigs.entries()) {
      if (!seenIds.has(id)) {
        this.safelyHideRig(rig);
      }
    }

    // Sync sparse civilian traffic along exact 3D highway spline
    const aliveTraffic = new Set<number>();
    const redOn = Math.floor(nowSec * 8) % 2 === 0;
    if (!isGarage) {
      for (const v of race.traffic) {
        const relForward = v.s - local.s;
        if (relForward < -26 || relForward > 255) continue;
        aliveTraffic.add(v.id);
        let rig = this.activeTraffic.get(v.id);
        if (!rig) {
          rig = this.spareTraffic[v.kind].pop() ?? createCivilianRig(v.kind, v.colorHex);
          this.attachCivilianGlb(rig);
          rig.root.visible = true;
          this.scene.add(rig.root);
          this.activeTraffic.set(v.id, rig);
        }
        const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
        rig.root.position.set(sp.offsetX + v.x, sp.offsetY, -relForward);
        rig.root.rotation.y = v.oncoming ? Math.PI : 0;
        if (rig.sirenRed && rig.sirenBlue) {
          rig.sirenRed.emissiveIntensity = redOn ? 4.8 : 0.2;
          rig.sirenBlue.emissiveIntensity = redOn ? 0.2 : 4.8;
        }
      }
    }
    for (const [id, rig] of this.activeTraffic.entries()) {
      if (!aliveTraffic.has(id)) {
        rig.root.visible = false;
        this.scene.remove(rig.root);
        this.spareTraffic[rig.kind].push(rig);
        this.activeTraffic.delete(id);
      }
    }

    // Sync Interactive Road Features (Stunt Ramps, Weapon Crates, Boost Pads, Oil Slicks & Explosive Barrels!)
    const aliveFeatures = new Set<number>();
    if (!isGarage) {
      for (const f of race.features) {
        if (f.consumed) continue;
        const relForward = f.s - local.s;
        if (relForward < -22 || relForward > 245) continue;
        aliveFeatures.add(f.id);
        let rig = this.activeFeatures.get(f.id);
        if (!rig) {
          rig = this.spareFeatures[f.kind].pop() ?? this.createFeatureRig(f.kind);
          if (rig.kind === 'barrel') this.attachBarrelGlb(rig);
          rig.root.visible = true;
          this.scene.add(rig.root);
          this.activeFeatures.set(f.id, rig);
        }
        const sp = sampleRelativeTrack(race.trackId, local.s, relForward);
        rig.root.position.set(sp.offsetX + f.x, sp.offsetY, -relForward);
        if (rig.spinTarget) {
          rig.spinTarget.rotation.y = nowSec * 2.2;
          rig.spinTarget.position.y = 0.98 + Math.sin(nowSec * 3.4 + f.id) * 0.16;
        }
      }
    }
    for (const [id, rig] of this.activeFeatures.entries()) {
      if (!aliveFeatures.has(id)) {
        rig.root.visible = false;
        this.scene.remove(rig.root);
        this.spareFeatures[rig.kind].push(rig);
        this.activeFeatures.delete(id);
      }
    }

    // Camera Shake
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - 2.3 * dt);
      this.shakeClock += dt * 36;
    }
    const shakeAmt = this.trauma * this.trauma * shakeStrength;
    const shakeX = 0.28 * shakeAmt * Math.sin(this.shakeClock * 1.9);
    const shakeY = 0.22 * shakeAmt * Math.sin(this.shakeClock * 2.7);

    // Camera Rig (tracks airborne stunt jump height smoothly too!)
    if (isGarage) {
      this.garageOrbitAngle += dt * 0.32;
      const rad = 4.15;
      this.camera.position.set(
        Math.sin(this.garageOrbitAngle) * rad,
        1.78 + Math.sin(nowSec * 0.6) * 0.1,
        Math.cos(this.garageOrbitAngle) * rad
      );
      this.camera.lookAt(0, 0.9, -0.35);
      this.camera.fov = damp(this.camera.fov, 52, 6, dt);
      this.camera.updateProjectionMatrix();
    } else if (inHelmetCam && !local.crashed) {
      const pose = BIKE_RIDER_POSES[local.bikeId] ?? BIKE_RIDER_POSES.street400;
      const targetFov = 70 + Math.max(0, (local.speedKmh - 100) * 0.085) + (local.nitroActive ? 10 : 0);
      this.camFov = damp(this.camFov, Math.min(96, targetFov), 6, dt);
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();

      const totalPitch = local.wheelieAngle + local.suspensionPitch;
      const headH = pose.fpvEyeY + local.airHeightY;
      const eyeX = local.x - Math.sin(local.leanAngle) * pose.fpvEyeY;
      const eyeY = Math.cos(local.leanAngle) * pose.fpvEyeY + local.airHeightY + Math.sin(totalPitch) * 0.95;
      const lookAhead = sampleRelativeTrack(race.trackId, local.s, 26);
      this.camera.position.set(eyeX + shakeX * 0.25, eyeY + shakeY * 0.25, 0.02);
      this.camera.lookAt(
        eyeX + lookAhead.offsetX * 0.55 - Math.sin(local.leanAngle) * 0.4,
        headH - 0.35 + lookAhead.offsetY * 0.65 + Math.sin(totalPitch) * 1.35,
        -26
      );
      this.camera.rotation.z = local.leanAngle * 0.72;
    } else if (local.crashed) {
      const midX = local.x + local.riderEjectX * 0.45;
      const midY = 0.7 + Math.max(0.24, local.riderEjectY) * 0.35;
      const midZ = local.riderEjectZ * 0.4;
      this.camX = damp(this.camX, midX, 6, dt);
      this.camY = damp(this.camY, Math.max(2.9, midY + 2.0), 6, dt);
      this.camZ = damp(this.camZ, 7.2 + Math.abs(local.riderEjectZ) * 0.25, 5, dt);
      this.camera.position.set(this.camX + shakeX, this.camY + shakeY, this.camZ);
      this.camera.lookAt(midX, midY, midZ - 1.5);
    } else {
      const targetFov =
        62 +
        Math.max(0, (local.speedKmh - 95) * 0.075) +
        (local.nitroActive ? 11 : 0) +
        (local.airHeightY > 0.3 ? 6 : 0);
      this.camFov = damp(this.camFov, Math.min(94, targetFov), 6, dt);
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();

      const aheadSample = sampleRelativeTrack(race.trackId, local.s, 26);
      this.camX = damp(this.camX, local.x * 0.9, 9, dt);
      this.camY = damp(this.camY, 2.28 + local.airHeightY * 0.85 + (local.wheelieActive ? 0.14 : 0), 7.5, dt);
      this.camZ = damp(this.camZ, 5.45 + (local.nitroActive ? 0.5 : 0) + local.airHeightY * 0.3, 6, dt);
      this.camRoll = damp(this.camRoll, local.leanAngle * 0.22, 8, dt);

      this.camera.position.set(this.camX + shakeX, this.camY + shakeY, this.camZ);
      this.camera.lookAt(
        this.camX * 0.92 + aheadSample.offsetX * 0.35,
        1.15 + local.airHeightY * 0.45 + aheadSample.offsetY * 0.55,
        -26
      );
      this.camera.rotation.z = this.camRoll;
    }

    // Step additive sparks
    for (const s of this.sparks) {
      if (!s.active) continue;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.vy -= 14 * dt;
      s.mesh.position.x += s.vx * dt;
      s.mesh.position.y = Math.max(0.05, s.mesh.position.y + s.vy * dt);
      s.mesh.position.z += s.vz * dt;
      (s.mesh.material as THREE.SpriteMaterial).opacity = 1 - s.life / s.maxLife;
    }

    this.composer.render();
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
    this.world.dispose();
    for (const hdr of this.hdrCache.values()) hdr.dispose();
    this.rampTex.dispose();
    this.boostTex.dispose();
    this.glowTex.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
