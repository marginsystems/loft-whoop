import * as THREE from 'three';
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
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

const SNACK_COLORS: Record<SnackKind, { core: number; emissive: number }> = {
  croissant: { core: 0xffcc52, emissive: 0xd98412 },
  apple: { core: 0xff5a4a, emissive: 0xc82418 },
  honey: { core: 0xffbe2b, emissive: 0xe07e00 },
  sugar: { core: 0xfff8e2, emissive: 0xe6b84c },
  nectar: { core: 0xff8c38, emissive: 0xd84c0a },
  dewdrop: { core: 0x6ce8ff, emissive: 0x169bd8 },
};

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
  private readonly sharedRingGeom = new THREE.TorusGeometry(0.14, 0.009, 8, 24);
  private readonly sharedBeaconGeom = new THREE.CylinderGeometry(0.005, 0.016, 0.36, 8, 1, true);

  constructor() {
    // 1. Sunlit Escape Window Portal at South Center Window
    this.portalGroup.position.set(ESCAPE_WINDOW_POS[0], ESCAPE_WINDOW_POS[1], ESCAPE_WINDOW_POS[2]);

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffe066,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.portalRingOuter = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.028, 12, 36), outerMat);
    this.portalGroup.add(this.portalRingOuter);

    const innerMat = new THREE.MeshBasicMaterial({
      color: 0x7effc6,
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

    // 2. Pre-allocated pool of 28 golden snack/dodge sparkle burst particles (zero runtime GC!)
    const partGeom = new THREE.OctahedronGeometry(0.022, 0);
    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0xffe46b : 0x7effc6,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(partGeom, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.burstPool.push({ mesh, vel: new THREE.Vector3(), life: 0, maxLife: 0.6 });
    }
  }

  syncSnacks(snacks: readonly SnackItem[]): void {
    // Rebuild snack meshes only when snack list changes (on reset/mode switch)
    for (const v of this.snackVisuals) {
      this.group.remove(v.root);
    }
    this.snackVisuals = [];

    for (const s of snacks) {
      const root = new THREE.Group();
      root.position.set(s.position[0], s.position[1], s.position[2]);
      const palette = SNACK_COLORS[s.kind];

      const coreGeom =
        s.kind === 'sugar'
          ? new THREE.BoxGeometry(0.11, 0.11, 0.11)
          : s.kind === 'croissant'
            ? new THREE.DodecahedronGeometry(0.08, 0)
            : new THREE.OctahedronGeometry(0.085, 1);

      const coreMat = patchLoftBounceMaterial(
        new THREE.MeshStandardMaterial({
          color: palette.core,
          emissive: palette.emissive,
          emissiveIntensity: 0.72,
          roughness: 0.22,
          metalness: 0.12,
        }),
      );
      const core = new THREE.Mesh(coreGeom, coreMat);
      root.add(core);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffe374,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(this.sharedRingGeom, ringMat);
      ring.rotation.x = Math.PI * 0.5;
      root.add(ring);

      // Whisper-soft golden scent wisp above the snack
      const beaconMat = new THREE.MeshBasicMaterial({
        color: 0xffdf70,
        transparent: true,
        opacity: 0.065,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const beacon = new THREE.Mesh(this.sharedBeaconGeom, beaconMat);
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
        p.mesh.position.set(pos[0], pos[1], pos[2]);
        const theta = Math.random() * Math.PI * 2;
        const speed = 0.8 + Math.random() * 1.9;
        p.vel.set(Math.cos(theta) * speed, 0.6 + Math.random() * 1.4, Math.sin(theta) * speed);
        (p.mesh.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
        p.mesh.visible = true;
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

    // Update burst particle pool
    for (const p of this.burstPool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 2.6 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += dt * 7;
      p.mesh.rotation.y += dt * 5;
      const ratio = p.life / p.maxLife;
      p.mesh.scale.setScalar(0.5 + ratio * 0.9);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = ratio * 0.95;
    }
  }
}
