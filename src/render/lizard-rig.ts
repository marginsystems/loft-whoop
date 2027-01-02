import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { REMIX } from '../remix.config.ts';
import type { LizardState, Vec3Tuple } from '../types.ts';
import { patchLoftBounceMaterial } from './loft-bounce.ts';

interface LizardParts {
  body: THREE.Object3D | null;
  head: THREE.Object3D | null;
  jaw: THREE.Object3D | null;
  throat: THREE.Object3D | null;
  eyeL: THREE.Object3D | null;
  eyeR: THREE.Object3D | null;
  legFL: THREE.Object3D | null;
  legFR: THREE.Object3D | null;
  legRL: THREE.Object3D | null;
  legRR: THREE.Object3D | null;
  tail1: THREE.Object3D | null;
  tail2: THREE.Object3D | null;
  tail3: THREE.Object3D | null;
}

/**
 * Giant Hungry House Gecko / Chameleon Predator Rig (`public/models/lizard.glb`) +
 * Real-Time Stretchy Sticky Pink Tongue & AIM_LOCK Targeting Telegraph!
 */
export class LizardVisualRig {
  readonly group = new THREE.Group();
  readonly tongueGroup = new THREE.Group();
  private parts: LizardParts = {
    body: null,
    head: null,
    jaw: null,
    throat: null,
    eyeL: null,
    eyeR: null,
    legFL: null,
    legFR: null,
    legRL: null,
    legRR: null,
    tail1: null,
    tail2: null,
    tail3: null,
  };
  private throatMat: THREE.MeshStandardMaterial | null = null;
  private readonly tongueShaft: THREE.Mesh;
  private readonly tongueTipBulb: THREE.Mesh;
  private readonly aimLine: THREE.Line;
  private readonly aimLineMat: THREE.LineBasicMaterial;
  private readonly aimLinePos: Float32Array;
  private readonly threatLight: THREE.PointLight;

  private readonly tmpStart = new THREE.Vector3();
  private readonly tmpEnd = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpFlyVec = new THREE.Vector3();

  constructor() {
    this.group.rotation.order = 'YXZ';

    // Permanently visible threat light on throat/head (intensity modulated cleanly to 0..N, zero shader stall!)
    this.threatLight = new THREE.PointLight(REMIX.hunter.warningLightColor, 0.0, 2.2, 2.0);
    this.threatLight.position.set(0, 0.28 * REMIX.hunter.size, 0.45 * REMIX.hunter.size);
    this.group.add(this.threatLight);

    // Glossy wet pink sticky tongue shaft + sticky club tip
    const tongueMat = patchLoftBounceMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(REMIX.hunter.tongueColor),
        roughness: 0.16,
        metalness: 0.02,
        emissive: new THREE.Color(0x521020),
        emissiveIntensity: 0.35,
      }),
    );
    const tipMat = patchLoftBounceMaterial(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(REMIX.hunter.tongueTipColor),
        roughness: 0.10,
        metalness: 0.05,
        emissive: new THREE.Color(0x881834),
        emissiveIntensity: 0.45,
      }),
    );

    const shaftGeom = new THREE.CylinderGeometry(0.015, 0.024, 1.0, 10, 1);
    this.tongueShaft = new THREE.Mesh(shaftGeom, tongueMat);
    this.tongueShaft.castShadow = true;
    this.tongueShaft.visible = false;
    this.tongueGroup.add(this.tongueShaft);

    this.tongueTipBulb = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), tipMat);
    this.tongueTipBulb.castShadow = true;
    this.tongueTipBulb.visible = false;
    this.tongueGroup.add(this.tongueTipBulb);

    // Subtle shimmering predator lock-on sightline during final AIM_LOCK crouch so player can ALWAYS read the strike!
    this.aimLinePos = new Float32Array(6);
    const aimGeom = new THREE.BufferGeometry();
    const aimPosAttr = new THREE.BufferAttribute(this.aimLinePos, 3);
    aimPosAttr.setUsage(THREE.DynamicDrawUsage);
    aimGeom.setAttribute('position', aimPosAttr);
    this.aimLineMat = new THREE.LineBasicMaterial({
      color: REMIX.hunter.aimLineColor,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.aimLine = new THREE.Line(aimGeom, this.aimLineMat);
    this.aimLine.frustumCulled = false;
    this.aimLine.visible = false;
    this.aimLine.matrixAutoUpdate = false;
    this.aimLine.matrixWorldAutoUpdate = false;
    this.tongueGroup.add(this.aimLine);
    // tongueGroup stays at identity; keep matrixWorldAutoUpdate = true so moving tongueShaft/tongueTipBulb update.
    this.tongueGroup.updateMatrixWorld(true);
    this.tongueGroup.matrixAutoUpdate = false;
  }

  async load(loader: GLTFLoader): Promise<void> {
    const gltf = await loader.loadAsync('./models/lizard.glb');
    const root = gltf.scene;
    // Natural formidable house-gecko scale (~0.95m nose-to-tail — perches cleanly on dining table, sofa & sills!)
    root.scale.setScalar(0.72 * REMIX.hunter.size);
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.side = THREE.FrontSide;
            if (m.name.includes('Liz_Throat')) {
              this.throatMat = m;
            }
            patchLoftBounceMaterial(m);
          }
        }
      }
      if (o.name === 'Body') this.parts.body = o;
      if (o.name === 'Head') this.parts.head = o;
      if (o.name === 'Jaw') this.parts.jaw = o;
      if (o.name === 'Throat') this.parts.throat = o;
      if (o.name === 'EyeL') this.parts.eyeL = o;
      if (o.name === 'EyeR') this.parts.eyeR = o;
      if (o.name === 'LegFL') this.parts.legFL = o;
      if (o.name === 'LegFR') this.parts.legFR = o;
      if (o.name === 'LegRL') this.parts.legRL = o;
      if (o.name === 'LegRR') this.parts.legRR = o;
      if (o.name === 'Tail1') this.parts.tail1 = o;
      if (o.name === 'Tail2') this.parts.tail2 = o;
      if (o.name === 'Tail3') this.parts.tail3 = o;
    });
    this.group.add(root);
  }

  getMouthWorldPosition(out: THREE.Vector3, state: LizardState): THREE.Vector3 {
    return out.set(state.mouthPos[0], state.mouthPos[1], state.mouthPos[2]);
  }

  update(state: LizardState, flyPos: Vec3Tuple, time: number): void {
    const p = this.parts;
    this.group.position.set(state.position[0], state.position[1], state.position[2]);
    this.group.rotation.set(state.climbPitch, state.yaw, 0, 'YXZ');

    const moving = state.moveProgress < 1 && (state.aiState === 'CHASE' || state.aiState === 'PATROL');
    const aiming = state.aiState === 'AIM_LOCK';
    const striking = state.aiState === 'TONGUE_EXTEND' || state.aiState === 'TONGUE_RETRACT';
    const chewing = state.aiState === 'CAUGHT_CHEW';

    const crawl = state.crawlPhase;
    const sw = Math.sin(crawl);
    const cw = Math.cos(crawl);

    // 1. Muscular Sinuous Body Posture (low tense ambush crouch during AIM_LOCK!)
    if (p.body) {
      if (aiming) {
        const shiver = Math.sin(time * 48.0) * 0.012 * state.aimLockProgress;
        p.body.position.y = 0.145 - 0.032 * state.aimLockProgress;
        p.body.rotation.set(-0.08 * state.aimLockProgress, shiver, shiver * 1.4);
      } else if (moving) {
        p.body.position.y = 0.148 + Math.abs(sw) * 0.012;
        p.body.rotation.set(0, sw * 0.16, sw * 0.07);
      } else if (chewing) {
        p.body.position.y = 0.155;
        p.body.rotation.set(-0.18, Math.sin(time * 16.0) * 0.12, 0);
      } else {
        p.body.position.y = 0.145 + Math.sin(time * 2.8) * 0.006;
        p.body.rotation.set(0, Math.sin(time * 1.5) * 0.04, 0);
      }
    }

    // 2. Head Crane & Elevation Pitch Tracking the Flying Target!
    const dx = flyPos[0] - state.position[0];
    const dy = flyPos[1] - (state.position[1] + 0.24);
    const dz = flyPos[2] - state.position[2];
    const horiz = Math.max(0.25, Math.hypot(dx, dz));
    const lookPitch = THREE.MathUtils.clamp(-Math.atan2(dy, horiz), -0.78, 0.35);

    if (p.head) {
      const chewBob = chewing ? Math.sin(time * 22.0) * 0.12 : 0;
      const aimShake = aiming ? Math.sin(time * 55.0) * 0.03 * state.aimLockProgress : 0;
      p.head.rotation.set(lookPitch + chewBob, aimShake, aiming ? aimShake * 1.5 : -sw * (moving ? 0.08 : 0));
    }

    // 3. Articulated Snapping Jaw!
    if (p.jaw) {
      if (striking) {
        p.jaw.rotation.set(0.78, 0, 0);
      } else if (chewing) {
        p.jaw.rotation.set(0.18 + Math.abs(Math.sin(time * 18.0)) * 0.56, 0, 0);
      } else if (aiming) {
        p.jaw.rotation.set(0.12 + state.aimLockProgress * 0.26, 0, 0);
      } else {
        p.jaw.rotation.set(0.04 + Math.max(0, Math.sin(time * 2.2)) * 0.04, 0, 0);
      }
    }

    // 4. Inflating Bright Orange Warning Throat Pouch during AIM_LOCK!
    if (p.throat) {
      const puff = aiming ? 1.0 + state.aimLockProgress * 0.85 + Math.sin(time * 36.0) * 0.12 : 1.0 + Math.sin(time * 3.0) * 0.05;
      p.throat.scale.set(puff, puff * (aiming ? 1.25 : 1.0), puff);
    }
    if (this.throatMat) {
      this.throatMat.emissive.setHex(REMIX.hunter.warningColor);
      this.throatMat.emissiveIntensity = aiming ? 0.45 + state.aimLockProgress * 1.65 : 0.0;
    }
    this.threatLight.intensity = aiming ? 0.8 + state.aimLockProgress * 2.4 : striking ? 2.2 : 0.0;

    // 5. Independently Swiveling Golden Turret Eyes locking straight onto the fly!
    // Object3D.lookAt() updates only the ancestor chain (group -> body -> head -> eye), avoiding a 47-node traverse.
    this.tmpFlyVec.set(flyPos[0], flyPos[1], flyPos[2]);
    if (p.eyeL) p.eyeL.lookAt(this.tmpFlyVec);
    if (p.eyeR) p.eyeR.lookAt(this.tmpFlyVec);

    // 6. Four Sprawled Scrambling Gecko Limbs (diagonal reptile trot!)
    const stride = moving ? 0.62 : 0.0;
    const lift = moving ? 0.28 : 0.0;
    if (p.legFL) p.legFL.rotation.set(0, sw * stride, Math.max(0, cw) * lift);
    if (p.legRR) p.legRR.rotation.set(0, sw * stride, -Math.max(0, cw) * lift);
    if (p.legFR) p.legFR.rotation.set(0, -sw * stride, -Math.max(0, -cw) * lift);
    if (p.legRL) p.legRL.rotation.set(0, -sw * stride, Math.max(0, -cw) * lift);

    // 7. 3-Segment Sinuous Balancing & Twitching Tail!
    const tailFreq = aiming ? 24.0 : moving ? 10.0 : 2.6;
    const tailAmp = aiming ? 0.28 * state.aimLockProgress : moving ? 0.26 : 0.14;
    if (p.tail1) p.tail1.rotation.set(0, Math.sin(time * tailFreq) * tailAmp, 0);
    if (p.tail2) p.tail2.rotation.set(0, Math.sin(time * tailFreq - 1.1) * tailAmp * 1.25, 0);
    if (p.tail3) p.tail3.rotation.set(0, Math.sin(time * tailFreq - 2.2) * tailAmp * 1.6, 0);

    // 8. Real-Time Stretchy Sticky Pink Tongue Mesh!
    const showTongue = state.tongueExtension > 0.02;
    this.tongueShaft.visible = showTongue;
    this.tongueTipBulb.visible = showTongue;
    if (showTongue) {
      this.tmpStart.set(state.mouthPos[0], state.mouthPos[1], state.mouthPos[2]);
      this.tmpEnd.set(state.tongueTip[0], state.tongueTip[1], state.tongueTip[2]);
      this.tmpDir.subVectors(this.tmpEnd, this.tmpStart);
      const len = Math.max(0.02, this.tmpDir.length());
      this.tongueShaft.position.copy(this.tmpStart).addScaledVector(this.tmpDir, 0.5);
      this.tongueShaft.scale.set(1, len, 1);
      this.tongueShaft.quaternion.setFromUnitVectors(this.tmpUp, this.tmpDir.normalize());
      this.tongueTipBulb.position.copy(this.tmpEnd);
      const bulbPulse = state.flyStuckToTongue ? 1.25 : 1.0;
      this.tongueTipBulb.scale.setScalar(bulbPulse);
    }

    // 9. Crisp Predator AIM_LOCK Sightline Glint (warns player clearly in the last 0.6s!)
    const showAim = aiming && state.aimLockProgress > 0.12;
    this.aimLine.visible = showAim;
    if (showAim) {
      this.aimLinePos[0] = state.mouthPos[0];
      this.aimLinePos[1] = state.mouthPos[1];
      this.aimLinePos[2] = state.mouthPos[2];
      this.aimLinePos[3] = state.tongueTarget[0];
      this.aimLinePos[4] = state.tongueTarget[1];
      this.aimLinePos[5] = state.tongueTarget[2];
      (this.aimLine.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      const blink = 0.55 + 0.45 * Math.sin(time * 42.0);
      this.aimLineMat.opacity = state.aimLockProgress * 0.72 * blink;
    }
  }
}
