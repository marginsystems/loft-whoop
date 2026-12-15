import * as THREE from 'three';
import {
  BOUNCE_SHADER,
  createBounceArrival,
  type BounceScene,
  type BounceStats,
} from '../three-kit/bounce-light/index.ts';
import {
  clearBounceVolume,
  createBounceUniforms,
  installBounceVolume,
  patchStandardMaterial,
  setBounceStrength,
  setBounceWetness,
  type BounceGpuVolume,
  type BounceUniforms,
} from '../three-kit/bounce-light/three-adapter.ts';
import {
  bakeBounceLightAsync,
  type BounceBakeAsyncOptions,
} from '../three-kit/bounce-light/worker-client.ts';

export const LOFT_BOUNCE_CONFIG = {
  arrivalSeconds: 0.65,
  // Dynamic un-lightmapped actors (fly, Rex, tongue, snacks): full diffuse + specular + clearcoat bounce
  diffuseGain: 1.88,
  ambientFloor: 0.14,
  specularGain: 0.48,
  wetSpecularBoost: 1.0,
  wetRoadSheen: 0.0,
  clearcoatGain: 0.40,
  wetness: 0.0,
  actorHorizontalOffset: 0.08,
  actorVerticalOffset: 0.04,
  // Static Cycles-lightmapped loft meshes: ZERO diffuse double-counting, subtle specular bounce sheen only
  staticDiffuseGain: 0.0,
  staticSpecularGain: 0.22,
  staticClearcoatGain: 0.16,
  staticHorizontalOffset: 0.22,
  staticVerticalOffset: 0.12,
} as const;

export const LOFT_BOUNCE_UNIFORMS: BounceUniforms = createBounceUniforms({
  diffuseGain: LOFT_BOUNCE_CONFIG.diffuseGain,
  ambientFloor: LOFT_BOUNCE_CONFIG.ambientFloor,
  specularGain: LOFT_BOUNCE_CONFIG.specularGain,
  wetSpecularBoost: LOFT_BOUNCE_CONFIG.wetSpecularBoost,
  wetRoadSheen: LOFT_BOUNCE_CONFIG.wetRoadSheen,
  clearcoatGain: LOFT_BOUNCE_CONFIG.clearcoatGain,
});

/**
 * Shared GPU volume uniforms with diffuseGain = 0 so Cycles-baked loft.glb receives subtle
 * directional specular bounce reflections without double-counting diffuse GI.
 */
export const LOFT_STATIC_BOUNCE_UNIFORMS: BounceUniforms = {
  ...LOFT_BOUNCE_UNIFORMS,
  uBounceFadeGains: {
    value: new THREE.Vector4(
      LOFT_BOUNCE_UNIFORMS.uBounceFadeGains.value.x,
      LOFT_BOUNCE_UNIFORMS.uBounceFadeGains.value.y,
      LOFT_BOUNCE_CONFIG.staticDiffuseGain,
      LOFT_BOUNCE_CONFIG.ambientFloor,
    ),
  },
  uBounceSpecGains: {
    value: new THREE.Vector4(
      LOFT_BOUNCE_CONFIG.staticSpecularGain,
      LOFT_BOUNCE_CONFIG.wetSpecularBoost,
      LOFT_BOUNCE_CONFIG.wetRoadSheen,
      LOFT_BOUNCE_CONFIG.staticClearcoatGain,
    ),
  },
};

export const LOFT_BOUNCE_DEFAULT_OFFSET_LINE = `  vec3 bounceSampleAt = vBounceWorld + bounceGeoN * mix( ${BOUNCE_SHADER.sampleOffset.toFixed(2)}, ${BOUNCE_SHADER.groundSampleOffset.toFixed(2)}, abs( bounceGeoN.y ) );`;

const patchedOffsetKinds = new WeakMap<THREE.MeshStandardMaterial, 'actor' | 'static'>();

function patchWithInteriorOffset(
  material: THREE.MeshStandardMaterial,
  uniforms: BounceUniforms,
  kind: 'actor' | 'static',
  horizOffset: number,
  vertOffset: number,
): THREE.MeshStandardMaterial {
  const existing = patchedOffsetKinds.get(material);
  if (existing === kind) {
    return material;
  }

  patchStandardMaterial(material, uniforms);
  patchedOffsetKinds.set(material, kind);

  const prevCompile = material.onBeforeCompile.bind(material);
  const prevKey = material.customProgramCacheKey();
  const suffix = kind === 'actor' ? 'loft-actor' : 'loft-static';
  const nextKey = prevKey.includes(suffix) ? prevKey : `${prevKey}|${suffix}`;
  const replacement = `  vec3 bounceSampleAt = vBounceWorld + bounceGeoN * mix( ${horizOffset.toFixed(2)}, ${vertOffset.toFixed(2)}, abs( bounceGeoN.y ) );`;

  material.onBeforeCompile = (shader, renderer) => {
    prevCompile(shader, renderer);
    if (shader.fragmentShader.includes(LOFT_BOUNCE_DEFAULT_OFFSET_LINE)) {
      shader.fragmentShader = shader.fragmentShader.replace(LOFT_BOUNCE_DEFAULT_OFFSET_LINE, replacement);
    }
  };
  material.customProgramCacheKey = () => nextKey;
  material.needsUpdate = true;
  return material;
}

/**
 * Patches a dynamic un-lightmapped MeshStandardMaterial / MeshPhysicalMaterial (fly, Rex, tongue,
 * snack cores) for full diffuse + specular + clearcoat bounce lighting using tight interior offsets.
 */
export function patchLoftBounceMaterial(material: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  return patchWithInteriorOffset(
    material,
    LOFT_BOUNCE_UNIFORMS,
    'actor',
    LOFT_BOUNCE_CONFIG.actorHorizontalOffset,
    LOFT_BOUNCE_CONFIG.actorVerticalOffset,
  );
}

/**
 * Chains subtle specular-only bounce sheen AFTER patchCyclesLightmapMaterial on static loft.glb
 * meshes while keeping diffuseGain = 0 and preserving the existing customProgramCacheKey.
 */
export function patchLoftStaticSpecularBounceMaterial(
  material: THREE.MeshStandardMaterial,
): THREE.MeshStandardMaterial {
  return patchWithInteriorOffset(
    material,
    LOFT_STATIC_BOUNCE_UNIFORMS,
    'static',
    LOFT_BOUNCE_CONFIG.staticHorizontalOffset,
    LOFT_BOUNCE_CONFIG.staticVerticalOffset,
  );
}

/**
 * Applies full dynamic bounce-light patching to every MeshStandardMaterial / MeshPhysicalMaterial
 * inside a dynamic rig or object subtree.
 */
export function applyLoftBounceToObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.MeshStandardMaterial) {
        patchLoftBounceMaterial(m);
      }
    }
  });
}

export interface LoftBounceStats extends BounceStats {
  readonly strength: number;
  readonly enabled: boolean;
}

export interface LoftBounceController {
  readonly ready: Promise<BounceStats | null>;
  update(timeSec: number): void;
  setEnabled(on: boolean): void;
  stats(): LoftBounceStats | null;
  dispose(): void;
}

let activeOwner: symbol | null = null;
let activeGpu: BounceGpuVolume | null = null;

function syncStaticTopFade(): void {
  LOFT_STATIC_BOUNCE_UNIFORMS.uBounceFadeGains.value.x = LOFT_BOUNCE_UNIFORMS.uBounceFadeGains.value.x;
  LOFT_STATIC_BOUNCE_UNIFORMS.uBounceFadeGains.value.y = LOFT_BOUNCE_UNIFORMS.uBounceFadeGains.value.y;
}

export function createLoftBounceController(
  scene: BounceScene,
  options?: Pick<BounceBakeAsyncOptions, 'useWorker' | 'createWorker'>,
): LoftBounceController {
  const owner = Symbol('loft-bounce');
  activeOwner = owner;
  clearBounceVolume(LOFT_BOUNCE_UNIFORMS, activeGpu);
  syncStaticTopFade();
  activeGpu = null;

  const abort = new AbortController();
  const arrival = createBounceArrival({ seconds: LOFT_BOUNCE_CONFIG.arrivalSeconds });
  const token = arrival.begin();
  let installedStats: BounceStats | null = null;
  let disposed = false;
  let enabled = true;

  const ready: Promise<BounceStats | null> = bakeBounceLightAsync(scene, {
    signal: abort.signal,
    ...(options?.useWorker === undefined ? {} : { useWorker: options.useWorker }),
    ...(options?.createWorker === undefined ? {} : { createWorker: options.createWorker }),
  })
    .then((volume): BounceStats | null => {
      if (disposed || activeOwner !== owner || volume === null) return null;
      activeGpu = installBounceVolume(LOFT_BOUNCE_UNIFORMS, volume, activeGpu);
      syncStaticTopFade();
      setBounceWetness(LOFT_BOUNCE_UNIFORMS, LOFT_BOUNCE_CONFIG.wetness);
      arrival.markReady(token);
      installedStats = volume.stats;
      return volume.stats;
    })
    .catch((): null => null);

  return {
    ready,
    update(timeSec: number): void {
      if (disposed || activeOwner !== owner || !arrival.isReady()) return;
      const arrived = arrival.update(1, timeSec);
      setBounceStrength(LOFT_BOUNCE_UNIFORMS, enabled ? arrived : 0);
    },
    setEnabled(on: boolean): void {
      enabled = on;
      if (!enabled) {
        setBounceStrength(LOFT_BOUNCE_UNIFORMS, 0);
      } else if (arrival.isReady()) {
        setBounceStrength(LOFT_BOUNCE_UNIFORMS, arrival.currentStrength());
      }
    },
    stats(): LoftBounceStats | null {
      if (installedStats === null) return null;
      return {
        ...installedStats,
        strength: LOFT_BOUNCE_UNIFORMS.uBounceStrength.value,
        enabled,
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abort.abort();
      arrival.reset();
      if (activeOwner !== owner) return;
      activeOwner = null;
      clearBounceVolume(LOFT_BOUNCE_UNIFORMS, activeGpu);
      syncStaticTopFade();
      activeGpu = null;
      installedStats = null;
    },
  };
}
