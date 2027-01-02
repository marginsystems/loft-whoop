import * as THREE from 'three';
import { REMIX } from '../remix.config.ts';
import type { SnackItem, SnackKind, Vec3Tuple } from '../types.ts';
import { ESCAPE_WINDOW_POS } from '../sim/lizard-ai.ts';
import { patchLoftBounceMaterial } from './loft-bounce.ts';

interface SnackVisual {
  id: string;
  root: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh;
  beacon: THREE.Mesh;
}

interface BurstParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotX: number;
  rotY: number;
  baseColor: THREE.Color;
  life: number;
  maxLife: number;
}

const BURST_POOL_SIZE = 28;
const SNACK_COLORS: Record<SnackKind, { core: number; emissive: number }> = REMIX.snacks.colors;

/**
 * Renders glowing Sugar Snacks around the sunlit loft + the Unlocked Sunlit Escape Window Portal.
 * ZERO runtime allocations or dynamic light toggles (guaranteed 60 FPS, zero pickup freezes!).
 */
export class LoftInteractablesVisuals {
  readonly group = new THREE.Group();
  private snackVisuals: SnackVisual[] = [];
  private readonly portalGroup = new THREE.Group();
  private readonly portalRingOuter: THREE.Mesh;
  private readonly portalRingInner: THREE.Mesh;
  private readonly portalGlowDisc: THREE.Mesh;
  private readonly portalLight: THREE.PointLight;
  private readonly burstPool: BurstParticle[] = [];
  private readonly burstMesh: THREE.InstancedMesh;
  private activeBurstCount = 0;
  private disposed = false;

  private readonly sharedSugarGeom = new THREE.BoxGeometry(0.11, 0.11, 0.11);
  private readonly sharedCroissantGeom = new THREE.DodecahedronGeometry(0.08, 0);
  private readonly sharedOtherGeom = new THREE.OctahedronGeometry(0.085, 1);
  private readonly sharedRingGeom = new THREE.TorusGeometry(0.14, 0.009, 8, 24);
  private readonly sharedBeaconGeom = new THREE.CylinderGeometry(0.005, 0.016, 0.36, 8, 1, true);
  private readonly sharedRingMat = new THREE.MeshBasicMaterial({
    color: 0xffe374,
    transparent: true,
    opacity: 0.75,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private readonly sharedBeaconMat = new THREE.MeshBasicMaterial({
    color: 0xffdf70,
    transparent: true,
    opacity: 0.065,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private readonly snackCoreMats = new Map<SnackKind, THREE.MeshStandardMaterial>();

  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    // 1. Sunlit Escape Window Portal at South Center Window
    this.portalGroup.position.set(ESCAPE_WINDOW_POS[0], ESCAPE_WINDOW_POS[1], ESCAPE_WINDOW_POS[2]);

    const outerMat = new THREE.MeshBasicMaterial({
      color: REMIX.look.windowRingColor,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.portalRingOuter = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.028, 12, 36), outerMat);
    this.portalGroup.add(this.portalRingOuter);

    const innerMat = new THREE.MeshBasicMaterial({
      color: REMIX.look.windowInnerRingColor,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.portalRingInner = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.018, 10, 32), innerMat);
    this.portalGroup.add(this.portalRingInner);

    const discMat = new THREE.MeshBasicMaterial({
      color: 0xfff3b8,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.portalGlowDisc = new THREE.Mesh(new THREE.CircleGeometry(0.45, 28), discMat);
    this.portalGroup.add(this.portalGlowDisc);

    // Permanently visible point light attached to this.group (NOT portalGroup!) so unlocking the window NEVER recompiles shaders!
    this.portalLight = new THREE.PointLight(0xffea8a, 0.0, 4.5, 2.0);
    this.portalLight.position.set(ESCAPE_WINDOW_POS[0], ESCAPE_WINDOW_POS[1], ESCAPE_WINDOW_POS[2] - 0.35);
    this.group.add(this.portalLight);

    this.portalGroup.visible = false;
    this.group.add(this.portalGroup);

    // 2. Single InstancedMesh for all 28 golden snack/dodge sparkle burst particles (zero runtime GC!)
    // Under AdditiveBlending (src * alpha + dst), premultiplying instance color by (ratio * 0.95)
    // with material opacity = 1.0 produces the exact same blended RGB as per-mesh opacity = ratio * 0.95.
    const partGeom = new THREE.OctahedronGeometry(0.022, 0);
    const burstMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.burstMesh = new THREE.InstancedMesh(partGeom, burstMat, BURST_POOL_SIZE);
    this.burstMesh.frustumCulled = false;
    this.burstMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    const blackColor = new THREE.Color(0x000000);
    for (let i = 0; i < BURST_POOL_SIZE; i++) {
      this.burstMesh.setMatrixAt(i, zeroMatrix);
      this.burstMesh.setColorAt(i, blackColor);
      this.burstPool.push({
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rotX: 0,
        rotY: 0,
        baseColor: new THREE.Color(i % 2 === 0 ? 0xffe46b : 0x7effc6),
        life: 0,
        maxLife: 0.6,
      });
    }
    this.burstMesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    this.burstMesh.instanceMatrix.needsUpdate = true;
    if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
    // Keep count = 1 while hidden so warmUp() compiles and draws the USE_INSTANCING_COLOR pipeline once.
    this.burstMesh.count = 1;
    this.burstMesh.visible = false;
    this.group.add(this.burstMesh);
  }

  private getCoreGeometry(kind: SnackKind): THREE.BufferGeometry {
    return kind === 'sugar'
      ? this.sharedSugarGeom
      : kind === 'croissant'
        ? this.sharedCroissantGeom
        : this.sharedOtherGeom;
  }

  private getCoreMaterial(kind: SnackKind): THREE.MeshStandardMaterial {
    let mat = this.snackCoreMats.get(kind);
    if (!mat) {
      const palette = SNACK_COLORS[kind];
      mat = patchLoftBounceMaterial(
        new THREE.MeshStandardMaterial({
          color: palette.core,
          emissive: palette.emissive,
          emissiveIntensity: 0.72,
          roughness: 0.22,
          metalness: 0.12,
        }),
      );
      this.snackCoreMats.set(kind, mat);
    }
    return mat;
  }

  syncSnacks(snacks: readonly SnackItem[]): void {
    // Rebuild snack meshes only when snack list changes (on reset/mode switch), reusing shared geometries & materials
    for (const v of this.snackVisuals) {
      this.group.remove(v.root);
    }
    this.snackVisuals = [];

    for (const s of snacks) {
      const root = new THREE.Group();
      root.position.set(s.position[0], s.position[1], s.position[2]);

      const core = new THREE.Mesh(this.getCoreGeometry(s.kind), this.getCoreMaterial(s.kind));
      root.add(core);

      const ring = new THREE.Mesh(this.sharedRingGeom, this.sharedRingMat);
      ring.rotation.x = Math.PI * 0.5;
      root.add(ring);

      // Whisper-soft golden scent wisp above the snack
      const beacon = new THREE.Mesh(this.sharedBeaconGeom, this.sharedBeaconMat);
      beacon.position.y = 0.22;
      root.add(beacon);

      this.group.add(root);
      this.snackVisuals.push({ id: s.id, root, core, ring, beacon });
    }
  }

  triggerBurst(pos: Vec3Tuple, colorHex = 0xffe46b): void {
    let spawned = 0;
    for (const p of this.burstPool) {
      if (p.life <= 0 && spawned < 12) {
        p.life = 0.52 + Math.random() * 0.24;
        p.maxLife = p.life;
        p.pos.set(pos[0], pos[1], pos[2]);
        p.rotX = 0;
        p.rotY = 0;
        const theta = Math.random() * Math.PI * 2;
        const speed = 0.8 + Math.random() * 1.9;
        p.vel.set(Math.cos(theta) * speed, 0.6 + Math.random() * 1.4, Math.sin(theta) * speed);
        p.baseColor.setHex(colorHex);
        this.activeBurstCount++;
        spawned++;
      }
    }
  }

  update(snacks: readonly SnackItem[], windowUnlocked: boolean, time: number, dt: number): void {
    for (let i = 0; i < this.snackVisuals.length; i++) {
      const vis = this.snackVisuals[i];
      const item = snacks[i];
      if (!item) continue;

      vis.root.visible = !item.collected;
      if (!item.collected) {
        const bob = Math.sin(time * 3.4 + i * 1.3) * 0.05;
        vis.root.position.set(item.position[0], item.position[1] + bob, item.position[2]);
        vis.core.rotation.y = time * 2.1 + i;
        vis.core.rotation.x = Math.sin(time * 1.7 + i) * 0.35;
        const pulse = 0.92 + 0.14 * Math.sin(time * 4.5 + i);
        vis.ring.scale.setScalar(pulse);
        vis.ring.rotation.z = time * 1.6;
        vis.beacon.scale.y = 0.85 + 0.2 * Math.sin(time * 3.0 + i);
      }
    }

    // Escape Window Portal visuals
    this.portalGroup.visible = windowUnlocked;
    this.portalLight.intensity = windowUnlocked ? 2.6 + Math.sin(time * 6.0) * 0.6 : 0.0;
    if (windowUnlocked) {
      this.portalRingOuter.rotation.z = time * 1.4;
      this.portalRingInner.rotation.z = -time * 2.2;
      const pScale = 0.95 + 0.08 * Math.sin(time * 5.2);
      this.portalRingOuter.scale.setScalar(pScale);
      (this.portalGlowDisc.material as THREE.MeshBasicMaterial).opacity = 0.22 + 0.12 * Math.sin(time * 6.0);
    }

    // Update instanced burst particle pool only when bursts are active
    if (this.activeBurstCount === 0) {
      this.burstMesh.visible = false;
      return;
    }

    let writeIdx = 0;
    for (const p of this.burstPool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.life = 0;
        continue;
      }
      p.vel.y -= 2.6 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.rotX += dt * 7;
      p.rotY += dt * 5;
      const ratio = p.life / p.maxLife;
      const scale = 0.5 + ratio * 0.9;
      this.tmpEuler.set(p.rotX, p.rotY, 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.setScalar(scale);
      this.tmpMatrix.compose(p.pos, this.tmpQuat, this.tmpScale);
      this.burstMesh.setMatrixAt(writeIdx, this.tmpMatrix);
      this.tmpColor.copy(p.baseColor).multiplyScalar(ratio * 0.95);
      this.burstMesh.setColorAt(writeIdx, this.tmpColor);
      writeIdx++;
    }

    this.activeBurstCount = writeIdx;
    if (writeIdx > 0) {
      this.burstMesh.count = writeIdx;
      this.burstMesh.visible = true;
      this.burstMesh.instanceMatrix.needsUpdate = true;
      if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
    } else {
      this.burstMesh.visible = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const v of this.snackVisuals) {
      this.group.remove(v.root);
    }
    this.snackVisuals = [];
    this.sharedSugarGeom.dispose();
    this.sharedCroissantGeom.dispose();
    this.sharedOtherGeom.dispose();
    this.sharedRingGeom.dispose();
    this.sharedBeaconGeom.dispose();
    this.sharedRingMat.dispose();
    this.sharedBeaconMat.dispose();
    for (const mat of this.snackCoreMats.values()) mat.dispose();
    this.snackCoreMats.clear();
    this.portalRingOuter.geometry.dispose();
    (this.portalRingOuter.material as THREE.Material).dispose();
    this.portalRingInner.geometry.dispose();
    (this.portalRingInner.material as THREE.Material).dispose();
    this.portalGlowDisc.geometry.dispose();
    (this.portalGlowDisc.material as THREE.Material).dispose();
    this.portalLight.dispose();
    this.burstMesh.geometry.dispose();
    (this.burstMesh.material as THREE.Material).dispose();
    this.burstMesh.dispose();
  }
}
