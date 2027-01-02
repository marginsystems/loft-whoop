import * as THREE from 'three';

export interface WarmUpOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** What the room is drawn into during a flight. A shader is built for one kind of target only. */
  target: THREE.WebGLRenderTarget;
  /** How much is done, from 0 to 1. */
  onProgress?: (done: number) => void;
  /** Waits for the next picture, so that the loading bar keeps moving. */
  nextFrame?: () => Promise<unknown>;
  stopped?: () => boolean;
}

/** Longest stretch of work between two pictures of the loading bar, in milliseconds. */
const SLICE_MS = 8;

const inNextFrame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done));

type Drawable = THREE.Object3D & { material: THREE.Material | THREE.Material[]; geometry: THREE.BufferGeometry };

/** Things with the same key need the same work from the graphics card, so one of them stands for all. */
export function drawKey(thing: Drawable): string {
  const materials = Array.isArray(thing.material) ? thing.material : [thing.material];
  const layout = Object.entries(thing.geometry.attributes)
    .map(([name, a]) => `${name}${a.itemSize}${a.normalized ? 'n' : ''}${a.array.constructor.name}`)
    .sort()
    .join(',');
  const kind = [
    (thing as THREE.InstancedMesh).isInstancedMesh ? 'many' : '',
    (thing as THREE.SkinnedMesh).isSkinnedMesh ? 'bones' : '',
    thing.receiveShadow ? 'lit' : '',
    thing.castShadow ? 'casts' : '',
  ].join('');
  return `${materials.map((m) => m.uuid).join(',')}|${layout}|${kind}|${thing.type}`;
}

/**
 * Builds every shader and draws every kind of thing once behind the loading bar.
 *
 * First all shaders are handed over together: the graphics card builds those side by side while the page runs on.
 * Then one thing at a time is drawn. The first drawing of a kind costs a phone up to half a second, so the bar gets a
 * picture in between, and nothing stands still for long.
 */
export async function warmUp({
  renderer,
  scene,
  camera,
  target,
  onProgress = () => {},
  nextFrame = inNextFrame,
  stopped = () => false,
}: WarmUpOptions): Promise<void> {
  const before = renderer.getRenderTarget();
  const had = new Set(renderer.info.programs ?? []);
  renderer.setRenderTarget(target);
  renderer.compile(scene, camera);
  renderer.setRenderTarget(before);
  for (;;) {
    if (stopped()) return;
    const programs = (renderer.info.programs ?? []).filter((p) => !had.has(p)) as unknown as Array<{ isReady(): boolean }>;
    const ready = programs.filter((p) => p.isReady()).length;
    onProgress(programs.length ? (0.6 * ready) / programs.length : 0.6);
    if (ready === programs.length) break;
    await nextFrame();
  }

  const things = new Map<string, Drawable>();
  scene.traverse((o) => {
    const thing = o as Drawable;
    if (!thing.geometry || !thing.material) return;
    const key = drawKey(thing);
    if (!things.has(key)) things.set(key, thing);
  });

  // Only the thing in turn and the lights are on this layer. With other lights it would need other shaders.
  const LAYER = 31;
  const lights: THREE.Object3D[] = [];
  const shadowLights: Array<{ light: THREE.Light & { shadow: THREE.LightShadow }; mask: number }> = [];
  scene.traverse((o) => {
    if ((o as THREE.Light).isLight) {
      lights.push(o);
      const light = o as THREE.Light & { shadow?: THREE.LightShadow };
      if (light.castShadow && light.shadow?.camera) {
        shadowLights.push({
          light: light as THREE.Light & { shadow: THREE.LightShadow },
          mask: light.shadow.camera.layers.mask,
        });
      }
    }
  });
  const mask = camera.layers.mask;
  const prevShadowAutoUpdate = renderer.shadowMap.autoUpdate;
  let done = 0;
  let start = performance.now();
  for (const light of lights) light.layers.enable(LAYER);
  renderer.shadowMap.autoUpdate = false;
  try {
    for (const thing of things.values()) {
      const hidden: THREE.Object3D[] = [];
      for (let o: THREE.Object3D | null = thing; o; o = o.parent) {
        if (!o.visible) {
          hidden.push(o);
          o.visible = true;
        }
      }
      const culled = thing.frustumCulled;
      thing.frustumCulled = false;
      thing.layers.enable(LAYER);
      camera.layers.set(LAYER);
      if (thing.castShadow || done === 0) {
        for (const s of shadowLights) s.light.shadow.camera.layers.set(LAYER);
        renderer.shadowMap.needsUpdate = true;
      } else {
        renderer.shadowMap.needsUpdate = false;
      }
      renderer.setRenderTarget(target);
      try {
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(before);
        camera.layers.mask = mask;
        for (const s of shadowLights) s.light.shadow.camera.layers.mask = s.mask;
        thing.layers.disable(LAYER);
        thing.frustumCulled = culled;
        for (const o of hidden) o.visible = false;
      }
      done++;
      onProgress(0.6 + (0.4 * done) / things.size);
      if (performance.now() - start > SLICE_MS) {
        await nextFrame();
        if (stopped()) return;
        start = performance.now();
      }
    }
  } finally {
    renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
    for (const s of shadowLights) s.light.shadow.camera.layers.mask = s.mask;
    renderer.shadowMap.needsUpdate = true;
    for (const light of lights) light.layers.disable(LAYER);
  }
}
