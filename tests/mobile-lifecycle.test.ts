import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { LoftManifest } from '../src/types.ts';
import { sunShadowMapSize } from '../src/render/phone.ts';
import { bloomResolution, setSmaaMaskTextureType } from '../src/render/post-pipeline.ts';
import { createFrameLifecycle, disposeSceneResources, loseWebGLContext } from '../src/render/lifecycle.ts';
import { createLoftAtmosphere } from '../src/render/atmosphere.ts';
import { FlyAudioEngine } from '../src/audio/fly-audio.ts';

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('public/loft_manifest.json'), 'utf8'),
) as LoftManifest;

test('sunShadowMapSize halves shadow map dimensions on phones and keeps desktop at 2048', () => {
  assert.equal(sunShadowMapSize(true), 1024);
  assert.equal(sunShadowMapSize(false), 2048);
});

test('bloomResolution halves framebuffer dimensions on phones, keeps desktop unchanged, and clamps tiny inputs', () => {
  assert.deepEqual(bloomResolution(1440, 900, false), { width: 1440, height: 900 });
  assert.deepEqual(bloomResolution(2880, 1800, false), { width: 2880, height: 1800 });
  assert.deepEqual(bloomResolution(585, 1266, true), { width: 292, height: 633 });
  assert.deepEqual(bloomResolution(1280, 720, true), { width: 640, height: 360 });
  assert.deepEqual(bloomResolution(2, 3, true), { width: 2, height: 2 });
  assert.deepEqual(bloomResolution(0, 1, false), { width: 2, height: 2 });

  // Verify UnrealBloomPass internal targets match half resolution on phone at construction and after resize.
  const desktopSize = bloomResolution(1200, 800, false);
  const phoneSize = bloomResolution(1200, 800, true);
  const desktopBloom = new UnrealBloomPass(new THREE.Vector2(desktopSize.width, desktopSize.height), 0.14, 0.30, 1.48);
  const phoneBloom = new UnrealBloomPass(new THREE.Vector2(phoneSize.width, phoneSize.height), 0.14, 0.30, 1.48);

  assert.equal(desktopBloom.renderTargetBright.width, 600);
  assert.equal(desktopBloom.renderTargetBright.height, 400);
  assert.equal(phoneBloom.renderTargetBright.width, 300);
  assert.equal(phoneBloom.renderTargetBright.height, 200);

  const resizedPhone = bloomResolution(844 * 1.5, 390 * 1.5, true);
  phoneBloom.setSize(resizedPhone.width, resizedPhone.height);
  assert.equal(phoneBloom.renderTargetBright.width, Math.round(resizedPhone.width / 2));
  assert.equal(phoneBloom.renderTargetBright.height, Math.round(resizedPhone.height / 2));

  desktopBloom.dispose();
  phoneBloom.dispose();
});

test('setSmaaMaskTextureType switches Three.js 0.186 SMAAPass _edgesRT and _weightsRT to UnsignedByteType', () => {
  const prevImage = (globalThis as { Image?: unknown }).Image;
  (globalThis as { Image?: unknown }).Image = class {
    src = '';
    onload: (() => void) | null = null;
  };
  try {
    const smaa = new SMAAPass();
    const internal = smaa as unknown as {
      _edgesRT?: THREE.WebGLRenderTarget;
      _weightsRT?: THREE.WebGLRenderTarget;
    };

    assert.equal(internal._edgesRT?.texture.type, THREE.HalfFloatType);
    assert.equal(internal._weightsRT?.texture.type, THREE.HalfFloatType);

    const updated = setSmaaMaskTextureType(smaa, THREE.UnsignedByteType);
    assert.equal(updated, 2);
    assert.equal(internal._edgesRT?.texture.type, THREE.UnsignedByteType);
    assert.equal(internal._weightsRT?.texture.type, THREE.UnsignedByteType);

    // Resizing preserves the RGBA8 texture type.
    smaa.setSize(585, 1266);
    assert.equal(internal._edgesRT?.texture.type, THREE.UnsignedByteType);
    assert.equal(internal._weightsRT?.texture.type, THREE.UnsignedByteType);
    smaa.dispose();

    // Safely guarded when internal targets are missing or use un-underscored fallback names.
    assert.equal(setSmaaMaskTextureType({} as SMAAPass, THREE.UnsignedByteType), 0);
    const fallbackEdges = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    const fallbackWeights = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    assert.equal(
      setSmaaMaskTextureType(
        { edgesRT: fallbackEdges, weightsRT: fallbackWeights } as unknown as SMAAPass,
        THREE.UnsignedByteType,
      ),
      2,
    );
    assert.equal(fallbackEdges.texture.type, THREE.UnsignedByteType);
    assert.equal(fallbackWeights.texture.type, THREE.UnsignedByteType);
    fallbackEdges.dispose();
    fallbackWeights.dispose();
  } finally {
    if (prevImage === undefined) delete (globalThis as { Image?: unknown }).Image;
    else (globalThis as { Image?: unknown }).Image = prevImage;
  }
});

interface RafHarness {
  pending: Map<number, (ts: number) => void>;
  cancelled: number[];
  requestFrame: (cb: (ts: number) => void) => number;
  cancelFrame: (id: number) => void;
  flushNext: (ts: number) => void;
}

function createRafHarness(): RafHarness {
  let nextId = 1;
  const pending = new Map<number, (ts: number) => void>();
  const cancelled: number[] = [];
  return {
    pending,
    cancelled,
    requestFrame(cb) {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelFrame(id) {
      cancelled.push(id);
      pending.delete(id);
    },
    flushNext(ts) {
      const entry = pending.entries().next().value as [number, (t: number) => void] | undefined;
      assert.ok(entry, 'Expected a scheduled animation frame');
      const [id, cb] = entry;
      pending.delete(id);
      cb(ts);
    },
  };
}

test('createFrameLifecycle pauses RAF while hidden, resets dt clock on resume, and never stacks duplicate RAF chains', () => {
  const raf = createRafHarness();
  let clockMs = 1000;
  const dts: number[] = [];
  let hideCalls = 0;

  const lifecycle = createFrameLifecycle({
    phone: false,
    initialHidden: false,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    now: () => clockMs,
    onFrame: (dt) => dts.push(dt),
    onHide: () => hideCalls++,
    onReload: () => assert.fail('Should not reload'),
    onDispose: () => {},
  });

  lifecycle.start();
  lifecycle.start(); // Duplicate start must be a no-op
  assert.equal(raf.pending.size, 1);

  clockMs = 1016;
  raf.flushNext(clockMs);
  assert.equal(dts.length, 1);
  assert.ok(Math.abs(dts[0] - 0.016) < 1e-6);
  assert.equal(raf.pending.size, 1);

  const pendingIdBeforeHide = lifecycle.getState().rafId;
  assert.notEqual(pendingIdBeforeHide, null);

  // Tab hidden: cancels single pending RAF and fires onHide.
  lifecycle.handleVisibilityChange(true);
  assert.equal(hideCalls, 1);
  assert.equal(raf.pending.size, 0);
  assert.equal(lifecycle.getState().rafId, null);
  assert.deepEqual(raf.cancelled, [pendingIdBeforeHide]);

  // Tab stays hidden for 30 seconds, then becomes visible again.
  clockMs = 31_000;
  lifecycle.handleVisibilityChange(false);
  lifecycle.handleVisibilityChange(false); // Duplicate visible event must not stack RAF
  assert.equal(raf.pending.size, 1);

  clockMs = 31_016;
  raf.flushNext(clockMs);
  assert.equal(dts.length, 2);
  assert.ok(Math.abs(dts[1] - 0.016) < 1e-6, `Expected reset dt ~0.016 after 30s hidden, got ${dts[1]}`);
  assert.equal(raf.pending.size, 1);
});

test('createFrameLifecycle defers startup RAF when initially hidden until tab becomes visible', () => {
  const raf = createRafHarness();
  let clockMs = 500;
  const dts: number[] = [];

  const lifecycle = createFrameLifecycle({
    phone: true,
    initialHidden: true,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    now: () => clockMs,
    onFrame: (dt) => dts.push(dt),
    onReload: () => {},
    onDispose: () => {},
  });

  lifecycle.start();
  assert.equal(raf.pending.size, 0);
  assert.equal(lifecycle.getState().rafId, null);

  clockMs = 5000;
  lifecycle.handleVisibilityChange(false);
  assert.equal(raf.pending.size, 1);

  clockMs = 5016;
  raf.flushNext(clockMs);
  assert.equal(dts.length, 1);
  assert.ok(Math.abs(dts[0] - 0.016) < 1e-6);
});

test('createFrameLifecycle handles WebGL context loss and restores cleanly (reloads on phone, resumes on desktop)', () => {
  // Phone path: reload on webglcontextrestored
  {
    const raf = createRafHarness();
    let prevented = false;
    let lostCalls = 0;
    let reloadCalls = 0;

    const lifecycle = createFrameLifecycle({
      phone: true,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      now: () => 1000,
      onFrame: () => {},
      onContextLost: () => lostCalls++,
      onReload: () => reloadCalls++,
      onDispose: () => {},
    });

    lifecycle.start();
    assert.equal(raf.pending.size, 1);

    lifecycle.handleContextLost({ preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(lostCalls, 1);
    assert.equal(lifecycle.getState().contextLost, true);
    assert.equal(raf.pending.size, 0);

    // Becoming visible while context is still lost must not schedule RAF.
    lifecycle.handleVisibilityChange(false);
    assert.equal(raf.pending.size, 0);

    lifecycle.handleContextRestored();
    assert.equal(reloadCalls, 1);
    assert.equal(lifecycle.getState().contextLost, false);
    assert.equal(raf.pending.size, 0);
  }

  // Desktop path: resume single RAF when visible, stay paused when hidden
  {
    const raf = createRafHarness();
    let clockMs = 1000;
    let restoredCalls = 0;
    let reloadCalls = 0;
    const dts: number[] = [];

    const lifecycle = createFrameLifecycle({
      phone: false,
      requestFrame: raf.requestFrame,
      cancelFrame: raf.cancelFrame,
      now: () => clockMs,
      onFrame: (dt) => dts.push(dt),
      onContextRestored: () => restoredCalls++,
      onReload: () => reloadCalls++,
      onDispose: () => {},
    });

    lifecycle.start();
    lifecycle.handleContextLost({ preventDefault: () => {} });
    assert.equal(raf.pending.size, 0);

    // Context restored while hidden: do not resume RAF until visible.
    lifecycle.handleVisibilityChange(true);
    clockMs = 10_000;
    lifecycle.handleContextRestored();
    assert.equal(restoredCalls, 1);
    assert.equal(reloadCalls, 0);
    assert.equal(raf.pending.size, 0);

    clockMs = 12_000;
    lifecycle.handleVisibilityChange(false);
    assert.equal(raf.pending.size, 1);
    clockMs = 12_016;
    raf.flushNext(clockMs);
    assert.equal(dts.length, 1);
    assert.ok(Math.abs(dts[0] - 0.016) < 1e-6);
  }
});

test('createFrameLifecycle skips BFCache pagehide and runs teardown strictly once across pagehide + beforeunload', () => {
  const raf = createRafHarness();
  let disposeCalls = 0;
  let preventedAfterDispose = false;

  const lifecycle = createFrameLifecycle({
    phone: true,
    requestFrame: raf.requestFrame,
    cancelFrame: raf.cancelFrame,
    now: () => 1000,
    onFrame: () => {},
    onReload: () => assert.fail('Must not reload after dispose'),
    onDispose: () => disposeCalls++,
  });

  lifecycle.start();
  assert.equal(raf.pending.size, 1);

  // BFCache persistence keeps GPU resources alive.
  lifecycle.handlePageHide({ persisted: true });
  assert.equal(disposeCalls, 0);
  assert.equal(lifecycle.getState().disposed, false);
  assert.equal(raf.pending.size, 1);

  // Real pagehide triggers teardown once; follow-up beforeunload is a no-op.
  lifecycle.handlePageHide({ persisted: false });
  lifecycle.dispose();
  lifecycle.handlePageHide({ persisted: false });
  assert.equal(disposeCalls, 1);
  assert.equal(lifecycle.getState().disposed, true);
  assert.equal(raf.pending.size, 0);

  // Subsequent lifecycle events after disposal never restart RAF or preventDefault.
  lifecycle.handleVisibilityChange(false);
  lifecycle.handleContextLost({ preventDefault: () => { preventedAfterDispose = true; } });
  lifecycle.handleContextRestored();
  assert.equal(preventedAfterDispose, false);
  assert.equal(raf.pending.size, 0);
});

test('disposeSceneResources deduplicates shared geometries, materials, textures, environment, and lights', () => {
  const scene = new THREE.Scene();

  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const uniqueGeo = new THREE.SphereGeometry(0.5, 8, 8);
  const sharedTex = new THREE.Texture();
  const uniformTex = new THREE.Texture();
  const envTex = new THREE.Texture();

  const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex, roughnessMap: sharedTex });
  const shaderMat = new THREE.ShaderMaterial({
    uniforms: {
      tCustom: { value: uniformTex },
      tShared: { value: sharedTex },
    },
  });

  const meshA = new THREE.Mesh(sharedGeo, sharedMat);
  const meshB = new THREE.Mesh(sharedGeo, [sharedMat, shaderMat]);
  const meshC = new THREE.Mesh(uniqueGeo, shaderMat);
  const light = new THREE.DirectionalLight(0xffffff, 1);
  const fakeShadowMap = new THREE.WebGLRenderTarget(16, 16);
  light.shadow.map = fakeShadowMap;

  scene.environment = envTex;
  scene.add(meshA, meshB, meshC, light);

  const counts = new Map<object, number>();
  const track = (obj: { dispose: () => void }) => {
    const orig = obj.dispose.bind(obj);
    obj.dispose = () => {
      counts.set(obj, (counts.get(obj) ?? 0) + 1);
      orig();
    };
  };

  for (const item of [sharedGeo, uniqueGeo, sharedMat, shaderMat, sharedTex, uniformTex, envTex, fakeShadowMap]) {
    track(item);
  }

  const summary = disposeSceneResources(scene);
  assert.deepEqual(summary, { geometries: 2, materials: 2, textures: 3, lights: 1 });
  assert.equal(scene.environment, null);

  for (const item of [sharedGeo, uniqueGeo, sharedMat, shaderMat, sharedTex, uniformTex, envTex, fakeShadowMap]) {
    assert.equal(counts.get(item), 1, 'Each unique resource must be disposed exactly once');
  }
});

test('loseWebGLContext invokes WEBGL_lose_context safely and tolerates missing or throwing contexts', () => {
  let lost = 0;
  const okRenderer = {
    getContext: () => ({
      getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: () => { lost++; } } : null),
    }),
  } as unknown as Pick<THREE.WebGLRenderer, 'getContext'>;

  assert.equal(loseWebGLContext(okRenderer), true);
  assert.equal(lost, 1);

  const missingExt = {
    getContext: () => ({ getExtension: () => null }),
  } as unknown as Pick<THREE.WebGLRenderer, 'getContext'>;
  assert.equal(loseWebGLContext(missingExt), false);

  const throwing = {
    getContext: () => {
      throw new Error('context already gone');
    },
  } as unknown as Pick<THREE.WebGLRenderer, 'getContext'>;
  assert.equal(loseWebGLContext(throwing), false);
});

test('LoftAtmosphere.dispose and FlyAudioEngine.dispose clean up idempotently', () => {
  const atmosphere = createLoftAtmosphere(manifest, 1);
  let disposedObjects = 0;
  const seen = new Set<object>();
  atmosphere.group.traverse((obj) => {
    const withGeo = obj as THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material };
    for (const res of [withGeo.geometry, withGeo.material]) {
      if (res && !seen.has(res)) {
        seen.add(res);
        const orig = res.dispose.bind(res);
        res.dispose = () => {
          disposedObjects++;
          orig();
        };
      }
    }
  });
  assert.ok(seen.size >= 6);
  atmosphere.dispose();
  atmosphere.dispose(); // Idempotent second call
  assert.equal(disposedObjects, seen.size);

  const audio = new FlyAudioEngine();
  audio.dispose();
  audio.dispose();
});
