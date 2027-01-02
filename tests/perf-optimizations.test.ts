import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import type { LoftManifest, SnackItem, Vec3Tuple } from '../src/types.ts';
import { warmUp } from '../src/render/warm-up.ts';
import {
  applyCyclesLightmapsToLoft,
  mergeStaticLoftMeshes,
  releaseUploadedTextureCpuMemory,
} from '../src/render/lightmap-material.ts';
import { LoftInteractablesVisuals } from '../src/render/loft-interactables.ts';
import { createLoftAtmosphere } from '../src/render/atmosphere.ts';
import { pointToOBB, pointToOBBDist, segmentIntersectsObbAabb } from '../src/sim/collision.ts';
import { hasClearTongueLOS } from '../src/sim/lizard-ai.ts';
import { FlyAudioEngine } from '../src/audio/fly-audio.ts';

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('public/loft_manifest.json'), 'utf8'),
) as LoftManifest;

function makeBoxWithUv1(w = 1, h = 1, d = 1): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.setAttribute('uv1', g.attributes.uv.clone());
  return g;
}

test('warmUp isolates shadow-casting lights per castShadow thing, skips non-casters, and restores state', async () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.04, 65);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.castShadow = true;
  const origShadowMask = sun.shadow.camera.layers.mask;
  scene.add(sun);

  const matA = new THREE.MeshStandardMaterial({ color: 0xff0000 });
  const matB = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
  const matC = new THREE.MeshStandardMaterial({ color: 0x0000ff });

  const casterVisible = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matA);
  casterVisible.castShadow = true;
  const casterHidden = new THREE.Mesh(new THREE.SphereGeometry(0.5, 6, 6), matB);
  casterHidden.castShadow = true;
  casterHidden.visible = false;
  const nonCaster = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), matC);
  nonCaster.castShadow = false;
  scene.add(casterVisible, casterHidden, nonCaster);

  const renderLog: Array<{ autoUpdate: boolean; needsUpdate: boolean; shadowMask: number; layer31Objects: THREE.Object3D[] }> = [];
  let activeTarget: THREE.WebGLRenderTarget | null = null;
  const fakeTarget = new THREE.WebGLRenderTarget(16, 16);
  const fakeRenderer = {
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false },
    info: { programs: [] },
    getRenderTarget: () => activeTarget,
    setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => {
      activeTarget = rt;
    },
    compile: () => {},
    render: (sc: THREE.Scene, cam: THREE.Camera) => {
      const layer31Objects: THREE.Object3D[] = [];
      sc.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.visible && o.layers.test(cam.layers)) {
          layer31Objects.push(o);
        }
      });
      renderLog.push({
        autoUpdate: fakeRenderer.shadowMap.autoUpdate,
        needsUpdate: fakeRenderer.shadowMap.needsUpdate,
        shadowMask: sun.shadow.camera.layers.mask,
        layer31Objects,
      });
      fakeRenderer.shadowMap.needsUpdate = false;
    },
  } as unknown as THREE.WebGLRenderer;

  await warmUp({
    renderer: fakeRenderer,
    scene,
    camera,
    target: fakeTarget,
    nextFrame: async () => {},
  });

  assert.equal(renderLog.length, 3);
  const layer31Mask = (1 << 31) >>> 0;
  for (const entry of renderLog) {
    assert.equal(entry.autoUpdate, false, 'shadowMap.autoUpdate must be false during warmUp loop');
    assert.equal(entry.layer31Objects.length, 1);
    const drawn = entry.layer31Objects[0];
    if (drawn.castShadow) {
      assert.equal(entry.needsUpdate, true, 'castShadow thing must trigger its own shadow depth draw');
      assert.equal(entry.shadowMask >>> 0, layer31Mask, 'shadow camera must be isolated to LAYER 31');
    } else {
      assert.equal(entry.needsUpdate, false, 'non-caster must skip shadow pass');
    }
  }

  // Post-warmUp restoration guarantees
  assert.equal(fakeRenderer.shadowMap.autoUpdate, true);
  assert.equal(fakeRenderer.shadowMap.needsUpdate, true);
  assert.equal(sun.shadow.camera.layers.mask, origShadowMask);
  assert.equal(casterHidden.visible, false);
  assert.equal(activeTarget, null);

  fakeTarget.dispose();
  for (const m of [casterVisible, casterHidden, nonCaster]) m.geometry.dispose();
  for (const mat of [matA, matB, matC]) mat.dispose();
});

test('warmUp makes the shadow picture with the first thing, even when that thing casts none', async () => {
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.castShadow = true;
  const first = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
  const second = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial());
  const caster = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  caster.castShadow = true;
  scene.add(sun, first, second, caster);

  const asked: boolean[] = [];
  const shadowMap = { enabled: true, autoUpdate: true, needsUpdate: false };
  const target = new THREE.WebGLRenderTarget(16, 16);
  await warmUp({
    renderer: {
      shadowMap,
      info: { programs: [] },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      compile: () => {},
      render: () => {
        asked.push(shadowMap.needsUpdate);
      },
    } as unknown as THREE.WebGLRenderer,
    scene,
    camera: new THREE.PerspectiveCamera(),
    target,
    nextFrame: async () => {},
  });

  assert.deepEqual(asked, [true, false, true]);
  target.dispose();
  for (const mesh of [first, second, caster]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

test('applyCyclesLightmapsToLoft deduplicates materials, mutates single-atlas in place, sets FrontSide & non-casters, and merges static loft meshes', () => {
  const root = new THREE.Group();
  const sharedTex = new THREE.Texture();

  // Two identical GLB materials (like tea_set_01 & tea_set_01.001) on same atlas with roughness=1 + roughnessMap
  const roughTex = new THREE.Texture();
  const dupMat1 = new THREE.MeshStandardMaterial({ name: 'tea_set_01', map: sharedTex, roughnessMap: roughTex, roughness: 1.0, side: THREE.DoubleSide });
  const dupMat2 = new THREE.MeshStandardMaterial({ name: 'tea_set_01.001', map: sharedTex, roughnessMap: roughTex, roughness: 1.0, side: THREE.DoubleSide });
  let dupMat2Disposed = 0;
  dupMat2.dispose = () => { dupMat2Disposed++; };

  const cup = new THREE.Mesh(makeBoxWithUv1(0.1, 0.1, 0.1), dupMat1);
  cup.name = 'Prop_DiningCup';
  cup.position.set(1.0, 0.8, 1.2);
  const saucer = new THREE.Mesh(makeBoxWithUv1(0.15, 0.02, 0.15), dupMat1);
  saucer.name = 'Prop_DiningSaucer';
  saucer.position.set(1.0, 0.78, 1.2);
  const plate = new THREE.Mesh(makeBoxWithUv1(0.2, 0.02, 0.2), dupMat2);
  plate.name = 'Prop_DiningPlate';
  plate.position.set(1.5, 0.8, 1.2);
  root.add(cup, saucer, plate);

  // Verified closed Arch_PlasterWall solids (outward non-caster vs interior caster) with roughness=1 + roughnessMap
  const plasterMat = new THREE.MeshStandardMaterial({ name: 'Arch_PlasterWall', roughnessMap: roughTex, roughness: 1.0, side: THREE.DoubleSide });
  const wallNorth = new THREE.Mesh(makeBoxWithUv1(10, 3.6, 0.3), plasterMat);
  wallNorth.name = 'Arch_WallNorth';
  const wallWest = new THREE.Mesh(makeBoxWithUv1(0.3, 3.6, 7), plasterMat);
  wallWest.name = 'Arch_WallWest';
  const wallEast = new THREE.Mesh(makeBoxWithUv1(0.3, 3.6, 7), plasterMat);
  wallEast.name = 'Arch_WallEast';
  root.add(wallNorth, wallWest, wallEast);

  // Curtain must stay DoubleSide
  const curtainMat = new THREE.MeshStandardMaterial({ name: 'Arch_LinenCurtain', side: THREE.DoubleSide });
  const curtainL = new THREE.Mesh(makeBoxWithUv1(0.5, 3, 0.1), curtainMat);
  curtainL.name = 'Arch_CurtainL';
  root.add(curtainL);

  // Multi-primitive outward non-caster (Prop_FrameWest parent group with child meshes)
  const frameGroup = new THREE.Group();
  frameGroup.name = 'Prop_FrameWest';
  const frameGlassMat = new THREE.MeshStandardMaterial({ name: 'hanging_picture_frame_02_glass', transparent: true, opacity: 0.3, side: THREE.DoubleSide });
  const frameChild = new THREE.Mesh(makeBoxWithUv1(0.1, 0.5, 0.7), frameGlassMat);
  frameChild.name = 'Prop_FrameWest_1';
  frameGroup.add(frameChild);
  root.add(frameGroup);

  // Three WindowGlass panes + DeskLampBulb
  const origGlassMat = new THREE.MeshStandardMaterial({ name: 'WindowGlass', transparent: true });
  let origGlassDisposed = 0;
  origGlassMat.dispose = () => { origGlassDisposed++; };
  for (let i = 0; i < 3; i++) {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.6), origGlassMat);
    pane.name = `WindowGlass_${i}`;
    pane.position.set((i - 1) * 3.1, 1.8, 3.4);
    root.add(pane);
  }
  const origBulbMat = new THREE.MeshStandardMaterial({ name: 'DeskLampBulb_Emissive' });
  let origBulbDisposed = 0;
  origBulbMat.dispose = () => { origBulbDisposed++; };
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), origBulbMat);
  bulb.name = 'Prop_DeskLampBulb';
  root.add(bulb);

  // High-triangle cross-room pair (>10K tris spread >2.5m) must NOT merge
  const highTriMat = new THREE.MeshStandardMaterial({ name: 'ceramic_vase_01', side: THREE.DoubleSide });
  const highGeoA = new THREE.SphereGeometry(0.1, 64, 48); // ~6016 tris
  highGeoA.setAttribute('uv1', highGeoA.attributes.uv.clone());
  const highGeoB = new THREE.SphereGeometry(0.1, 64, 48); // ~6016 tris (total > 12K)
  highGeoB.setAttribute('uv1', highGeoB.attributes.uv.clone());
  const vaseA = new THREE.Mesh(highGeoA, highTriMat);
  vaseA.name = 'Prop_CoffeeVase';
  vaseA.position.set(-2.8, 0.7, -0.7);
  const vaseB = new THREE.Mesh(highGeoB, highTriMat);
  vaseB.name = 'Prop_DiningVase';
  vaseB.position.set(1.6, 0.9, 1.2);
  root.add(vaseA, vaseB);

  const lightmaps: Record<string, THREE.Texture> = {
    arch: new THREE.Texture(),
    furniture: new THREE.Texture(),
    props: new THREE.Texture(),
    foliage: new THREE.Texture(),
  };

  applyCyclesLightmapsToLoft(root, manifest, lightmaps);

  // Deduplication & in-place mutation checks (including shared roughness=1 + roughnessMap material)
  assert.equal(cup.material, dupMat1, 'single-atlas source material mutates in place');
  assert.equal(saucer.material, dupMat1, 'second mesh sharing mutated single-atlas material must not clone');
  assert.equal(plate.material, dupMat1, 'duplicate GLB material deduplicates to canonical material');
  assert.equal(wallNorth.material, plasterMat);
  assert.equal(wallWest.material, plasterMat, 'shared plasterMat with roughnessMap must stay single instance');
  assert.equal(wallEast.material, plasterMat);
  assert.equal(dupMat2Disposed, 1, 'replaced duplicate material is disposed');
  assert.equal(origGlassDisposed, 1, 'replaced WindowGlass GLB material is disposed');
  assert.equal(origBulbDisposed, 1, 'replaced DeskLampBulb GLB material is disposed');

  // FrontSide vs DoubleSide & shadow caster rules
  assert.equal(plasterMat.side, THREE.FrontSide);
  assert.equal(curtainMat.side, THREE.DoubleSide);
  assert.equal((bulb.material as THREE.Material).side, THREE.FrontSide);
  assert.equal(dupMat1.side, THREE.DoubleSide, 'Poly Haven props stay DoubleSide');
  assert.equal(wallNorth.castShadow, false);
  assert.equal(wallNorth.receiveShadow, true);
  assert.equal(wallWest.castShadow, false);
  assert.equal(wallEast.castShadow, true);
  assert.equal(frameChild.castShadow, false, 'multi-primitive child of outward Prop_FrameWest is non-caster');
  assert.equal(frameChild.receiveShadow, true);

  // All 3 WindowGlass meshes share 1 MeshPhysicalMaterial
  const glassMeshes = root.children.filter((o) => o.name.startsWith('WindowGlass')) as THREE.Mesh[];
  assert.equal(glassMeshes.length, 3);
  assert.equal(glassMeshes[0].material, glassMeshes[1].material);
  assert.equal(glassMeshes[1].material, glassMeshes[2].material);

  // Runtime merge check
  const stats = mergeStaticLoftMeshes(root);
  assert.ok(stats.mergedGroups >= 3, `expected >= 3 merged groups, got ${stats.mergedGroups}`);
  assert.ok(stats.removedMeshes >= 4, `expected >= 4 removed meshes, got ${stats.removedMeshes}`);
  // High-tri cross-room vases must remain separate
  assert.equal(vaseA.parent, root);
  assert.equal(vaseB.parent, root);
  // Coplanar WindowGlass panes merged into 1 mesh
  const remainingGlass = root.children.filter(
    (o) => o instanceof THREE.Mesh && (o.material as THREE.Material).name === 'WindowGlass_Shared',
  );
  assert.equal(remainingGlass.length, 1);

  for (const tex of Object.values(lightmaps)) tex.dispose();
  sharedTex.dispose();
  roughTex.dispose();
});

test('applyCyclesLightmapsToLoft clones instead of mutating when a material is shared with a non-lightmapped mesh', () => {
  const root = new THREE.Group();
  const sharedMat = new THREE.MeshStandardMaterial({ name: 'Arch_TrimWood', side: THREE.DoubleSide });
  let origDisposed = 0;
  sharedMat.dispose = () => { origDisposed++; };

  const mapped = new THREE.Mesh(makeBoxWithUv1(1, 1, 1), sharedMat);
  mapped.name = 'Arch_WinSill_0';
  const unmappedNoUv1 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), sharedMat);
  unmappedNoUv1.name = 'Arch_WinSill_1';
  root.add(mapped, unmappedNoUv1);

  const lightmaps: Record<string, THREE.Texture> = {
    arch: new THREE.Texture(),
  };

  applyCyclesLightmapsToLoft(root, manifest, lightmaps);

  assert.equal(unmappedNoUv1.material, sharedMat, 'uv1-less mesh keeps original material');
  assert.equal(sharedMat.lightMap, null, 'uv1-less mesh material must not receive a lightmap');
  assert.equal(sharedMat.side, THREE.DoubleSide, 'uv1-less mesh material must not pick up FrontSide change');
  assert.notEqual(mapped.material, sharedMat, 'lightmapped mesh must clone shared material instead of mutating in place');
  assert.equal((mapped.material as THREE.MeshStandardMaterial).lightMap, lightmaps.arch);
  assert.equal((mapped.material as THREE.MeshStandardMaterial).side, THREE.FrontSide);
  assert.equal(origDisposed, 0, 'original material still used by uv1-less mesh must not be disposed');

  mapped.geometry.dispose();
  unmappedNoUv1.geometry.dispose();
  (mapped.material as THREE.Material).dispose();
  lightmaps.arch.dispose();
});

test('LoftInteractablesVisuals reuses snack resources across syncSnacks, uses 1 InstancedMesh burst pool, and disposes cleanly', () => {
  const visuals = new LoftInteractablesVisuals();
  const snacks: SnackItem[] = [
    { id: 's1', label: 'Croissant', kind: 'croissant', position: [1, 1, 1], collected: false, respawnTimer: 0 },
    { id: 's2', label: 'Sugar', kind: 'sugar', position: [2, 1, 1], collected: false, respawnTimer: 0 },
    { id: 's3', label: 'Croissant 2', kind: 'croissant', position: [3, 1, 1], collected: false, respawnTimer: 0 },
  ];

  visuals.syncSnacks(snacks);
  const captureSnackResources = () => {
    const geoms = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    let instancedMeshes = 0;
    visuals.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) instancedMeshes++;
      if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh)) {
        geoms.add(o.geometry);
        if (!Array.isArray(o.material)) mats.add(o.material);
      }
    });
    return { geoms, mats, instancedMeshes };
  };

  const first = captureSnackResources();
  assert.equal(first.instancedMeshes, 1, 'burst pool must be a single InstancedMesh');
  const burstMesh = visuals.group.children.find((c) => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh;
  assert.ok(burstMesh.instanceColor !== null, 'instanceColor must be initialized before warmUp');
  assert.equal(burstMesh.count, 1, 'dummy instance count=1 ensures warmUp executes draw');
  assert.equal(burstMesh.visible, false);

  // Second syncSnacks simulates restart and must reuse identical geometries & materials
  visuals.syncSnacks(snacks);
  const second = captureSnackResources();
  assert.deepEqual([...second.geoms], [...first.geoms]);
  assert.deepEqual([...second.mats], [...first.mats]);

  // Trigger burst, update, and verify it activates then hides again once finished
  visuals.triggerBurst([1, 1, 1], 0x7effc6);
  visuals.update(snacks, false, 0.1, 0.016);
  assert.equal(burstMesh.visible, true);
  assert.equal(burstMesh.count, 12);
  visuals.update(snacks, false, 1.5, 1.2);
  assert.equal(burstMesh.visible, false);

  visuals.dispose();
  visuals.dispose(); // idempotent
});

test('releaseUploadedTextureCpuMemory clears CompressedTexture mipmaps and lightmap images without bumping version', () => {
  const root = new THREE.Group();
  const mipData = new Uint8Array(64);
  const compTex = new THREE.CompressedTexture(
    [{ data: mipData, width: 128, height: 128 }],
    128,
    128,
  );
  const compSource = compTex.source;
  const compVersionBefore = compTex.version;

  const lmTex = new THREE.Texture({ width: 512, height: 512, pixels: new Uint8Array(16) } as unknown as HTMLImageElement);
  const lmSource = lmTex.source;
  const lmVersionBefore = lmTex.version;

  const mat = new THREE.MeshStandardMaterial({ map: compTex, lightMap: lmTex });
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), mat));

  const released = releaseUploadedTextureCpuMemory(root, { arch: lmTex });
  assert.equal(released, 2);
  assert.equal(compTex.mipmaps.length, 0);
  assert.equal(compTex.source, compSource, 'must preserve texture.source WeakMap identity');
  assert.deepEqual(compTex.image, { width: 128, height: 128 });
  assert.equal(compTex.version, compVersionBefore);
  assert.equal(lmTex.source, lmSource);
  assert.deepEqual(lmTex.image, { width: 512, height: 512 });
  assert.equal(lmTex.version, lmVersionBefore);

  mat.dispose();
  compTex.dispose();
  lmTex.dispose();
});

test('pointToOBBDist matches pointToOBB.dist across all 59 loft colliders and segmentIntersectsObbAabb has zero false negatives', () => {
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (const obb of manifest.colliders) {
    // Test center (deep inside), near corners, and outside points
    const samples: Vec3Tuple[] = [
      obb.center,
      [obb.center[0] + obb.halfExtents[0] * 0.5, obb.center[1], obb.center[2] - obb.halfExtents[2] * 0.5],
      [obb.center[0] + obb.halfExtents[0] + 0.08, obb.center[1] + 0.05, obb.center[2] - obb.halfExtents[2] - 0.12],
      [obb.center[0] - 0.5, obb.center[1] + 0.4, obb.center[2] + 0.6],
    ];
    for (const [px, py, pz] of samples) {
      const fast = pointToOBBDist(px, py, pz, obb);
      const full = pointToOBB(px, py, pz, obb).dist;
      assert.ok(Math.abs(fast - full) < 1e-12, `mismatch on ${obb.id}: fast=${fast} full=${full}`);
    }
  }

  // Verify zero false negatives for segmentIntersectsObbAabb vs brute-force pointToOBBDist on 400 random segments
  for (let s = 0; s < 400; s++) {
    const a: Vec3Tuple = [-5 + rand() * 10, rand() * 3.6, -3.4 + rand() * 6.8];
    const b: Vec3Tuple = [-5 + rand() * 10, rand() * 3.6, -3.4 + rand() * 6.8];
    let bruteBlocked = false;
    for (let k = 1; k < 8 && !bruteBlocked; k++) {
      const t = k / 8;
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      const z = a[2] + (b[2] - a[2]) * t;
      for (const c of manifest.colliders) {
        if (c.id.startsWith('Arch_CeilingBeam') || c.id.startsWith('Col_Plant')) continue;
        if (pointToOBB(x, y, z, c).dist < 0.03) {
          assert.equal(
            segmentIntersectsObbAabb(a[0], a[1], a[2], b[0], b[1], b[2], c, 0.03),
            true,
            `segmentIntersectsObbAabb falsely rejected ${c.id}`,
          );
          bruteBlocked = true;
          break;
        }
      }
    }
    assert.equal(hasClearTongueLOS(a, b, manifest.colliders), !bruteBlocked);
  }
});

test('createLoftAtmosphere merges 6 sunbeam shafts into 2 meshes and gates idle sparks', () => {
  const atmosphere = createLoftAtmosphere(manifest, 1);
  const meshes: THREE.Mesh[] = [];
  const points: THREE.Points[] = [];
  atmosphere.group.traverse((o) => {
    if (o instanceof THREE.Mesh) meshes.push(o);
    if (o instanceof THREE.Points) points.push(o);
  });
  assert.equal(meshes.length, 2, '6 sunbeam shafts should merge into 2 meshes (outer + inner)');
  assert.equal(points.length, 2, 'motes + sparks Points');
  const sparks = points.find((p) => p.renderOrder === 4)!;
  assert.equal(sparks.visible, false, 'sparks must start hidden when idle');

  atmosphere.spawnBumpParticles([0, 1, 0], [0, 1, 0], 1.0);
  assert.equal(sparks.visible, true);
  atmosphere.update(0.5, 0.016);
  assert.equal(sparks.visible, true);
  atmosphere.update(2.0, 1.5);
  assert.equal(sparks.visible, false, 'sparks must hide again after fading out');

  atmosphere.dispose();
});

test('FlyAudioEngine suspend and resumeIfActive are safe before init and after dispose', () => {
  const audio = new FlyAudioEngine();
  audio.suspend();
  audio.resumeIfActive();
  audio.dispose();
  audio.suspend();
  audio.resumeIfActive();
});
