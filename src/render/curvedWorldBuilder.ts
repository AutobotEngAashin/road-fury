import * as THREE from 'three';
import { ROAD_HALF_WIDTH, type TrackDef } from '../sim/catalog';
import { sampleRelativeTrack } from '../sim/trackSpline';
import type { ModelKey, ModelLibrary } from './modelLibrary';
import { createFinishBannerTexture, createRealisticRoadPbr, loadTerrainPbr, type PbrTextureSet } from './textures';

const SLICE_COUNT = 68;
const Z_BEHIND = 18;
const Z_AHEAD = 260;
const RIBBON_LEN = Z_BEHIND + Z_AHEAD;
const CHUNK_LEN = 34; // Every 34m stretch is uniquely randomized from (worldSeed, chunkIdx)!

type ScenicZone = 'vista' | 'canyon_rocks' | 'construction' | 'overpass' | 'landmark';

interface ChunkGlbSlot {
  key: ModelKey;
  slot: THREE.Group;
  fallback: THREE.Group;
  loaded: boolean;
}

interface WorldChunk {
  index: number;
  baseS: number;
  obj: THREE.Group;
  glbSlots: ChunkGlbSlot[];
}

export interface CurvedHighwayWorld {
  group: THREE.Group;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  updateSpline: (refS: number, trackLengthM: number, worldSeed: number) => void;
  attachGlbProps: (modelLib: ModelLibrary) => void;
  dispose: () => void;
}

// Deterministic per-chunk PRNG so scenery never repeats and stays stable while streaming!
function createChunkRng(seed: number, chunkIdx: number): () => number {
  let state = (seed ^ Math.imul(chunkIdx + 131, 0x9e3779b1)) | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createHighwaySignTexture(topLine: string, bottomLine: string, bgColor: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 160;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, 512, 160);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 144);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 48px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(topLine, 256, 72);
  ctx.fillStyle = accent;
  ctx.font = 'bold 30px "Chakra Petch", sans-serif';
  ctx.fillText(bottomLine, 256, 122);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildCurvedHighwayWorld(track: TrackDef): CurvedHighwayWorld {
  const group = new THREE.Group();
  const roadPbr: PbrTextureSet = createRealisticRoadPbr(track.isDusk);
  const terrainPbr: PbrTextureSet = loadTerrainPbr(track.terrainPbr);
  const finishTex = createFinishBannerTexture();

  // Shared materials & textures for zero-leak dynamic chunk streaming
  const disposableTextures: THREE.Texture[] = [];
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMats.push(m);
    return m;
  };

  // Physically based lighting harmonized with vivid pure-sky Poly Haven HDRIs
  const hemiLight = new THREE.HemisphereLight(
    track.isDusk ? 0x8072a8 : 0xffe8cc,
    track.isDusk ? 0x261a24 : 0x3f3a31,
    track.isDusk ? 0.72 : 0.8
  );
  group.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(track.sunColor, track.sunIntensity);
  sunLight.position.set(...track.sunPos);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.035;
  const sc = sunLight.shadow.camera;
  sc.near = 2;
  sc.far = 145;
  sc.left = -28;
  sc.right = 28;
  sc.top = 36;
  sc.bottom = -58;
  group.add(sunLight);
  group.add(sunLight.target);

  // === 1. Deformable 19m Wide Curved & Hilly PBR Asphalt Road Ribbon ===
  const roadGeo = trackGeo(new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, RIBBON_LEN, 4, SLICE_COUNT));
  roadGeo.rotateX(-Math.PI / 2);
  const roadMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: roadPbr.map,
      normalMap: roadPbr.normalMap,
      normalScale: new THREE.Vector2(0.88, 0.88),
      roughnessMap: roadPbr.roughnessMap,
      roughness: track.isDusk ? 0.58 : 0.86,
      metalness: track.isDusk ? 0.26 : 0.07,
    })
  );
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // === 2. Organic Gravel Shoulder Verges (blends asphalt into terrain naturally!) ===
  const vergeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: track.isDusk ? 0x453b36 : 0x62584c,
      normalMap: terrainPbr.normalMap,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.96,
      metalness: 0.02,
    })
  );
  const makeVergeStrip = (side: -1 | 1): THREE.Mesh => {
    const geo = trackGeo(new THREE.PlaneGeometry(3.2, RIBBON_LEN, 1, SLICE_COUNT));
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, vergeMat);
    mesh.receiveShadow = true;
    mesh.userData.side = side;
    group.add(mesh);
    return mesh;
  };
  const leftVerge = makeVergeStrip(-1);
  const rightVerge = makeVergeStrip(1);

  // === 3. Deformable Contoured Hillside Terrain Ribbons (Real Scanned PBR!) ===
  const terrainMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: terrainPbr.map,
      normalMap: terrainPbr.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: terrainPbr.roughnessMap,
      roughness: 0.96,
      metalness: 0.02,
    })
  );

  const makeTerrainStrip = (side: -1 | 1): THREE.Mesh => {
    const geo = trackGeo(new THREE.PlaneGeometry(140, RIBBON_LEN, 8, SLICE_COUNT));
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, terrainMat);
    mesh.receiveShadow = true;
    mesh.userData.side = side;
    group.add(mesh);
    return mesh;
  };
  const leftTerrain = makeTerrainStrip(-1);
  const rightTerrain = makeTerrainStrip(1);

  // Shimmering Pacific Ocean plane with rolling wave normals
  let oceanMesh: THREE.Mesh | null = null;
  let oceanNor: THREE.Texture | null = null;
  if (track.hasOcean) {
    const oceanGeo = trackGeo(new THREE.PlaneGeometry(250, 380));
    oceanGeo.rotateX(-Math.PI / 2);
    oceanNor = new THREE.TextureLoader().load('./pbr/asphalt_nor.jpg');
    oceanNor.wrapS = THREE.RepeatWrapping;
    oceanNor.wrapT = THREE.RepeatWrapping;
    oceanNor.repeat.set(16, 26);
    oceanNor.colorSpace = THREE.NoColorSpace;
    disposableTextures.push(oceanNor);
    const oceanMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x073d6e,
        normalMap: oceanNor,
        normalScale: new THREE.Vector2(0.42, 0.42),
        roughness: 0.16,
        metalness: 0.34,
        envMapIntensity: 0.48,
      })
    );
    oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    oceanMesh.position.set(-136, -4.4, -110);
    group.add(oceanMesh);
  }

  // === 4. Deformable Steel W-Beam Guardrails on Both Shoulders ===
  const railMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xbac4cf,
      roughness: 0.34,
      metalness: 0.82,
    })
  );
  const makeRailRibbon = (side: -1 | 1): THREE.Mesh => {
    const geo = trackGeo(new THREE.PlaneGeometry(0.45, RIBBON_LEN, 1, SLICE_COUNT));
    geo.rotateY(side > 0 ? -Math.PI / 2 : Math.PI / 2);
    const mesh = new THREE.Mesh(geo, railMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.side = side;
    group.add(mesh);
    return mesh;
  };
  const leftRail = makeRailRibbon(-1);
  const rightRail = makeRailRibbon(1);

  // === 5. Shared Chunk Assets & Materials (Zero Repeated Loops!) ===
  const postMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.45, metalness: 0.72 }));
  const concreteMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x868b90, roughness: 0.9, metalness: 0.05 }));
  const concreteDarkMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4b5159, roughness: 0.88, metalness: 0.08 }));
  const amberGlowMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xffa800 }));
  const whiteReflMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
  const redReflMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xff3b3b }));
  const bulbMat = trackMat(new THREE.MeshBasicMaterial({ color: track.isDusk ? 0xffd27d : 0xfff5dc }));
  const trunkFbMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c402c, roughness: 0.92 }));
  const pineFbMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1d452c, roughness: 0.9 }));

  const rockTex = new THREE.TextureLoader().load('./pbr/rock_diff.jpg');
  rockTex.wrapS = THREE.RepeatWrapping;
  rockTex.wrapT = THREE.RepeatWrapping;
  rockTex.repeat.set(2, 2);
  rockTex.colorSpace = THREE.SRGBColorSpace;
  const rockNor = new THREE.TextureLoader().load('./pbr/rock_nor.jpg');
  rockNor.wrapS = THREE.RepeatWrapping;
  rockNor.wrapT = THREE.RepeatWrapping;
  rockNor.repeat.set(2, 2);
  rockNor.colorSpace = THREE.NoColorSpace;
  disposableTextures.push(rockTex, rockNor);
  const rockFbMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8b7e72,
      map: rockTex,
      normalMap: rockNor,
      roughness: 0.94,
    })
  );

  // Shared highway signage & billboard textures
  const overpassSignTex = createHighwaySignTexture(
    track.id === 'pacific_coast' ? 'PACIFIC HWY 1' : track.id === 'alpine_ridge' ? 'ALPINE PASS' : 'REDLINE RT 66',
    track.id === 'pacific_coast' ? 'COASTAL EXPRESSWAY ◀' : track.id === 'alpine_ridge' ? 'SUMMIT ELEV 2100M ▲' : 'CANYON OUTLAW ZONE ▶',
    '#0d5c37',
    '#e2f7eb'
  );
  disposableTextures.push(overpassSignTex);
  const overpassSignMat = trackMat(new THREE.MeshBasicMaterial({ map: overpassSignTex }));

  const billboardSpecs = [
    ['NITRO GARAGE', 'TURBO BOOST & ARMOR', '#181c28', '#ff6b00'],
    ['ROAD FURY', 'NO RULES · FULL THROTTLE', '#240b14', '#ff2e4c'],
    ['DANGER CURVES', 'STUNT RAMPS AHEAD', '#211c0c', '#facc15'],
    ['APEX MOTO CLUB', 'WATCH YOUR MIRRORS', '#0c1d2e', '#00e5ff'],
  ];
  const billboardMats = billboardSpecs.map(([top, bot, bg, acc]) => {
    const t = createHighwaySignTexture(top, bot, bg, acc);
    disposableTextures.push(t);
    return trackMat(new THREE.MeshBasicMaterial({ map: t }));
  });

  // Shared primitive geometries for fast zero-allocation chunk building
  const postGeo = trackGeo(new THREE.BoxGeometry(0.14, 1.05, 0.14));
  const reflGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.16, 0.08));
  const poleGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.11, 6.8, 8));
  const bulbGeo = trackGeo(new THREE.BoxGeometry(1.1, 0.14, 0.32));
  const treeFbGeo = trackGeo(new THREE.ConeGeometry(2.3, 8.6, 8));
  const trunkFbGeo = trackGeo(new THREE.CylinderGeometry(0.22, 0.34, 7.2, 7));
  const rockFbGeo = trackGeo(new THREE.DodecahedronGeometry(3.2, 1));
  const barrierFbGeo = trackGeo(new THREE.BoxGeometry(2.6, 1.0, 0.65));
  const barrelFbGeo = trackGeo(new THREE.CylinderGeometry(0.34, 0.34, 1.05, 10));
  const beaconGeo = trackGeo(new THREE.SphereGeometry(0.2, 8, 8));
  const bridgeDeckGeo = trackGeo(new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2 + 12, 1.85, 7.6));
  const bridgePierGeo = trackGeo(new THREE.BoxGeometry(2.1, 8.2, 6.4));
  const bridgeSignGeo = trackGeo(new THREE.PlaneGeometry(9.6, 2.8));
  const billboardBoardGeo = trackGeo(new THREE.BoxGeometry(7.2, 2.5, 0.3));
  const billboardLegGeo = trackGeo(new THREE.CylinderGeometry(0.16, 0.18, 4.2, 8));

  const chunkGroup = new THREE.Group();
  group.add(chunkGroup);
  const activeChunks = new Map<number, WorldChunk>();
  let cachedModelLib: ModelLibrary | null = null;
  let lastSeed = -1;

  const pickZoneForStretch = (worldSeed: number, chunkIdx: number): ScenicZone => {
    // Every ~3–4 chunks (~110m–140m) rolls a distinct zone so scenery evolves continually!
    if (chunkIdx <= 1) return 'vista';
    const zoneBlock = Math.floor(chunkIdx / 3);
    const zRng = createChunkRng(worldSeed ^ 0x51a7, zoneBlock);
    const roll = zRng();
    // Overpass appears as a crisp single-chunk architectural setpiece inside an overpass block
    if (roll < 0.15 && chunkIdx % 3 === 1) return 'overpass';
    if (roll < 0.34) return 'canyon_rocks';
    if (roll < 0.50) return 'construction';
    if (roll < 0.68) return 'landmark';
    return 'vista';
  };

  const addGlbProp = (
    chunkObj: THREE.Group,
    glbSlots: ChunkGlbSlot[],
    key: ModelKey,
    x: number,
    y: number,
    z: number,
    rotY: number,
    scale: number
  ) => {
    const slot = new THREE.Group();
    slot.position.set(x, y, z);
    slot.rotation.y = rotY;
    slot.scale.setScalar(scale);
    chunkObj.add(slot);

    const fallback = new THREE.Group();
    fallback.position.set(x, y, z);
    fallback.rotation.y = rotY;
    fallback.scale.setScalar(scale);

    if (key === 'island_tree' || key === 'palm') {
      const t = new THREE.Mesh(trunkFbGeo, trunkFbMat);
      t.position.y = 3.6;
      fallback.add(t);
    } else if (key === 'fir_tree' || key === 'pine') {
      const p = new THREE.Mesh(treeFbGeo, pineFbMat);
      p.position.y = 4.3;
      fallback.add(p);
    } else if (key === 'coast_rock' || key === 'boulder') {
      const r = new THREE.Mesh(rockFbGeo, rockFbMat);
      r.position.y = 1.6;
      fallback.add(r);
    } else if (key === 'barrier') {
      const b = new THREE.Mesh(barrierFbGeo, concreteMat);
      b.position.y = 0.5;
      fallback.add(b);
    } else if (key === 'barrel') {
      const b = new THREE.Mesh(barrelFbGeo, concreteDarkMat);
      b.position.y = 0.52;
      fallback.add(b);
    } else if (key === 'streetlight') {
      const p = new THREE.Mesh(poleGeo, postMat);
      p.position.y = 3.4;
      fallback.add(p);
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(0.6, 6.8, 0);
      fallback.add(bulb);
    }
    chunkObj.add(fallback);

    const entry: ChunkGlbSlot = { key, slot, fallback, loaded: false };
    if (cachedModelLib && cachedModelLib.isLoaded(key)) {
      const inst = cachedModelLib.instantiate(key, false);
      if (inst) {
        slot.add(inst);
        fallback.visible = false;
        entry.loaded = true;
      }
    }
    glbSlots.push(entry);
  };

  const buildChunk = (chunkIdx: number, worldSeed: number): WorldChunk => {
    const rng = createChunkRng(worldSeed, chunkIdx);
    const zone = pickZoneForStretch(worldSeed, chunkIdx);
    const obj = new THREE.Group();
    const glbSlots: ChunkGlbSlot[] = [];

    // Guardrail support posts spaced organically inside this 34m chunk
    for (let sub = 0; sub < 3; sub++) {
      const localZ = -(sub * (CHUNK_LEN / 3));
      [-ROAD_HALF_WIDTH - 0.32, ROAD_HALF_WIDTH + 0.32].forEach((px, idx) => {
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(px, 0.5, localZ);
        post.castShadow = true;
        obj.add(post);
        const refl = new THREE.Mesh(reflGeo, idx === 0 ? whiteReflMat : redReflMat);
        refl.position.set(px, 1.06, localZ);
        obj.add(refl);
      });
    }

    // Track-appropriate real photogrammetry tree key!
    const primaryTreeKey: ModelKey =
      track.id === 'pacific_coast' ? 'island_tree' : track.id === 'alpine_ridge' ? 'fir_tree' : 'coast_rock';
    const allowLeftLand = !track.hasOcean;

    // 1. Concrete Highway Overpass Bridge Setpiece!
    if (zone === 'overpass') {
      const deck = new THREE.Mesh(bridgeDeckGeo, concreteMat);
      deck.position.set(0, 7.6, -16);
      deck.castShadow = true;
      deck.receiveShadow = true;
      obj.add(deck);

      [-ROAD_HALF_WIDTH - 2.3, ROAD_HALF_WIDTH + 2.3].forEach((px) => {
        const pier = new THREE.Mesh(bridgePierGeo, concreteDarkMat);
        pier.position.set(px, 3.8, -16);
        pier.castShadow = true;
        pier.receiveShadow = true;
        obj.add(pier);
      });

      const sign = new THREE.Mesh(bridgeSignGeo, overpassSignMat);
      sign.position.set(0, 7.65, -12.12);
      obj.add(sign);

      // Streetlights flanking the bridge entry
      addGlbProp(obj, glbSlots, 'streetlight', ROAD_HALF_WIDTH + 1.05, 0, -4, Math.PI, 1.0);
      addGlbProp(obj, glbSlots, 'streetlight', -ROAD_HALF_WIDTH - 1.05, 0, -28, 0, 1.0);
    }

    // 2. Highway Construction & Roadwork Shoulder Zone!
    if (zone === 'construction') {
      const side = allowLeftLand && rng() < 0.45 ? -1 : 1;
      for (let i = 0; i < 3; i++) {
        const zOff = -4 - i * 9.5 + (rng() - 0.5) * 2.0;
        const xOff = side * (ROAD_HALF_WIDTH + 1.35 + rng() * 0.6);
        addGlbProp(obj, glbSlots, 'barrier', xOff, 0, zOff, Math.PI * 0.5 + (rng() - 0.5) * 0.16, 1.0);
      }
      // Cluster of highway work barrels + amber beacon
      for (let b = 0; b < 2; b++) {
        const zOff = -6 - b * 14 - rng() * 5;
        const xOff = side * (ROAD_HALF_WIDTH + 2.5 + rng() * 1.4);
        addGlbProp(obj, glbSlots, 'barrel', xOff, 0, zOff, rng() * Math.PI * 2, 1.05);
        const beacon = new THREE.Mesh(beaconGeo, amberGlowMat);
        beacon.position.set(xOff, 1.25, zOff);
        obj.add(beacon);
      }
      if (rng() < 0.7) {
        addGlbProp(obj, glbSlots, 'streetlight', side * (ROAD_HALF_WIDTH + 1.1), 0, -16, side > 0 ? Math.PI : 0, 1.0);
      }
    }

    // 3. Dramatic Photogrammetry Rocky Canyon Cut (safely grounded off shoulder — zero overhang!)
    if (zone === 'canyon_rocks') {
      const sides: Array<-1 | 1> = allowLeftLand ? [-1, 1] : [1];
      for (const side of sides) {
        const rockCount = 1 + Math.floor(rng() * 2);
        for (let r = 0; r < rockCount; r++) {
          const zOff = -4 - rng() * 26;
          const distOut = ROAD_HALF_WIDTH + 11.5 + rng() * 14;
          const useBig = rng() < 0.55;
          const scale = useBig ? 0.85 + rng() * 0.5 : 0.9 + rng() * 0.7;
          addGlbProp(
            obj,
            glbSlots,
            useBig ? 'coast_rock' : 'boulder',
            side * distOut,
            -0.3,
            zOff,
            rng() * Math.PI * 2,
            scale
          );
        }
      }
    }

    // 4. Landmark Scenic Highway Billboard + Roadside Grove!
    if (zone === 'landmark') {
      const side = allowLeftLand && rng() < 0.45 ? -1 : 1;
      const bx = side * (ROAD_HALF_WIDTH + 5.8 + rng() * 2.5);
      const bz = -10 - rng() * 14;
      const matIdx = Math.floor(rng() * billboardMats.length);
      const boardGroup = new THREE.Group();
      boardGroup.position.set(bx, 0, bz);
      boardGroup.rotation.y = side > 0 ? -0.22 : 0.22;

      [-2.4, 2.4].forEach((lx) => {
        const leg = new THREE.Mesh(billboardLegGeo, postMat);
        leg.position.set(lx, 2.1, 0);
        leg.castShadow = true;
        boardGroup.add(leg);
      });
      const board = new THREE.Mesh(billboardBoardGeo, [
        postMat,
        postMat,
        postMat,
        postMat,
        billboardMats[matIdx],
        billboardMats[matIdx],
      ]);
      board.position.set(0, 4.4, 0);
      board.castShadow = true;
      boardGroup.add(board);
      obj.add(boardGroup);

      // Pair with a natural boulder or concrete barrier accent
      addGlbProp(obj, glbSlots, 'boulder', side * (ROAD_HALF_WIDTH + 14 + rng() * 8), -0.2, bz - 8, rng() * 6.28, 0.8 + rng() * 0.55);
    }

    // 5. Organic Randomized Photogrammetry Trees & Boulders (Non-Repeating Depths/Scales!)
    if (zone === 'vista' || zone === 'landmark' || zone === 'construction') {
      const sides: Array<-1 | 1> = allowLeftLand ? [-1, 1] : [1];
      for (const side of sides) {
        const clusterCount = zone === 'vista' ? 2 + Math.floor(rng() * 3) : 1 + Math.floor(rng() * 2);
        for (let t = 0; t < clusterCount; t++) {
          const zOff = -2 - rng() * (CHUNK_LEN - 4);
          const distOut = ROAD_HALF_WIDTH + 4.8 + rng() * 26;
          const scale = 0.72 + rng() * 0.72;
          const elevBias = distOut > ROAD_HALF_WIDTH + 14 ? (distOut - ROAD_HALF_WIDTH - 12) * 0.14 : -0.15;
          addGlbProp(
            obj,
            glbSlots,
            primaryTreeKey,
            side * distOut,
            elevBias,
            zOff,
            rng() * Math.PI * 2,
            scale
          );
        }
        // Occasional natural roadside boulder (kept clear of road shoulder!)
        if (rng() < 0.55) {
          addGlbProp(
            obj,
            glbSlots,
            'boulder',
            side * (ROAD_HALF_WIDTH + 8.5 + rng() * 14),
            -0.25,
            -5 - rng() * 24,
            rng() * Math.PI * 2,
            0.7 + rng() * 0.65
          );
        }
      }
      // Sparse non-robotic streetlights (~35% chance per chunk)
      if (rng() < 0.35 && zone !== 'construction') {
        const sSide = rng() < 0.5 ? -1 : 1;
        addGlbProp(obj, glbSlots, 'streetlight', sSide * (ROAD_HALF_WIDTH + 1.05), 0, -14 - rng() * 10, sSide > 0 ? Math.PI : 0, 1.0);
      }
    }

    return { index: chunkIdx, baseS: chunkIdx * CHUNK_LEN, obj, glbSlots };
  };

  // === 6. Checkered Start / Finish Line Race Gantry Arch ===
  const finishArch = new THREE.Group();
  const pillarMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x262d3a, roughness: 0.4, metalness: 0.78 }));
  const finishPillarGeo = trackGeo(new THREE.BoxGeometry(0.75, 8.2, 0.75));
  [-ROAD_HALF_WIDTH - 0.8, ROAD_HALF_WIDTH + 0.8].forEach((px) => {
    const p = new THREE.Mesh(finishPillarGeo, pillarMat);
    p.position.set(px, 4.1, 0);
    p.castShadow = true;
    finishArch.add(p);
  });
  const finishBannerGeo = trackGeo(new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2 + 2.4, 2.2, 0.42));
  const finishBannerMat = trackMat(new THREE.MeshBasicMaterial({ map: finishTex }));
  const banner = new THREE.Mesh(finishBannerGeo, [
    pillarMat,
    pillarMat,
    pillarMat,
    pillarMat,
    finishBannerMat,
    finishBannerMat,
  ]);
  banner.position.set(0, 7.6, 0);
  finishArch.add(banner);
  finishArch.visible = false;
  group.add(finishArch);

  const sliceZs: number[] = [];
  for (let iz = 0; iz <= SLICE_COUNT; iz++) {
    const frac = iz / SLICE_COUNT;
    sliceZs.push(-Z_AHEAD + frac * RIBBON_LEN);
  }

  const updateSpline = (refS: number, trackLengthM: number, worldSeed: number) => {
    // Reset chunk cache if starting a fresh randomized race seed!
    if (worldSeed !== lastSeed) {
      lastSeed = worldSeed;
      for (const ch of activeChunks.values()) chunkGroup.remove(ch.obj);
      activeChunks.clear();
    }

    const roadCycleM = RIBBON_LEN / roadPbr.map.repeat.y;
    const roadOffsetV = (refS / roadCycleM) % 1;
    roadPbr.map.offset.y = roadOffsetV;
    roadPbr.normalMap.offset.y = (refS / (roadCycleM * 0.5)) % 1;
    roadPbr.roughnessMap.offset.y = (refS / (roadCycleM * 0.5)) % 1;

    const terrOffsetV = (refS / 12.5) % 1;
    terrainPbr.map.offset.y = terrOffsetV;
    terrainPbr.normalMap.offset.y = terrOffsetV;
    terrainPbr.roughnessMap.offset.y = terrOffsetV;

    const curveX = new Float32Array(SLICE_COUNT + 1);
    const curveY = new Float32Array(SLICE_COUNT + 1);
    for (let iz = 0; iz <= SLICE_COUNT; iz++) {
      const z = sliceZs[iz];
      const relForward = -z;
      const sample = sampleRelativeTrack(track.id, refS, relForward);
      curveX[iz] = sample.offsetX;
      curveY[iz] = sample.offsetY;
    }

    // Update Road Ribbon vertices
    const rPos = roadGeo.attributes.position as THREE.BufferAttribute;
    const roadCols = 5;
    for (let iz = 0; iz <= SLICE_COUNT; iz++) {
      const cx = curveX[iz];
      const cy = curveY[iz];
      const z = sliceZs[iz];
      for (let ix = 0; ix < roadCols; ix++) {
        const idx = iz * roadCols + ix;
        const u = ix / (roadCols - 1);
        const baseX = -ROAD_HALF_WIDTH + u * ROAD_HALF_WIDTH * 2;
        rPos.setXYZ(idx, cx + baseX, cy, z);
      }
    }
    rPos.needsUpdate = true;
    roadGeo.computeVertexNormals();

    // Update Gravel Shoulder Verges
    const updateVerge = (mesh: THREE.Mesh, side: -1 | 1) => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let iz = 0; iz <= SLICE_COUNT; iz++) {
        const cx = curveX[iz];
        const cy = curveY[iz];
        const z = sliceZs[iz];
        const innerX = side * ROAD_HALF_WIDTH;
        const outerX = side * (ROAD_HALF_WIDTH + 3.2);
        const i0 = iz * 2;
        const i1 = iz * 2 + 1;
        if (side > 0) {
          pos.setXYZ(i0, cx + innerX, cy - 0.03, z);
          pos.setXYZ(i1, cx + outerX, cy - 0.24, z);
        } else {
          pos.setXYZ(i0, cx + outerX, cy - 0.24, z);
          pos.setXYZ(i1, cx + innerX, cy - 0.03, z);
        }
      }
      pos.needsUpdate = true;
    };
    updateVerge(leftVerge, -1);
    updateVerge(rightVerge, 1);

    // Update Contoured Hillside Terrain Ribbons
    const updateTerrainStrip = (mesh: THREE.Mesh, side: -1 | 1) => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      const cols = 9;
      for (let iz = 0; iz <= SLICE_COUNT; iz++) {
        const cx = curveX[iz];
        const cy = curveY[iz];
        const z = sliceZs[iz];
        const worldS = refS - z;
        for (let ix = 0; ix < cols; ix++) {
          const idx = iz * cols + ix;
          const t = side > 0 ? ix / (cols - 1) : 1 - ix / (cols - 1);
          const distOut = ROAD_HALF_WIDTH + 2.6 + t * 140;
          let hillY = -0.28;
          if (track.hasOcean && side < 0) {
            hillY = -0.28 - Math.min(7.8, t * 18.5);
          } else {
            const wave =
              Math.sin(worldS * 0.017 + side * 1.4 + (worldSeed % 17)) * 7.2 +
              Math.sin(worldS * 0.041 + t * 4.5) * 3.1;
            hillY = -0.24 + Math.pow(t, 1.24) * (track.id === 'alpine_ridge' ? 40 : 28) + t * wave;
          }
          pos.setXYZ(idx, cx + side * distOut, cy + hillY, z);
        }
      }
      pos.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
    };
    updateTerrainStrip(leftTerrain, -1);
    updateTerrainStrip(rightTerrain, 1);

    // Update Guardrail Ribbons
    const updateRail = (mesh: THREE.Mesh, side: -1 | 1) => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      const railX = side * (ROAD_HALF_WIDTH + 0.16);
      for (let iz = 0; iz <= SLICE_COUNT; iz++) {
        const cx = curveX[iz];
        const cy = curveY[iz];
        const z = sliceZs[iz];
        const i0 = iz * 2;
        const i1 = iz * 2 + 1;
        pos.setXYZ(i0, cx + railX, cy + 0.94, z);
        pos.setXYZ(i1, cx + railX, cy + 0.5, z);
      }
      pos.needsUpdate = true;
    };
    updateRail(leftRail, -1);
    updateRail(rightRail, 1);

    if (oceanMesh && oceanNor) {
      oceanMesh.position.y = -4.5;
      oceanNor.offset.y = (refS / 22) % 1;
    }

    // Stream unique non-repeating seeded scenic chunks along the 3D highway spline!
    const minChunk = Math.floor((refS - Z_BEHIND - CHUNK_LEN) / CHUNK_LEN);
    const maxChunk = Math.floor((refS + Z_AHEAD) / CHUNK_LEN);

    for (const [idx, ch] of activeChunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        chunkGroup.remove(ch.obj);
        activeChunks.delete(idx);
      }
    }

    for (let idx = minChunk; idx <= maxChunk; idx++) {
      let ch = activeChunks.get(idx);
      if (!ch) {
        ch = buildChunk(idx, worldSeed);
        activeChunks.set(idx, ch);
        chunkGroup.add(ch.obj);
      }
      const relForward = ch.baseS - refS;
      const sample = sampleRelativeTrack(track.id, refS, relForward);
      ch.obj.position.set(sample.offsetX, sample.offsetY, -relForward);
    }

    // Checkered Finish Line Arch
    const distToFinish = trackLengthM - refS;
    if (distToFinish > -18 && distToFinish < Z_AHEAD) {
      const sample = sampleRelativeTrack(track.id, refS, distToFinish);
      finishArch.position.set(sample.offsetX, sample.offsetY, -distToFinish);
      finishArch.visible = true;
    } else {
      finishArch.visible = false;
    }
  };

  const attachGlbProps = (modelLib: ModelLibrary) => {
    cachedModelLib = modelLib;
    for (const ch of activeChunks.values()) {
      for (const entry of ch.glbSlots) {
        if (entry.loaded || !modelLib.isLoaded(entry.key)) continue;
        const inst = modelLib.instantiate(entry.key, false);
        if (!inst) continue;
        entry.slot.add(inst);
        entry.fallback.visible = false;
        entry.loaded = true;
      }
    }
  };

  return {
    group,
    sunLight,
    hemiLight,
    updateSpline,
    attachGlbProps,
    dispose: () => {
      roadPbr.dispose();
      terrainPbr.dispose();
      finishTex.dispose();
      for (const t of disposableTextures) t.dispose();
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
    },
  };
}
