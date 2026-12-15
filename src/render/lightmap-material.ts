import * as THREE from 'three';
import type { LoftManifest } from '../types.ts';
import { patchLoftStaticSpecularBounceMaterial } from './loft-bounce.ts';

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
  const clonedCache = new Map<string, THREE.Material>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;

    const name = obj.name;

    // Reflective translucent window glass panes (no shadow casting so golden sunbeams flood cleanly!)
    if (name.startsWith('WindowGlass')) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.material = new THREE.MeshPhysicalMaterial({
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
      return;
    }

    // Glowing warm tungsten desk lamp bulb
    if (name.includes('DeskLampBulb')) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(3.8, 2.65, 1.4),
      });
      return;
    }

    if (name.startsWith('Arch_Balcony')) {
      obj.castShadow = false;
      obj.receiveShadow = true;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }

    let atlasName = manifest.meshAtlasMap[name];
    if (!atlasName) {
      const base = name.replace(/_\d+$/, '');
      atlasName = manifest.meshAtlasMap[base];
    }
    if (!atlasName && obj.parent) {
      atlasName = manifest.meshAtlasMap[obj.parent.name];
    }

    const lmTex = atlasName ? lightmaps[atlasName] : undefined;
    if (!lmTex || !obj.geometry.attributes.uv1) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = 0.85;
        }
      }
      return;
    }

    const applyMat = (srcMat: THREE.Material): THREE.Material => {
      if (!(srcMat instanceof THREE.MeshStandardMaterial)) return srcMat;
      const cacheKey = `${srcMat.uuid}::${atlasName}`;
      const existing = clonedCache.get(cacheKey);
      if (existing) return existing;

      const mat = srcMat.clone();
      patchCyclesLightmapMaterial(mat, lmTex, manifest.lightmapScale);
      patchLoftStaticSpecularBounceMaterial(mat);
      clonedCache.set(cacheKey, mat);
      return mat;
    };

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(applyMat);
    } else {
      obj.material = applyMat(obj.material);
    }
  });
}
