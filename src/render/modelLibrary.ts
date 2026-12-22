import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { BikeId, TrafficKind } from '../sim/types';

export type ModelKey =
  | BikeId
  | TrafficKind
  | 'palm'
  | 'pine'
  | 'streetlight'
  | 'island_tree'
  | 'fir_tree'
  | 'coast_rock'
  | 'boulder'
  | 'barrier'
  | 'barrel';

interface ModelFitSpec {
  targetLength: number;
  targetWidth?: number;
  targetHeight?: number;
  yawOffset: number;
  preservePbr?: boolean;
}

export const MODEL_SPECS: Record<ModelKey, ModelFitSpec> = {
  street400: { targetLength: 2.25, yawOffset: Math.PI },
  chopper: { targetLength: 2.48, yawOffset: Math.PI },
  apexR6: { targetLength: 2.28, yawOffset: Math.PI },
  viperH2: { targetLength: 2.32, yawOffset: Math.PI },
  phantomGT: { targetLength: 2.34, yawOffset: Math.PI },
  akiraX: { targetLength: 2.38, yawOffset: Math.PI },
  sedan: { targetLength: 4.5, targetWidth: 1.92, yawOffset: Math.PI },
  coupe: { targetLength: 4.25, targetWidth: 1.94, yawOffset: Math.PI },
  suv: { targetLength: 4.9, targetWidth: 2.08, yawOffset: Math.PI },
  police: { targetLength: 4.65, targetWidth: 1.98, yawOffset: Math.PI },
  palm: { targetLength: 4.0, targetHeight: 9.2, yawOffset: 0, preservePbr: true },
  pine: { targetLength: 4.0, targetHeight: 10.6, yawOffset: 0, preservePbr: true },
  streetlight: { targetLength: 2.0, targetHeight: 7.2, yawOffset: 0, preservePbr: true },
  island_tree: { targetLength: 7.5, targetHeight: 11.2, yawOffset: 0, preservePbr: true },
  fir_tree: { targetLength: 6.5, targetHeight: 13.4, yawOffset: 0, preservePbr: true },
  coast_rock: { targetLength: 11.5, yawOffset: 0, preservePbr: true },
  boulder: { targetLength: 5.5, yawOffset: 0, preservePbr: true },
  barrier: { targetLength: 2.7, targetHeight: 1.05, yawOffset: 0, preservePbr: true },
  barrel: { targetLength: 0.72, targetHeight: 1.1, yawOffset: 0, preservePbr: true },
};

export class ModelLibrary {
  private loader = new GLTFLoader();
  private templates = new Map<ModelKey, THREE.Group>();
  private inflight = new Map<ModelKey, Promise<THREE.Group | null>>();

  constructor() {
    this.loader.setMeshoptDecoder(MeshoptDecoder);
  }

  public getTemplate(key: ModelKey): THREE.Group | null {
    return this.templates.get(key) ?? null;
  }

  public isLoaded(key: ModelKey): boolean {
    return this.templates.has(key);
  }

  public load(key: ModelKey): Promise<THREE.Group | null> {
    const existing = this.templates.get(key);
    if (existing) return Promise.resolve(existing);
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const spec = MODEL_SPECS[key];
    const url = `./models/${key}.glb`;
    const promise = new Promise<THREE.Group | null>((resolve) => {
      this.loader.load(
        url,
        (gltf) => {
          const normalized = normalizeModel(gltf.scene, spec);
          this.templates.set(key, normalized);
          this.inflight.delete(key);
          resolve(normalized);
        },
        undefined,
        () => {
          this.inflight.delete(key);
          resolve(null);
        }
      );
    });
    this.inflight.set(key, promise);
    return promise;
  }

  public instantiate(key: ModelKey, cloneMaterials = false): THREE.Group | null {
    const tpl = this.templates.get(key);
    if (!tpl) return null;
    const clone = tpl.clone(true);
    clone.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (cloneMaterials) {
          mesh.material = Array.isArray(mesh.material)
            ? mesh.material.map((m) => m.clone())
            : mesh.material.clone();
        }
      }
    });
    return clone;
  }
}

function normalizeModel(raw: THREE.Object3D, spec: ModelFitSpec): THREE.Group {
  const pivot = new THREE.Group();
  const wrapper = new THREE.Group();
  wrapper.add(raw);
  wrapper.rotation.y = spec.yawOffset;

  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  raw.position.x -= center.x;
  raw.position.z -= center.z;
  raw.position.y -= box.min.y;

  if (spec.targetHeight !== undefined) {
    wrapper.scale.setScalar(spec.targetHeight / Math.max(0.001, size.y));
  } else {
    const horizMax = Math.max(size.z, size.x, 0.001);
    if (size.x > size.z * 1.15) {
      wrapper.rotation.y += Math.PI / 2;
      wrapper.updateMatrixWorld(true);
      const rBox = new THREE.Box3().setFromObject(wrapper);
      rBox.getSize(size);
      rBox.getCenter(center);
      wrapper.position.x -= center.x;
      wrapper.position.z -= center.z;
      wrapper.position.y -= rBox.min.y;
    }
    const scaleZ = spec.targetLength / Math.max(0.001, size.z);
    const uniformScale = spec.targetWidth
      ? Math.min(scaleZ, (spec.targetWidth * 1.08) / Math.max(0.001, size.x))
      : spec.targetLength / Math.max(0.001, horizMax === size.z ? size.z : Math.max(size.x, size.z));
    wrapper.scale.setScalar(uniformScale);
  }

  wrapper.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const sm = m as THREE.MeshStandardMaterial;
          if (!spec.preservePbr && sm.roughness > 0.6 && sm.metalness < 0.25) {
            sm.roughness = 0.42;
          }
          if (spec.preservePbr && (sm.alphaTest > 0 || sm.transparent)) {
            sm.side = THREE.DoubleSide;
          }
          sm.needsUpdate = true;
        }
      }
    }
  });

  pivot.add(wrapper);
  return pivot;
}
