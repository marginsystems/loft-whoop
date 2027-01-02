import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LoftManifest } from '../types.ts';
import { patchLoftStaticSpecularBounceMaterial } from './loft-bounce.ts';

/** Verified closed outward-normal architectural solids safe for FrontSide backface culling. */
const CLOSED_FRONT_SIDE_MATERIALS = new Set([
  'Arch_Parquet',
  'Arch_Ceiling',
  'Arch_PlasterWall',
  'Arch_TrimWood',
  'Arch_OakTimber',
  'Arch_Brass',
  'Arch_PaintedTrim',
  'Arch_Rug',
  'Arch_LaunchPad',
]);

/** Outward exit-boundary meshes that cannot cast shadows into the loft interior. */
const OUTWARD_NON_CASTER_NAMES = new Set([
  'Arch_Floor',
  'Arch_WallNorth',
  'Arch_WallWest',
  'Arch_BaseboardN',
  'Arch_BaseboardW',
  'Arch_CrownN',
  'Arch_CrownW',
  'Arch_AreaRug',
  'Arch_LaunchPad',
  'Prop_FrameWest',
  'Prop_OrnateMirrorW',
]);

const MAX_CROSS_ROOM_MERGED_TRIS = 10_000;
const COMPACT_CLUSTER_DIST_M = 2.5;

function isOutwardNonCaster(obj: THREE.Object3D): boolean {
  const candidates = [obj.name, obj.name.replace(/_\d+$/, ''), obj.parent?.name ?? ''];
  for (const name of candidates) {
    if (!name) continue;
    if (
      OUTWARD_NON_CASTER_NAMES.has(name) ||
      name.startsWith('Arch_Balcony') ||
      name.startsWith('Arch_Door') ||
      name.startsWith('Prop_FrameNorth')
    ) {
      return true;
    }
  }
  return false;
}

function resolveAtlasName(obj: THREE.Object3D, manifest: LoftManifest): string | undefined {
  const name = obj.name;
  let atlasName = manifest.meshAtlasMap[name];
  if (!atlasName) {
    const base = name.replace(/_\d+$/, '');
    atlasName = manifest.meshAtlasMap[base];
  }
  if (!atlasName && obj.parent) {
    atlasName = manifest.meshAtlasMap[obj.parent.name];
  }
  return atlasName;
}

function textureDedupeSig(tex: THREE.Texture | null | undefined): string {
  if (!tex) return '-';
  return [
    tex.source.uuid,
    tex.channel,
    tex.colorSpace,
    tex.flipY ? 1 : 0,
    tex.wrapS,
    tex.wrapT,
    tex.magFilter,
    tex.minFilter,
    tex.offset.x,
    tex.offset.y,
    tex.repeat.x,
    tex.repeat.y,
    tex.center.x,
    tex.center.y,
    tex.rotation,
  ].join(',');
}

function materialDedupeKey(mat: THREE.MeshStandardMaterial, atlasName: string, side: THREE.Side): string {
  const phys = mat as THREE.MeshPhysicalMaterial;
  const isPhys = Boolean(phys.isMeshPhysicalMaterial);
  const effectiveRoughness = mat.roughnessMap && mat.roughness > 0.98 ? 0.96 : mat.roughness;
  const parts: Array<string | number> = [
    isPhys ? 'phys' : 'std',
    atlasName,
    mat.name.includes('Parquet') ? 1 : 0,
    side,
    mat.color.r,
    mat.color.g,
    mat.color.b,
    mat.emissive.r,
    mat.emissive.g,
    mat.emissive.b,
    mat.emissiveIntensity,
    effectiveRoughness,
    mat.metalness,
    mat.opacity,
    mat.transparent ? 1 : 0,
    mat.alphaTest,
    mat.depthWrite ? 1 : 0,
    mat.depthTest ? 1 : 0,
    mat.blending,
    mat.vertexColors ? 1 : 0,
    mat.flatShading ? 1 : 0,
    mat.aoMapIntensity,
    mat.bumpScale,
    mat.normalScale.x,
    mat.normalScale.y,
    mat.normalMapType,
    textureDedupeSig(mat.map),
    textureDedupeSig(mat.normalMap),
    textureDedupeSig(mat.roughnessMap),
    textureDedupeSig(mat.metalnessMap),
    textureDedupeSig(mat.aoMap),
    textureDedupeSig(mat.emissiveMap),
    textureDedupeSig(mat.alphaMap),
    textureDedupeSig(mat.bumpMap),
  ];

  if (isPhys) {
    parts.push(
      phys.ior,
      phys.reflectivity,
      phys.transmission,
      phys.thickness,
      phys.attenuationColor.r,
      phys.attenuationColor.g,
      phys.attenuationColor.b,
      phys.attenuationDistance,
      phys.clearcoat,
      phys.clearcoatRoughness,
      phys.sheen,
      phys.sheenRoughness,
      phys.sheenColor.r,
      phys.sheenColor.g,
      phys.sheenColor.b,
      phys.specularIntensity,
      phys.specularColor.r,
      phys.specularColor.g,
      phys.specularColor.b,
      phys.iridescence,
      phys.iridescenceIOR,
      textureDedupeSig(phys.transmissionMap),
      textureDedupeSig(phys.thicknessMap),
      textureDedupeSig(phys.clearcoatMap),
      textureDedupeSig(phys.clearcoatNormalMap),
      textureDedupeSig(phys.clearcoatRoughnessMap),
      textureDedupeSig(phys.sheenColorMap),
      textureDedupeSig(phys.sheenRoughnessMap),
      textureDedupeSig(phys.specularIntensityMap),
      textureDedupeSig(phys.specularColorMap),
    );
  }

  return parts.join('|');
}

/**
 * Applies Blender 4.4 Cycles Metal HDR multi-bounce GI lightmaps onto Three.js MeshStandardMaterials
 * WITHOUT double-lighting diffuse IBL, while keeping live view-dependent indoor specular reflections
 * (Lagarde/Frostbite specular occlusion) and live crisp directional sunbeams.
 */
export function patchCyclesLightmapMaterial(
  mat: THREE.MeshStandardMaterial,
  lightMap: THREE.Texture,
  lightmapScale: number,
): void {
  // Blender Cycles DIFFUSE pass stores (irradiance / PI); Three.js RE_IndirectDiffuse divides by PI.
  // Calibrated for airy sunlit multi-bounce GI across the 10m x 6.8m designer loft in AgX!
  mat.lightMap = lightMap;
  mat.lightMapIntensity = lightmapScale * Math.PI * 1.72;
  mat.envMapIntensity = mat.name.includes('Parquet') ? 0.84 : 1.05;

  for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.aoMap]) {
    if (tex) {
      tex.anisotropy = 16;
    }
  }

  if (mat.roughnessMap && mat.roughness > 0.98) {
    mat.roughness = 0.96;
  }

  const prevCompile = mat.onBeforeCompile;
  // Unified cache key across all Cycles lightmapped loft materials so Three.js shares 1 shader program!
  mat.customProgramCacheKey = () => 'loft_cycles_hdr_lm_v2';
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    const needle = '#include <lights_fragment_maps>';
    if (shader.fragmentShader.includes(needle)) {
      shader.fragmentShader = shader.fragmentShader.replace(
        needle,
        `
        #include <lights_fragment_maps>
        #ifdef USE_LIGHTMAP
          // Zero duplicate uniform diffuse IBL so deep Cycles contact shadows stay razor-crisp!
          iblIrradiance = vec3( 0.0 );

          // Frostbite specular occlusion driven by local Cycles irradiance
          vec3 cyclesDiffuse = lightMapIrradiance * RECIPROCAL_PI;
          float lmLum = dot( cyclesDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) );
          float localVis = clamp( pow( lmLum * 1.18 + 0.04, 0.58 ), 0.06, 1.0 );
          float dotNV_lm = saturate( dot( geometryNormal, geometryViewDir ) );
          float specOcc = computeSpecularOcclusion( dotNV_lm, localVis, material.roughness );
          float metalLift = mix( specOcc, mix( specOcc, 1.0, 0.45 ), material.metalness );
          radiance *= clamp( metalLift * ( 0.72 + 0.48 * clamp( lmLum, 0.0, 1.4 ) ), 0.05, 1.38 );
        #endif
        `,
      );
    }
  };
  mat.needsUpdate = true;
}

export async function loadCyclesLightMaps(
  manifest: LoftManifest,
  maxAnisotropy: number,
  onProgress?: (loaded: number, total: number) => void,
): Promise<Record<string, THREE.Texture>> {
  const loader = new THREE.TextureLoader();
  const entries = Object.entries(manifest.lightmaps);
  const out: Record<string, THREE.Texture> = {};
  let done = 0;

  await Promise.all(
    entries.map(async ([name, url]) => {
      const tex = await loader.loadAsync(url);
      // Blender glTF exporter flips V; Blender save_render writes top-down -> flipY = false aligns 1:1
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.channel = 1; // TEXCOORD_1 (UVMap_LM)
      tex.anisotropy = Math.min(16, maxAnisotropy);
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
      out[name] = tex;
      done++;
      onProgress?.(done, entries.length);
    }),
  );

  return out;
}

export function applyCyclesLightmapsToLoft(
  root: THREE.Object3D,
  manifest: LoftManifest,
  lightmaps: Record<string, THREE.Texture>,
): void {
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj);
  });

  // Pass 1: record which atlases (and whether any unmapped/uv1-less mesh) reference each source material.
  // A source material mutates in place only when exclusively used by lightmapped meshes on a single atlas.
  const matAtlases = new Map<THREE.Material, Set<string>>();
  const nonLightmappedMats = new Set<THREE.Material>();
  for (const obj of meshes) {
    const name = obj.name;
    if (name.startsWith('WindowGlass') || name.includes('DeskLampBulb')) continue;
    const atlasName = resolveAtlasName(obj, manifest);
    const hasLightmap = Boolean(atlasName && lightmaps[atlasName] && obj.geometry.attributes.uv1);
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      if (!hasLightmap) {
        nonLightmappedMats.add(m);
        continue;
      }
      let set = matAtlases.get(m);
      if (!set) {
        set = new Set();
        matAtlases.set(m, set);
      }
      set.add(atlasName!);
    }
  }

  let sharedWindowGlassMat: THREE.MeshPhysicalMaterial | null = null;
  let sharedDeskLampBulbMat: THREE.MeshBasicMaterial | null = null;
  const resolvedByOrig = new Map<string, THREE.Material>();
  const canonicalByKey = new Map<string, THREE.MeshStandardMaterial>();
  const mutatedInPlace = new Set<THREE.Material>();
  const keptOrigMats = new Set<THREE.Material>();
  const replacedOrigMats = new Set<THREE.Material>();

  const recordReplaced = (mat: THREE.Material | THREE.Material[]): void => {
    if (Array.isArray(mat)) {
      for (const m of mat) replacedOrigMats.add(m);
    } else if (mat) {
      replacedOrigMats.add(mat);
    }
  };

  for (const obj of meshes) {
    const name = obj.name;

    // Reflective translucent window glass panes (shared 1 material; no shadow casting so golden sunbeams flood cleanly!)
    if (name.startsWith('WindowGlass')) {
      recordReplaced(obj.material);
      obj.castShadow = false;
      obj.receiveShadow = false;
      if (!sharedWindowGlassMat) {
        sharedWindowGlassMat = new THREE.MeshPhysicalMaterial({
          name: 'WindowGlass_Shared',
          color: new THREE.Color(0xf4f9ff),
          roughness: 0.035,
          metalness: 0.0,
          transparent: true,
          opacity: 0.13,
          reflectivity: 0.9,
          ior: 1.5,
          envMapIntensity: 1.55,
          depthWrite: false,
        });
      }
      obj.material = sharedWindowGlassMat;
      continue;
    }

    // Glowing warm tungsten desk lamp bulb (closed sphere -> FrontSide)
    if (name.includes('DeskLampBulb')) {
      recordReplaced(obj.material);
      obj.castShadow = false;
      obj.receiveShadow = false;
      if (!sharedDeskLampBulbMat) {
        sharedDeskLampBulbMat = new THREE.MeshBasicMaterial({
          name: 'DeskLampBulb_Shared',
          color: new THREE.Color(3.8, 2.65, 1.4),
          side: THREE.FrontSide,
        });
      }
      obj.material = sharedDeskLampBulbMat;
      continue;
    }

    // Outward exit-boundary meshes cannot cast shadows into the loft interior; keep receiveShadow = true everywhere
    // to avoid extra #undef USE_SHADOWMAP shader variants.
    obj.castShadow = !isOutwardNonCaster(obj);
    obj.receiveShadow = true;

    const atlasName = resolveAtlasName(obj, manifest);
    const lmTex = atlasName ? lightmaps[atlasName] : undefined;
    if (!atlasName || !lmTex || !obj.geometry.attributes.uv1) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = 0.85;
        }
        keptOrigMats.add(m);
      }
      continue;
    }

    const applyMat = (srcMat: THREE.Material): THREE.Material => {
      if (!(srcMat instanceof THREE.MeshStandardMaterial)) {
        keptOrigMats.add(srcMat);
        return srcMat;
      }

      const origKey = `${srcMat.uuid}::${atlasName}`;
      const alreadyResolved = resolvedByOrig.get(origKey);
      if (alreadyResolved) return alreadyResolved;

      const targetSide = CLOSED_FRONT_SIDE_MATERIALS.has(srcMat.name) ? THREE.FrontSide : srcMat.side;
      const dedupeKey = materialDedupeKey(srcMat, atlasName, targetSide);
      const existing = canonicalByKey.get(dedupeKey);
      if (existing) {
        if (srcMat !== existing) replacedOrigMats.add(srcMat);
        resolvedByOrig.set(origKey, existing);
        return existing;
      }

      const canMutateInPlace =
        (matAtlases.get(srcMat)?.size ?? 1) === 1 && !nonLightmappedMats.has(srcMat) && !mutatedInPlace.has(srcMat);
      let mat: THREE.MeshStandardMaterial;
      if (canMutateInPlace) {
        mat = srcMat;
        mutatedInPlace.add(srcMat);
        keptOrigMats.add(srcMat);
      } else {
        mat = srcMat.clone();
        replacedOrigMats.add(srcMat);
      }

      mat.side = targetSide;
      patchCyclesLightmapMaterial(mat, lmTex, manifest.lightmapScale);
      patchLoftStaticSpecularBounceMaterial(mat);
      canonicalByKey.set(dedupeKey, mat);
      resolvedByOrig.set(origKey, mat);
      return mat;
    };

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(applyMat);
    } else {
      obj.material = applyMat(obj.material);
    }
  }

  for (const mat of replacedOrigMats) {
    if (!keptOrigMats.has(mat)) {
      mat.dispose();
    }
  }
}

export interface MergeStaticLoftStats {
  mergedGroups: number;
  removedMeshes: number;
  remainingMeshes: number;
}

function geometryAttributeLayout(geom: THREE.BufferGeometry): string | null {
  const parts: string[] = [];
  for (const [name, attr] of Object.entries(geom.attributes)) {
    if ((attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return null;
    parts.push(`${name}:${attr.itemSize}:${attr.normalized ? 1 : 0}:${attr.array.constructor.name}`);
  }
  parts.sort();
  return `${geom.index !== null ? 'idx' : 'non'}|${parts.join(',')}`;
}

function triangleCount(geom: THREE.BufferGeometry): number {
  if (geom.index) return geom.index.count / 3;
  const pos = geom.attributes.position;
  return pos ? pos.count / 3 : 0;
}

/**
 * Bakes world matrices into static loft geometries and merges meshes sharing identical
 * (material, castShadow, receiveShadow, renderOrder, attributeLayout) via mergeGeometries.
 * Preserves back-to-front sorting for non-coplanar transparent meshes and frustum culling
 * for high-triangle cross-room prop groups (>10K tris spread >2.5m apart).
 */
export function mergeStaticLoftMeshes(root: THREE.Object3D): MergeStaticLoftStats {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();

  const allMeshes: THREE.Mesh[] = [];
  const geomRefCounts = new Map<THREE.BufferGeometry, number>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    allMeshes.push(obj);
    geomRefCounts.set(obj.geometry, (geomRefCounts.get(obj.geometry) ?? 0) + 1);
  });

  const buckets = new Map<string, THREE.Mesh[]>();
  for (const mesh of allMeshes) {
    if (Array.isArray(mesh.material) || !mesh.material || !mesh.geometry) continue;
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) continue;
    if (Object.keys(mesh.geometry.morphAttributes).length > 0) continue;
    if (mesh.matrixWorld.determinant() <= 0) continue;

    const mat = mesh.material;
    const isWindowGlass = mesh.name.startsWith('WindowGlass');
    const isTransmissive =
      (mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial &&
      (mat as THREE.MeshPhysicalMaterial).transmission > 0;
    // Keep non-coplanar BLEND transparent meshes and transmissive meshes separate; merge coplanar WindowGlass panes.
    if ((mat.transparent && !isWindowGlass) || isTransmissive) continue;

    const layout = geometryAttributeLayout(mesh.geometry);
    if (!layout) continue;

    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}|${layout}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(mesh);
  }

  const tmpMatrix = new THREE.Matrix4();
  const tmpBox = new THREE.Box3();
  const centers: THREE.Vector3[] = [];
  let mergedGroups = 0;
  let removedMeshes = 0;

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;

    let totalTris = 0;
    centers.length = 0;
    for (const mesh of bucket) {
      totalTris += triangleCount(mesh.geometry);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      tmpMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
      const center = new THREE.Vector3();
      if (mesh.geometry.boundingBox) {
        tmpBox.copy(mesh.geometry.boundingBox).applyMatrix4(tmpMatrix);
        tmpBox.getCenter(center);
      } else {
        center.setFromMatrixPosition(tmpMatrix);
      }
      centers.push(center);
    }

    if (totalTris > MAX_CROSS_ROOM_MERGED_TRIS) {
      let maxCenterDist = 0;
      for (let i = 0; i < centers.length; i++) {
        for (let j = i + 1; j < centers.length; j++) {
          const d = centers[i].distanceTo(centers[j]);
          if (d > maxCenterDist) maxCenterDist = d;
        }
      }
      if (maxCenterDist > COMPACT_CLUSTER_DIST_M) continue;
    }

    const bakedGeoms: THREE.BufferGeometry[] = [];
    for (const mesh of bucket) {
      const cloned = mesh.geometry.clone();
      tmpMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
      cloned.applyMatrix4(tmpMatrix);
      bakedGeoms.push(cloned);
    }

    const merged = mergeGeometries(bakedGeoms, false);
    for (const g of bakedGeoms) g.dispose();
    if (!merged) continue;

    merged.computeBoundingBox();
    merged.computeBoundingSphere();

    const first = bucket[0];
    const mat = first.material as THREE.Material;
    const mergedMesh = new THREE.Mesh(merged, mat);
    mergedMesh.name = `Merged_${mat.name || first.name}_${bucket.length}`;
    mergedMesh.castShadow = first.castShadow;
    mergedMesh.receiveShadow = first.receiveShadow;
    mergedMesh.renderOrder = first.renderOrder;
    root.add(mergedMesh);

    for (const mesh of bucket) {
      mesh.parent?.remove(mesh);
      const remaining = (geomRefCounts.get(mesh.geometry) ?? 1) - 1;
      geomRefCounts.set(mesh.geometry, remaining);
      if (remaining <= 0) {
        mesh.geometry.dispose();
      }
    }

    mergedGroups++;
    removedMeshes += bucket.length - 1;
  }

  // Prune empty non-mesh groups left behind by removed multi-primitive children.
  const pruneEmptyGroups = (node: THREE.Object3D): void => {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      pruneEmptyGroups(child);
      if (!(child instanceof THREE.Mesh) && child.children.length === 0) {
        node.remove(child);
      }
    }
  };
  pruneEmptyGroups(root);

  let remainingMeshes = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) remainingMeshes++;
  });

  return { mergedGroups, removedMeshes, remainingMeshes };
}

/**
 * Releases CPU-side backing buffers on already-uploaded textures (KTX2 CompressedTexture mipmaps
 * and lightmap images) while preserving `{ width, height }` metadata and `texture.source` identity.
 * Intended strictly for phones after warmUp() completes (phones reload on webglcontextrestored).
 */
export function releaseUploadedTextureCpuMemory(
  root: THREE.Object3D,
  lightmaps: Record<string, THREE.Texture>,
): number {
  const seen = new Set<THREE.Texture>();
  const releaseTexture = (tex: THREE.Texture | null | undefined, releaseImage: boolean): boolean => {
    if (!tex || seen.has(tex)) return false;
    seen.add(tex);

    const compressed = tex as THREE.CompressedTexture;
    if (compressed.isCompressedTexture) {
      const firstMip = compressed.mipmaps?.[0] as { width?: number; height?: number } | undefined;
      const img = tex.image as { width?: number; height?: number } | null | undefined;
      const width = img?.width ?? firstMip?.width ?? 0;
      const height = img?.height ?? firstMip?.height ?? 0;
      compressed.mipmaps = [];
      tex.source.data = { width, height };
      return true;
    }

    if (releaseImage && tex.source.data) {
      const img = tex.source.data as { width?: number; height?: number; close?: () => void };
      const width = img.width ?? 0;
      const height = img.height ?? 0;
      if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
        img.close();
      }
      tex.source.data = { width, height };
      return true;
    }

    return false;
  };

  let released = 0;
  for (const tex of Object.values(lightmaps)) {
    if (releaseTexture(tex, true)) released++;
  }

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const value of Object.values(mat as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture) {
          if (releaseTexture(value, false)) released++;
        }
      }
    }
  });

  return released;
}
