import * as THREE from 'three';

export interface FrameLifecycleOptions {
  phone: boolean;
  initialHidden?: boolean;
  requestFrame: (cb: (timestamp: number) => void) => number;
  cancelFrame: (id: number) => void;
  now: () => number;
  onFrame: (dt: number, timestamp: number) => void;
  onHide?: () => void;
  onContextLost?: () => void;
  onContextRestored?: () => void;
  onReload: () => void;
  onDispose: () => void;
}

export interface FrameLifecycleState {
  started: boolean;
  hidden: boolean;
  contextLost: boolean;
  disposed: boolean;
  rafId: number | null;
}

export interface FrameLifecycle {
  /** Starts the single-RAF animation loop if visible, healthy, and not disposed. */
  start: () => void;
  /** Handles document visibility transitions without stacking duplicate RAF handles. */
  handleVisibilityChange: (hidden: boolean) => void;
  /** Handles canvas webglcontextlost by preventing default, cancelling RAF, and pausing. */
  handleContextLost: (event: { preventDefault: () => void }) => void;
  /** Handles canvas webglcontextrestored: reloads on phone, resumes cleanly on desktop. */
  handleContextRestored: () => void;
  /** Handles window pagehide; skips teardown when the browser saves the page into BFCache. */
  handlePageHide: (event: { persisted: boolean }) => void;
  /** Idempotently cancels RAF and runs the teardown callback once. */
  dispose: () => void;
  getState: () => FrameLifecycleState;
}

/**
 * Coordinates a single-RAF render loop with visibility pausing, WebGL context-loss recovery,
 * and idempotent pagehide/beforeunload teardown.
 */
export function createFrameLifecycle(options: FrameLifecycleOptions): FrameLifecycle {
  const {
    phone,
    requestFrame,
    cancelFrame,
    now,
    onFrame,
    onHide,
    onContextLost,
    onContextRestored,
    onReload,
    onDispose,
  } = options;

  let started = false;
  let hidden = Boolean(options.initialHidden);
  let contextLost = false;
  let disposed = false;
  let rafId: number | null = null;
  let lastTime = now();

  const cancelPendingFrame = (): void => {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
  };

  const step = (timestamp: number): void => {
    rafId = null;
    if (disposed || hidden || contextLost) return;
    const dt = Math.min(0.05, Math.max(0.001, (timestamp - lastTime) / 1000));
    lastTime = timestamp;
    try {
      onFrame(dt, timestamp);
    } finally {
      scheduleIfActive();
    }
  };

  const scheduleIfActive = (): void => {
    if (!started || disposed || hidden || contextLost || rafId !== null) return;
    rafId = requestFrame(step);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelPendingFrame();
    onDispose();
  };

  return {
    start() {
      if (disposed || started) return;
      started = true;
      lastTime = now();
      scheduleIfActive();
    },

    handleVisibilityChange(nextHidden: boolean) {
      const wasHidden = hidden;
      hidden = nextHidden;
      if (hidden) {
        cancelPendingFrame();
        onHide?.();
        return;
      }
      if (!disposed && !contextLost) {
        if (wasHidden || rafId === null) {
          lastTime = now();
        }
        scheduleIfActive();
      }
    },

    handleContextLost(event: { preventDefault: () => void }) {
      if (disposed) return;
      event.preventDefault();
      contextLost = true;
      cancelPendingFrame();
      onContextLost?.();
    },

    handleContextRestored() {
      if (disposed) return;
      contextLost = false;
      if (phone) {
        onReload();
        return;
      }
      onContextRestored?.();
      if (!hidden) {
        lastTime = now();
        scheduleIfActive();
      }
    },

    handlePageHide(event: { persisted: boolean }) {
      if (event.persisted) return;
      dispose();
    },

    dispose,

    getState() {
      return { started, hidden, contextLost, disposed, rafId };
    },
  };
}

export interface DisposeSceneCounts {
  geometries: number;
  materials: number;
  textures: number;
  lights: number;
}

/**
 * Traverses a Three.js scene or object subtree, deduplicating and disposing every remaining
 * geometry, material, texture (material maps, ShaderMaterial uniforms, scene.environment,
 * scene.background), and light (including shadow maps).
 */
export function disposeSceneResources(root: THREE.Object3D): DisposeSceneCounts {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  let lights = 0;

  const collectTexture = (value: unknown): void => {
    if (value instanceof THREE.Texture) {
      textures.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item instanceof THREE.Texture) textures.add(item);
      }
    }
  };

  const collectMaterial = (mat: THREE.Material): void => {
    if (materials.has(mat)) return;
    materials.add(mat);

    for (const value of Object.values(mat as unknown as Record<string, unknown>)) {
      collectTexture(value);
    }

    if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
      for (const uniform of Object.values(mat.uniforms)) {
        collectTexture(uniform?.value);
      }
    }
  };

  root.traverse((obj) => {
    const withGeom = obj as THREE.Object3D & { geometry?: unknown };
    if (withGeom.geometry instanceof THREE.BufferGeometry) {
      geometries.add(withGeom.geometry);
    }

    const withMat = obj as THREE.Object3D & { material?: unknown };
    if (Array.isArray(withMat.material)) {
      for (const m of withMat.material) {
        if (m instanceof THREE.Material) collectMaterial(m);
      }
    } else if (withMat.material instanceof THREE.Material) {
      collectMaterial(withMat.material);
    }

    if (obj instanceof THREE.Light) {
      obj.dispose();
      lights++;
    }
  });

  if (root instanceof THREE.Scene) {
    if (root.environment instanceof THREE.Texture) {
      textures.add(root.environment);
      root.environment = null;
    }
    if (root.background instanceof THREE.Texture) {
      textures.add(root.background);
      root.background = null;
    }
  }

  for (const geom of geometries) geom.dispose();
  for (const mat of materials) mat.dispose();
  for (const tex of textures) tex.dispose();

  return {
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
    lights,
  };
}

/**
 * Releases the underlying WebGL context via WEBGL_lose_context if available.
 * Safe when the context is already lost or the extension is unavailable.
 */
export function loseWebGLContext(renderer: Pick<THREE.WebGLRenderer, 'getContext'>): boolean {
  try {
    const ext = renderer.getContext()?.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null;
    if (typeof ext?.loseContext === 'function') {
      ext.loseContext();
      return true;
    }
  } catch {
    // Ignore if context is already lost or extension is unavailable
  }
  return false;
}
