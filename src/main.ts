import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { REMIX } from './remix.config.ts';
import type { CameraViewMode, ColliderOBB, GameMode, GameSessionStats, LoftManifest, SimEvent, SnackItem, Vec3Tuple } from './types.ts';
import {
  applyCyclesLightmapsToLoft,
  loadCyclesLightMaps,
  mergeStaticLoftMeshes,
  releaseUploadedTextureCpuMemory,
} from './render/lightmap-material.ts';
import { buildLoftBounceScene } from './render/loft-bounce-scene.ts';
import { createLoftBounceController, type LoftBounceController } from './render/loft-bounce.ts';
import { createGoldenSkyDome, createLoftAtmosphere, type LoftAtmosphere } from './render/atmosphere.ts';
import { createCinemaPostPipeline, type CinemaPostPipeline } from './render/post-pipeline.ts';
import { FlyVisualRig } from './render/fly-rig.ts';
import { LizardVisualRig } from './render/lizard-rig.ts';
import { LoftInteractablesVisuals } from './render/loft-interactables.ts';
import { turnToSee } from './game/bearing.ts';
import { phoneCopy, plainGlass, sunShadowMapSize, wantsPhoneCopies } from './render/phone.ts';
import { warmUp } from './render/warm-up.ts';
import { createFrameLifecycle, disposeSceneResources, loseWebGLContext } from './render/lifecycle.ts';
import { FlyInputController } from './game/fly-input.ts';
import { arcadeScores } from './game/arcade-scores.ts';
import { caughtReason, escapeNote } from './game/results.ts';
import { installTouchControls, type TouchControlsHandle } from './game/touch-controls.ts';
import { setLabel } from './ui/label.ts';
import { FlyAudioEngine } from './audio/fly-audio.ts';
import { pointToOBBDist, segmentIntersectsObbAabb, type RoomShell } from './sim/collision.ts';
import { FLY_DASH_COST, getFlyAimDirection } from './sim/fly-physics.ts';
import { computeMouthPos, ESCAPE_WINDOW_POS, FlyVsLizardSim, pickMarkedSnack } from './sim/lizard-ai.ts';

declare global {
  interface Window {
    OWA?: {
      score?: (value: number, opts?: { unit?: string; board?: string; checkpoint?: boolean }) => void;
      open?: (url: string) => boolean;
    };
    __BUZZ_OUT__?: Record<string, unknown>;
  }
}

/** The hunter in the texts: his name, and what he strikes with. */
const HUNTER = REMIX.hunter.name.toUpperCase();
const WEAPON = REMIX.hunter.weapon;

const STORAGE_BEST_ESCAPE_MS = 'buzz_out_best_escape_ms_v1';
const STORAGE_BEST_ENDLESS = 'buzz_out_best_endless_v1';
/** Set once this player has dodged a strike with a dash. */
const STORAGE_HAS_DODGED = 'buzz_out_has_dodged_v1';

/** Sizes of models/loft.glb and its phone copy, for hosts that do not send them. */
const LOFT_BYTES = 9_543_112;
const LOFT_PHONE_BYTES = 8_907_764;

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function submitOwaScores(event: SimEvent['type'], stats: GameSessionStats): void {
  try {
    for (const { value, ...opts } of arcadeScores(event, stats)) window.OWA?.score?.(value, opts);
  } catch {
    // Ignore outside Open Web Arcade host
  }
}

function loadNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function saveNumber(key: string, val: number): void {
  try {
    window.localStorage.setItem(key, String(Math.round(val)));
  } catch {
    // Ignore storage restriction
  }
}

const chaseCamCandidates: ColliderOBB[] = [];

/**
 * Pulls the third-person camera forward along fly -> idealCam ray if any wall or furniture OBB sits in between.
 * Keeps the camera cleanly inside the sunlit loft with zero wall-clipping and zero horizon roll!
 */
function computeSafeChaseCameraPos(
  flyPos: Vec3Tuple,
  idealPos: Vec3Tuple,
  shell: RoomShell,
  manifest: LoftManifest,
  out: THREE.Vector3,
): THREE.Vector3 {
  const fx = flyPos[0];
  const fy = flyPos[1];
  const fz = flyPos[2];
  const ix = idealPos[0];
  const iy = idealPos[1];
  const iz = idealPos[2];
  const dx = ix - fx;
  const dy = iy - fy;
  const dz = iz - fz;

  chaseCamCandidates.length = 0;
  for (let c = 0; c < manifest.colliders.length; c++) {
    const obb = manifest.colliders[c];
    if (segmentIntersectsObbAabb(fx, fy, fz, ix, iy, iz, obb, 0.10)) {
      chaseCamCandidates.push(obb);
    }
  }

  const steps = 10;
  let safeT = 1.0;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = fx + dx * t;
    const py = fy + dy * t;
    const pz = fz + dz * t;

    const wallMargin = 0.14;
    if (
      px < shell.min[0] + wallMargin ||
      px > shell.max[0] - wallMargin ||
      py < shell.min[1] + 0.12 ||
      py > shell.max[1] - wallMargin ||
      pz < shell.min[2] + wallMargin ||
      pz > shell.max[2] - wallMargin
    ) {
      safeT = Math.max(0.18, (i - 1) / steps);
      break;
    }

    let blocked = false;
    for (let c = 0; c < chaseCamCandidates.length; c++) {
      if (pointToOBBDist(px, py, pz, chaseCamCandidates[c]) < 0.10) {
        blocked = true;
        break;
      }
    }
    if (blocked) {
      safeT = Math.max(0.18, (i - 1) / steps);
      break;
    }
  }

  return out.set(fx + dx * safeT, fy + dy * safeT, fz + dz * safeT);
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('viewport') as HTMLCanvasElement;
  const titleOverlay = document.getElementById('title-overlay')!;
  const titleBestTag = document.getElementById('title-best-tag')!;
  const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
  const loadBar = document.getElementById('load-bar')!;
  const loadFill = document.getElementById('load-fill') as HTMLDivElement;

  const hud = document.getElementById('hud')!;
  const hudModeTag = document.getElementById('hud-mode-tag')!;
  const hudSnacksLabel = document.getElementById('hud-snacks-label')!;
  const hudSnackPips = document.getElementById('hud-snack-pips')!;
  const hudObjective = document.getElementById('hud-objective')!;
  const hudTimer = document.getElementById('hud-timer')!;
  const hudScore = document.getElementById('hud-score')!;
  const hudCombo = document.getElementById('hud-combo')!;
  const hudThreat = document.getElementById('hud-threat')!;
  const hudCallout = document.getElementById('hud-callout')!;
  const staminaFill = document.getElementById('stamina-fill') as HTMLDivElement;
  const mouseLockHint = document.getElementById('mouse-lock-hint')!;
  const hudControlsStrip = document.getElementById('hud-controls-strip')!;

  const hudThreatText = document.getElementById('hud-threat-text')!;
  const hudCalloutText = document.getElementById('hud-callout-text')!;
  const touchControls = document.getElementById('touch-controls')!;
  const touchDash = document.getElementById('touch-dash')!;
  const touchDashFill = document.getElementById('touch-dash-fill')!;
  const playLabel = document.getElementById('play-label')!;

  const btnHudCam = document.getElementById('btn-hud-cam')!;
  const btnHudMute = document.getElementById('btn-hud-mute')!;
  const btnHudPause = document.getElementById('btn-hud-pause')!;

  const waypointPip = document.getElementById('waypoint-pip')!;
  const waypointLabel = document.getElementById('waypoint-label')!;
  const reticle = document.getElementById('reticle')!;
  const reticleWarnRing = document.getElementById('reticle-warn-ring')!;
  const rexArrow = document.getElementById('rex-arrow')!;

  const modalOverlay = document.getElementById('modal-overlay')!;
  const modalBadge = document.getElementById('modal-badge')!;
  const modalTitle = document.getElementById('modal-title')!;
  const modalSubtitle = document.getElementById('modal-subtitle')!;
  const modalStats = document.getElementById('modal-stats')!;
  const statTime = document.getElementById('stat-time')!;
  const statScore = document.getElementById('stat-score')!;
  const statSnacks = document.getElementById('stat-snacks')!;
  const statDodges = document.getElementById('stat-dodges')!;
  const modalPrimaryBtn = document.getElementById('modal-primary-btn')!;
  const modalRetryBtn = document.getElementById('modal-retry-btn')!;
  const modalCamBtn = document.getElementById('modal-cam-btn')!;
  const modalMuteBtn = document.getElementById('modal-mute-btn')!;
  const modalMenuBtn = document.getElementById('modal-menu-btn')!;

  const setProgress = (pct: number, label?: string) => {
    loadFill.style.transform = `scaleX(${Math.min(100, Math.max(6, pct)) / 100})`;
    if (label) setLabel(playLabel, label);
  };

  // Phones and tablets get thumb controls and hints for thumbs. Any other screen switches at its first touch,
  // and back when the mouse or a flight key is used.
  const touchDevice = window.matchMedia('(pointer: coarse)').matches;
  let touch = touchDevice;
  const useTouch = (on: boolean) => {
    touch = on;
    document.body.classList.toggle('touch', on);
  };
  useTouch(touch);

  // Phones have the least graphics memory and the smallest screens, so they get packed copies of the room and draw
  // at 1.5 pixels per point at most.
  const phone = wantsPhoneCopies(window.location.search, touchDevice);
  const pixelRatio = () => Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2);
  let viewportW = window.innerWidth;
  let viewportH = window.innerHeight;

  /** A tall, narrow screen sees too little to either side, so it gets a wider view. */
  const fitFov = (fov: number): number => {
    const aspect = viewportW / viewportH;
    if (aspect >= 1) return fov;
    const half = Math.tan(THREE.MathUtils.degToRad(25)) / aspect;
    return Math.max(fov, Math.min(84, THREE.MathUtils.radToDeg(Math.atan(half)) * 2) + (fov - 65));
  };

  // 1. Clean WebGL2 Renderer (AgX tone mapping in SunlitCinemaPass, ZERO barrel warp!)
  // Scene depth lives on post.sceneTarget; default framebuffer only draws the fullscreen cinema quad.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    depth: false,
    stencil: false,
  });
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(viewportW, viewportH);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14110e);

  // Comfortable natural 65° FOV — zero fisheye distortion, zero headaches!
  const camera = new THREE.PerspectiveCamera(65, viewportW / viewportH, 0.04, 65);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  const teardown = {
    bounce: null as LoftBounceController | null,
    post: null as CinemaPostPipeline | null,
    atmosphere: null as LoftAtmosphere | null,
    interactables: null as LoftInteractablesVisuals | null,
    touchControls: null as TouchControlsHandle | null,
    audio: null as FlyAudioEngine | null,
    input: null as FlyInputController | null,
    pmrem: null as THREE.PMREMGenerator | null,
    dracoLoader: null as DRACOLoader | null,
    ktx2Loader: null as KTX2Loader | null,
    envRT: null as THREE.WebGLRenderTarget | null,
    lightmaps: null as Record<string, THREE.Texture> | null,
    sunLight: null as THREE.DirectionalLight | null,
  };

  let pauseGameplayIfPlaying: (() => void) | null = null;
  let tickFrame: ((dt: number) => void) | null = null;
  let detachGlobalListeners: (() => void) | null = null;

  const onContextLost = (e: Event): void => lifecycle.handleContextLost(e);
  const onContextRestored = (): void => lifecycle.handleContextRestored();
  const onVisibilityChange = (): void => {
    lifecycle.handleVisibilityChange(document.hidden);
    if (!document.hidden && !lifecycle.getState().contextLost) {
      teardown.audio?.resumeIfActive();
    }
  };
  const onPageShow = (e: PageTransitionEvent): void => {
    if (e.persisted && !document.hidden) {
      lifecycle.handleVisibilityChange(false);
      if (!lifecycle.getState().contextLost) {
        teardown.audio?.resumeIfActive();
      }
    }
  };
  const onPageHide = (e: PageTransitionEvent): void => lifecycle.handlePageHide(e);
  const onBeforeUnload = (): void => lifecycle.dispose();

  const disposeAll = (): void => {
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onBeforeUnload);
    detachGlobalListeners?.();
    detachGlobalListeners = null;

    teardown.bounce?.dispose();
    teardown.bounce = null;
    teardown.post?.dispose();
    teardown.post = null;
    teardown.atmosphere?.dispose();
    teardown.atmosphere = null;
    teardown.interactables?.dispose();
    teardown.interactables = null;
    teardown.touchControls?.dispose();
    teardown.touchControls = null;
    teardown.audio?.dispose();
    teardown.audio = null;
    teardown.input?.dispose();
    teardown.input = null;
    teardown.pmrem?.dispose();
    teardown.pmrem = null;
    teardown.dracoLoader?.dispose();
    teardown.dracoLoader = null;
    teardown.ktx2Loader?.dispose();
    teardown.ktx2Loader = null;
    teardown.envRT?.dispose();
    teardown.envRT = null;
    if (teardown.lightmaps) {
      for (const tex of Object.values(teardown.lightmaps)) tex.dispose();
      teardown.lightmaps = null;
    }
    teardown.sunLight = null;

    disposeSceneResources(scene);
    renderer.dispose();
    loseWebGLContext(renderer);
  };

  const lifecycle = createFrameLifecycle({
    phone,
    initialHidden: document.hidden,
    requestFrame: (cb) => window.requestAnimationFrame(cb),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
    now: () => performance.now(),
    onFrame: (dt) => tickFrame?.(dt),
    onHide: () => {
      pauseGameplayIfPlaying?.();
      teardown.audio?.suspend();
    },
    onContextLost: () => {
      pauseGameplayIfPlaying?.();
      teardown.audio?.suspend();
    },
    onContextRestored: () => {
      if (teardown.sunLight) renderer.shadowMap.needsUpdate = true;
      if (!document.hidden) teardown.audio?.resumeIfActive();
    },
    onReload: () => window.location.reload(),
    onDispose: disposeAll,
  });

  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onBeforeUnload);

  // 2. Stream Manifest, HDR, Draco Decoder, Phone KTX2Loader, Loft GLB, Fly GLB & Lizard GLB in Parallel!
  setProgress(10, 'LOADING SUNLIT LOFT...');
  const pmrem = new THREE.PMREMGenerator(renderer);
  teardown.pmrem = pmrem;
  pmrem.compileEquirectangularShader();
  const hdrLoader = new HDRLoader();
  const dracoLoader = new DRACOLoader();
  teardown.dracoLoader = dracoLoader;
  dracoLoader.setDecoderPath('./draco/');
  if (phone) dracoLoader.setWorkerLimit(2);
  dracoLoader.preload();
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  const flyRig = new FlyVisualRig();
  const lizardRig = new LizardVisualRig();
  const audio = new FlyAudioEngine();
  teardown.audio = audio;

  // The lighting and the room arrive side by side, so both add to one bar that only moves forward.
  let lightPart = 0;
  let roomPart = 0;
  const showDownload = (label: string) => setProgress(22 + lightPart * 24 + roomPart * 42, label);
  const onLoftProgress = (evt: ProgressEvent) => {
    roomPart = Math.min(1, evt.loaded / (evt.total || (phone ? LOFT_PHONE_BYTES : LOFT_BYTES)));
    showDownload('BUILDING DESIGNER LOFT...');
  };

  const manifestPromise = fetch('./loft_manifest.json').then((res) => res.json() as Promise<LoftManifest>);
  const envPromise = hdrLoader.loadAsync('./hdr/env_loft.hdr');
  const flyPromise = flyRig.load(gltfLoader);
  const lizardPromise = lizardRig.load(gltfLoader);

  // On phone, fetch loft.phone.glb ArrayBuffer and dynamically import KTX2Loader in parallel before parsing.
  const loftGltfPromise = phone
    ? (() => {
        const ktx2Import = import('three/examples/jsm/loaders/KTX2Loader.js');
        const fileLoader = new THREE.FileLoader();
        fileLoader.setResponseType('arraybuffer');
        const loftBufPromise = fileLoader.loadAsync(phoneCopy('./models/loft.glb'), onLoftProgress);
        return Promise.all([ktx2Import, loftBufPromise]).then(async ([{ KTX2Loader }, rawBuffer]) => {
          if (lifecycle.getState().disposed) return null;
          const ktx2Loader = new KTX2Loader().detectSupport(renderer);
          ktx2Loader.setWorkerLimit(2);
          teardown.ktx2Loader = ktx2Loader;
          gltfLoader.setKTX2Loader(ktx2Loader);
          return gltfLoader.parseAsync(rawBuffer as ArrayBuffer, './models/');
        });
      })()
    : gltfLoader.loadAsync('./models/loft.glb', onLoftProgress);

  const manifest = await manifestPromise;
  if (lifecycle.getState().disposed) {
    void Promise.allSettled([envPromise, loftGltfPromise, flyPromise, lizardPromise]).then(([envRes, loftRes]) => {
      if (envRes.status === 'fulfilled') envRes.value.dispose();
      if (loftRes.status === 'fulfilled' && loftRes.value) disposeSceneResources(loftRes.value.scene);
      disposeSceneResources(flyRig.group);
      disposeSceneResources(flyRig.trailGroup);
      disposeSceneResources(lizardRig.group);
      disposeSceneResources(lizardRig.tongueGroup);
    });
    return;
  }

  if (phone) {
    for (const [name, url] of Object.entries(manifest.lightmaps)) manifest.lightmaps[name] = phoneCopy(url);
  }

  // Start async Web Worker bounce lightfield bake and lightmap downloads as soon as the manifest arrives.
  const bounce = createLoftBounceController(buildLoftBounceScene(manifest));
  teardown.bounce = bounce;

  setProgress(22, 'STREAMING CREATURES & LIGHTING...');
  const lightmapsPromise = loadCyclesLightMaps(manifest, renderer.capabilities.getMaxAnisotropy(), (done, total) => {
    lightPart = done / total;
    showDownload('LOADING SUNLIT LIGHTING...');
  });

  const [envTexRaw, lightmaps, loftGltf] = await Promise.all([
    envPromise,
    lightmapsPromise,
    loftGltfPromise,
    flyPromise,
    lizardPromise,
  ]);

  if (lifecycle.getState().disposed || !loftGltf) {
    envTexRaw.dispose();
    for (const tex of Object.values(lightmaps)) tex.dispose();
    if (loftGltf) disposeSceneResources(loftGltf.scene);
    disposeSceneResources(flyRig.group);
    disposeSceneResources(flyRig.trailGroup);
    disposeSceneResources(lizardRig.group);
    disposeSceneResources(lizardRig.tongueGroup);
    return;
  }

  envTexRaw.mapping = THREE.EquirectangularReflectionMapping;
  const envRT = pmrem.fromEquirectangular(envTexRaw);
  teardown.envRT = envRT;
  teardown.lightmaps = lightmaps;
  scene.environment = envRT.texture;
  envTexRaw.dispose();
  pmrem.dispose();
  teardown.pmrem = null;
  dracoLoader.dispose();
  teardown.dracoLoader = null;
  teardown.ktx2Loader?.dispose();
  teardown.ktx2Loader = null;

  const sunDir = new THREE.Vector3(...manifest.sun.direction).normalize();
  const skyDome = createGoldenSkyDome(sunDir);
  skyDome.updateMatrixWorld(true);
  skyDome.matrixAutoUpdate = false;
  skyDome.matrixWorldAutoUpdate = false;
  scene.add(skyDome);

  const loftRoot = loftGltf.scene;
  loftRoot.name = 'SunlitLoft';
  applyCyclesLightmapsToLoft(loftRoot, manifest, lightmaps);
  if (phone) plainGlass(loftRoot);
  mergeStaticLoftMeshes(loftRoot);
  loftRoot.updateMatrixWorld(true);
  loftRoot.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.matrixWorldAutoUpdate = false;
  });
  scene.add(loftRoot);

  // Calibrated real-time golden afternoon sunlight + crisp shadows
  const sunLight = new THREE.DirectionalLight(
    new THREE.Color(...manifest.sun.color),
    manifest.sun.intensity * REMIX.look.sunStrength,
  );
  sunLight.target.position.set(-0.3, 0.9, 0.0);
  sunLight.position.copy(sunLight.target.position).addScaledVector(sunDir, 15.0);
  sunLight.castShadow = true;
  const shadowSize = sunShadowMapSize(phone);
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 2.5;
  sunLight.shadow.camera.far = 28.0;
  sunLight.shadow.camera.left = -6.8;
  sunLight.shadow.camera.right = 6.8;
  sunLight.shadow.camera.top = 5.4;
  sunLight.shadow.camera.bottom = -5.4;
  sunLight.shadow.bias = -0.00025;
  sunLight.shadow.normalBias = 0.012;
  sunLight.shadow.radius = 2.0;
  teardown.sunLight = sunLight;
  scene.add(sunLight);
  scene.add(sunLight.target);
  sunLight.updateMatrixWorld(true);
  sunLight.target.updateMatrixWorld(true);
  sunLight.matrixAutoUpdate = false;
  sunLight.matrixWorldAutoUpdate = false;
  sunLight.target.matrixAutoUpdate = false;
  sunLight.target.matrixWorldAutoUpdate = false;

  const deskLampLight = new THREE.PointLight(
    new THREE.Color(...manifest.deskLamp.color),
    manifest.deskLamp.intensity * 0.45,
    3.5,
    2.0,
  );
  deskLampLight.position.set(...manifest.deskLamp.position);
  scene.add(deskLampLight);
  deskLampLight.updateMatrixWorld(true);
  deskLampLight.matrixAutoUpdate = false;
  deskLampLight.matrixWorldAutoUpdate = false;

  const chandelierLight = new THREE.PointLight(
    new THREE.Color(...manifest.chandelierLight.color),
    manifest.chandelierLight.intensity * 0.4,
    5.0,
    2.0,
  );
  chandelierLight.position.set(...manifest.chandelierLight.position);
  scene.add(chandelierLight);
  chandelierLight.updateMatrixWorld(true);
  chandelierLight.matrixAutoUpdate = false;
  chandelierLight.matrixWorldAutoUpdate = false;

  const hemiLight = new THREE.HemisphereLight(0xfff1dc, 0x7d6348, 0.30);
  scene.add(hemiLight);
  hemiLight.updateMatrixWorld(true);
  hemiLight.matrixAutoUpdate = false;
  hemiLight.matrixWorldAutoUpdate = false;

  const atmosphere = createLoftAtmosphere(manifest, renderer.getPixelRatio());
  teardown.atmosphere = atmosphere;
  scene.add(atmosphere.group);

  const interactables = new LoftInteractablesVisuals();
  teardown.interactables = interactables;
  scene.add(interactables.group);
  scene.add(flyRig.group);
  scene.add(flyRig.trailGroup);
  scene.add(lizardRig.group);
  scene.add(lizardRig.tongueGroup);

  const shell: RoomShell = {
    min: [
      Math.min(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.min(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.min(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ],
    max: [
      Math.max(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.max(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.max(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ],
  };

  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  interactables.syncSnacks(sim.snacks);

  const post = createCinemaPostPipeline(renderer, scene, camera, phone);
  teardown.post = post;
  const input = new FlyInputController(canvas);
  teardown.input = input;

  // Stream MP3s in the background while shaders warm up so audio never delays first paint.
  void audio.preload();

  // Build every shader and draw everything once behind the loading screen, also what is hidden or out of view. The
  // first seconds of a flight then never wait for a material or a picture.
  if (!lifecycle.getState().contextLost) {
    await warmUp({
      renderer,
      scene,
      camera,
      target: post.sceneTarget,
      onProgress: (done) => setProgress(88 + done * 11, 'POLISHING THE LOFT...'),
      stopped: () => lifecycle.getState().disposed || lifecycle.getState().contextLost,
    });
    if (lifecycle.getState().disposed) return;
    if (!lifecycle.getState().contextLost) {
      if (phone) {
        // Phones reload on webglcontextrestored, so CPU backing buffers for uploaded KTX2/lightmap textures can be freed.
        releaseUploadedTextureCpuMemory(loftRoot, lightmaps);
      }
      post.render({ time: 0, dt: 0.016, dashAmount: 0, danger: 0, targetExposure: 1.18 });
    }
  }

  teardown.touchControls = installTouchControls({
    fly: (strafe, forward) => input.setStick(strafe, forward),
    look: (dx, dy) => input.addTouchLook(dx, dy),
    dash: () => input.queueDash(),
    wake: () => audio.resume(),
  });

  // Application State
  let selectedMode: GameMode = 'escape';
  let screenState: 'title' | 'playing' | 'paused' | 'caught' | 'escaped' = 'title';
  let cameraView: CameraViewMode = 'third-person';
  let elapsedClock = 0;
  let calloutText = '';
  let calloutGreen = false;
  let calloutUntil = 0;
  /** Seconds until the panel that ends a flight comes up. */
  let endModalDelay = 0;
  let bestBeforeMs: number | null = null;
  /** Rex was outside the picture when his tongue came out. */
  let struckUnseen = false;
  let lastSnackPipSig = '';
  let qaCameraOverride: { pos: Vec3Tuple; target: Vec3Tuple; fov?: number } | null = null;

  const updateTitleBestBadge = () => {
    if (selectedMode === 'escape') {
      const bestMs = loadNumber(STORAGE_BEST_ESCAPE_MS);
      setLabel(titleBestTag, bestMs ? `BEST ESCAPE: ${formatTime(bestMs / 1000)}` : `ESCAPE PAR: ${formatTime(REMIX.score.medalSeconds.gold)}`);
    } else {
      const bestPts = loadNumber(STORAGE_BEST_ENDLESS);
      setLabel(titleBestTag, bestPts ? `BEST SCORE: ${bestPts.toLocaleString()} PTS` : 'ENDLESS HIGH SCORE');
    }
  };

  const syncLabels = () => {
    const camLabel = cameraView === 'third-person' ? '3RD PERSON' : '1ST PERSON';
    const inside = (button: Element) => button.querySelector('span')!;
    setLabel(inside(btnHudCam), camLabel);
    setLabel(inside(modalCamBtn), `CAMERA: ${camLabel}`);
    const muted = audio.isMuted();
    setLabel(inside(btnHudMute), muted ? 'MUTED' : 'AUDIO');
    setLabel(inside(modalMuteBtn), muted ? 'AUDIO: MUTED' : 'AUDIO: ON');
    document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === selectedMode);
    });
    updateTitleBestBadge();
  };

  const showCallout = (text: string, green = false, duration = 2.0) => {
    calloutText = text;
    calloutGreen = green;
    calloutUntil = elapsedClock + duration;
  };

  const showModal = (kind: 'paused' | 'caught' | 'escaped') => {
    document.exitPointerLock?.();
    modalOverlay.classList.remove('hidden');
    modalBadge.classList.remove('caught', 'escaped');
    reticle.classList.add('hidden');
    waypointPip.classList.add('hidden');
    resetHudCache();

    // After a flight the big button already starts the next one.
    modalRetryBtn.classList.toggle('hidden', kind !== 'paused');
    modalOverlay.classList.toggle('won', kind === 'escaped');

    if (kind === 'paused') {
      modalBadge.textContent = 'PAUSED';
      modalTitle.textContent = 'FLIGHT PAUSED';
      modalSubtitle.textContent = touch
        ? `Left thumb flies where you aim, right thumb aims. Dash gets you past his ${WEAPON}.`
        : 'The mouse turns, W A S D flies. Shift or right-click is the Buzz-Dash.';
      modalStats.classList.add('hidden');
      modalPrimaryBtn.textContent = 'RESUME';
    } else if (kind === 'caught') {
      modalBadge.textContent = REMIX.texts.caughtBadge;
      modalBadge.classList.add('caught');
      modalTitle.textContent = `${REMIX.texts.caughtTitle} ${HUNTER}!`;
      modalSubtitle.textContent = caughtReason(
        { jaws: sim.caughtInJaws, unseen: struckUnseen, stamina: sim.fly.stamina, sinceDash: sim.sinceDash },
        touch,
      );
      modalStats.classList.remove('hidden');
      statTime.textContent = formatTime(sim.stats.elapsedSec);
      statScore.textContent = sim.stats.score.toLocaleString();
      statSnacks.textContent =
        sim.stats.mode === 'escape'
          ? `${sim.stats.snacksEaten}/${sim.stats.snacksRequired}`
          : String(sim.stats.snacksEaten);
      statDodges.textContent = String(sim.stats.closeCalls);
      modalPrimaryBtn.innerHTML = 'FLY AGAIN<span class="for-keys"> [R]</span>';
    } else {
      modalBadge.textContent = `ESCAPED · ${sim.stats.medal} MEDAL`;
      modalBadge.classList.add('escaped');
      modalTitle.textContent = REMIX.texts.escapedTitle;
      modalSubtitle.textContent = escapeNote(sim.stats.medal, sim.stats.elapsedSec, sim.stats.closeCalls, bestBeforeMs);
      modalStats.classList.remove('hidden');
      statTime.textContent = formatTime(sim.stats.elapsedSec);
      statScore.textContent = sim.stats.score.toLocaleString();
      statSnacks.textContent = `${sim.stats.snacksEaten}/${sim.stats.snacksRequired}`;
      statDodges.textContent = String(sim.stats.closeCalls);
      modalPrimaryBtn.innerHTML = 'FLY AGAIN<span class="for-keys"> [R]</span>';
    }
    syncLabels();
  };

  const startGame = (mode: GameMode = selectedMode) => {
    selectedMode = mode;
    qaCameraOverride = null;
    sim.reset(mode);
    sim.waiting = true;
    sim.warningShots = loadNumber(STORAGE_HAS_DODGED) ? 0 : 1;
    interactables.syncSnacks(sim.snacks);
    flyRig.resetTrail(sim.fly.position);
    input.clearAccumulators();
    audio.init();
    audio.setActive(true);

    screenState = 'playing';
    endModalDelay = 0;
    struckUnseen = false;
    markedSnack = null;
    mark = null;
    lastSnackPipSig = '';
    resetHudCache();
    titleOverlay.classList.add('hidden');
    modalOverlay.classList.add('hidden');
    hud.classList.remove('hidden');
    reticle.classList.remove('hidden');
    hudControlsStrip.classList.remove('hidden');
    syncLabels();
    // Stays up until the first move, which starts the clock and Rex.
    showCallout(touch ? 'LEFT THUMB FLIES, RIGHT THUMB TURNS' : `HOLD W TO FLY. ${HUNTER} WAITS FOR YOU`, false, Infinity);
    lockMouse();
  };

  /** Dragging and Q/E keep working where the browser refuses. */
  const lockMouse = () => {
    if (touch) return;
    try {
      Promise.resolve(canvas.requestPointerLock?.()).catch(() => {});
    } catch {
      // Same as a refusal
    }
  };

  const returnToTitle = () => {
    document.exitPointerLock?.();
    qaCameraOverride = null;
    screenState = 'title';
    audio.setActive(false);
    hud.classList.add('hidden');
    reticle.classList.add('hidden');
    waypointPip.classList.add('hidden');
    modalOverlay.classList.add('hidden');
    titleOverlay.classList.remove('hidden');
    resetHudCache();
    syncLabels();
  };

  const togglePause = () => {
    if (screenState === 'playing') {
      screenState = 'paused';
      audio.setActive(false);
      showModal('paused');
    } else if (screenState === 'paused') {
      screenState = 'playing';
      modalOverlay.classList.add('hidden');
      reticle.classList.remove('hidden');
      audio.setActive(true);
      input.clearAccumulators();
      lockMouse();
    }
  };

  // Leaving the game pauses it: another tab, a locked phone, or Esc, which browsers keep for freeing the mouse.
  pauseGameplayIfPlaying = () => {
    if (screenState === 'playing') togglePause();
  };
  let mouseWasLocked = false;
  const onPointerLockChange = () => {
    const locked = document.pointerLockElement === canvas;
    if (mouseWasLocked && !locked && !touch && screenState === 'playing') togglePause();
    mouseWasLocked = locked;
  };
  const onGlobalPointerDown = (e: PointerEvent) => useTouch(e.pointerType === 'touch');
  document.addEventListener('pointerlockchange', onPointerLockChange);
  window.addEventListener('pointerdown', onGlobalPointerDown, true);

  // Wire Buttons
  document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMode = (btn.dataset.mode as GameMode) ?? 'escape';
      syncLabels();
    });
  });
  playBtn.addEventListener('click', () => startGame(selectedMode));
  // The arcade's frame blocks new tabs, so its own script opens the address there. If it does not, the plain link works.
  const maker = document.querySelector<HTMLAnchorElement>('#maker');
  maker?.addEventListener('click', (e) => {
    if (window.OWA?.open?.(maker.href)) e.preventDefault();
  });
  btnHudCam.addEventListener('click', () => {
    cameraView = cameraView === 'third-person' ? 'first-person' : 'third-person';
    syncLabels();
  });
  btnHudMute.addEventListener('click', () => {
    audio.setMuted(!audio.isMuted());
    syncLabels();
  });
  btnHudPause.addEventListener('click', () => togglePause());

  modalPrimaryBtn.addEventListener('click', () => {
    if (screenState === 'paused') togglePause();
    else startGame(selectedMode);
  });
  modalRetryBtn.addEventListener('click', () => startGame(selectedMode));
  modalCamBtn.addEventListener('click', () => {
    cameraView = cameraView === 'third-person' ? 'first-person' : 'third-person';
    syncLabels();
  });
  modalMuteBtn.addEventListener('click', () => {
    audio.setMuted(!audio.isMuted());
    syncLabels();
  });
  modalMenuBtn.addEventListener('click', () => returnToTitle());

  canvas.addEventListener('click', () => {
    if (screenState === 'playing' && !input.isPointerLocked()) {
      lockMouse();
      audio.resume();
    }
  });

  const onGlobalKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (touch && /^(Key[WASDQE]|Arrow|Space|Shift)/.test(e.code)) useTouch(false);
    if (screenState === 'title') {
      if ((e.code === 'Enter' || e.code === 'Space') && !playBtn.disabled) {
        e.preventDefault();
        startGame(selectedMode);
      }
      return;
    }
    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (screenState === 'playing' || screenState === 'paused') {
        e.preventDefault();
        togglePause();
      }
    } else if (e.code === 'KeyR') {
      startGame(selectedMode);
    } else if (e.code === 'KeyV') {
      cameraView = cameraView === 'third-person' ? 'first-person' : 'third-person';
      showCallout(cameraView === 'third-person' ? '3RD PERSON CHASE VIEW' : '1ST PERSON FLY VIEW', false, 1.3);
      syncLabels();
    } else if (e.code === 'KeyM') {
      audio.setMuted(!audio.isMuted());
      syncLabels();
    }
  };
  window.addEventListener('keydown', onGlobalKeyDown);

  const onResize = () => {
    if (lifecycle.getState().disposed) return;
    viewportW = window.innerWidth;
    viewportH = window.innerHeight;
    const pr = pixelRatio();
    camera.aspect = viewportW / viewportH;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pr);
    renderer.setSize(viewportW, viewportH);
    post.setSize(viewportW, viewportH, pr);
    waypointHalfCache.clear();
    resetHudCache();
  };
  window.addEventListener('resize', onResize);

  detachGlobalListeners = () => {
    document.removeEventListener('pointerlockchange', onPointerLockChange);
    window.removeEventListener('pointerdown', onGlobalPointerDown, true);
    window.removeEventListener('keydown', onGlobalKeyDown);
    window.removeEventListener('resize', onResize);
  };

  // The camera glides to where a flight ends, so the player sees where Rex was, or the way out.
  const viewTarget = new THREE.Vector3();
  const endFlight = (how: 'caught' | 'escaped', panelIn: number) => {
    screenState = how;
    endModalDelay = panelIn;
    calloutUntil = 0;
    camera.getWorldDirection(viewTarget).multiplyScalar(2.2).add(camera.position);
    reticle.classList.add('hidden');
    waypointPip.classList.add('hidden');
    resetHudCache();
  };
  const glideTo = (x: number, y: number, z: number, at: Vec3Tuple, share: number) => {
    camera.position.lerp(endCam.set(x, y, z), share);
    camera.up.set(0, 1, 0);
    camera.lookAt(viewTarget.lerp(endCam.set(...at), share));
  };
  const endCam = new THREE.Vector3();

  // Event Dispatcher -> ElevenLabs Audio, Particles, Callouts & OWA Leaderboard
  const handleSimEvents = (events: SimEvent[]) => {
    const rightX = Math.cos(sim.fly.yaw);
    const rightZ = -Math.sin(sim.fly.yaw);
    const panFor = (pt?: Vec3Tuple) => {
      if (!pt) return { pan: 0, dist: 2.0 };
      const dx = pt[0] - sim.fly.position[0];
      const dz = pt[2] - sim.fly.position[2];
      const dist = Math.hypot(dx, pt[1] - sim.fly.position[1], dz);
      const pan = Math.max(-0.85, Math.min(0.85, (dx * rightX + dz * rightZ) / Math.max(1.2, dist)));
      return { pan, dist };
    };

    for (const ev of events) {
      submitOwaScores(ev.type, sim.stats);
      switch (ev.type) {
        case 'snack_eat':
          audio.playSnackEat(sim.stats.combo);
          if (ev.position) interactables.triggerBurst(ev.position, 0xffe46b);
          showCallout(`${(ev.label ?? 'SNACK').toUpperCase()} +${ev.points ?? 100}`, false, 1.4);
          if (sim.stats.mode === 'endless') {
            const best = loadNumber(STORAGE_BEST_ENDLESS) ?? 0;
            if (sim.stats.score > best) saveNumber(STORAGE_BEST_ENDLESS, sim.stats.score);
          }
          break;
        case 'fly_dash':
          audio.playDash();
          break;
        case 'fly_bump':
          audio.playSoftBump(ev.speed ?? 1.0);
          break;
        case 'lizard_hiss': {
          const r = panFor(ev.position);
          audio.playLizardHiss(r.pan, r.dist);
          break;
        }
        case 'lizard_step': {
          const r = panFor(ev.position);
          audio.playLizardStep(r.pan, r.dist);
          break;
        }
        case 'tongue_snap': {
          const r = panFor(ev.position);
          audio.playTongueSnap(r.pan, r.dist);
          struckUnseen = !rexOnScreen;
          break;
        }
        case 'warning_shot':
          audio.playCloseCall();
          showCallout(`HE MISSED! ${touch ? 'TAP DASH' : 'PRESS SHIFT'} WHEN HE CROUCHES`, true, 3.2);
          break;
        case 'close_call':
          if (ev.label === 'DASH DODGE!') saveNumber(STORAGE_HAS_DODGED, 1);
          audio.playCloseCall();
          interactables.triggerBurst(sim.fly.position, 0x7effc6);
          showCallout(`${ev.label ?? 'CLOSE CALL!'} +${ev.points ?? 150}`, true, 1.6);
          break;
        case 'window_unlocked':
          audio.playWindowUnlock();
          interactables.triggerBurst(ESCAPE_WINDOW_POS, 0x7effc6);
          showCallout(REMIX.texts.windowOpen, true, 3.2);
          break;
        case 'fly_caught':
          audio.playCaught();
          endFlight('caught', 0.82);
          if (sim.stats.mode === 'endless') {
            const best = loadNumber(STORAGE_BEST_ENDLESS) ?? 0;
            if (sim.stats.score > best) saveNumber(STORAGE_BEST_ENDLESS, sim.stats.score);
          }
          break;
        case 'fly_escaped': {
          audio.playEscapeWin();
          audio.setActive(false);
          endFlight('escaped', 1.4);
          interactables.triggerBurst(sim.fly.position, 0xfff3b8);
          const ms = Math.round(sim.stats.elapsedSec * 1000);
          bestBeforeMs = loadNumber(STORAGE_BEST_ESCAPE_MS);
          if (!bestBeforeMs || ms < bestBeforeMs) saveNumber(STORAGE_BEST_ESCAPE_MS, ms);
          break;
        }
      }
    }
  };

  // Update clean diegetic HUD + GPU-composited screen-space waypoint pip (memoized to avoid 60Hz DOM churn)
  const tmpProj = new THREE.Vector3();
  const waypointHalfCache = new Map<string, number>();
  let markedSnack: SnackItem | null = null;
  let mark: { name: string; position: Vec3Tuple } | null = null;
  let markSwapAt = 0;
  let rexOnScreen = true;
  let arrowTurn = 0;

  const hudCache = {
    modeTag: '',
    snacksLabel: '',
    objectiveEscapeReady: null as boolean | null,
    timerTenths: -1,
    score: -1,
    combo: -1,
    threatClass: '' as '' | 'safe' | 'near' | 'strike',
    threatTextKey: '',
    warnActive: null as boolean | null,
    arrowHidden: null as boolean | null,
    arrowStrike: null as boolean | null,
    arrowTurnStr: '',
    staminaStr: '',
    touchDashNow: null as boolean | null,
    calloutActive: null as boolean | null,
    calloutGreen: null as boolean | null,
    mouseHintHidden: null as boolean | null,
    pipTransform: '',
    pipEscape: null as boolean | null,
    pipHidden: null as boolean | null,
    pipLabelKey: '',
  };

  function resetHudCache(): void {
    hudCache.modeTag = '';
    hudCache.snacksLabel = '';
    hudCache.objectiveEscapeReady = null;
    hudCache.timerTenths = -1;
    hudCache.score = -1;
    hudCache.combo = -1;
    hudCache.threatClass = '';
    hudCache.threatTextKey = '';
    hudCache.warnActive = null;
    hudCache.arrowHidden = null;
    hudCache.arrowStrike = null;
    hudCache.arrowTurnStr = '';
    hudCache.staminaStr = '';
    hudCache.touchDashNow = null;
    hudCache.calloutActive = null;
    hudCache.calloutGreen = null;
    hudCache.mouseHintHidden = null;
    hudCache.pipTransform = '';
    hudCache.pipEscape = null;
    hudCache.pipHidden = null;
    hudCache.pipLabelKey = '';
  }

  const updateHud = (dt: number) => {
    const modeTagText = sim.stats.mode === 'escape' ? 'ESCAPE RUN' : 'ENDLESS SWARM';
    if (modeTagText !== hudCache.modeTag) {
      hudCache.modeTag = modeTagText;
      hudModeTag.textContent = modeTagText;
    }

    const snacksLabelText =
      sim.stats.mode === 'escape'
        ? `SNACKS ${sim.stats.snacksEaten} / ${sim.stats.snacksRequired}`
        : `SNACKS ${sim.stats.snacksEaten}`;
    if (snacksLabelText !== hudCache.snacksLabel) {
      hudCache.snacksLabel = snacksLabelText;
      hudSnacksLabel.textContent = snacksLabelText;
    }

    // Diff snack pips cleanly so DOM only mutates on snack eat
    const pipSig = `${sim.stats.mode}:${sim.stats.snacksEaten}:${sim.stats.snacksRequired}`;
    if (pipSig !== lastSnackPipSig) {
      lastSnackPipSig = pipSig;
      if (sim.stats.mode === 'escape') {
        let html = '';
        for (let i = 0; i < sim.stats.snacksRequired; i++) {
          html += `<span class="snack-pip${i < sim.stats.snacksEaten ? ' done' : ''}"></span>`;
        }
        hudSnackPips.innerHTML = html;
      } else {
        hudSnackPips.innerHTML = '';
      }
    }

    const escapeReady = sim.stats.mode === 'escape' && sim.stats.windowUnlocked;
    if (escapeReady) {
      setLabel(hudObjective, 'WINDOW OPEN! Dash out into the sunlight!');
    } else if (sim.stats.mode === 'escape') {
      const left = Math.max(0, sim.stats.snacksRequired - sim.stats.snacksEaten);
      setLabel(hudObjective, `Eat ${left} more sugar snack${left === 1 ? '' : 's'} to unlock the window!`);
    } else {
      setLabel(hudObjective, `Dodge ${REMIX.hunter.name}’s sticky ${WEAPON} for ×${REMIX.score.maxCombo} combo bonuses!`);
    }
    if (escapeReady !== hudCache.objectiveEscapeReady) {
      hudCache.objectiveEscapeReady = escapeReady;
      hudObjective.classList.toggle('escape-ready', escapeReady);
    }

    const timerTenths = Math.round(Math.max(0, sim.stats.elapsedSec) * 10);
    if (timerTenths !== hudCache.timerTenths) {
      hudCache.timerTenths = timerTenths;
      hudTimer.textContent = formatTime(timerTenths / 10);
    }

    if (sim.stats.score !== hudCache.score) {
      hudCache.score = sim.stats.score;
      hudScore.textContent = `${sim.stats.score.toLocaleString()} PTS`;
    }

    if (sim.stats.combo !== hudCache.combo) {
      hudCache.combo = sim.stats.combo;
      hudCombo.classList.toggle('hidden', sim.stats.combo <= 1);
      if (sim.stats.combo > 1) hudCombo.textContent = `×${sim.stats.combo}`;
    }

    // Crisp predator threat badge (transition class only when state actually changes)
    const liz = sim.lizard;
    const isAiming = liz.aiState === 'AIM_LOCK' || liz.aiState === 'TONGUE_EXTEND';
    let nextThreatClass: 'safe' | 'near' | 'strike';
    let threatKey: string;
    let threatText: string;
    let threatKind: string;
    if (screenState === 'escaped') {
      nextThreatClass = 'safe';
      threatKind = 'gone';
      threatKey = 'gone';
      threatText = `${HUNTER} WATCHES YOU GO`;
    } else if (isAiming) {
      nextThreatClass = 'strike';
      threatKind = 'strike';
      threatKey = touch ? 'strike:t' : 'strike:k';
      threatText = touch ? `${WEAPON.toUpperCase()} LOCK! TAP DASH!` : `${WEAPON.toUpperCase()} LOCK! PRESS SHIFT!`;
    } else if (sim.waiting) {
      nextThreatClass = 'safe';
      threatKind = 'waiting';
      threatKey = 'waiting';
      threatText = `${HUNTER} IS WATCHING YOU`;
    } else {
      const distTenths = Math.round(liz.distToFly * 10);
      if (liz.distToFly < 3.4) {
        nextThreatClass = 'near';
        threatKind = 'near';
        threatKey = `near:${distTenths}`;
        threatText = `${HUNTER} CLOSING IN · ${(distTenths / 10).toFixed(1)}M`;
      } else {
        nextThreatClass = 'safe';
        threatKind = 'safe';
        threatKey = `safe:${distTenths}`;
        threatText = `${HUNTER} STALKING · ${(distTenths / 10).toFixed(1)}M`;
      }
    }
    if (nextThreatClass !== hudCache.threatClass) {
      if (hudCache.threatClass) {
        hudThreat.classList.remove(hudCache.threatClass);
      } else {
        hudThreat.classList.remove('safe', 'near', 'strike');
      }
      hudThreat.classList.add(nextThreatClass);
      hudCache.threatClass = nextThreatClass;
    }
    if (threatKey !== hudCache.threatTextKey) {
      hudCache.threatTextKey = threatKey;
      setLabel(hudThreatText, threatText, threatKind);
    }

    if (isAiming !== hudCache.warnActive) {
      hudCache.warnActive = isAiming;
      reticleWarnRing.classList.toggle('active', isAiming);
    }

    // Most strikes start behind the player, so an arrow shows which way to turn to see him.
    tmpProj.set(...liz.mouthPos).project(camera);
    rexOnScreen = Math.abs(tmpProj.x) < 1 && Math.abs(tmpProj.y) < 1 && tmpProj.z < 1;
    const pointAtRex = screenState === 'playing' && !sim.waiting && !rexOnScreen && (isAiming || liz.distToFly < 3.4);
    const arrowHidden = !pointAtRex;
    if (pointAtRex) {
      const { right, up } = turnToSee(sim.fly.yaw, sim.fly.pitch, sim.fly.position, liz.mouthPos);
      const off = Math.atan2(right, up) - arrowTurn;
      const share = hudCache.arrowHidden !== false ? 1 : 1 - Math.exp(-14 * dt);
      arrowTurn += Math.atan2(Math.sin(off), Math.cos(off)) * share;
      const nextArrowTurnStr = arrowTurn.toFixed(3);
      if (nextArrowTurnStr !== hudCache.arrowTurnStr) {
        hudCache.arrowTurnStr = nextArrowTurnStr;
        rexArrow.style.transform = `rotate(${nextArrowTurnStr}rad)`;
      }
      if (isAiming !== hudCache.arrowStrike) {
        hudCache.arrowStrike = isAiming;
        rexArrow.classList.toggle('strike', isAiming);
      }
    }
    if (arrowHidden !== hudCache.arrowHidden) {
      hudCache.arrowHidden = arrowHidden;
      rexArrow.classList.toggle('hidden', arrowHidden);
    }

    const staminaStr = sim.fly.stamina.toFixed(3);
    if (staminaStr !== hudCache.staminaStr) {
      hudCache.staminaStr = staminaStr;
      staminaFill.style.transform = `scaleX(${staminaStr})`;
      touchDashFill.style.transform = `scaleY(${staminaStr})`;
    }
    const dashNow = isAiming && sim.fly.stamina >= FLY_DASH_COST;
    if (dashNow !== hudCache.touchDashNow) {
      hudCache.touchDashNow = dashNow;
      touchDash.classList.toggle('now', dashNow);
    }

    if (calloutUntil === Infinity && !sim.waiting) {
      showCallout(sim.stats.mode === 'escape' ? `EAT ${sim.stats.snacksRequired} SNACKS. DODGE ${HUNTER}!` : `EAT ALL YOU CAN. DODGE ${HUNTER}!`, false, 2.5);
    }

    const calloutActive = elapsedClock < calloutUntil && calloutText.length > 0;
    if (calloutActive !== hudCache.calloutActive) {
      hudCache.calloutActive = calloutActive;
      hudCallout.classList.toggle('hidden', !calloutActive);
    }
    if (calloutActive) {
      setLabel(hudCalloutText, calloutText);
      if (calloutGreen !== hudCache.calloutGreen) {
        hudCache.calloutGreen = calloutGreen;
        hudCallout.classList.toggle('green', calloutGreen);
      }
    }

    const hideMouseHint = touch || sim.waiting || screenState !== 'playing' || input.isPointerLocked() || Boolean(qaCameraOverride);
    if (hideMouseHint !== hudCache.mouseHintHidden) {
      hudCache.mouseHintHidden = hideMouseHint;
      mouseLockHint.classList.toggle('hidden', hideMouseHint);
    }

    // Screen-space objective pip: points to the Escape Window if unlocked, else to a snack Rex is not sitting beside.
    // It fades out before it moves to another target.
    const isEscape = sim.stats.mode === 'escape' && sim.stats.windowUnlocked;
    markedSnack = pickMarkedSnack(sim.snacks, sim.fly.position, liz.position, markedSnack);
    const next = isEscape
      ? { name: 'ESCAPE WINDOW', position: ESCAPE_WINDOW_POS }
      : markedSnack && { name: markedSnack.label, position: markedSnack.position };
    if (next?.name === mark?.name) markSwapAt = 0;
    else if (!mark || (markSwapAt > 0 && elapsedClock >= markSwapAt)) {
      mark = next;
      markSwapAt = 0;
    } else if (markSwapAt === 0) markSwapAt = elapsedClock + 0.24;
    const targetPos = mark?.position;
    const targetName = mark?.name ?? '';

    if (targetPos && screenState === 'playing') {
      const dist = Math.hypot(
        targetPos[0] - sim.fly.position[0],
        targetPos[1] - sim.fly.position[1],
        targetPos[2] - sim.fly.position[2],
      );
      tmpProj.set(targetPos[0], targetPos[1] + 0.22, targetPos[2]).project(camera);
      const behind = tmpProj.z > 1.0;
      let sx = (tmpProj.x * 0.5 + 0.5) * viewportW;
      let sy = (-tmpProj.y * 0.5 + 0.5) * viewportH;
      if (behind) {
        sx = viewportW - sx;
        sy = viewportH - 64;
      }

      const distTenths = Math.round(dist * 10);
      const pipLabelKey = `${targetName}:${distTenths}`;
      let waypointHalf = waypointHalfCache.get(targetName);
      if (waypointHalf === undefined) {
        waypointLabel.textContent = `${targetName} · 0.0M`;
        hudCache.pipLabelKey = `${targetName}:0`;
        waypointHalf = waypointPip.offsetWidth / 2;
        waypointHalfCache.set(targetName, waypointHalf);
      }
      if (pipLabelKey !== hudCache.pipLabelKey) {
        hudCache.pipLabelKey = pipLabelKey;
        waypointLabel.textContent = `${targetName} · ${(distTenths / 10).toFixed(1)}M`;
      }

      // Whole on screen, below the readouts and above the thumbs.
      const small = viewportW <= 640 || viewportH <= 480;
      const padX = waypointHalf + 8;
      sx = Math.max(padX, Math.min(viewportW - padX, sx));
      const short = viewportH <= 300;
      const byThumb = touch && (sx - waypointHalf < (short ? 106 : 126) || sx + waypointHalf > viewportW - (short ? 90 : 108));
      const top = short ? 113 : small ? 122 : sx < 300 + padX ? 156 : 66;
      const bottom = viewportH - (byThumb ? (short ? 112 : 150) : small ? 34 : 110);
      sy = Math.max(top, Math.min(bottom, sy));

      const nextPipTransform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      if (nextPipTransform !== hudCache.pipTransform) {
        hudCache.pipTransform = nextPipTransform;
        waypointPip.style.transform = nextPipTransform;
      }
      const pipEscape = targetPos === ESCAPE_WINDOW_POS;
      if (pipEscape !== hudCache.pipEscape) {
        hudCache.pipEscape = pipEscape;
        waypointPip.classList.toggle('escape', pipEscape);
      }
      const pipHidden = markSwapAt > 0;
      if (pipHidden !== hudCache.pipHidden) {
        hudCache.pipHidden = pipHidden;
        waypointPip.classList.toggle('hidden', pipHidden);
      }
    } else if (hudCache.pipHidden !== true) {
      hudCache.pipHidden = true;
      waypointPip.classList.add('hidden');
    }
  };

  // QA & Debug Inspection Hook
  window.__BUZZ_OUT__ = {
    ready: true,
    sim,
    getBounceStats: () => bounce.stats(),
    setBounceEnabled: (on: boolean) => {
      bounce.setEnabled(Boolean(on));
    },
    setCameraOverride: (pos: Vec3Tuple | null, target?: Vec3Tuple, fov?: number) => {
      if (pos === null || target === undefined) {
        qaCameraOverride = null;
        // Restore overlays hidden by the override path for the current screen state
        titleOverlay.classList.toggle('hidden', screenState !== 'title');
        hud.classList.toggle('hidden', screenState === 'title');
        reticle.classList.toggle('hidden', screenState !== 'playing');
        hudControlsStrip.classList.remove('hidden');
        resetHudCache();
        return;
      }
      qaCameraOverride = { pos, target, fov };
      titleOverlay.classList.add('hidden');
      hud.classList.add('hidden');
      reticle.classList.add('hidden');
      waypointPip.classList.add('hidden');
      hudControlsStrip.classList.add('hidden');
      mouseLockHint.classList.add('hidden');
      resetHudCache();
    },
    getRenderStats: () => {
      let loftMeshes = 0;
      let loftShadowCasters = 0;
      loftRoot.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          loftMeshes++;
          if (o.castShadow) loftShadowCasters++;
        }
      });
      return {
        phone,
        loftMeshes,
        loftShadowCasters,
        render: { ...renderer.info.render },
        memory: { ...renderer.info.memory },
        programs: renderer.info.programs?.length ?? 0,
      };
    },
    getState: () => {
      camera.updateMatrixWorld();
      const rightY = camera.matrixWorld.elements[1];
      return {
        screenState,
        cameraView,
        fly: sim.fly,
        lizard: sim.lizard,
        stats: sim.stats,
        cameraRollRad: camera.rotation.z,
        horizonTilt: rightY,
        cameraFov: camera.fov,
      };
    },
    startGame,
    setCameraView: (v: CameraViewMode) => {
      cameraView = v;
      syncLabels();
    },
    configureQaShot: (preset: 'title' | 'chase' | 'tongue_strike' | 'window_escape' | 'first_person' | 'caught' | 'cover') => {
      qaCameraOverride = null;
      if (preset === 'title') {
        returnToTitle();
        return;
      }
      startGame('escape');
      sim.waiting = false;
      calloutUntil = 0;
      hudControlsStrip.classList.add('hidden');
      mouseLockHint.classList.add('hidden');

      if (preset === 'chase') {
        cameraView = 'third-person';
        // Open sunlit corridor looking straight over the iridescent fly toward Rex on the oak dining table!
        sim.fly.position = [0.35, 1.34, 2.25];
        sim.fly.yaw = -0.78;
        sim.fly.pitch = -0.18;
        sim.fly.velocity = [1.8, 0.0, -1.6];
        sim.fly.visualBank = 0.24;
        sim.lizard.position = [1.22, 0.78, 1.15];
        sim.lizard.yaw = Math.atan2(sim.fly.position[0] - 1.22, sim.fly.position[2] - 1.15);
        sim.lizard.aiState = 'CHASE';
        sim.lizard.aimLockProgress = 0;
        sim.lizard.tongueExtension = 0;
        sim.stats.snacksEaten = 2;
        sim.stats.score = 350;
        sim.snacks[0].collected = true;
        sim.snacks[2].collected = true;
        flyRig.resetTrail(sim.fly.position);
      } else if (preset === 'tongue_strike' || preset === 'cover') {
        cameraView = 'third-person';
        sim.fly.position = [0.82, 1.32, 1.92];
        sim.fly.yaw = -0.58;
        sim.fly.pitch = -0.22;
        sim.fly.dashTimer = 0.16;
        sim.fly.visualBank = -0.36;
        sim.lizard.position = [1.42, 0.78, 1.08];
        const lizYaw = Math.atan2(sim.fly.position[0] - 1.42, sim.fly.position[2] - 1.08);
        sim.lizard.yaw = lizYaw;
        sim.lizard.aiState = 'TONGUE_EXTEND';
        sim.lizard.aimLockProgress = 1.0;
        sim.lizard.mouthPos = computeMouthPos(sim.lizard.position, lizYaw);
        sim.lizard.tongueTarget = [0.94, 1.27, 1.78];
        sim.lizard.tongueTip = [0.96, 1.26, 1.75];
        sim.lizard.tongueExtension = 0.92;
        sim.stats.snacksEaten = 3;
        sim.stats.score = 900;
        sim.stats.combo = 3;
        flyRig.resetTrail(sim.fly.position);
        if (preset === 'cover') {
          hud.classList.add('hidden');
          reticle.classList.add('hidden');
          waypointPip.classList.add('hidden');
          qaCameraOverride = {
            pos: [0.22, 1.48, 2.38],
            target: [1.26, 1.04, 1.24],
            fov: 54,
          };
        } else {
          showCallout('DASH DODGE! +450', true, 10.0);
        }
      } else if (preset === 'window_escape') {
        cameraView = 'third-person';
        sim.stats.snacksEaten = 6;
        sim.stats.windowUnlocked = true;
        sim.stats.score = 1850;
        for (const s of sim.snacks) s.collected = true;
        sim.fly.position = [-0.45, 1.85, 1.55];
        sim.fly.yaw = -2.88;
        sim.fly.pitch = 0.12;
        sim.fly.dashTimer = 0.15;
        sim.lizard.position = [0.0, 0.49, 3.08];
        sim.lizard.yaw = Math.atan2(sim.fly.position[0] - 0.0, sim.fly.position[2] - 3.08);
        sim.lizard.aiState = 'AIM_LOCK';
        sim.lizard.aimLockProgress = 0.85;
        sim.lizard.mouthPos = computeMouthPos(sim.lizard.position, sim.lizard.yaw);
        sim.lizard.tongueTarget = [-0.40, 1.80, 1.65];
        flyRig.resetTrail(sim.fly.position);
        showCallout(REMIX.texts.windowOpen, true, 10.0);
      } else if (preset === 'first_person') {
        cameraView = 'first-person';
        sim.fly.position = [0.32, 1.34, 2.15];
        sim.fly.yaw = -0.82;
        sim.fly.pitch = -0.24;
        sim.lizard.position = [1.22, 0.78, 1.15];
        sim.lizard.yaw = Math.atan2(sim.fly.position[0] - 1.22, sim.fly.position[2] - 1.15);
        sim.lizard.aiState = 'AIM_LOCK';
        sim.lizard.aimLockProgress = 0.82;
        sim.lizard.mouthPos = computeMouthPos(sim.lizard.position, sim.lizard.yaw);
        sim.lizard.tongueTarget = [...sim.fly.position];
        flyRig.resetTrail(sim.fly.position);
        syncLabels();
      } else if (preset === 'caught') {
        sim.stats.snacksEaten = 4;
        sim.stats.closeCalls = 2;
        sim.stats.score = 1250;
        sim.stats.elapsedSec = 31.4;
        sim.stats.outcome = 'caught';
        struckUnseen = true; // The longest loss reason, so a picture shows whether it fits.
        endFlight('caught', 0);
        showModal('caught');
      }
    },
  };

  // Ready!
  setProgress(100);
  loadBar.classList.add('hidden');
  playBtn.disabled = false;
  setLabel(playLabel, 'BUZZ IN & ESCAPE');
  syncLabels();

  // ==================== MAIN 60FPS ANIMATION LOOP ====================
  const safeCamVec = new THREE.Vector3();
  const lookTargetVec = new THREE.Vector3();
  let smoothFov = fitFov(65);
  let flying = false;

  tickFrame = (dt: number): void => {
    elapsedClock += dt;
    if (flying !== (screenState === 'playing')) {
      flying = !flying;
      document.body.classList.toggle('flying', flying);
      touchControls.inert = !flying;
    }

    if (qaCameraOverride) {
      const nextFov = qaCameraOverride.fov ?? 60;
      if (camera.fov !== nextFov) {
        camera.fov = nextFov;
        camera.updateProjectionMatrix();
      }
      camera.position.set(...qaCameraOverride.pos);
      camera.lookAt(...qaCameraOverride.target);
      flyRig.update(sim.fly, elapsedClock, true);
      lizardRig.update(sim.lizard, sim.fly.position, elapsedClock);
      interactables.update(sim.snacks, sim.stats.windowUnlocked, elapsedClock, dt);
    } else if (screenState === 'title') {
      // Unobstructed sunlit showcase: Rex perched heroically on the oak dining table staring straight up at your hovering fly!
      const t = elapsedClock * 0.32;
      const flyDemoPos: Vec3Tuple = [1.22 + Math.sin(t * 2.1) * 0.14, 1.38 + Math.sin(t * 3.2) * 0.06, 1.65 + Math.cos(t * 1.6) * 0.12];
      sim.fly.position = flyDemoPos;
      sim.fly.yaw = -0.5 + Math.sin(t) * 0.25;
      sim.fly.pitch = -0.18;
      sim.fly.visualBank = Math.sin(t * 2.1) * 0.18;
      sim.fly.dashTimer = 0;

      sim.lizard.position = [1.48, 0.78, 1.08];
      sim.lizard.yaw = Math.atan2(flyDemoPos[0] - 1.48, flyDemoPos[2] - 1.08);
      sim.lizard.aiState = 'CHASE';
      sim.lizard.moveProgress = 1;
      sim.lizard.aimLockProgress = 0;
      sim.lizard.tongueExtension = 0;
      sim.lizard.mouthPos = computeMouthPos(sim.lizard.position, sim.lizard.yaw);

      // On a tall screen the card covers the lower half, so Rex moves up and to the middle.
      const tall = viewportW < viewportH;
      const titleFov = tall ? 62 : 54;
      if (camera.fov !== titleFov) {
        camera.fov = titleFov;
        camera.updateProjectionMatrix();
      }
      // Left side frames the BUZZ OUT title card cleanly; right side frames Rex + hovering fly + croissant + sunlit windows!
      camera.position.set(0.35 + Math.sin(t * 0.45) * 0.14, 1.50 + Math.cos(t * 0.55) * 0.05, 2.55);
      if (tall) camera.lookAt(1.42, 0.42, 1.1);
      else camera.lookAt(1.05, 1.08, 1.15);

      flyRig.update(sim.fly, elapsedClock, true);
      lizardRig.update(sim.lizard, sim.fly.position, elapsedClock);
      interactables.update(sim.snacks, false, elapsedClock, dt);
    } else if (screenState !== 'paused') {
      const sample = screenState === 'playing'
        ? input.sample(dt)
        : { yawDelta: 0, pitchDelta: 0, forward: 0, strafe: 0, vertical: 0, dashPressed: false };
      const events = sim.step(dt, sample);
      handleSimEvents(events);

      if ((screenState === 'caught' || screenState === 'escaped') && endModalDelay > 0) {
        endModalDelay -= dt;
        if (endModalDelay <= 0) {
          audio.setActive(false);
          showModal(screenState);
        }
      }

      const speed = Math.hypot(sim.fly.velocity[0], sim.fly.velocity[1], sim.fly.velocity[2]);
      audio.updateWingBuzz(speed, sim.fly.dashTimer > 0, sim.fly.caught);

      // Update Camera: ZERO HORIZON ROLL, ZERO FISHEYE, 1:1 RESPONSIVE MOUSE!
      if (screenState === 'caught') {
        // Dramatic pull-in watching Rex reel your fly straight into his jaws!
        const liz = sim.lizard;
        const m = liz.mouthPos;
        const sideYaw = liz.yaw + 0.55;
        glideTo(m[0] + Math.sin(sideYaw) * 0.95, m[1] + 0.36, m[2] + Math.cos(sideYaw) * 0.95, [m[0], m[1] + 0.04, m[2]], 1 - Math.exp(-12 * dt));
        smoothFov += (56 - smoothFov) * Math.min(1, dt * 6);
        if (Math.abs(camera.fov - smoothFov) > 0.05) {
          camera.fov = smoothFov;
          camera.updateProjectionMatrix();
        }
        flyRig.update(sim.fly, elapsedClock, true);
      } else if (screenState === 'escaped') {
        // Stay at the window and watch the fly get out.
        const [wx, wy, wz] = ESCAPE_WINDOW_POS;
        glideTo(wx - 0.25, wy - 0.1, wz - 1.15, sim.fly.position, 1 - Math.exp(-3.5 * dt));
        flyRig.update(sim.fly, elapsedClock, true);
      } else if (cameraView === 'third-person') {
        const aim = getFlyAimDirection(sim.fly.yaw, sim.fly.pitch);
        const idealCam: Vec3Tuple = [
          sim.fly.position[0] - aim[0] * REMIX.look.cameraDistance,
          sim.fly.position[1] - aim[1] * 0.42 + 0.16,
          sim.fly.position[2] - aim[2] * REMIX.look.cameraDistance,
        ];
        computeSafeChaseCameraPos(sim.fly.position, idealCam, shell, manifest, safeCamVec);
        camera.position.copy(safeCamVec);

        // Look smoothly straight along fly's exact mouse aim direction with ZERO roll!
        lookTargetVec.set(
          sim.fly.position[0] + aim[0] * 2.2,
          sim.fly.position[1] + aim[1] * 2.2 + 0.04,
          sim.fly.position[2] + aim[2] * 2.2,
        );
        camera.up.set(0, 1, 0);
        camera.lookAt(lookTargetVec);

        const targetFov = fitFov(sim.fly.dashTimer > 0 ? 71 : 65);
        smoothFov += (targetFov - smoothFov) * Math.min(1, dt * 10);
        if (Math.abs(camera.fov - smoothFov) > 0.05) {
          camera.fov = smoothFov;
          camera.updateProjectionMatrix();
        }
        flyRig.update(sim.fly, elapsedClock, true);
      } else {
        // Clean First-Person Fly Mode: strictly level horizon (roll = 0 ALWAYS!)
        camera.position.set(sim.fly.position[0], sim.fly.position[1], sim.fly.position[2]);
        camera.rotation.set(sim.fly.pitch, sim.fly.yaw, 0, 'YXZ');
        const targetFov = fitFov(sim.fly.dashTimer > 0 ? 74 : 68);
        smoothFov += (targetFov - smoothFov) * Math.min(1, dt * 10);
        if (Math.abs(camera.fov - smoothFov) > 0.05) {
          camera.fov = smoothFov;
          camera.updateProjectionMatrix();
        }
        flyRig.update(sim.fly, elapsedClock, false);
      }

      lizardRig.update(sim.lizard, sim.fly.position, elapsedClock);
      interactables.update(sim.snacks, sim.stats.windowUnlocked, elapsedClock, dt);
      updateHud(dt);
    } else {
      // Paused: keep rendering static sunlit loft
      flyRig.update(sim.fly, elapsedClock, cameraView === 'third-person');
      lizardRig.update(sim.lizard, sim.fly.position, elapsedClock);
      interactables.update(sim.snacks, sim.stats.windowUnlocked, elapsedClock, dt);
    }

    bounce.update(elapsedClock);
    atmosphere.update(elapsedClock, dt, screenState === 'playing' ? sim.fly.position : undefined, 0.25);
    const danger =
      screenState === 'playing' && (sim.lizard.aiState === 'AIM_LOCK' || sim.lizard.aiState === 'TONGUE_EXTEND')
        ? Math.max(0.45, sim.lizard.aimLockProgress)
        : 0.0;
    const dashAmount = screenState === 'playing' && sim.fly.dashTimer > 0 ? 1.0 : 0.0;

    post.render({
      time: elapsedClock,
      dt,
      dashAmount,
      danger,
      targetExposure: screenState === 'title' ? 1.18 : screenState === 'escaped' ? 1.9 : REMIX.look.brightness,
    });
  };

  lifecycle.start();
}

boot().catch((err) => {
  console.error('[BUZZ OUT] Boot failed:', err);
  const btn = document.getElementById('play-btn');
  if (btn) btn.textContent = 'COULD NOT LOAD. PLEASE RELOAD THE PAGE';
});
