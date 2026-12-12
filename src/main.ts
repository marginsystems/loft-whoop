import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type {
  FeedMode,
  FlightMode,
  GameMode,
  GhostRecording,
  LoftManifest,
  MedalTier,
  Vec3Tuple,
  WhoopState,
} from './types.ts';
import { applyCyclesLightmapsToLoft, loadCyclesLightMaps } from './render/lightmap-material.ts';
import { createFpvPostPipeline } from './render/post-pipeline.ts';
import { createGoldenSkyDome, createLoftAtmosphere } from './render/atmosphere.ts';
import { RaceCourseVisuals } from './render/race-course.ts';
import { WhoopCockpitView } from './render/whoop-cockpit.ts';
import {
  createInitialWhoopState,
  extractYawPitchRoll,
  stepWhoopPhysics,
  WHOOP_FIXED_DT,
} from './sim/whoop-physics.ts';
import {
  buildStudioParGhost,
  loadPersonalBestGhost,
  sampleGhostAtTime,
  savePersonalBestGhost,
} from './sim/ghost.ts';
import { FreestyleSession, GateAttackSession } from './sim/race-and-freestyle.ts';
import { buildTracks, getFreestyleMedal, type TrackDefinition, type TrackId } from './game/tracks.ts';
import { WhoopInputController } from './game/input.ts';
import { WhoopAudio } from './audio/whoop-audio.ts';

declare global {
  interface Window {
    OWA?: {
      score?: (value: number, opts?: { unit?: string; board?: string }) => void;
    };
    __LOFT_WHOOP__?: Record<string, unknown>;
  }
}

function formatLapMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const mins = Math.floor(safe / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function formatCountdown(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function submitOwaScore(value: number, unit: 'ms' | 'pts', board: string): void {
  try {
    window.OWA?.score?.(Math.round(value), { unit, board });
  } catch {
    // Ignore outside Open Web Arcade host
  }
}

function applyMedalStyle(el: HTMLElement, medal: MedalTier): void {
  el.textContent = medal === 'NONE' ? 'FIN' : medal;
  el.classList.remove('ace', 'silver', 'bronze');
  if (medal === 'ACE') el.classList.add('ace');
  else if (medal === 'SILVER') el.classList.add('silver');
  else if (medal === 'BRONZE') el.classList.add('bronze');
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('viewport') as HTMLCanvasElement;
  const titleOverlay = document.getElementById('title-overlay')!;
  const titlePbTag = document.getElementById('title-pb-tag')!;
  const titleTrackSelector = document.getElementById('title-track-selector')!;
  const armBtn = document.getElementById('arm-btn') as HTMLButtonElement;
  const loadTrack = document.getElementById('load-track')!;
  const loadFill = document.getElementById('load-fill') as HTMLDivElement;

  const osd = document.getElementById('osd')!;
  const osdModeLabel = document.getElementById('osd-mode-label')!;
  const osdProgress = document.getElementById('osd-progress')!;
  const osdTimer = document.getElementById('osd-timer')!;
  const osdDelta = document.getElementById('osd-delta')!;
  const osdSubRow = document.getElementById('osd-sub-row')!;
  const osdRec = document.getElementById('osd-rec')!;
  const osdBest = document.getElementById('osd-best')!;
  const osdTargetLabel = document.getElementById('osd-target-label')!;
  const osdComboWrap = document.getElementById('osd-combo-bar-wrap')!;
  const osdMultBadge = document.getElementById('osd-mult-badge')!;
  const osdComboFill = document.getElementById('osd-combo-fill') as HTMLDivElement;
  const horizonGroup = document.getElementById('horizon-group')!;
  const osdDanger = document.getElementById('osd-danger')!;
  const osdCallout = document.getElementById('osd-callout')!;
  const osdTurtleWarn = document.getElementById('osd-turtle-warn')!;
  const osdBatt = document.getElementById('osd-batt')!;
  const osdFlightBadge = document.getElementById('osd-flight-badge')!;
  const osdFeedBadge = document.getElementById('osd-feed-badge')!;
  const osdArmedLine = document.getElementById('osd-armed-line')!;
  const osdSpeed = document.getElementById('osd-speed')!;
  const osdAlt = document.getElementById('osd-alt')!;
  const osdThrFill = document.getElementById('osd-thr-fill') as HTMLDivElement;
  const osdKeyStrip = document.getElementById('osd-key-strip')!;

  const lapCelebration = document.getElementById('lap-celebration')!;
  const lapMedalEmblem = document.getElementById('lap-medal-emblem')!;
  const lapCelTitle = document.getElementById('lap-cel-title')!;
  const lapCelTime = document.getElementById('lap-cel-time')!;
  const lapCelMeta = document.getElementById('lap-cel-meta')!;

  const pauseOverlay = document.getElementById('pause-overlay')!;
  const pauseHeading = document.getElementById('pause-heading')!;
  const finishCard = document.getElementById('finish-card')!;
  const finishMedalEmblem = document.getElementById('finish-medal-emblem')!;
  const finishMain = document.getElementById('finish-main')!;
  const finishSub = document.getElementById('finish-sub')!;
  const btnResume = document.getElementById('btn-resume')!;
  const btnRestart = document.getElementById('btn-restart')!;
  const btnToggleFlight = document.getElementById('btn-toggle-flight')!;
  const btnToggleFeed = document.getElementById('btn-toggle-feed')!;
  const btnToggleGuards = document.getElementById('btn-toggle-guards')!;
  const btnToggleMute = document.getElementById('btn-toggle-mute')!;

  const setProgress = (pct: number, label?: string) => {
    loadFill.style.width = `${Math.min(100, Math.max(4, pct))}%`;
    if (label) armBtn.textContent = label;
  };

  // 1. WebGL2 Linear HDR Renderer (Tone mapping handled by Blender AgX FpvOpticsPass!)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d0b09);

  // 84° vertical FOV on 16:9 == authentic ~116° horizontal 2.1mm Tiny-Whoop FPV lens!
  const camera = new THREE.PerspectiveCamera(84, window.innerWidth / window.innerHeight, 0.02, 65);
  scene.add(camera);

  const cockpit = new WhoopCockpitView();
  cockpit.setVisible(false);
  camera.add(cockpit.group);

  // 2. Load Loft Manifest
  setProgress(10, 'LOADING LOFT MANIFEST...');
  const manifestRes = await fetch('./loft_manifest.json');
  const manifest = (await manifestRes.json()) as LoftManifest;

  // 3. Stream Cycles 360° Indoor Specular Probe + Disjoint HDR Lightmaps + loft.glb in parallel!
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const hdrLoader = new HDRLoader();
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('./draco/');
  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  setProgress(20, 'STREAMING CYCLES GI LIGHTMAPS...');
  const [envTexRaw, lightmaps, gltf] = await Promise.all([
    hdrLoader.loadAsync('./hdr/env_loft.hdr'),
    loadCyclesLightMaps(manifest, renderer.capabilities.getMaxAnisotropy(), (done, total) => {
      setProgress(22 + (done / total) * 28, `LOADING CYCLES GI (${done}/${total})...`);
    }),
    gltfLoader.loadAsync('./models/loft.glb', (evt) => {
      if (evt.total > 0) {
        setProgress(52 + (evt.loaded / evt.total) * 42, 'LOADING SUNLIT LOFT...');
      }
    }),
  ]);

  envTexRaw.mapping = THREE.EquirectangularReflectionMapping;
  const envRT = pmrem.fromEquirectangular(envTexRaw);
  scene.environment = envRT.texture;
  envTexRaw.dispose();
  pmrem.dispose();
  dracoLoader.dispose();

  const sunDir = new THREE.Vector3(...manifest.sun.direction).normalize();
  scene.add(createGoldenSkyDome(sunDir));

  const loftRoot = gltf.scene;
  loftRoot.name = 'SunlitLoft';
  applyCyclesLightmapsToLoft(loftRoot, manifest, lightmaps);
  scene.add(loftRoot);

  // 4. Calibrated Real-Time Golden Sun (exact match to Blender Cycles sun vector + 2048px shadows)
  const sunLight = new THREE.DirectionalLight(
    new THREE.Color(...manifest.sun.color),
    manifest.sun.intensity * 1.15,
  );
  sunLight.target.position.set(-0.3, 0.9, 0.0);
  sunLight.position.copy(sunLight.target.position).addScaledVector(sunDir, 15.0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 2.5;
  sunLight.shadow.camera.far = 28.0;
  sunLight.shadow.camera.left = -6.8;
  sunLight.shadow.camera.right = 6.8;
  sunLight.shadow.camera.top = 5.4;
  sunLight.shadow.camera.bottom = -5.4;
  sunLight.shadow.bias = -0.00025;
  sunLight.shadow.normalBias = 0.012;
  sunLight.shadow.radius = 2.2;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const deskLampLight = new THREE.PointLight(
    new THREE.Color(...manifest.deskLamp.color),
    manifest.deskLamp.intensity * 0.45,
    3.5,
    2.0,
  );
  deskLampLight.position.set(...manifest.deskLamp.position);
  scene.add(deskLampLight);

  const chandelierLight = new THREE.PointLight(
    new THREE.Color(...manifest.chandelierLight.color),
    manifest.chandelierLight.intensity * 0.4,
    5.0,
    2.0,
  );
  chandelierLight.position.set(...manifest.chandelierLight.position);
  scene.add(chandelierLight);

  const dynamicFill = new THREE.HemisphereLight(0xfff1dc, 0x7d6348, 0.26);
  scene.add(dynamicFill);

  // Miniature 65mm Drone Shadow Proxy casting real moving shadow across parquet & tables
  const droneShadowMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const droneShadowMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.014, 12), droneShadowMat);
  droneShadowMesh.castShadow = true;
  droneShadowMesh.receiveShadow = false;
  scene.add(droneShadowMesh);

  // 5. Atmosphere (Parisian Golden Sky, Dual-Layer Volumetric Sunbeams, Prop-Wash Dust Motes, Impact Sparks)
  const atmosphere = createLoftAtmosphere(manifest);
  scene.add(atmosphere.group);

  // 6. Dual-Track Circuit Setup (Track 1: Grand Loft 12G | Track 2: Micro Slalom 8G)
  const tracks = buildTracks(manifest);
  const trackParGhosts: Record<TrackId, GhostRecording> = {
    'grand-loft': buildStudioParGhost(
      manifest.startPad.position,
      tracks['grand-loft'].gates,
      tracks['grand-loft'].parSec,
      'GOLD PAR',
    ),
    'micro-slalom': buildStudioParGhost(
      manifest.startPad.position,
      tracks['micro-slalom'].gates,
      tracks['micro-slalom'].parSec,
      'GOLD PAR',
    ),
  };

  let activeTrackId: TrackId = 'grand-loft';
  let activeTrack: TrackDefinition = tracks[activeTrackId];

  const makeGateSessionForTrack = (track: TrackDefinition): GateAttackSession => {
    const saved = loadPersonalBestGhost(track.storageKey);
    const par = trackParGhosts[track.id];
    return new GateAttackSession(
      track.gates,
      saved ?? par,
      saved ? saved.lapMs : null,
      track.medalsMs,
    );
  };

  let gateSession = makeGateSessionForTrack(activeTrack);
  const freestyleSession = new FreestyleSession(manifest.freestyleGaps);

  const courseVisuals = new RaceCourseVisuals(activeTrack.gates);
  scene.add(courseVisuals.group);

  // 7. FPV Optical Post-Processing
  const post = createFpvPostPipeline(renderer, scene, camera);

  // 8. Input & Procedural 4-Motor Audio
  const input = new WhoopInputController(canvas);
  const audio = new WhoopAudio();

  const shell = {
    min: [
      Math.min(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.min(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.min(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ] as Vec3Tuple,
    max: [
      Math.max(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.max(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.max(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ] as Vec3Tuple,
  };

  // Application State
  let gameMode: GameMode = 'gate-attack';
  let flightMode: FlightMode = 'angle';
  let feedMode: FeedMode = 'hd';
  let guardsVisible = true;
  let cameraTiltDeg = 25;
  let screenState: 'title' | 'playing' | 'paused' = 'title';
  let whoopState: WhoopState = createInitialWhoopState(manifest.startPad.position, manifest.startPad.yawRad);

  let simAccum = 0;
  let elapsedTime = 0;
  let cameraShake = 0;
  let impactFlash = 0;
  let calloutText = '';
  let calloutClass = '';
  let calloutUntil = 0;
  let lapCelebrationUntil = 0;
  let freestylePeakMult = 1;

  let qaOverride: {
    pos: Vec3Tuple;
    target: Vec3Tuple;
    fov: number;
    rollRad?: number;
    ghostTimeSec?: number;
  } | null = null;

  const showCallout = (text: string, cls: '' | 'gold' | 'green' = '', durationSec = 2.0) => {
    calloutText = text;
    calloutClass = cls;
    calloutUntil = elapsedTime + durationSec;
  };

  const showLapBanner = (opts: {
    medal: MedalTier;
    isNewPB: boolean;
    lapMs: number;
    lapDeltaMs: number | null;
    bestSplitDeltaMs: number | null;
    bestSplitGateLabel: string | null;
  }) => {
    applyMedalStyle(lapMedalEmblem, opts.medal);
    lapCelTitle.textContent = opts.isNewPB ? `NEW PB · ${activeTrack.name}` : `${activeTrack.name} LAP COMPLETE`;
    const deltaHtml =
      opts.lapDeltaMs !== null
        ? `<span class="lap-cel-delta ${opts.lapDeltaMs <= 0 ? 'ahead' : 'behind'}">${opts.lapDeltaMs <= 0 ? '' : '+'}${(opts.lapDeltaMs / 1000).toFixed(2)}s</span>`
        : '';
    lapCelTime.innerHTML = `${formatLapMs(opts.lapMs)} ${deltaHtml}`;
    const splitStr =
      opts.bestSplitGateLabel && opts.bestSplitDeltaMs !== null
        ? `BEST SPLIT: ${opts.bestSplitGateLabel.toUpperCase()} ${opts.bestSplitDeltaMs <= 0 ? '' : '+'}${(opts.bestSplitDeltaMs / 1000).toFixed(2)}s · `
        : '';
    lapCelMeta.textContent = `${splitStr}[R] INSTANT HOTLAP`;
    lapCelebrationUntil = elapsedTime + 4.8;
    lapCelebration.classList.remove('hidden');
  };

  const updateTitlePbBanner = () => {
    if (gateSession.bestLapMs !== null) {
      titlePbTag.textContent = `${activeTrack.name} PB ${formatLapMs(gateSession.bestLapMs)}`;
    } else {
      titlePbTag.textContent = `${activeTrack.name} PAR ${formatLapMs(activeTrack.parSec * 1000)}`;
    }
  };

  const selectTrack = (trackId: TrackId) => {
    activeTrackId = trackId;
    activeTrack = tracks[trackId];
    gateSession = makeGateSessionForTrack(activeTrack);
    courseVisuals.setGates(activeTrack.gates);
    updateTitlePbBanner();
    syncMenuLabels();
  };

  const syncMenuLabels = () => {
    btnToggleFlight.textContent = flightMode === 'angle' ? 'FLIGHT: ANGLE ASSIST' : 'FLIGHT: FULL ACRO';
    btnToggleFeed.textContent = feedMode === 'hd' ? 'OPTICS: HD DIGITAL' : 'OPTICS: ANALOG DVR';
    btnToggleGuards.textContent = guardsVisible ? 'PROP GUARDS: ON' : 'PROP GUARDS: OFF';
    btnToggleMute.textContent = audio.isMuted() ? 'AUDIO: MUTED' : 'AUDIO: ON';
    titleTrackSelector.classList.toggle('hidden', gameMode !== 'gate-attack');
    document.querySelectorAll<HTMLButtonElement>('.mode-pill, .mode-switch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === gameMode);
    });
    document.querySelectorAll<HTMLButtonElement>('.track-pill, .track-switch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.track === activeTrackId);
    });
  };

  const resetDroneToPad = (playChime = true) => {
    whoopState = createInitialWhoopState(manifest.startPad.position, manifest.startPad.yawRad);
    simAccum = 0;
    cameraShake = 0;
    impactFlash = 0;
    lapCelebrationUntil = 0;
    lapCelebration.classList.add('hidden');
    freestylePeakMult = 1;
    if (gameMode === 'gate-attack') {
      gateSession.reset(true);
      courseVisuals.resetGhostTrail();
    } else if (gameMode === 'freestyle') {
      freestyleSession.reset();
    }
    if (playChime) audio.playArmChime();
  };

  const startFlight = (mode?: GameMode, trackId?: TrackId) => {
    if (trackId && trackId !== activeTrackId) {
      selectTrack(trackId);
    }
    if (mode) gameMode = mode;
    qaOverride = null;
    osdKeyStrip.classList.remove('hidden');
    audio.init();
    audio.resume();
    audio.setArmed(true);
    screenState = 'playing';
    titleOverlay.classList.add('hidden');
    pauseOverlay.classList.add('hidden');
    finishCard.classList.add('hidden');
    osd.classList.remove('hidden');
    cockpit.setVisible(guardsVisible);
    resetDroneToPad(true);
    syncMenuLabels();
    // Request pointer lock opportunistically — keyboard-only WASD + Q/E + Space/Shift always works regardless!
    try {
      canvas.requestPointerLock?.();
    } catch {
      // Ignore pointer lock rejection; keyboard flight remains 100% responsive
    }
  };

  const setPaused = (
    paused: boolean,
    customHeading?: string,
    finishData?: { medal: MedalTier; main: string; sub: string },
  ) => {
    if (screenState === 'title') return;
    screenState = paused ? 'paused' : 'playing';
    pauseOverlay.classList.toggle('hidden', !paused);
    audio.setArmed(!paused);
    if (paused) {
      document.exitPointerLock?.();
      pauseHeading.textContent = customHeading ?? 'FLIGHT PAUSED';
      if (finishData) {
        applyMedalStyle(finishMedalEmblem, finishData.medal);
        finishMain.textContent = finishData.main;
        finishSub.textContent = finishData.sub;
        finishCard.classList.remove('hidden');
      } else {
        finishCard.classList.add('hidden');
      }
      syncMenuLabels();
    } else {
      audio.resume();
      try {
        canvas.requestPointerLock?.();
      } catch {
        // Ignore
      }
    }
  };

  // Wire UI Buttons
  document.querySelectorAll<HTMLButtonElement>('.mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      gameMode = (btn.dataset.mode as GameMode) ?? 'gate-attack';
      syncMenuLabels();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('.track-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tid = (btn.dataset.track as TrackId) ?? 'grand-loft';
      selectTrack(tid);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('.mode-switch').forEach((btn) => {
    btn.addEventListener('click', () => {
      startFlight((btn.dataset.mode as GameMode) ?? 'gate-attack');
    });
  });
  document.querySelectorAll<HTMLButtonElement>('.track-switch').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tid = (btn.dataset.track as TrackId) ?? 'grand-loft';
      startFlight('gate-attack', tid);
    });
  });

  armBtn.addEventListener('click', () => startFlight());
  btnResume.addEventListener('click', () => {
    if (gameMode === 'freestyle' && freestyleSession.finished) {
      startFlight('freestyle');
    } else {
      setPaused(false);
    }
  });
  btnRestart.addEventListener('click', () => startFlight(gameMode));
  btnToggleFlight.addEventListener('click', () => {
    flightMode = flightMode === 'angle' ? 'acro' : 'angle';
    syncMenuLabels();
  });
  btnToggleFeed.addEventListener('click', () => {
    feedMode = feedMode === 'hd' ? 'dvr' : 'hd';
    syncMenuLabels();
  });
  btnToggleGuards.addEventListener('click', () => {
    guardsVisible = !guardsVisible;
    cockpit.setVisible(guardsVisible && screenState === 'playing');
    syncMenuLabels();
  });
  btnToggleMute.addEventListener('click', () => {
    audio.setMuted(!audio.isMuted());
    syncMenuLabels();
  });

  canvas.addEventListener('click', () => {
    if (screenState === 'playing' && document.pointerLockElement !== canvas) {
      try {
        canvas.requestPointerLock?.();
      } catch {
        // Ignore
      }
      audio.resume();
    }
  });

  // Global Gameplay Hotkeys
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (screenState === 'title') {
      if (e.code === 'Enter' || e.code === 'Space') {
        if (!armBtn.disabled) {
          e.preventDefault();
          startFlight();
        }
      }
      return;
    }

    switch (e.code) {
      case 'KeyP':
      case 'Escape':
        e.preventDefault();
        setPaused(screenState !== 'paused');
        break;
      case 'KeyR':
        if (screenState === 'playing' || screenState === 'paused') {
          startFlight(gameMode);
          showCallout('RE-ARMED AT PAD', '', 1.2);
        }
        break;
      case 'Tab':
        e.preventDefault();
        flightMode = flightMode === 'angle' ? 'acro' : 'angle';
        showCallout(flightMode === 'acro' ? 'FULL ACRO MODE' : 'ANGLE ASSIST MODE', 'gold', 1.4);
        syncMenuLabels();
        break;
      case 'KeyV':
        feedMode = feedMode === 'hd' ? 'dvr' : 'hd';
        showCallout(feedMode === 'dvr' ? '5.8GHZ ANALOG DVR' : 'HD DIGITAL LINK', '', 1.4);
        syncMenuLabels();
        break;
      case 'KeyG':
        guardsVisible = !guardsVisible;
        cockpit.setVisible(guardsVisible && screenState === 'playing');
        showCallout(guardsVisible ? 'PROP GUARDS ON' : 'CLEAN LENS', '', 1.1);
        syncMenuLabels();
        break;
      case 'KeyM':
        audio.setMuted(!audio.isMuted());
        showCallout(audio.isMuted() ? 'AUDIO MUTED' : 'AUDIO ACTIVE', '', 1.1);
        syncMenuLabels();
        break;
      case 'BracketRight':
        cameraTiltDeg = Math.min(40, cameraTiltDeg + 5);
        showCallout(`CAM TILT ${cameraTiltDeg}°`, '', 1.0);
        break;
      case 'BracketLeft':
        cameraTiltDeg = Math.max(10, cameraTiltDeg - 5);
        showCallout(`CAM TILT ${cameraTiltDeg}°`, '', 1.0);
        break;
    }
  });

  window.addEventListener('resize', () => {
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    post.setSize(window.innerWidth, window.innerHeight, pr);
  });

  updateTitlePbBanner();
  setProgress(100, 'ARM & FLY');
  loadTrack.classList.add('hidden');
  armBtn.disabled = false;
  syncMenuLabels();

  const camTiltQuat = new THREE.Quaternion();
  const droneQuatObj = new THREE.Quaternion();
  const shakeEuler = new THREE.Euler();
  const shakeQuat = new THREE.Quaternion();

  // QA Inspection Hook
  window.__LOFT_WHOOP__ = {
    ready: true,
    manifest,
    tracks,
    getState: () => ({ screenState, gameMode, activeTrackId, flightMode, feedMode, guardsVisible, whoopState }),
    setTitleMode: () => {
      qaOverride = null;
      screenState = 'title';
      titleOverlay.classList.remove('hidden');
      osd.classList.add('hidden');
      pauseOverlay.classList.add('hidden');
      cockpit.setVisible(false);
    },
    configureQaShot: (opts: {
      mode: GameMode;
      trackId?: TrackId;
      flightMode?: FlightMode;
      feedMode?: FeedMode;
      guards?: boolean;
      cleanFooter?: boolean;
      pos: Vec3Tuple;
      target: Vec3Tuple;
      fov?: number;
      rollDeg?: number;
      activeGate?: number;
      ghostTimeSec?: number;
      simSpeed?: number;
      callout?: string;
      dangerClose?: boolean;
      freestyleScore?: number;
      freestyleMult?: number;
      showLapMedal?: MedalTier;
    }) => {
      if (opts.trackId && opts.trackId !== activeTrackId) {
        selectTrack(opts.trackId);
      }
      gameMode = opts.mode;
      flightMode = opts.flightMode ?? 'angle';
      feedMode = opts.feedMode ?? 'hd';
      guardsVisible = opts.guards ?? true;
      screenState = 'playing';
      titleOverlay.classList.add('hidden');
      pauseOverlay.classList.add('hidden');
      osd.classList.remove('hidden');
      osdKeyStrip.classList.toggle('hidden', Boolean(opts.cleanFooter));
      cockpit.setVisible(guardsVisible);
      const ghostT = opts.ghostTimeSec ?? 3.6;
      qaOverride = {
        pos: opts.pos,
        target: opts.target,
        fov: opts.fov ?? 84,
        rollRad: ((opts.rollDeg ?? 0) * Math.PI) / 180,
        ghostTimeSec: ghostT,
      };
      whoopState.position = [...opts.pos];
      whoopState.velocity = [opts.simSpeed ?? 6.8, 0.2, 0];
      whoopState.throttleOut = 0.64;
      whoopState.batteryV = 3.96;
      whoopState.nearestObstacleDist = opts.dangerClose ? 0.14 : 0.45;
      if (typeof opts.activeGate === 'number') {
        gateSession.reset(true);
        gateSession.nextGateIndex = opts.activeGate;
        gateSession.lapTimeSec = 14.382;
        gateSession.lastSplitDeltaMs = -340;
        gateSession.lastSplitTimestamp = elapsedTime;
      }
      // Pre-seed graceful 1.4-second aerodynamic ghost ribbon trail behind ghost drone!
      const refGhost = gateSession.referenceGhost;
      const trailSamples: Array<{ pos: Vec3Tuple; quat: [number, number, number, number] }> = [];
      for (let i = 0; i < 46; i++) {
        const sampleT = ghostT - (i / 45) * 1.45;
        trailSamples.push(sampleGhostAtTime(refGhost, sampleT));
      }
      courseVisuals.seedGhostTrail(trailSamples);

      if (opts.mode === 'freestyle') {
        freestyleSession.reset();
        freestyleSession.timeRemainingSec = 38.4;
        freestyleSession.bankedScore = opts.freestyleScore ?? 3840;
        freestyleSession.pendingComboScore = 920;
        freestyleSession.multiplier = opts.freestyleMult ?? 4;
        freestyleSession.comboTimerSec = 3.1;
        freestyleSession.dangerCloseActive = Boolean(opts.dangerClose);
      }
      if (opts.showLapMedal) {
        showLapBanner({
          medal: opts.showLapMedal,
          isNewPB: true,
          lapMs: 27410,
          lapDeltaMs: -1090,
          bestSplitDeltaMs: -420,
          bestSplitGateLabel: 'Dining Underpass',
        });
      } else {
        lapCelebrationUntil = 0;
        lapCelebration.classList.add('hidden');
      }
      if (opts.callout) {
        showCallout(opts.callout, 'gold', 10.0);
      } else {
        calloutUntil = 0;
      }
    },
  };

  // ==================== MAIN 60FPS ANIMATION LOOP ====================
  let lastNow = performance.now();

  const updateOsd = (speedMs: number) => {
    const kmh = Math.round(speedMs * 3.6);
    osdSpeed.innerHTML = `${String(kmh).padStart(2, '0')} <span class="osd-unit">KM/H</span>`;
    osdAlt.textContent = `ALT ${Math.max(0, whoopState.position[1]).toFixed(1)}M · THR ${Math.round(whoopState.throttleOut * 100)}%`;
    osdThrFill.style.height = `${Math.round(whoopState.throttleOut * 100)}%`;

    osdBatt.textContent = `1S ${whoopState.batteryV.toFixed(2)}V`;
    osdBatt.classList.toggle('sag', whoopState.batteryV < 3.82 && whoopState.batteryV >= 3.66);
    osdBatt.classList.toggle('low', whoopState.batteryV < 3.66);

    osdFlightBadge.textContent = flightMode === 'angle' ? 'ANGLE' : 'ACRO';
    osdFlightBadge.classList.toggle('acro', flightMode === 'acro');
    osdFeedBadge.textContent = feedMode === 'hd' ? 'HD' : 'DVR';
    osdFeedBadge.classList.toggle('dvr', feedMode === 'dvr');
    osdRec.classList.toggle('hidden', feedMode !== 'dvr');
    osdArmedLine.textContent = `ARMED · CAM ${cameraTiltDeg}° · [P] MENU`;

    if (lapCelebrationUntil > 0 && elapsedTime >= lapCelebrationUntil) {
      lapCelebrationUntil = 0;
      lapCelebration.classList.add('hidden');
    }

    if (gameMode === 'gate-attack') {
      osdModeLabel.textContent = activeTrack.name;
      const gIdx = gateSession.nextGateIndex;
      osdProgress.textContent = `GATE ${String(gIdx + 1).padStart(2, '0')}/${activeTrack.gates.length}`;
      osdTimer.textContent = formatLapMs(gateSession.lapTimeSec * 1000);
      const refName = gateSession.referenceGhost.label;
      osdSubRow.textContent = `LAP ${gateSession.lapNumber} · ${refName} ${formatLapMs(gateSession.referenceGhost.lapMs)}`;
      osdBest.textContent =
        gateSession.bestLapMs !== null
          ? `PB ${formatLapMs(gateSession.bestLapMs)}`
          : `PAR ${formatLapMs(activeTrack.parSec * 1000)}`;
      osdTargetLabel.textContent = `NEXT: ${activeTrack.gates[gIdx]?.label.toUpperCase() ?? 'FINISH'}`;
      osdComboWrap.classList.add('hidden');

      const showDelta = gateSession.lastSplitDeltaMs !== null && elapsedTime - gateSession.lastSplitTimestamp < 3.2;
      osdDelta.classList.toggle('hidden', !showDelta);
      if (showDelta && gateSession.lastSplitDeltaMs !== null) {
        const sec = gateSession.lastSplitDeltaMs / 1000;
        osdDelta.textContent = `${sec <= 0 ? '' : '+'}${sec.toFixed(2)}s`;
        osdDelta.classList.toggle('ahead', sec <= 0);
        osdDelta.classList.toggle('behind', sec > 0);
      }
    } else if (gameMode === 'freestyle') {
      osdModeLabel.textContent = 'FREESTYLE 60S';
      osdProgress.textContent = `${freestyleSession.totalScore.toLocaleString()} PTS`;
      osdTimer.textContent = formatCountdown(freestyleSession.timeRemainingSec);
      osdDelta.classList.add('hidden');
      osdSubRow.textContent =
        freestyleSession.pendingComboScore > 0
          ? `CHAIN +${freestyleSession.pendingComboScore} ×${freestyleSession.multiplier}`
          : 'FLIP · THREAD GAPS · SKIM OBSTACLES';
      osdBest.textContent = `BEST ${freestyleSession.bestScore.toLocaleString()} PTS`;
      osdTargetLabel.textContent = `PROXIMITY ${(whoopState.nearestObstacleDist * 100).toFixed(0)} CM`;

      const hasCombo = freestyleSession.comboTimerSec > 0;
      osdComboWrap.classList.toggle('hidden', !hasCombo);
      if (hasCombo) {
        osdMultBadge.textContent = `×${freestyleSession.multiplier}`;
        osdComboFill.style.width = `${Math.min(100, (freestyleSession.comboTimerSec / 4.2) * 100)}%`;
      }
    } else {
      osdModeLabel.textContent = 'FREE FLIGHT';
      osdProgress.textContent = 'SUNLIT LOFT';
      osdTimer.textContent = formatCountdown(elapsedTime);
      osdDelta.classList.add('hidden');
      osdSubRow.textContent = 'EXPLORE · PRACTICE POWER LOOPS & GAPS';
      osdBest.textContent = `DIST ${(whoopState.nearestObstacleDist * 100).toFixed(0)} CM`;
      osdTargetLabel.textContent = flightMode === 'acro' ? 'UNLOCKED ACRO RATES' : 'HORIZON ASSIST';
      osdComboWrap.classList.add('hidden');
    }

    const ypr = extractYawPitchRoll(whoopState.quat);
    const rollDeg = qaOverride ? ((qaOverride.rollRad ?? 0) * 180) / Math.PI : (ypr.roll * 180) / Math.PI;
    const pitchPx = THREE.MathUtils.clamp(((ypr.pitch * 180) / Math.PI) * 1.4, -46, 46);
    horizonGroup.setAttribute('transform', `rotate(${(-rollDeg).toFixed(1)}) translate(0 ${pitchPx.toFixed(1)})`);

    const dangerOn =
      (gameMode === 'freestyle' && freestyleSession.dangerCloseActive) ||
      (gameMode !== 'freestyle' && !qaOverride && whoopState.nearestObstacleDist < 0.2 && speedMs > 3.2 && whoopState.position[1] > 0.14);
    osdDanger.classList.toggle('hidden', !dangerOn);
    if (dangerOn) {
      osdDanger.textContent =
        gameMode === 'freestyle' ? `DANGER CLOSE ×${freestyleSession.multiplier}` : 'DANGER CLOSE';
    }

    const calloutActive = elapsedTime < calloutUntil && calloutText.length > 0;
    osdCallout.classList.toggle('hidden', !calloutActive);
    if (calloutActive) {
      osdCallout.textContent = calloutText;
      osdCallout.className = `osd-callout ${calloutClass}`.trim();
    }

    osdTurtleWarn.classList.toggle('hidden', !whoopState.inverted || Boolean(qaOverride));
  };

  function tick(now: number): void {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    elapsedTime += dt;

    let currentSpeed = 0;
    let wallInterference = 0;
    let downwash = 0;

    if (screenState === 'title') {
      // Sweeping sunlit architectural beauty fly-through showcasing Cycles loft + golden windows!
      const t = elapsedTime * 0.12;
      const cx = -3.85 + Math.sin(t) * 1.45;
      const cz = 2.45 - Math.sin(t * 0.7) * 0.85;
      const cy = 1.72 + Math.sin(t * 1.4) * 0.22;
      camera.fov = 72;
      camera.updateProjectionMatrix();
      camera.position.set(cx, cy, cz);
      camera.lookAt(0.65, 1.12, -0.25);

      const parGhost = trackParGhosts[activeTrackId];
      const ghostSample = sampleGhostAtTime(parGhost, elapsedTime + 2.2);
      courseVisuals.update({
        time: elapsedTime,
        dt,
        activeGateIndex: 0,
        showGates: true,
        isTitle: true,
        dronePos: [cx, cy, cz],
        droneQuat: [0, 0, 0, 1],
        ghostPos: ghostSample.pos,
        ghostQuat: ghostSample.quat,
        showGhost: true,
      });
      droneShadowMesh.visible = false;
    } else if (qaOverride) {
      camera.fov = qaOverride.fov;
      camera.updateProjectionMatrix();
      camera.position.set(...qaOverride.pos);
      camera.lookAt(...qaOverride.target);
      if (qaOverride.rollRad) {
        camera.rotateZ(qaOverride.rollRad);
      }
      currentSpeed = Math.hypot(...whoopState.velocity);
      wallInterference = feedMode === 'dvr' ? 0.34 : 0;
      const ghostSample = sampleGhostAtTime(gateSession.referenceGhost, qaOverride.ghostTimeSec ?? 3.6);
      courseVisuals.update({
        time: elapsedTime,
        dt,
        activeGateIndex: gateSession.nextGateIndex,
        showGates: gameMode === 'gate-attack' || gameMode === 'freestyle',
        isTitle: false,
        dronePos: qaOverride.pos,
        droneQuat: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
        ghostPos: ghostSample.pos,
        ghostQuat: ghostSample.quat,
        showGhost: gameMode === 'gate-attack',
      });
      cockpit.update(elapsedTime, dt, [0.68, 0.71, 0.62, 0.65], 0.66);
      updateOsd(currentSpeed);
    } else if (screenState === 'playing') {
      const ctrl = input.sample(flightMode, dt);
      simAccum += dt;
      let steps = 0;

      while (simAccum >= WHOOP_FIXED_DT && steps < 6) {
        simAccum -= WHOOP_FIXED_DT;
        steps++;
        const prevPos: Vec3Tuple = [...whoopState.position];
        whoopState = stepWhoopPhysics(whoopState, ctrl, flightMode, shell, manifest.colliders, WHOOP_FIXED_DT);

        if (whoopState.lastImpact && whoopState.lastImpact.speed > 0.48) {
          const spd = whoopState.lastImpact.speed;
          const intensity = Math.min(1, spd / 4.2);
          cameraShake = Math.min(1, cameraShake + intensity * 0.85);
          impactFlash = Math.min(1, impactFlash + intensity * 0.75);
          cockpit.triggerBump(intensity);
          atmosphere.spawnBumpParticles(whoopState.lastImpact.point, whoopState.lastImpact.normal, intensity);
          audio.playBump(spd, whoopState.lastImpact.kind);
        }

        if (gameMode === 'gate-attack') {
          const pass = gateSession.update(prevPos, whoopState, WHOOP_FIXED_DT, elapsedTime);
          if (pass) {
            courseVisuals.triggerGatePassFlash(pass.passedGateIndex);
            audio.playGatePass(pass.lapCompleted, (pass.splitDeltaMs ?? 0) <= 0);
            if (pass.lapCompleted && pass.lapMs !== null) {
              submitOwaScore(pass.lapMs, 'ms', activeTrack.board);
              if (pass.isNewPB && pass.completedGhost) {
                savePersonalBestGhost(pass.completedGhost, activeTrack.storageKey);
                updateTitlePbBanner();
              }
              courseVisuals.resetGhostTrail();
              showLapBanner({
                medal: pass.medal,
                isNewPB: pass.isNewPB,
                lapMs: pass.lapMs,
                lapDeltaMs: pass.lapDeltaMs,
                bestSplitDeltaMs: pass.bestSplitDeltaMs,
                bestSplitGateLabel: pass.bestSplitGateLabel,
              });
            } else {
              const d = pass.splitDeltaMs;
              const dStr = d !== null ? ` (${d <= 0 ? '' : '+'}${(d / 1000).toFixed(2)}s)` : '';
              showCallout(`${pass.gateLabel.toUpperCase()}${dStr}`, (d ?? 0) <= 0 ? 'green' : '', 1.25);
            }
          }
        } else if (gameMode === 'freestyle') {
          const fRes = freestyleSession.update(prevPos, whoopState, WHOOP_FIXED_DT, elapsedTime);
          if (freestyleSession.multiplier > freestylePeakMult) {
            freestylePeakMult = freestyleSession.multiplier;
          }
          for (const tr of fRes.newTricks) {
            audio.playTrickChime(tr.multiplier);
            showCallout(`${tr.label} +${tr.points}`, tr.multiplier >= 3 ? 'gold' : '', 1.8);
          }
          if (fRes.bankedJustNow && freestyleSession.bankedScore > 0) {
            submitOwaScore(freestyleSession.bankedScore, 'pts', 'freestyle');
          }
          if (fRes.runJustFinished) {
            const finalScore = freestyleSession.totalScore;
            submitOwaScore(finalScore, 'pts', 'freestyle');
            const fMedal = getFreestyleMedal(finalScore);
            setPaused(true, 'FREESTYLE RUN COMPLETE', {
              medal: fMedal,
              main: `${finalScore.toLocaleString()} PTS`,
              sub: `PEAK CHAIN ×${freestylePeakMult} · BEST ${freestyleSession.bestScore.toLocaleString()} PTS`,
            });
          }
        }
      }

      cameraShake = Math.max(0, cameraShake - dt * 5.2);
      impactFlash = Math.max(0, impactFlash - dt * 4.0);

      camera.fov = 84;
      camera.updateProjectionMatrix();
      camera.position.set(...whoopState.position);
      droneQuatObj.set(...whoopState.quat);
      camTiltQuat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), (cameraTiltDeg * Math.PI) / 180);
      camera.quaternion.copy(droneQuatObj).multiply(camTiltQuat);

      if (cameraShake > 0.005) {
        const amp = cameraShake * 0.055;
        shakeEuler.set(
          Math.sin(elapsedTime * 68) * amp,
          Math.cos(elapsedTime * 79) * amp,
          Math.sin(elapsedTime * 91) * amp * 1.4,
        );
        shakeQuat.setFromEuler(shakeEuler);
        camera.quaternion.multiply(shakeQuat);
      }

      droneShadowMesh.visible = true;
      droneShadowMesh.position.set(...whoopState.position);
      droneShadowMesh.quaternion.copy(droneQuatObj);

      currentSpeed = Math.hypot(...whoopState.velocity);
      downwash = Math.min(1.6, whoopState.throttleOut * 0.85 + currentSpeed * 0.12);

      const farFromStart = Math.hypot(
        whoopState.position[0] - manifest.startPad.position[0],
        whoopState.position[2] - manifest.startPad.position[2],
      );
      const behindMezz = whoopState.position[0] > 3.2 && whoopState.position[1] < 1.85 ? 0.55 : 0.0;
      const tightWall = whoopState.nearestObstacleDist < 0.25 ? (0.25 - whoopState.nearestObstacleDist) * 2.2 : 0;
      wallInterference = Math.min(1, behindMezz + tightWall + Math.max(0, (farFromStart - 5.5) * 0.08));

      const showGates = gameMode === 'gate-attack';
      const ghostSample = showGates
        ? sampleGhostAtTime(gateSession.referenceGhost, gateSession.lapTimeSec)
        : undefined;
      courseVisuals.update({
        time: elapsedTime,
        dt,
        activeGateIndex: gateSession.nextGateIndex,
        showGates,
        isTitle: false,
        dronePos: whoopState.position,
        droneQuat: whoopState.quat,
        ghostPos: ghostSample?.pos,
        ghostQuat: ghostSample?.quat,
        showGhost: showGates,
      });

      cockpit.update(elapsedTime, dt, whoopState.motors, whoopState.throttleOut);
      audio.update(whoopState.motors, currentSpeed, whoopState.propwash);
      updateOsd(currentSpeed);
    }

    atmosphere.update(elapsedTime, dt, screenState === 'playing' ? whoopState.position : undefined, downwash);
    const targetExp = screenState === 'title' ? 1.22 : feedMode === 'dvr' ? 1.26 : 1.19;
    post.render({
      time: elapsedTime,
      dt,
      speed: currentSpeed,
      feedMode: screenState === 'title' ? 'hd' : feedMode,
      wallInterference,
      impactFlash,
      targetExposure: targetExp,
      isTitle: screenState === 'title',
    });
  }

  requestAnimationFrame(tick);
}

boot().catch((err) => {
  console.error('[LOFT WHOOP] Boot failed:', err);
  const btn = document.getElementById('arm-btn');
  if (btn) btn.textContent = 'BOOT ERROR — CHECK CONSOLE';
});
