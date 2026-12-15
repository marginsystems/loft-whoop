import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';
import {
  bakeBounceLight,
  buildBlockerGrid,
  isInsideBlocker,
  sampleBounceVolume,
  type BounceScene,
} from '../src/three-kit/bounce-light/index.ts';
import {
  BOUNCE_THREE,
  createBounceUniforms,
  patchBounceShader,
  patchStandardMaterial,
} from '../src/three-kit/bounce-light/three-adapter.ts';
import type { LoftManifest, SnackItem } from '../src/types.ts';
import { patchCyclesLightmapMaterial } from '../src/render/lightmap-material.ts';
import {
  buildLoftBounceScene,
  colliderObbToBounceBox,
  LOFT_ARCH_SHELL_BLOCKERS,
  LOFT_BOUNCE_SCENE,
} from '../src/render/loft-bounce-scene.ts';
import {
  createLoftBounceController,
  LOFT_BOUNCE_UNIFORMS,
  LOFT_STATIC_BOUNCE_UNIFORMS,
  patchLoftBounceMaterial,
  patchLoftStaticSpecularBounceMaterial,
} from '../src/render/loft-bounce.ts';
import { LoftInteractablesVisuals } from '../src/render/loft-interactables.ts';

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('public/loft_manifest.json'), 'utf8'),
) as LoftManifest;

function extractSamplerUniforms(fragSrc: string): string[] {
  const matches = fragSrc.matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?sampler\w+\s+([A-Za-z0-9_,\s]+);/g);
  const names: string[] = [];
  for (const match of matches) {
    for (const part of match[1].split(',')) {
      const trimmed = part.trim();
      if (trimmed) names.push(trimmed);
    }
  }
  return names;
}

test('Three.js standard and physical shaders contain all bounce-light anchors and patch idempotently', () => {
  const uniforms = createBounceUniforms();
  for (const lib of [THREE.ShaderLib.standard, THREE.ShaderLib.physical]) {
    const shader = {
      vertexShader: lib.vertexShader,
      fragmentShader: lib.fragmentShader,
      uniforms: {} as Record<string, THREE.IUniform<unknown>>,
    };

    assert.ok(shader.vertexShader.includes(BOUNCE_THREE.vertexCommon));
    assert.ok(shader.vertexShader.includes(BOUNCE_THREE.vertexProject));
    assert.ok(shader.fragmentShader.includes(BOUNCE_THREE.fragmentCommon));
    assert.ok(shader.fragmentShader.includes(BOUNCE_THREE.fragmentTotalDiffuse));

    patchBounceShader(shader, uniforms);
    assert.ok(shader.vertexShader.includes('varying vec3 vBounceWorld;'));
    assert.ok(shader.vertexShader.includes('vBounceWorld = ( modelMatrix * bounceWorldPoint ).xyz;'));
    assert.ok(shader.fragmentShader.includes('sampleBounceVolumeGpu('));
    assert.equal(shader.uniforms.uBounceStrength, uniforms.uBounceStrength);
    assert.equal(shader.uniforms.uBounceIrradiance, uniforms.uBounceIrradiance);

    const once = shader.fragmentShader;
    patchBounceShader(shader, uniforms);
    assert.equal(shader.fragmentShader, once, 'patchBounceShader must be idempotent');
  }
});

test('cache-key chaining preserves Cycles lightmap key and uses interior sample offsets', () => {
  const uniforms = createBounceUniforms();
  const baseMat = new THREE.MeshStandardMaterial();
  baseMat.customProgramCacheKey = () => 'custom_key';
  patchStandardMaterial(baseMat, uniforms);
  assert.equal(baseMat.customProgramCacheKey(), 'custom_key|bounce-light');
  patchStandardMaterial(baseMat, uniforms);
  assert.equal(baseMat.customProgramCacheKey(), 'custom_key|bounce-light');

  // Dynamic actor material patch
  const actorMat = new THREE.MeshPhysicalMaterial({ clearcoat: 0.9, roughness: 0.22 });
  patchLoftBounceMaterial(actorMat);
  const actorKeyOnce = actorMat.customProgramCacheKey();
  assert.ok(actorKeyOnce.endsWith('|bounce-light|loft-actor'), `unexpected actor cache key: ${actorKeyOnce}`);
  patchLoftBounceMaterial(actorMat);
  assert.equal(actorMat.customProgramCacheKey(), actorKeyOnce, 'patchLoftBounceMaterial must be idempotent');

  const actorShader = {
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    uniforms: {} as Record<string, THREE.IUniform<unknown>>,
  };
  actorMat.onBeforeCompile(actorShader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  assert.ok(actorShader.fragmentShader.includes('sampleBounceVolumeGpu('));
  assert.ok(actorShader.fragmentShader.includes('mix( 0.08, 0.04, abs( bounceGeoN.y ) )'));
  assert.equal(actorShader.uniforms.uBounceFadeGains, LOFT_BOUNCE_UNIFORMS.uBounceFadeGains);

  // Static Cycles-lightmapped loft material chained AFTER patchCyclesLightmapMaterial
  const loftMat = new THREE.MeshStandardMaterial({
    map: new THREE.Texture(),
    normalMap: new THREE.Texture(),
    roughnessMap: new THREE.Texture(),
    metalnessMap: new THREE.Texture(),
  });
  const lmTex = new THREE.Texture();
  patchCyclesLightmapMaterial(loftMat, lmTex, manifest.lightmapScale);
  assert.equal(loftMat.customProgramCacheKey(), 'loft_cycles_hdr_lm_v2');

  patchLoftStaticSpecularBounceMaterial(loftMat);
  assert.equal(loftMat.customProgramCacheKey(), 'loft_cycles_hdr_lm_v2|bounce-light|loft-static');
  assert.equal(LOFT_STATIC_BOUNCE_UNIFORMS.uBounceFadeGains.value.z, 0, 'static loft bounce must keep diffuseGain = 0');

  const loftShader = {
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    uniforms: {} as Record<string, THREE.IUniform<unknown>>,
  };
  loftMat.onBeforeCompile(loftShader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  assert.ok(loftShader.fragmentShader.includes('iblIrradiance = vec3( 0.0 );'), 'must keep Cycles lightmap patch');
  assert.ok(loftShader.fragmentShader.includes('sampleBounceVolumeGpu('), 'must include bounce specular pass');
  assert.ok(loftShader.fragmentShader.includes('mix( 0.22, 0.12, abs( bounceGeoN.y ) )'));
  assert.equal(loftShader.uniforms.uBounceFadeGains, LOFT_STATIC_BOUNCE_UNIFORMS.uBounceFadeGains);
});

test('LoftInteractablesVisuals.syncSnacks patches snack core materials on startup and reset', () => {
  const visuals = new LoftInteractablesVisuals();
  const snacks: SnackItem[] = [
    { id: 's1', label: 'Croissant', kind: 'croissant', position: [1.1, 0.99, 1.15], collected: false, respawnTimer: 0 },
    { id: 's2', label: 'Apple', kind: 'apple', position: [2.2, 0.99, 1.18], collected: false, respawnTimer: 0 },
  ];

  const checkSnackMaterials = () => {
    const mats: THREE.MeshStandardMaterial[] = [];
    visuals.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        mats.push(obj.material);
      }
    });
    assert.equal(mats.length, snacks.length);
    for (const mat of mats) {
      assert.ok(
        mat.customProgramCacheKey().endsWith('|bounce-light|loft-actor'),
        `unexpected snack cache key: ${mat.customProgramCacheKey()}`,
      );
    }
  };

  visuals.syncSnacks(snacks);
  checkSnackMaterials();

  // Simulate reset / mode switch recreating snack meshes and core materials
  visuals.syncSnacks(snacks);
  checkSnackMaterials();
});

test('loft bounce blockers include all 59 manifest colliders plus arch shell and keep freestyle tunnels open', () => {
  const scene = buildLoftBounceScene(manifest);
  assert.equal(manifest.colliders.length, 59);
  assert.equal(scene.blockers.length, manifest.colliders.length + LOFT_ARCH_SHELL_BLOCKERS.length);

  // Verify rotated chair OBB expands tightly with zero inset
  const chair = manifest.colliders.find((c) => c.id === 'Col_Furn_DiningChair_0_Seat');
  assert.ok(chair !== undefined);
  const box = colliderObbToBounceBox(chair);
  const expectedHx = chair.halfExtents[0] * Math.abs(Math.cos(chair.rotY)) + chair.halfExtents[2] * Math.abs(Math.sin(chair.rotY));
  assert.ok(Math.abs((box.maxX - box.minX) * 0.5 - expectedHx) < 1e-6);

  // Verify open gaps under dining table, coffee table, study desk, shelf archway, and mezzanine portal remain open
  const grid = buildBlockerGrid(scene.blockers);
  const openGaps: readonly [string, number, number, number][] = [
    ['dining underpass', 1.55, 0.24, 1.15],
    ['coffee table underpass', -2.55, 0.24, -0.55],
    ['study desk underpass', 1.55, 0.24, -2.85],
    ['shelf archway portal', -0.30, 1.28, -0.55],
    ['mezzanine archway portal', 3.45, 0.95, 0.0],
  ];
  for (const [label, x, y, z] of openGaps) {
    assert.equal(isInsideBlocker(grid, x, y, z), false, `expected ${label} to stay open`);
  }
});

test('baked loft volume delivers golden upward floor/dining bounce, under-table contrast, sconce glow, and zero bleed', () => {
  const scene = buildLoftBounceScene(manifest);
  const volume = bakeBounceLight(scene);

  assert.ok(volume.stats.pageCount > 0);
  assert.ok(
    volume.stats.textureBytes <= LOFT_BOUNCE_SCENE.maxMemoryBytes,
    `GPU texture bytes ${volume.stats.textureBytes} exceeded 512 KB budget`,
  );

  // 1. Strong warm golden-amber upward bounce over the sunlit oak dining table (Rex's belly)
  const overDining = sampleBounceVolume(volume, 1.42, 0.90, 1.08, 0, -1, 0);
  assert.ok(
    overDining.diffuse[0] > 1.2 && overDining.diffuse[0] > overDining.diffuse[1] && overDining.diffuse[1] > overDining.diffuse[2],
    `expected warm golden upward bounce over dining table, got ${overDining.diffuse}`,
  );
  assert.ok(overDining.direction[1] < -0.2, `expected downward bounce direction toward tabletop, got ${overDining.direction}`);

  // 2. Strong warm upward bounce over the open sunlit oak parquet floor
  const overSunlitFloor = sampleBounceVolume(volume, 0.0, 0.24, 1.40, 0, -1, 0);
  assert.ok(
    overSunlitFloor.diffuse[0] > 1.2 && overSunlitFloor.diffuse[0] > overSunlitFloor.diffuse[2] * 1.4,
    `expected warm golden floor bounce, got ${overSunlitFloor.diffuse}`,
  );
  assert.ok(overSunlitFloor.direction[1] < -0.15, `expected floor bounce direction from below, got ${overSunlitFloor.direction}`);

  // 3. Cool sky-blue daylight coming from South French window (+Z)
  const nearSouthWindow = sampleBounceVolume(volume, 0.0, 1.60, 2.70, 0, 0, 1);
  assert.ok(
    nearSouthWindow.diffuse[2] > nearSouthWindow.diffuse[0],
    `expected cool sky fill near South window, got ${nearSouthWindow.diffuse}`,
  );
  assert.ok(nearSouthWindow.direction[2] > 0.35, `expected South window direction toward +Z, got ${nearSouthWindow.direction}`);

  // 4. Crisp shadow contrast under the dining table and study desk vs directly above them
  const underDining = sampleBounceVolume(volume, 1.55, 0.24, 1.15, 0, -1, 0);
  assert.ok(
    overDining.irradiance[0] > underDining.irradiance[0] * 2.5,
    `expected strong contrast above (${overDining.irradiance[0].toFixed(2)}) vs under dining table (${underDining.irradiance[0].toFixed(2)})`,
  );

  const overDesk = sampleBounceVolume(volume, 1.55, 1.16, -2.52, 0, 1, 0);
  const underDesk = sampleBounceVolume(volume, 1.55, 0.24, -2.85, 0, 1, 0);
  assert.ok(
    overDesk.irradiance[0] > underDesk.irradiance[0] * 4.0,
    `expected strong contrast above (${overDesk.irradiance[0].toFixed(2)}) vs under study desk (${underDesk.irradiance[0].toFixed(2)})`,
  );

  // 5. Cycles-baked-only under-mezzanine reading sconce illuminates nook while solid mezzanine deck blocks bleed
  const underMezzNook = sampleBounceVolume(volume, 4.15, 1.10, -0.55, 1, 0, 0);
  const aboveMezzDeck = sampleBounceVolume(volume, 4.15, 2.95, -0.55, 0, -1, 0);
  assert.ok(
    underMezzNook.irradiance[0] > 2.5 && underMezzNook.irradiance[0] > underMezzNook.irradiance[2] * 1.5,
    `expected warm under-mezzanine sconce glow, got ${underMezzNook.irradiance}`,
  );
  assert.ok(
    underMezzNook.irradiance[0] > aboveMezzDeck.irradiance[0] * 25.0,
    `expected solid mezzanine deck isolation (${underMezzNook.irradiance[0].toFixed(2)} vs ${aboveMezzDeck.irradiance[0].toFixed(3)})`,
  );
});

test('solid mezzanine deck and perimeter wall blockers prevent all light bleed across barriers', () => {
  const baseScene = buildLoftBounceScene(manifest);
  // Isolate ONLY the under-mezzanine sconce to verify zero bleed upward through Arch_MezzDeck
  const sconceOnlyScene: BounceScene = {
    blockers: baseScene.blockers,
    lights: [
      {
        kind: 'point',
        position: LOFT_BOUNCE_SCENE.mezzSconcePos,
        color: LOFT_BOUNCE_SCENE.mezzSconceColor,
        power: 3.0,
        reach: 4.5,
      },
    ],
    settings: {
      ...baseScene.settings,
      includeAutoBounce: false,
    },
  };
  const sconceVol = bakeBounceLight(sconceOnlyScene);
  const belowDeck = sampleBounceVolume(sconceVol, 4.25, 0.95, -0.65, 0, 1, 0);
  const aboveDeck = sampleBounceVolume(sconceVol, 4.25, 2.95, -0.65, 0, -1, 0);
  assert.ok(belowDeck.irradiance[0] > 2.0, `expected bright sconce below deck, got ${belowDeck.irradiance}`);
  assert.ok(aboveDeck.irradiance[0] < 0.002, `expected zero bleed above solid mezzanine deck, got ${aboveDeck.irradiance}`);

  // Isolate a bright emitter outside the solid North wall (z = -4.2) to verify zero bleed inside (z = -2.8)
  const wallTestScene: BounceScene = {
    blockers: baseScene.blockers,
    lights: [
      {
        kind: 'point',
        position: [0.0, 1.5, -4.2],
        color: [1.0, 0.3, 0.1],
        power: 5.0,
        reach: 4.0,
      },
    ],
    settings: {
      ...baseScene.settings,
      bounds: { minX: -5.0, maxX: 5.0, minZ: -5.0, maxZ: 3.4 },
      includeAutoBounce: false,
    },
  };
  const wallVol = bakeBounceLight(wallTestScene);
  const insideNorthWall = sampleBounceVolume(wallVol, 0.0, 1.5, -2.8, 0, 0, -1);
  assert.ok(
    insideNorthWall.irradiance[0] < 0.002,
    `expected zero bleed across solid North wall, got ${insideNorthWall.irradiance}`,
  );
});

test('all patched actor and Cycles-lightmapped loft materials stay within WebGL2 <= 16 (peak <= 12) fragment samplers', () => {
  const basePhysicalSamplers = new Set(extractSamplerUniforms(THREE.ShaderLib.physical.fragmentShader));
  const countCustomSamplers = (fragSrc: string): string[] =>
    extractSamplerUniforms(fragSrc).filter((name) => !basePhysicalSamplers.has(name));

  const countStandardBuiltins = (mat: THREE.MeshStandardMaterial): number => {
    // Active Three.js built-ins in BUZZ OUT: envMap (PMREM) + directionalShadowMap[0]
    let count = 2;
    for (const slot of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.aoMap, mat.emissiveMap, mat.lightMap]) {
      if (slot) count += 1;
    }
    return count;
  };

  // 1. Dynamic clearcoat actor (fly / Rex)
  const actorMat = patchLoftBounceMaterial(
    new THREE.MeshPhysicalMaterial({ name: 'Fly_Abdomen', roughness: 0.18, metalness: 0.78, clearcoat: 1.0 }),
  );

  // 2. Worst-case Cycles-lightmapped loft material (diffuse + normal + roughness + metalness + lightMap)
  const loftMat = new THREE.MeshStandardMaterial({
    name: 'Arch_Parquet',
    map: new THREE.Texture(),
    normalMap: new THREE.Texture(),
    roughnessMap: new THREE.Texture(),
    metalnessMap: new THREE.Texture(),
  });
  patchCyclesLightmapMaterial(loftMat, new THREE.Texture(), manifest.lightmapScale);
  patchLoftStaticSpecularBounceMaterial(loftMat);

  let peakSamplers = 0;
  for (const mat of [actorMat, loftMat]) {
    const shader = {
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
      uniforms: {} as Record<string, THREE.IUniform<unknown>>,
    };
    mat.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    const customSamplers = countCustomSamplers(shader.fragmentShader);
    assert.equal(customSamplers.length, 4, `${mat.name} should add exactly 4 bounce-light samplers`);
    const totalSamplers = countStandardBuiltins(mat) + customSamplers.length;
    if (totalSamplers > peakSamplers) peakSamplers = totalSamplers;
    assert.ok(
      totalSamplers <= 12,
      `${mat.name} exceeded peak <= 12 sampler budget (${totalSamplers}): ${customSamplers.join(', ')}`,
    );
    assert.ok(totalSamplers <= 16, `${mat.name} exceeded WebGL2 16-sampler limit (${totalSamplers})`);
  }
  assert.ok(peakSamplers <= 12, `peak fragment sampler count ${peakSamplers} exceeded 12`);
});

test('loft bounce controller runs sliced fallback, eases 0.65 s arrival, toggles cleanly, and disposes', async () => {
  const scene = buildLoftBounceScene(manifest);
  const controller = createLoftBounceController(scene, { useWorker: false });
  const stats = await controller.ready;
  assert.ok(stats !== null);
  assert.ok(stats.pageCount > 0);
  assert.ok(stats.textureBytes <= LOFT_BOUNCE_SCENE.maxMemoryBytes);

  controller.update(1.0);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 0);

  controller.update(1.325);
  assert.ok(
    LOFT_BOUNCE_UNIFORMS.uBounceStrength.value > 0.2 && LOFT_BOUNCE_UNIFORMS.uBounceStrength.value < 0.9,
    `expected mid-ramp arrival strength, got ${LOFT_BOUNCE_UNIFORMS.uBounceStrength.value}`,
  );

  controller.update(2.0);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 1);
  assert.equal(LOFT_STATIC_BOUNCE_UNIFORMS.uBounceStrength.value, 1);

  // Instant OFF -> ON toggle without resetting arrival
  controller.setEnabled(false);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 0);
  controller.update(2.05);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 0);

  controller.setEnabled(true);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 1);
  controller.update(2.066);
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 1);
  assert.equal(controller.stats()?.enabled, true);

  controller.dispose();
  assert.equal(LOFT_BOUNCE_UNIFORMS.uBounceStrength.value, 0);
  assert.equal(controller.stats(), null);
});
