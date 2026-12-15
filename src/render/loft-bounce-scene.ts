import {
  buildBlockerGrid,
  isInsideBlocker,
  segmentVisible,
  type BounceBox,
  type BounceColor,
  type BounceLightSource,
  type BounceScene,
  type BounceVec3,
} from '../three-kit/bounce-light/index.ts';
import type { ColliderOBB, LoftManifest, WindowFrameInfo } from '../types.ts';

/**
 * Spatial configuration for the 10.0 m x 6.8 m x 3.6 m sunlit loft bounce lightfield.
 * Four height layers capture under-furniture tunnels (0.24 m), tabletop/perch height (0.95 m),
 * mid-air flight (1.85 m), and the upper mezzanine gallery (2.95 m).
 */
export const LOFT_BOUNCE_SCENE = {
  bounds: { minX: -5.0, maxX: 5.0, minZ: -3.4, maxZ: 3.4 } as const,
  pageMetres: 2.5,
  innerCells: 10,
  dirInnerCells: 5,
  heights: [0.24, 0.95, 1.85, 2.95] as readonly [number, number, number, number],
  topFade: [3.6, 4.4] as readonly [number, number],
  maxMemoryBytes: 512 * 1024,
  maxIrradiance: 10.0,
  softening: 0.45,
  pageThreshold: 0.004,
  multiVisDist: 3.0,
  emitterCell: 10,

  // Radiosity grid & surface lift (0.06 m sits strictly below Layer 0 at 0.24 m)
  floorPatchLift: 0.06,
  floorGridStep: 0.75,
  floorMaxMergeCells: 2,
  floorMargin: 0.18,
  floorMinSunVis: 0.25,
  floorPowerPerSqM: 1.55,
  floorReach: 4.4,
  oakFloorColor: [1.0, 0.72, 0.32] as BounceColor,
  rugColor: [0.95, 0.62, 0.36] as BounceColor,
  // Vintage Persian Area Rug footprint from blender/build_and_bake.py:559 (b2t_vec)
  salonRugBounds: { minX: -4.35, maxX: -0.75, minZ: -2.095, maxZ: 0.655 } as const,

  // Sunlit oak dining table top radiosity (y = 0.78 + 0.06 = 0.84, strictly below Layer 1 at 0.95 m)
  tablePatchLift: 0.06,
  diningGridCols: 3,
  diningGridRows: 1,
  diningPowerPerSqM: 3.25,
  diningReach: 3.8,
  diningOakColor: [1.0, 0.68, 0.26] as BounceColor,

  // Sunlit coffee table and upper mezzanine deck patches
  coffeeGridCols: 2,
  coffeeGridRows: 1,
  coffeePowerPerSqM: 1.85,
  coffeeReach: 3.0,
  coffeeMarbleColor: [0.98, 0.85, 0.64] as BounceColor,
  mezzPowerPerSqM: 1.35,
  mezzReach: 3.4,

  // 3 South French window sky portals (z = 3.40 facing -Z into the loft)
  windowInsetZ: 0.08,
  windowFrameMargin: 0.24,
  windowSkyColor: [0.78, 0.88, 1.0] as BounceColor,
  windowPortalPower: 2.35,
  windowPortalReach: 6.8,
  windowFrontBias: 0.14,
  windowBackCutoff: -0.10,

  // Practical interior fixtures (desk lamp, chandelier, Cycles-baked-only mezzanine sconce, 3 candles)
  deskLampPower: 1.75,
  deskLampReach: 4.2,
  chandelierLowerOffsetY: -0.11,
  chandelierLowerPower: 1.45,
  chandelierLowerReach: 4.8,
  chandelierRingOffsetX: 0.46,
  chandelierRingPower: 0.65,
  chandelierRingReach: 3.8,

  // Cycles-baked-only MezzNook_Warm sconce (blender/build_and_bake.py:1087-1093 -> b2t_vec)
  mezzSconcePos: [4.35, 1.45, -0.65] as BounceVec3,
  mezzSconceColor: [1.0, 0.78, 0.48] as BounceColor,
  mezzSconcePower: 2.20,
  mezzSconceReach: 3.9,

  // 3 warm candle flames (Coffee table, West console, East under-mezzanine console)
  candleColor: [1.0, 0.64, 0.24] as BounceColor,
  candlePower: 0.52,
  candleReach: 2.3,
  candlePositions: [
    [-2.28, 0.82, -0.42],
    [-4.60, 1.20, 0.92],
    [4.62, 1.16, 0.18],
  ] as readonly BounceVec3[],

  // Interior-scaled secondary auto-bounce parameters (plaster walls & oak floor)
  autoBounce: {
    floorOutsets: [1.2, 2.8] as readonly number[],
    floorLift: 0.06,
    floorArea: 3.2,
    floorAlbedo: 0.34,
    wallBackOffset: 0.20,
    wallDrop: 0.55,
    wallArea: 2.6,
    wallAlbedo: 0.38,
    oppositeReach: 9.5,
    oppositeMinDist: 0.9,
    oppositeArea: 3.8,
    pointWallReach: 4.2,
    pointFloorArea: 2.4,
    pointWallArea: 2.0,
    bounceReach: 5.2,
    softening: 0.65,
  } as const,
} as const;

/**
 * Explicit solid architectural AABB blockers in Three.js Y-up coordinates derived directly from
 * blender/build_and_bake.py:409-431 (perimeter walls & South window wall piers/spandrels) and
 * blender/build_and_bake.py:241-286, 544-546 (flanking linen curtains Arch_CurtainL/R).
 * Zero per-box inset gaps so light never bleeds through architectural seams.
 */
export const LOFT_ARCH_SHELL_BLOCKERS: readonly (BounceBox & { readonly id: string })[] = [
  // Perimeter walls (LOFT_W=10.0, LOFT_D=6.8, LOFT_H=3.60, WALL_T=0.30; Three Z = -Blender Y)
  { id: 'Arch_WallNorth', minX: -5.30, maxX: 5.30, minY: -0.10, maxY: 3.70, minZ: -3.70, maxZ: -3.40 },
  { id: 'Arch_WallWest', minX: -5.30, maxX: -5.00, minY: -0.10, maxY: 3.70, minZ: -3.70, maxZ: 3.70 },
  { id: 'Arch_WallEast', minX: 5.00, maxX: 5.30, minY: -0.10, maxY: 3.70, minZ: -3.70, maxZ: 3.70 },

  // South French window wall spandrels (win_z0=0.48, win_z1=3.16; z in [3.40, 3.70])
  { id: 'Arch_SouthBelow', minX: -5.30, maxX: 5.30, minY: 0.00, maxY: 0.48, minZ: 3.40, maxZ: 3.70 },
  { id: 'Arch_SouthAbove', minX: -5.30, maxX: 5.30, minY: 3.16, maxY: 3.60, minZ: 3.40, maxZ: 3.70 },

  // South window wall solid piers framing the 3 open bays [-4.25,-1.95], [-1.15,1.15], [1.95,4.25]
  { id: 'Arch_SouthPier0', minX: -5.30, maxX: -4.25, minY: 0.48, maxY: 3.16, minZ: 3.40, maxZ: 3.70 },
  { id: 'Arch_SouthPier1', minX: -1.95, maxX: -1.15, minY: 0.48, maxY: 3.16, minZ: 3.40, maxZ: 3.70 },
  { id: 'Arch_SouthPier2', minX: 1.15, maxX: 1.95, minY: 0.48, maxY: 3.16, minZ: 3.40, maxZ: 3.70 },
  { id: 'Arch_SouthPier3', minX: 4.25, maxX: 5.30, minY: 0.48, maxY: 3.16, minZ: 3.40, maxZ: 3.70 },

  // Flanking pleated linen curtains (build_curtain x=+-4.56, width=0.78, y_bl=-3.28 -> z_three=3.28, y in [0.02, 3.28])
  { id: 'Arch_CurtainL', minX: -4.95, maxX: -4.17, minY: 0.02, maxY: 3.28, minZ: 3.19, maxZ: 3.35 },
  { id: 'Arch_CurtainR', minX: 4.17, maxX: 4.95, minY: 0.02, maxY: 3.28, minZ: 3.19, maxZ: 3.35 },
] as const;

/**
 * Converts a Y-rotated OBB collider into a tight axis-aligned world BounceBox with zero inset.
 */
export function colliderObbToBounceBox(collider: ColliderOBB): BounceBox {
  const [cx, cy, cz] = collider.center;
  const [hx, hy, hz] = collider.halfExtents;
  const c = Math.abs(Math.cos(collider.rotY));
  const s = Math.abs(Math.sin(collider.rotY));
  const ahx = hx * c + hz * s;
  const ahz = hx * s + hz * c;
  return {
    minX: cx - ahx,
    maxX: cx + ahx,
    minY: cy - hy,
    maxY: cy + hy,
    minZ: cz - ahz,
    maxZ: cz + ahz,
  };
}

function normalizeVec3(v: readonly [number, number, number]): BounceVec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-6) return [0, 1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function isSunlitThroughWindows(
  x: number,
  y: number,
  z: number,
  sunDir: BounceVec3,
  windowFrames: readonly WindowFrameInfo[],
  blockerGrid: ReadonlyMap<number, Float32Array>,
): boolean {
  if (sunDir[1] <= 0.05 || sunDir[2] <= 0.05) return false;
  for (const wf of windowFrames) {
    const winZ = wf.center[2];
    const t = (winZ - z) / sunDir[2];
    if (t <= 0) continue;
    const hitX = x + sunDir[0] * t;
    const hitY = y + sunDir[1] * t;
    const halfW = wf.width * 0.5 - 0.04;
    const halfH = wf.height * 0.5 - 0.04;
    if (Math.abs(hitX - wf.center[0]) > halfW || Math.abs(hitY - wf.center[1]) > halfH) continue;
    // Ray terminates just inside the window plane so it does not touch wall/pier faces at z = 3.40
    const endT = Math.max(0, (winZ - 0.04 - z) / sunDir[2]);
    const endX = x + sunDir[0] * endT;
    const endY = y + sunDir[1] * endT;
    const endZ = z + sunDir[2] * endT;
    if (segmentVisible(blockerGrid, x, y, z, endX, endY, endZ)) {
      return true;
    }
  }
  return false;
}

function isInsideSalonRug(x: number, z: number): boolean {
  const r = LOFT_BOUNCE_SCENE.salonRugBounds;
  return x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;
}

interface FloorRadiosityCell {
  readonly surface: 'oak' | 'rug';
  readonly sunVis: number;
}

function collectSunlitFloorPatches(
  sunDir: BounceVec3,
  windowFrames: readonly WindowFrameInfo[],
  blockerGrid: ReadonlyMap<number, Float32Array>,
  lights: BounceLightSource[],
): void {
  const step = LOFT_BOUNCE_SCENE.floorGridStep;
  const margin = LOFT_BOUNCE_SCENE.floorMargin;
  const minX = LOFT_BOUNCE_SCENE.bounds.minX + margin;
  const maxX = LOFT_BOUNCE_SCENE.bounds.maxX - margin;
  const minZ = LOFT_BOUNCE_SCENE.bounds.minZ + margin;
  const maxZ = LOFT_BOUNCE_SCENE.bounds.maxZ - margin;
  const cols = Math.floor((maxX - minX) / step);
  const rows = Math.floor((maxZ - minZ) / step);
  const liftY = LOFT_BOUNCE_SCENE.floorPatchLift;
  const q = step * 0.25;

  const grid: (FloorRadiosityCell | null)[] = Array.from({ length: cols * rows }, () => null);
  for (let row = 0; row < rows; row += 1) {
    const cz = minZ + (row + 0.5) * step;
    for (let col = 0; col < cols; col += 1) {
      const cx = minX + (col + 0.5) * step;
      let litHits = 0;
      const samples: readonly (readonly [number, number])[] = [
        [cx - q, cz - q],
        [cx + q, cz - q],
        [cx - q, cz + q],
        [cx + q, cz + q],
      ];
      for (const [sx, sz] of samples) {
        if (isInsideBlocker(blockerGrid, sx, liftY, sz)) continue;
        // Skip floor patches directly under solid overhangs (dining table, coffee table, desk, mezzanine deck)
        if (!segmentVisible(blockerGrid, sx, liftY, sz, sx, 2.2, sz)) continue;
        if (isSunlitThroughWindows(sx, liftY, sz, sunDir, windowFrames, blockerGrid)) {
          litHits += 1;
        }
      }
      const sunVis = litHits / samples.length;
      if (sunVis < LOFT_BOUNCE_SCENE.floorMinSunVis) continue;
      grid[row * cols + col] = {
        surface: isInsideSalonRug(cx, cz) ? 'rug' : 'oak',
        sunVis,
      };
    }
  }

  const used = new Uint8Array(cols * rows);
  const maxSpan = LOFT_BOUNCE_SCENE.floorMaxMergeCells;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const idx = row * cols + col;
      if (used[idx] === 1) continue;
      const seed = grid[idx];
      if (!seed) continue;

      let w = 1;
      while (w < maxSpan && col + w < cols) {
        const nIdx = row * cols + (col + w);
        const next = grid[nIdx];
        if (used[nIdx] === 1 || !next || next.surface !== seed.surface) break;
        w += 1;
      }

      let d = 1;
      while (d < maxSpan && row + d < rows) {
        let rowOk = true;
        for (let dx = 0; dx < w; dx += 1) {
          const nIdx = (row + d) * cols + (col + dx);
          const next = grid[nIdx];
          if (used[nIdx] === 1 || !next || next.surface !== seed.surface) {
            rowOk = false;
            break;
          }
        }
        if (!rowOk) break;
        d += 1;
      }

      let sumVis = 0;
      for (let dz = 0; dz < d; dz += 1) {
        for (let dx = 0; dx < w; dx += 1) {
          const cIdx = (row + dz) * cols + (col + dx);
          used[cIdx] = 1;
          sumVis += grid[cIdx]?.sunVis ?? seed.sunVis;
        }
      }

      const avgVis = sumVis / (w * d);
      const spanX = w * step;
      const spanZ = d * step;
      const centerX = minX + (col + w * 0.5) * step;
      const centerZ = minZ + (row + d * 0.5) * step;
      const area = spanX * spanZ;
      lights.push({
        kind: 'rect',
        center: [centerX, liftY, centerZ],
        axisU: [spanX * 0.88, 0, 0],
        axisV: [0, 0, spanZ * 0.88],
        color: seed.surface === 'rug' ? LOFT_BOUNCE_SCENE.rugColor : LOFT_BOUNCE_SCENE.oakFloorColor,
        power: area * avgVis * LOFT_BOUNCE_SCENE.floorPowerPerSqM,
        reach: LOFT_BOUNCE_SCENE.floorReach,
        samplesU: 2,
        samplesV: 2,
        facing: {
          normal: [0, 1, 0],
          frontBias: 0.08,
          backCutoff: 0.02,
        },
      });
    }
  }
}

function collectSunlitSurfacePatches(
  box: BounceBox,
  cols: number,
  rows: number,
  liftY: number,
  color: BounceColor,
  powerPerSqM: number,
  reach: number,
  sunDir: BounceVec3,
  windowFrames: readonly WindowFrameInfo[],
  blockerGrid: ReadonlyMap<number, Float32Array>,
  lights: BounceLightSource[],
): void {
  const pad = 0.06;
  const minX = box.minX + pad;
  const maxX = box.maxX - pad;
  const minZ = box.minZ + pad;
  const maxZ = box.maxZ - pad;
  if (maxX <= minX || maxZ <= minZ) return;

  const cellW = (maxX - minX) / cols;
  const cellD = (maxZ - minZ) / rows;
  const patchY = box.maxY + liftY;
  const qx = cellW * 0.25;
  const qz = cellD * 0.25;

  for (let r = 0; r < rows; r += 1) {
    const cz = minZ + (r + 0.5) * cellD;
    for (let c = 0; c < cols; c += 1) {
      const cx = minX + (c + 0.5) * cellW;
      let litHits = 0;
      const samples: readonly (readonly [number, number])[] = [
        [cx - qx, cz - qz],
        [cx + qx, cz - qz],
        [cx - qx, cz + qz],
        [cx + qx, cz + qz],
      ];
      for (const [sx, sz] of samples) {
        if (isInsideBlocker(blockerGrid, sx, patchY, sz)) continue;
        if (isSunlitThroughWindows(sx, patchY, sz, sunDir, windowFrames, blockerGrid)) {
          litHits += 1;
        }
      }
      const sunVis = litHits / samples.length;
      if (sunVis < 0.2) continue;
      const area = cellW * cellD;
      lights.push({
        kind: 'rect',
        center: [cx, patchY, cz],
        axisU: [cellW * 0.85, 0, 0],
        axisV: [0, 0, cellD * 0.85],
        color,
        power: area * sunVis * powerPerSqM,
        reach,
        samplesU: 2,
        samplesV: 2,
        facing: {
          normal: [0, 1, 0],
          frontBias: 0.06,
          backCutoff: 0.02,
        },
      });
    }
  }
}

function collectWindowPortalLights(
  windowFrames: readonly WindowFrameInfo[],
  lights: BounceLightSource[],
): void {
  for (const wf of windowFrames) {
    const spanX = Math.max(0.4, wf.width - LOFT_BOUNCE_SCENE.windowFrameMargin);
    const spanY = Math.max(0.4, wf.height - LOFT_BOUNCE_SCENE.windowFrameMargin);
    lights.push({
      kind: 'rect',
      center: [wf.center[0], wf.center[1], wf.center[2] - LOFT_BOUNCE_SCENE.windowInsetZ],
      axisU: [spanX, 0, 0],
      axisV: [0, spanY, 0],
      color: LOFT_BOUNCE_SCENE.windowSkyColor,
      power: LOFT_BOUNCE_SCENE.windowPortalPower,
      reach: LOFT_BOUNCE_SCENE.windowPortalReach,
      samplesU: 3,
      samplesV: 3,
      facing: {
        normal: [0, 0, -1],
        frontBias: LOFT_BOUNCE_SCENE.windowFrontBias,
        backCutoff: LOFT_BOUNCE_SCENE.windowBackCutoff,
      },
    });
  }
}

function collectPracticalLampLights(
  manifest: LoftManifest,
  blockerGrid: ReadonlyMap<number, Float32Array>,
  lights: BounceLightSource[],
): void {
  // 1. Warm tungsten study desk lamp
  const deskPos = manifest.deskLamp.position;
  if (!isInsideBlocker(blockerGrid, deskPos[0], deskPos[1], deskPos[2])) {
    lights.push({
      kind: 'point',
      position: [deskPos[0], deskPos[1], deskPos[2]],
      color: [manifest.deskLamp.color[0], manifest.deskLamp.color[1], manifest.deskLamp.color[2]],
      power: LOFT_BOUNCE_SCENE.deskLampPower,
      reach: LOFT_BOUNCE_SCENE.deskLampReach,
    });
  }

  // 2. Salon crystal chandelier (clear of Col_ChandelierRing y=[2.48..2.84] & Col_ChandelierStem)
  const [chX, chY, chZ] = manifest.chandelierLight.position;
  const chColor: BounceColor = [
    manifest.chandelierLight.color[0],
    manifest.chandelierLight.color[1],
    manifest.chandelierLight.color[2],
  ];
  const chLowerY = chY + LOFT_BOUNCE_SCENE.chandelierLowerOffsetY;
  if (!isInsideBlocker(blockerGrid, chX, chLowerY, chZ)) {
    lights.push({
      kind: 'point',
      position: [chX, chLowerY, chZ],
      color: chColor,
      power: LOFT_BOUNCE_SCENE.chandelierLowerPower,
      reach: LOFT_BOUNCE_SCENE.chandelierLowerReach,
    });
  }
  const offX = LOFT_BOUNCE_SCENE.chandelierRingOffsetX;
  for (const side of [-1, 1] as const) {
    const px = chX + side * offX;
    if (!isInsideBlocker(blockerGrid, px, chY, chZ)) {
      lights.push({
        kind: 'point',
        position: [px, chY, chZ],
        color: chColor,
        power: LOFT_BOUNCE_SCENE.chandelierRingPower,
        reach: LOFT_BOUNCE_SCENE.chandelierRingReach,
      });
    }
  }

  // 3. Cycles-baked-only under-mezzanine reading sconce (no runtime Three.js PointLight exists!)
  const [scX, scY, scZ] = LOFT_BOUNCE_SCENE.mezzSconcePos;
  if (!isInsideBlocker(blockerGrid, scX, scY, scZ)) {
    lights.push({
      kind: 'point',
      position: [scX, scY, scZ],
      color: LOFT_BOUNCE_SCENE.mezzSconceColor,
      power: LOFT_BOUNCE_SCENE.mezzSconcePower,
      reach: LOFT_BOUNCE_SCENE.mezzSconceReach,
    });
  }

  // 4. Three intimate warm candle flames (coffee table, West console, East console)
  for (const [cx, cy, cz] of LOFT_BOUNCE_SCENE.candlePositions) {
    if (isInsideBlocker(blockerGrid, cx, cy, cz)) continue;
    lights.push({
      kind: 'point',
      position: [cx, cy, cz],
      color: LOFT_BOUNCE_SCENE.candleColor,
      power: LOFT_BOUNCE_SCENE.candlePower,
      reach: LOFT_BOUNCE_SCENE.candleReach,
    });
  }
}

/**
 * Builds the complete BounceScene for the Cycles-baked sunlit loft from public/loft_manifest.json.
 */
export function buildLoftBounceScene(manifest: LoftManifest): BounceScene {
  const blockers: BounceBox[] = [];
  let diningTopBox: BounceBox | null = null;
  let coffeeTopBox: BounceBox | null = null;
  let mezzDeckBox: BounceBox | null = null;

  for (const collider of manifest.colliders) {
    const box = colliderObbToBounceBox(collider);
    blockers.push(box);
    if (collider.id === 'Col_DiningTop') diningTopBox = box;
    else if (collider.id === 'Col_CoffeeTop') coffeeTopBox = box;
    else if (collider.id === 'Arch_MezzDeck') mezzDeckBox = box;
  }

  for (const archBox of LOFT_ARCH_SHELL_BLOCKERS) {
    blockers.push({
      minX: archBox.minX,
      maxX: archBox.maxX,
      minY: archBox.minY,
      maxY: archBox.maxY,
      minZ: archBox.minZ,
      maxZ: archBox.maxZ,
    });
  }

  const blockerGrid = buildBlockerGrid(blockers);
  const sunDir = normalizeVec3(manifest.sun.direction);
  const lights: BounceLightSource[] = [];

  // 1. South French window sky portals
  collectWindowPortalLights(manifest.windowFrames, lights);

  // 2. Projected sunlit golden-oak floor, Persian salon rug, dining table, coffee table, and mezzanine patches
  collectSunlitFloorPatches(sunDir, manifest.windowFrames, blockerGrid, lights);
  if (diningTopBox) {
    collectSunlitSurfacePatches(
      diningTopBox,
      LOFT_BOUNCE_SCENE.diningGridCols,
      LOFT_BOUNCE_SCENE.diningGridRows,
      LOFT_BOUNCE_SCENE.tablePatchLift,
      LOFT_BOUNCE_SCENE.diningOakColor,
      LOFT_BOUNCE_SCENE.diningPowerPerSqM,
      LOFT_BOUNCE_SCENE.diningReach,
      sunDir,
      manifest.windowFrames,
      blockerGrid,
      lights,
    );
  }
  if (coffeeTopBox) {
    collectSunlitSurfacePatches(
      coffeeTopBox,
      LOFT_BOUNCE_SCENE.coffeeGridCols,
      LOFT_BOUNCE_SCENE.coffeeGridRows,
      LOFT_BOUNCE_SCENE.tablePatchLift,
      LOFT_BOUNCE_SCENE.coffeeMarbleColor,
      LOFT_BOUNCE_SCENE.coffeePowerPerSqM,
      LOFT_BOUNCE_SCENE.coffeeReach,
      sunDir,
      manifest.windowFrames,
      blockerGrid,
      lights,
    );
  }
  if (mezzDeckBox) {
    collectSunlitSurfacePatches(
      mezzDeckBox,
      1,
      3,
      LOFT_BOUNCE_SCENE.tablePatchLift,
      LOFT_BOUNCE_SCENE.oakFloorColor,
      LOFT_BOUNCE_SCENE.mezzPowerPerSqM,
      LOFT_BOUNCE_SCENE.mezzReach,
      sunDir,
      manifest.windowFrames,
      blockerGrid,
      lights,
    );
  }

  // 3. Practical interior lamps (study desk, chandelier, under-mezzanine sconce, 3 candles)
  collectPracticalLampLights(manifest, blockerGrid, lights);

  const bounds = {
    minX: Math.min(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
    maxX: Math.max(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
    minZ: Math.min(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    maxZ: Math.max(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
  };

  return {
    lights,
    blockers,
    settings: {
      bounds,
      pageMetres: LOFT_BOUNCE_SCENE.pageMetres,
      innerCells: LOFT_BOUNCE_SCENE.innerCells,
      dirInnerCells: LOFT_BOUNCE_SCENE.dirInnerCells,
      heights: LOFT_BOUNCE_SCENE.heights,
      topFade: LOFT_BOUNCE_SCENE.topFade,
      maxMemoryBytes: LOFT_BOUNCE_SCENE.maxMemoryBytes,
      maxIrradiance: LOFT_BOUNCE_SCENE.maxIrradiance,
      softening: LOFT_BOUNCE_SCENE.softening,
      pageThreshold: LOFT_BOUNCE_SCENE.pageThreshold,
      multiVisDist: LOFT_BOUNCE_SCENE.multiVisDist,
      emitterCell: LOFT_BOUNCE_SCENE.emitterCell,
      includeAutoBounce: true,
      autoBounce: LOFT_BOUNCE_SCENE.autoBounce,
    },
  };
}
