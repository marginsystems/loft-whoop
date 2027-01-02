import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { REMIX } from '../remix.config.ts';
import type { FlyState } from '../types.ts';
import { patchLoftBounceMaterial } from './loft-bounce.ts';

/**
 * Articulated 3D Housefly Player Character (`public/models/fly.glb`) + Dash Wind Trail + Subtle Aura.
 * Banks and pitches smoothly inside the frame while keeping the player camera horizon 100% level!
 */
export class FlyVisualRig {
  readonly group = new THREE.Group();
  readonly trailGroup = new THREE.Group();
  private meshRoot: THREE.Object3D | null = null;
  private bodyRoot: THREE.Object3D | null = null;
  private wingL: THREE.Object3D | null = null;
  private wingR: THREE.Object3D | null = null;
  private readonly trailPoints: THREE.Vector3[] = [];
  private readonly trailLine: THREE.Line;
  private readonly trailPositions: Float32Array;
  private readonly trailMat: THREE.LineBasicMaterial;
  private readonly dashGlowLight: THREE.PointLight;
  private readonly maxTrailPts = 22;

  constructor() {
    this.group.rotation.order = 'YXZ';

    // Permanently visible subtle warm rim light on the fly so it always pops crisply even in shaded corners!
    this.dashGlowLight = new THREE.PointLight(REMIX.player.glowColor, 0.35, 1.4, 2.0);
    this.dashGlowLight.position.set(0, 0.06, 0);
    this.group.add(this.dashGlowLight);

    // Pre-allocated zero-GC golden Buzz-Dash flight ribbon
    this.trailPositions = new Float32Array(this.maxTrailPts * 3);
    const geom = new THREE.BufferGeometry();
    const trailPosAttr = new THREE.BufferAttribute(this.trailPositions, 3);
    trailPosAttr.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', trailPosAttr);
    this.trailMat = new THREE.LineBasicMaterial({
      color: REMIX.player.trailColor,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.trailLine = new THREE.Line(geom, this.trailMat);
    this.trailLine.frustumCulled = false;
    this.trailLine.visible = false;
    this.trailLine.matrixAutoUpdate = false;
    this.trailLine.matrixWorldAutoUpdate = false;
    this.trailGroup.add(this.trailLine);
    this.trailGroup.updateMatrixWorld(true);
    this.trailGroup.matrixAutoUpdate = false;
    this.trailGroup.matrixWorldAutoUpdate = false;
  }

  async load(loader: GLTFLoader): Promise<void> {
    const gltf = await loader.loadAsync('./models/fly.glb');
    const root = gltf.scene;
    // Scale slightly (~1.35x) so our iridescent hero housefly looks super charming and crisp in third-person!
    root.scale.setScalar(REMIX.player.size);
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            if (m.name.includes('Fly_Wing')) {
              m.transparent = true;
              m.opacity = 0.48;
              m.side = THREE.DoubleSide;
              m.depthWrite = false;
            } else {
              m.side = THREE.FrontSide;
            }
            patchLoftBounceMaterial(m);
          }
        }
      }
      if (o.name === 'FlyBody') this.bodyRoot = o;
      if (o.name === 'WingL') this.wingL = o;
      if (o.name === 'WingR') this.wingR = o;
    });
    this.meshRoot = root;
    this.group.add(root);
  }

  resetTrail(pos: [number, number, number]): void {
    this.trailPoints.length = 0;
    for (let i = 0; i < this.maxTrailPts; i++) {
      this.trailPoints.push(new THREE.Vector3(pos[0], pos[1], pos[2]));
    }
    this.syncTrailBuffer();
  }

  private syncTrailBuffer(): void {
    const count = Math.min(this.maxTrailPts, this.trailPoints.length);
    for (let i = 0; i < count; i++) {
      const p = this.trailPoints[i];
      this.trailPositions[i * 3] = p.x;
      this.trailPositions[i * 3 + 1] = p.y;
      this.trailPositions[i * 3 + 2] = p.z;
    }
    const attr = this.trailLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    this.trailLine.geometry.setDrawRange(0, count);
  }

  setVisible(visible: boolean): void {
    // Keep group (and its PointLight) permanently visible so toggling 1st/3rd person NEVER triggers shader recompiles!
    if (this.meshRoot) this.meshRoot.visible = visible;
    this.trailGroup.visible = visible;
    if (!visible) {
      this.trailLine.visible = false;
      this.dashGlowLight.intensity = 0;
    }
  }

  update(state: FlyState, time: number, visible: boolean): void {
    if (this.meshRoot) this.meshRoot.visible = visible;
    this.trailGroup.visible = visible;

    const speed = Math.hypot(state.velocity[0], state.velocity[1], state.velocity[2]);
    // Gentle lively hover bob
    const hoverBob = state.caught ? 0 : Math.sin(time * 16.0) * 0.008;
    this.group.position.set(state.position[0], state.position[1] + hoverBob, state.position[2]);

    // Fly model faces +Z locally; world forward at yaw=0 is -Z, so yaw + PI aligns nose straight forward!
    // Nose-up pitch (+state.pitch) rotates local +Z toward +Y via negative X rotation.
    // Visual bank leans the fly smoothly into turns & strafes while the camera horizon stays rock-steady!
    this.group.rotation.set(
      -(state.pitch * 0.65 - state.visualPitch * 0.55),
      state.yaw + Math.PI,
      state.visualBank,
      'YXZ',
    );

    if (this.bodyRoot) {
      // Micro wing-beat thorax buzz vibration
      this.bodyRoot.position.y = Math.sin(time * 95.0) * 0.0016;
    }

    // Ultra-fast iridescent wing flutter!
    const wingFreq = state.dashTimer > 0 ? 185.0 : 120.0 + speed * 14.0;
    const flap = Math.sin(time * wingFreq) * (state.dashTimer > 0 ? 0.68 : 0.54);
    if (this.wingL) {
      this.wingL.rotation.set(0.15, 0.08, flap + 0.22);
    }
    if (this.wingR) {
      this.wingR.rotation.set(0.15, -0.08, -(flap + 0.22));
    }

    // Warm golden dash boost glow (modulated via intensity only — zero shader stalls!)
    this.dashGlowLight.intensity = !visible ? 0.0 : state.dashTimer > 0 ? 1.85 : 0.32;

    // Update trailing buzz ribbon points in JS; only upload and draw when visible and opaque
    if (this.trailPoints.length === 0) {
      this.resetTrail(state.position);
    } else {
      const oldest = this.trailPoints.pop()!;
      oldest.set(state.position[0], state.position[1], state.position[2]);
      this.trailPoints.unshift(oldest);
    }
    const targetOpacity = state.dashTimer > 0 ? 0.85 : Math.min(0.28, Math.max(0, (speed - 2.1) * 0.14));
    this.trailMat.opacity = targetOpacity;
    const showTrail = visible && targetOpacity > 0.001;
    this.trailLine.visible = showTrail;
    if (showTrail) {
      this.syncTrailBuffer();
    }
  }
}
