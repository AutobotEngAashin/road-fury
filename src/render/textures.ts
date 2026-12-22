import * as THREE from 'three';

export interface PbrTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  dispose: () => void;
}

const texLoader = new THREE.TextureLoader();

function configureRepeat(tex: THREE.Texture, rx: number, ry: number, isColor: boolean): THREE.Texture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.anisotropy = 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return tex;
}

/**
 * Loads real photographic CC0 Poly Haven asphalt PBR maps, compositing sharp 4-lane highway
 * stripes, double-yellow center divider, and shoulder curbing directly over the real asphalt photo!
 */
export function createRealisticRoadPbr(isDusk: boolean): PbrTextureSet {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  const drawMarkings = (img?: HTMLImageElement) => {
    const w = 1024;
    const h = 1024;
    if (img) {
      ctx.drawImage(img, 0, 0, w, h);
      // Deepen slightly for high-contrast photographic tarmac
      ctx.fillStyle = isDusk ? 'rgba(14, 18, 28, 0.38)' : 'rgba(20, 22, 26, 0.24)';
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.fillStyle = isDusk ? '#222630' : '#30343a';
      ctx.fillRect(0, 0, w, h);
    }

    // Worn dark rubber tire tracks in each of the 4 wide lanes
    for (const frac of [0.165, 0.385, 0.615, 0.835]) {
      const cx = frac * w;
      const g = ctx.createLinearGradient(cx - 64, 0, cx + 64, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.3, 'rgba(0,0,0,0.22)');
      g.addColorStop(0.5, 'rgba(0,0,0,0.05)');
      g.addColorStop(0.7, 'rgba(0,0,0,0.22)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - 64, 0, 128, h);
    }

    // Outer shoulder solid white lines
    ctx.fillStyle = 'rgba(242, 238, 228, 0.86)';
    ctx.fillRect(54, 0, 13, h);
    ctx.fillRect(w - 67, 0, 13, h);

    // Subtle asphalt rumble grooves outside edge lines
    for (let y = 0; y < h; y += 32) {
      ctx.fillStyle = 'rgba(10,12,16,0.34)';
      ctx.fillRect(32, y, 16, 12);
      ctx.fillRect(w - 48, y, 16, 12);
    }

    // Dashed white dividers between outer & inner lanes
    const drawDashed = (x: number) => {
      ctx.fillStyle = 'rgba(242, 238, 228, 0.82)';
      for (let y = 24; y < h; y += 128) {
        ctx.fillRect(x - 6, y, 12, 58);
      }
    };
    drawDashed(w * 0.275);
    drawDashed(w * 0.725);

    // Iconic California Road Rash double-yellow center divider!
    ctx.fillStyle = 'rgba(235, 178, 42, 0.9)';
    ctx.fillRect(w * 0.5 - 15, 0, 10, h);
    ctx.fillRect(w * 0.5 + 5, 0, 10, h);
  };

  drawMarkings();
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 14);
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    drawMarkings(img);
    map.needsUpdate = true;
  };
  img.src = './pbr/asphalt_diff.jpg';

  const normalMap = configureRepeat(texLoader.load('./pbr/asphalt_nor.jpg'), 2, 28, false);
  const roughnessMap = configureRepeat(texLoader.load('./pbr/asphalt_rough.jpg'), 2, 28, false);

  return {
    map,
    normalMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}

export function loadTerrainPbr(kind: 'grass' | 'rock'): PbrTextureSet {
  const prefix = `./pbr/${kind}`;
  const map = configureRepeat(texLoader.load(`${prefix}_diff.jpg`), 10, 26, true);
  const normalMap = configureRepeat(texLoader.load(`${prefix}_nor.jpg`), 10, 26, false);
  const roughnessMap = configureRepeat(texLoader.load(`${prefix}_rough.jpg`), 10, 26, false);
  return {
    map,
    normalMap,
    roughnessMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
    },
  };
}

export function createRiderLeatherTexture(accentHex: string, numberText = '01'): THREE.CanvasTexture {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = s;
  canvas.height = s;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#15181f';
  ctx.fillRect(0, 0, s, s);
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let y = 4; y < s; y += 6) {
    for (let x = 4; x < s; x += 6) ctx.fillRect(x, y, 2, 2);
  }

  ctx.fillStyle = accentHex;
  ctx.beginPath();
  ctx.moveTo(20, 16);
  ctx.lineTo(s / 2, 118);
  ctx.lineTo(s - 20, 16);
  ctx.lineTo(s - 20, 44);
  ctx.lineTo(s / 2, 146);
  ctx.lineTo(20, 44);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(28, 50);
  ctx.lineTo(s / 2, 150);
  ctx.lineTo(s - 28, 50);
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'italic bold 22px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('FURY', s / 2, 184);
  ctx.fillStyle = accentHex;
  ctx.font = 'italic bold 42px "Chakra Petch", sans-serif';
  ctx.fillText(numberText, s / 2, 228);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createFinishBannerTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const sq = 32;
  for (let y = 0; y < h; y += sq) {
    for (let x = 0; x < w; x += sq) {
      ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? '#f8fafc' : '#11151d';
      ctx.fillRect(x, y, sq, sq);
    }
  }
  ctx.fillStyle = 'rgba(12, 16, 24, 0.78)';
  ctx.fillRect(88, 24, w - 176, 80);
  ctx.strokeStyle = '#ff6b00';
  ctx.lineWidth = 5;
  ctx.strokeRect(88, 24, w - 176, 80);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'italic bold 48px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('FINISH LINE', w / 2, 66);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createBikeDashTexture(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, ctx, texture };
}

export function createGlowSpriteTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,215,140,0.68)');
  g.addColorStop(1, 'rgba(255,100,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createNameplateCanvas(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, ctx, texture };
}
