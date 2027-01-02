import type { ColliderOBB, CollisionImpact, SurfaceKind, Vec3Tuple } from '../types.ts';

export interface RoomShell {
  min: Vec3Tuple;
  max: Vec3Tuple;
}

export interface CollisionQueryResult {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  impact: CollisionImpact | null;
  grounded: boolean;
  nearestObstacleDist: number;
}

const EPS = 1e-6;

/**
 * Zero-allocation signed distance from a point to an oriented box (Y-axis rotation only).
 * Matches `pointToOBB().dist` exactly while taking a trig-free fast path for axis-aligned OBBs (`rotY === 0`).
 */
export function pointToOBBDist(px: number, py: number, pz: number, obb: ColliderOBB): number {
  const dx = px - obb.center[0];
  const dy = py - obb.center[1];
  const dz = pz - obb.center[2];

  let lx: number;
  let lz: number;
  if (obb.rotY === 0) {
    lx = dx;
    lz = dz;
  } else {
    const c = Math.cos(obb.rotY);
    const s = Math.sin(obb.rotY);
    // Rotate world delta by -rotY into OBB local frame
    lx = dx * c + dz * s;
    lz = -dx * s + dz * c;
  }

  const hx = obb.halfExtents[0];
  const hy = obb.halfExtents[1];
  const hz = obb.halfExtents[2];

  const rx = lx < -hx ? lx + hx : lx > hx ? lx - hx : 0;
  const ry = dy < -hy ? dy + hy : dy > hy ? dy - hy : 0;
  const rz = lz < -hz ? lz + hz : lz > hz ? lz - hz : 0;
  const distSq = rx * rx + ry * ry + rz * rz;

  if (distSq > EPS * EPS) {
    return Math.sqrt(distSq);
  }
  const penX = hx - Math.abs(lx);
  const penY = hy - Math.abs(dy);
  const penZ = hz - Math.abs(lz);
  return -Math.min(penX, penY, penZ);
}

/**
 * Conservative zero-allocation slab test checking whether segment [from, to] intersects
 * the world-space AABB of `obb` expanded by `pad` on each axis.
 */
export function segmentIntersectsObbAabb(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  obb: ColliderOBB,
  pad: number,
): boolean {
  let hx = obb.halfExtents[0];
  const hy = obb.halfExtents[1] + pad;
  let hz = obb.halfExtents[2];
  if (obb.rotY !== 0) {
    const ac = Math.abs(Math.cos(obb.rotY));
    const as = Math.abs(Math.sin(obb.rotY));
    const rx = hx * ac + hz * as;
    const rz = hx * as + hz * ac;
    hx = rx;
    hz = rz;
  }
  hx += pad;
  hz += pad;

  const minX = obb.center[0] - hx;
  const maxX = obb.center[0] + hx;
  const minY = obb.center[1] - hy;
  const maxY = obb.center[1] + hy;
  const minZ = obb.center[2] - hz;
  const maxZ = obb.center[2] + hz;

  let tMin = 0;
  let tMax = 1;

  const dx = bx - ax;
  if (Math.abs(dx) < 1e-12) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ax) * inv;
    let t2 = (maxX - ax) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  const dy = by - ay;
  if (Math.abs(dy) < 1e-12) {
    if (ay < minY || ay > maxY) return false;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - ay) * inv;
    let t2 = (maxY - ay) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  const dz = bz - az;
  if (Math.abs(dz) < 1e-12) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - az) * inv;
    let t2 = (maxZ - az) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  return true;
}

/**
 * Signed distance from a point to an oriented box (Y-axis rotation only).
 * Returns distance to surface (>= 0 outside, < 0 inside) plus outward unit normal in world space.
 */
export function pointToOBB(
  px: number,
  py: number,
  pz: number,
  obb: ColliderOBB,
): { dist: number; nx: number; ny: number; nz: number; cx: number; cy: number; cz: number } {
  const dx = px - obb.center[0];
  const dy = py - obb.center[1];
  const dz = pz - obb.center[2];

  const isAxisAligned = obb.rotY === 0;
  const cw = isAxisAligned ? 1 : Math.cos(obb.rotY);
  const sw = isAxisAligned ? 0 : Math.sin(obb.rotY);
  // Rotate world delta by -rotY into OBB local frame (cos(-r) = cw, sin(-r) = -sw)
  const lx = isAxisAligned ? dx : dx * cw + dz * sw;
  const ly = dy;
  const lz = isAxisAligned ? dz : -dx * sw + dz * cw;

  const hx = obb.halfExtents[0];
  const hy = obb.halfExtents[1];
  const hz = obb.halfExtents[2];

  // Clamp to OBB local extents to find closest point on surface/interior
  const clx = Math.max(-hx, Math.min(hx, lx));
  const cly = Math.max(-hy, Math.min(hy, ly));
  const clz = Math.max(-hz, Math.min(hz, lz));

  const rx = lx - clx;
  const ry = ly - cly;
  const rz = lz - clz;
  const distSq = rx * rx + ry * ry + rz * rz;

  let lnx = 0;
  let lny = 1;
  let lnz = 0;
  let dist = 0;

  if (distSq > EPS * EPS) {
    dist = Math.sqrt(distSq);
    lnx = rx / dist;
    lny = ry / dist;
    lnz = rz / dist;
  } else {
    // Point is inside OBB — push out along shallowest axis
    const penX = hx - Math.abs(lx);
    const penY = hy - Math.abs(ly);
    const penZ = hz - Math.abs(lz);
    if (penX <= penY && penX <= penZ) {
      dist = -penX;
      lnx = lx >= 0 ? 1 : -1;
      lny = 0;
      lnz = 0;
    } else if (penY <= penX && penY <= penZ) {
      dist = -penY;
      lnx = 0;
      lny = ly >= 0 ? 1 : -1;
      lnz = 0;
    } else {
      dist = -penZ;
      lnx = 0;
      lny = 0;
      lnz = lz >= 0 ? 1 : -1;
    }
  }

  // Rotate local normal & closest point back to world space
  const nx = isAxisAligned ? lnx : lnx * cw - lnz * sw;
  const ny = lny;
  const nz = isAxisAligned ? lnz : lnx * sw + lnz * cw;

  const wcx = obb.center[0] + (isAxisAligned ? clx : clx * cw - clz * sw);
  const wcy = obb.center[1] + cly;
  const wcz = obb.center[2] + (isAxisAligned ? clz : clx * sw + clz * cw);

  return { dist, nx, ny, nz, cx: wcx, cy: wcy, cz: wcz };
}

/**
 * Computes exact minimum clearance from drone sphere surface to any furniture/architecture obstacle
 * (plus walls/ceiling; ignores floor when hovering close so proximity bonuses reward daring furniture skims).
 */
export function computeNearestObstacleDistance(
  pos: Vec3Tuple,
  radius: number,
  shell: RoomShell,
  colliders: readonly ColliderOBB[],
  includeFloor = false,
): number {
  let best = Number.POSITIVE_INFINITY;
  const [px, py, pz] = pos;

  const dWallW = px - shell.min[0] - radius;
  const dWallE = shell.max[0] - px - radius;
  const dWallN = pz - shell.min[2] - radius;
  const dWallS = shell.max[2] - pz - radius;
  const dCeil = shell.max[1] - py - radius;

  best = Math.min(best, dWallW, dWallE, dWallN, dWallS, dCeil);
  if (includeFloor) {
    best = Math.min(best, py - shell.min[1] - radius);
  }

  for (let i = 0; i < colliders.length; i++) {
    const surfDist = pointToOBBDist(px, py, pz, colliders[i]) - radius;
    if (surfDist < best) best = surfDist;
  }

  return Math.max(0, best);
}

/**
 * Resolves 65mm ducted tiny-whoop sphere against room interior shell + all OBB furniture colliders.
 * Produces forgiving plastic prop-guard bounces with accurate surface normal & material kind.
 */
export function resolveWhoopCollision(
  pos: Vec3Tuple,
  vel: Vec3Tuple,
  radius: number,
  shell: RoomShell,
  colliders: readonly ColliderOBB[],
  restitution = 0.42,
  friction = 0.22,
): CollisionQueryResult {
  let px = pos[0];
  let py = pos[1];
  let pz = pos[2];
  let vx = vel[0];
  let vy = vel[1];
  let vz = vel[2];

  let grounded = false;
  let strongestImpact: CollisionImpact | null = null;

  const applyBounce = (
    nx: number,
    ny: number,
    nz: number,
    penetration: number,
    contactPoint: Vec3Tuple,
    kind: SurfaceKind,
    colliderId: string,
  ) => {
    if (penetration <= 0) return;
    px += nx * penetration;
    py += ny * penetration;
    pz += nz * penetration;

    if (ny > 0.65) {
      grounded = true;
    }

    const vn = vx * nx + vy * ny + vz * nz;
    if (vn < 0) {
      const impactSpeed = -vn;
      // Low-speed impacts gently settle instead of endlessly jittering
      const bounce = impactSpeed > 0.55 ? restitution : 0.08;
      const impulse = (1 + bounce) * impactSpeed;
      vx += nx * impulse;
      vy += ny * impulse;
      vz += nz * impulse;

      // Tangential duct-guard slide friction
      const tx = vx - (vx * nx + vy * ny + vz * nz) * nx;
      const ty = vy - (vx * nx + vy * ny + vz * nz) * ny;
      const tz = vz - (vx * nx + vy * ny + vz * nz) * nz;
      const damp = 1 - friction;
      vx = vx - tx * (1 - damp);
      vy = vy - ty * (1 - damp);
      vz = vz - tz * (1 - damp);

      if (!strongestImpact || impactSpeed > strongestImpact.speed) {
        strongestImpact = {
          point: contactPoint,
          normal: [nx, ny, nz],
          speed: impactSpeed,
          kind,
          colliderId,
        };
      }
    }
  };

  // Two solver iterations handle clean corner slides (e.g., floor + table leg or wall + ceiling)
  for (let iter = 0; iter < 2; iter++) {
    // 1. Interior loft shell bounds
    if (px - radius < shell.min[0]) {
      applyBounce(1, 0, 0, shell.min[0] + radius - px, [shell.min[0], py, pz], 'plaster', 'Shell_West');
    } else if (px + radius > shell.max[0]) {
      applyBounce(-1, 0, 0, px + radius - shell.max[0], [shell.max[0], py, pz], 'plaster', 'Shell_East');
    }

    if (py - radius < shell.min[1]) {
      applyBounce(0, 1, 0, shell.min[1] + radius - py, [px, shell.min[1], pz], 'wood', 'Shell_Floor');
    } else if (py + radius > shell.max[1]) {
      applyBounce(0, -1, 0, py + radius - shell.max[1], [px, shell.max[1], pz], 'plaster', 'Shell_Ceiling');
    }

    if (pz - radius < shell.min[2]) {
      applyBounce(0, 0, 1, shell.min[2] + radius - pz, [px, py, shell.min[2]], 'plaster', 'Shell_North');
    } else if (pz + radius > shell.max[2]) {
      applyBounce(0, 0, -1, pz + radius - shell.max[2], [px, py, shell.max[2]], 'glass', 'Shell_SouthWindow');
    }

    // 2. Furniture & Architecture OBBs (reject via zero-alloc distance check before computing contact normals)
    for (let i = 0; i < colliders.length; i++) {
      const obb = colliders[i];
      if (pointToOBBDist(px, py, pz, obb) >= radius) continue;
      const hit = pointToOBB(px, py, pz, obb);
      if (hit.dist < radius) {
        applyBounce(
          hit.nx,
          hit.ny,
          hit.nz,
          radius - hit.dist,
          [hit.cx, hit.cy, hit.cz],
          obb.kind,
          obb.id,
        );
      }
    }
  }

  const outPos: Vec3Tuple = [px, py, pz];
  const nearestObstacleDist = computeNearestObstacleDistance(outPos, radius, shell, colliders, false);

  return {
    position: outPos,
    velocity: [vx, vy, vz],
    impact: strongestImpact,
    grounded,
    nearestObstacleDist,
  };
}
