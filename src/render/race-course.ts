import * as THREE from 'three';
import type { QuatTuple, RaceGate, Vec3Tuple } from '../types.ts';

interface GateVisual {
  group: THREE.Group;
  tubeMat: THREE.MeshStandardMaterial;
  ledDotMat: THREE.MeshBasicMaterial;
  haloMat: THREE.MeshBasicMaterial;
  pulseBeads: THREE.Mesh[];
  pulseCurve: THREE.Curve<THREE.Vector3>;
  badgeSprite: THREE.Sprite;
  badgeMat: THREE.SpriteMaterial;
  flash: number;
  gate: RaceGate;
}

const LOFT_CEILING_Y = 3.59;

function makeGateNumberTexture(numStr: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 64);

  // Sleek dark chamfered translucent race plate with glowing amber border
  ctx.fillStyle = 'rgba(14, 16, 20, 0.78)';
  ctx.strokeStyle = 'rgba(255, 186, 66, 0.95)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(14, 8, 100, 48, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fff5df';
  ctx.font = '800 32px "SF Mono", Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(numStr, 64, 33);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Physically Grounded Carbon/LED Tiny-Whoop Race Gates + Floating Active Gate Number Plate +
 * Holographic Guiding Chevron + Glowing 65mm Ghost Rival Drone with Aerodynamic Ribbon Trail!
 */
export class RaceCourseVisuals {
  readonly group = new THREE.Group();
  private gatesRoot = new THREE.Group();
  private gateVisuals: GateVisual[] = [];
  private readonly chevronGroup = new THREE.Group();
  private readonly chevronMat: THREE.MeshBasicMaterial;
  private readonly ghostGroup = new THREE.Group();
  private readonly ghostProps: THREE.Mesh[] = [];

  // Aerodynamic 3D translucent cyan-to-gold cross-ribbon trail (horizontal + vertical fins so visible from ANY angle!)
  private readonly TRAIL_LEN = 46;
  private readonly trailPoints: THREE.Vector3[] = [];
  private readonly trailRights: THREE.Vector3[] = [];
  private readonly trailUps: THREE.Vector3[] = [];
  private readonly ribbonGeo: THREE.BufferGeometry;
  private readonly ribbonPos: Float32Array;
  private readonly ribbonMesh: THREE.Mesh;
  private trailInit = false;

  // Calibrated HDR emissive states
  private readonly colActive = new THREE.Color(2.55, 1.22, 0.16); // Brilliant warm amber-gold LED
  private readonly colNext = new THREE.Color(0.18, 1.85, 2.55); // Crisp cyan next-gate preview
  private readonly colIdle = new THREE.Color(0.05, 0.06, 0.08); // Dark anodized carbon (zero white clutter!)
  private readonly colPass = new THREE.Color(0.32, 3.0, 1.05); // Electric green pass flash

  private readonly carbonBaseMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x16191e),
    roughness: 0.48,
    metalness: 0.45,
  });

  private readonly wireMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x121418),
    roughness: 0.55,
    metalness: 0.65,
  });

  constructor(gates: readonly RaceGate[]) {
    this.group.name = 'RaceCourseVisuals';
    this.group.add(this.gatesRoot);
    this.setGates(gates);

    // 1. Floating Holographic Directional Chevron guiding your sightline to the active gate
    this.chevronMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 1.38, 0.22),
      transparent: true,
      opacity: 0.7,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const chevShape = new THREE.Shape();
    chevShape.moveTo(0, 0.08);
    chevShape.lineTo(0.09, -0.05);
    chevShape.lineTo(0.052, -0.05);
    chevShape.lineTo(0, 0.024);
    chevShape.lineTo(-0.052, -0.05);
    chevShape.lineTo(-0.09, -0.05);
    chevShape.closePath();
    const chevGeo = new THREE.ShapeGeometry(chevShape);
    chevGeo.rotateX(-Math.PI * 0.5);
    const chev1 = new THREE.Mesh(chevGeo, this.chevronMat);
    const chev2 = new THREE.Mesh(chevGeo, this.chevronMat);
    chev2.position.set(0, 0, 0.105);
    chev2.scale.setScalar(0.72);
    this.chevronGroup.add(chev1, chev2);
    this.chevronGroup.renderOrder = 6;
    this.group.add(this.chevronGroup);

    // 2. Glowing Translucent 65mm Ghost Rival Tiny-Whoop Drone
    this.buildGhostDrone();
    this.group.add(this.ghostGroup);

    // 3. Aerodynamic 3D Translucent Cyan/Gold Cross-Ribbon Flight Trail behind Ghost Drone!
    for (let i = 0; i < this.TRAIL_LEN; i++) {
      this.trailPoints.push(new THREE.Vector3());
      this.trailRights.push(new THREE.Vector3(1, 0, 0));
      this.trailUps.push(new THREE.Vector3(0, 1, 0));
    }
    // 2 orthogonal ribbons (horizontal wing strip + vertical dorsal strip) = TRAIL_LEN * 4 verts
    this.ribbonPos = new Float32Array(this.TRAIL_LEN * 4 * 3);
    const uvs = new Float32Array(this.TRAIL_LEN * 4 * 2);
    const indices: number[] = [];
    for (let plane = 0; plane < 2; plane++) {
      const vOff = plane * this.TRAIL_LEN * 2;
      for (let i = 0; i < this.TRAIL_LEN; i++) {
        const u = i / (this.TRAIL_LEN - 1);
        const uvBase = (vOff + i * 2) * 2;
        uvs[uvBase + 0] = u;
        uvs[uvBase + 1] = 0;
        uvs[uvBase + 2] = u;
        uvs[uvBase + 3] = 1;
        if (i < this.TRAIL_LEN - 1) {
          const a = vOff + i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, b, c, b, d, c);
        }
      }
    }
    this.ribbonGeo = new THREE.BufferGeometry();
    this.ribbonGeo.setAttribute('position', new THREE.BufferAttribute(this.ribbonPos, 3));
    this.ribbonGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.ribbonGeo.setIndex(indices);

    const ribbonMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float along = pow(1.0 - vUv.x, 1.35);
          float across = sin(vUv.y * 3.14159265);
          float core = pow(across, 1.3);
          vec3 colGold = vec3(2.8, 1.75, 0.42);
          vec3 colCyan = vec3(0.24, 2.25, 2.95);
          vec3 col = mix(colGold, colCyan, smoothstep(0.06, 0.45, vUv.x));
          float wave = 0.85 + 0.15 * sin(vUv.x * 26.0 - uTime * 16.0);
          float alpha = along * (0.25 + 0.75 * core) * wave * 0.72;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
    });

    this.ribbonMesh = new THREE.Mesh(this.ribbonGeo, ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.ribbonMesh.renderOrder = 5;
    this.group.add(this.ribbonMesh);
  }

  /** Rebuild physical gate meshes cleanly when switching between Track 1 (Grand Loft) and Track 2 (Micro Slalom) */
  setGates(gates: readonly RaceGate[]): void {
    // Dispose old gates
    while (this.gatesRoot.children.length > 0) {
      const child = this.gatesRoot.children[0];
      this.gatesRoot.remove(child);
    }
    for (const gv of this.gateVisuals) {
      gv.tubeMat.dispose();
      gv.ledDotMat.dispose();
      gv.haloMat.dispose();
      gv.badgeMat.map?.dispose();
      gv.badgeMat.dispose();
    }
    this.gateVisuals = [];

    for (const g of gates) {
      const gv = this.buildGateMesh(g);
      this.gateVisuals.push(gv);
      this.gatesRoot.add(gv.group);
    }
    this.resetGhostTrail();
  }

  private findAnchorFloorY(pos: Vec3Tuple): number {
    // Support shelves/mezzanine deck surfaces accurately so arch gates sit physically flush!
    const [x, y, z] = pos;
    // Open oak shelf arch base is at X ~ -0.30, Z ~ -0.55, top = 0.84m
    if (Math.abs(x - -0.3) < 0.45 && Math.abs(z - -0.55) < 1.2 && y > 0.8) {
      return 0.84;
    }
    // Mezzanine upper gallery deck is at X >= 3.30, deck top = 1.94m
    if (x >= 3.25 && y > 1.9) {
      return 1.94;
    }
    return 0.0;
  }

  private buildGateMesh(gate: RaceGate): GateVisual {
    const grp = new THREE.Group();
    grp.position.set(...gate.position);

    // Orient gate so its local +Z aligns with gate.normal
    const n = new THREE.Vector3(...gate.normal).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    grp.quaternion.copy(q);

    // Dark anodized carbon/graphite base material so inactive gates never look like glowing white clutter!
    const tubeMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x1f242c),
      emissive: this.colIdle.clone(),
      emissiveIntensity: 0.1,
      roughness: 0.36,
      metalness: 0.42,
      transparent: true,
      opacity: 0.72,
    });

    const ledDotMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.55, 0.38, 0.16),
      transparent: true,
      opacity: 0.65,
    });

    const haloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.0, 0.62, 0.14),
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const hw = gate.halfWidth;
    const hh = gate.halfHeight;
    const tubeR = 0.015;
    let pulseCurve: THREE.Curve<THREE.Vector3>;

    if (gate.shape === 'ring') {
      const r = (hw + hh) * 0.5;
      const torus = new THREE.Mesh(new THREE.TorusGeometry(r, tubeR, 12, 42), tubeMat);
      grp.add(torus);

      // Inner soft translucent air-glow rim (only lit when active/next)
      const halo = new THREE.Mesh(new THREE.RingGeometry(r - 0.075, r - 0.012, 36), haloMat);
      grp.add(halo);

      // Tiny standby LED nodes around the dark carbon ring
      const dotGeo = new THREE.SphereGeometry(0.01, 6, 6);
      const ringPts: THREE.Vector3[] = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        ringPts.push(new THREE.Vector3(px, py, 0));
        if (i % 2 === 0) {
          const dot = new THREE.Mesh(dotGeo, ledDotMat);
          dot.position.set(px, py, tubeR * 0.85);
          grp.add(dot);
        }
      }
      pulseCurve = new THREE.CatmullRomCurve3(ringPts, true);

      // PHYSICAL CEILING SUSPENSION WIRES (so aerial hoops NEVER magically levitate!)
      // Attach two thin matte-black tension wires from upper-left & upper-right crown straight up to loft ceiling!
      const ceilingWorldY = LOFT_CEILING_Y;
      const anchorAng = 0.55; // ~31 degrees off top vertical
      for (const side of [-1, 1]) {
        const lx = side * Math.sin(anchorAng) * r;
        const ly = Math.cos(anchorAng) * r;
        const crownWorldY = gate.position[1] + ly;
        const wireLen = Math.max(0.08, ceilingWorldY - crownWorldY);

        const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.0026, 0.0026, wireLen, 6), this.wireMat);
        wire.position.set(lx, ly + wireLen * 0.5, 0);
        grp.add(wire);

        // Tiny anodized carbon clamping collar where wire meets ring
        const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.024, 10), this.carbonBaseMat);
        collar.rotation.z = side * anchorAng;
        collar.position.set(lx, ly, 0);
        grp.add(collar);
      }
    } else {
      // Physically grounded carbon/LED Arch Gate with weighted matte-black floor/shelf feet!
      const anchorY = this.findAnchorFloorY(gate.position);
      const localBottomY = Math.min(-hh, anchorY - gate.position[1]);
      const cornerR = Math.min(hw * 0.34, hh * 0.42);
      const segs = 8;

      const pts: THREE.Vector3[] = [];
      pts.push(new THREE.Vector3(-hw, localBottomY + 0.012, 0));
      pts.push(new THREE.Vector3(-hw, hh - cornerR, 0));
      for (let i = 1; i <= segs; i++) {
        const a = Math.PI - (i / segs) * (Math.PI * 0.5);
        pts.push(new THREE.Vector3(-hw + cornerR + Math.cos(a) * cornerR, hh - cornerR + Math.sin(a) * cornerR, 0));
      }
      for (let i = 0; i <= segs; i++) {
        const a = Math.PI * 0.5 - (i / segs) * (Math.PI * 0.5);
        pts.push(new THREE.Vector3(hw - cornerR + Math.cos(a) * cornerR, hh - cornerR + Math.sin(a) * cornerR, 0));
      }
      pts.push(new THREE.Vector3(hw, localBottomY + 0.012, 0));

      pulseCurve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.12);
      const tubeGeo = new THREE.TubeGeometry(pulseCurve, 38, tubeR, 10, false);
      const archMesh = new THREE.Mesh(tubeGeo, tubeMat);
      grp.add(archMesh);

      // Tiny standby LED beads along arch
      const dotGeo = new THREE.SphereGeometry(0.01, 6, 6);
      for (let i = 1; i <= 7; i++) {
        const pt = pulseCurve.getPoint(i / 8);
        const dot = new THREE.Mesh(dotGeo, ledDotMat);
        dot.position.set(pt.x, pt.y, tubeR * 0.85);
        grp.add(dot);
      }

      // Sleek matte-black weighted rubber/carbon race bases planted flush on floor/shelf/mezzanine!
      const footGeo = new THREE.BoxGeometry(0.095, 0.024, 0.135);
      const socketGeo = new THREE.CylinderGeometry(0.022, 0.026, 0.032, 10);
      for (const side of [-1, 1]) {
        const foot = new THREE.Mesh(footGeo, this.carbonBaseMat);
        foot.position.set(side * hw, localBottomY + 0.012, 0);
        const sock = new THREE.Mesh(socketGeo, this.carbonBaseMat);
        sock.position.set(side * hw, localBottomY + 0.028, 0);
        grp.add(foot, sock);
      }

      const halo = new THREE.Mesh(new THREE.PlaneGeometry(hw * 1.9, hh * 1.9), haloMat);
      grp.add(halo);
    }

    // 4 Animated Chasing HDR Light Pulse Beads (visible on Active & Next gates!)
    const pulseBeads: THREE.Mesh[] = [];
    const beadGeo = new THREE.SphereGeometry(0.024, 8, 8);
    for (let i = 0; i < 4; i++) {
      const beadMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(3.4, 2.1, 0.55),
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const bead = new THREE.Mesh(beadGeo, beadMat);
      bead.visible = false;
      grp.add(bead);
      pulseBeads.push(bead);
    }

    // Compact Floating Gate Number Plate (`01`..`12`) above Active Gate crown!
    const numStr = String(gate.index + 1).padStart(2, '0');
    const badgeMat = new THREE.SpriteMaterial({
      map: makeGateNumberTexture(numStr),
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    });
    const badgeSprite = new THREE.Sprite(badgeMat);
    badgeSprite.scale.set(0.28, 0.14, 1);
    badgeSprite.position.set(0, hh + 0.12, 0);
    badgeSprite.visible = false;
    grp.add(badgeSprite);

    return {
      group: grp,
      tubeMat,
      ledDotMat,
      haloMat,
      pulseBeads,
      pulseCurve,
      badgeSprite,
      badgeMat,
      flash: 0,
      gate,
    };
  }

  private buildGhostDrone(): void {
    this.ghostGroup.name = 'GhostTinyWhoop';
    const frameMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.32, 2.35, 3.0),
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.8, 1.9, 0.5),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const propMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.6, 2.5, 3.2),
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.02, 10, 8), coreMat);
    canopy.scale.set(1.0, 0.72, 1.35);
    canopy.position.set(0, 0.008, -0.004);
    this.ghostGroup.add(canopy);

    const ductGeo = new THREE.TorusGeometry(0.024, 0.0036, 8, 18);
    ductGeo.rotateX(Math.PI * 0.5);
    const propGeo = new THREE.CircleGeometry(0.021, 14);
    propGeo.rotateX(-Math.PI * 0.5);

    const offsets: Vec3Tuple[] = [
      [-0.028, 0, -0.028],
      [0.028, 0, -0.028],
      [-0.028, 0, 0.028],
      [0.028, 0, 0.028],
    ];
    for (const [ox, oy, oz] of offsets) {
      const duct = new THREE.Mesh(ductGeo, frameMat);
      duct.position.set(ox, oy, oz);
      this.ghostGroup.add(duct);

      const prop = new THREE.Mesh(propGeo, propMat);
      prop.position.set(ox, oy + 0.002, oz);
      this.ghostProps.push(prop);
      this.ghostGroup.add(prop);
    }
  }

  triggerGatePassFlash(gateIndex: number): void {
    const gv = this.gateVisuals[gateIndex];
    if (gv) gv.flash = 1.0;
  }

  resetGhostTrail(): void {
    this.trailInit = false;
  }

  /** Pre-seed the aerodynamic ghost ribbon trail along recent past positions (for instant visual richness on QA / lap start!) */
  seedGhostTrail(samples: ReadonlyArray<{ pos: Vec3Tuple; quat: QuatTuple }>): void {
    if (samples.length === 0) return;
    const q = new THREE.Quaternion();
    const r = new THREE.Vector3();
    const u = new THREE.Vector3();
    for (let i = 0; i < this.TRAIL_LEN; i++) {
      const idx = Math.min(samples.length - 1, Math.floor((i / (this.TRAIL_LEN - 1)) * (samples.length - 1)));
      const s = samples[idx];
      this.trailPoints[i].set(...s.pos);
      q.set(...s.quat);
      r.set(1, 0, 0).applyQuaternion(q).normalize();
      u.set(0, 1, 0).applyQuaternion(q).normalize();
      this.trailRights[i].copy(r);
      this.trailUps[i].copy(u);
    }
    this.trailInit = true;
    this.rebuildRibbonGeometry();
  }

  private rebuildRibbonGeometry(): void {
    const planeStride = this.TRAIL_LEN * 6;
    for (let i = 0; i < this.TRAIL_LEN; i++) {
      const frac = i / (this.TRAIL_LEN - 1);
      const halfW = (1.0 - frac * 0.85) * 0.068;
      const p = this.trailPoints[i];
      const rt = this.trailRights[i];
      const up = this.trailUps[i];

      // Horizontal wing ribbon
      const i0 = i * 6;
      this.ribbonPos[i0 + 0] = p.x - rt.x * halfW;
      this.ribbonPos[i0 + 1] = p.y - rt.y * halfW;
      this.ribbonPos[i0 + 2] = p.z - rt.z * halfW;
      this.ribbonPos[i0 + 3] = p.x + rt.x * halfW;
      this.ribbonPos[i0 + 4] = p.y + rt.y * halfW;
      this.ribbonPos[i0 + 5] = p.z + rt.z * halfW;

      // Vertical dorsal ribbon (guarantees lush 3D slipstream even when viewed side-on or head-on!)
      const i1 = planeStride + i * 6;
      const halfH = halfW * 0.82;
      this.ribbonPos[i1 + 0] = p.x - up.x * halfH;
      this.ribbonPos[i1 + 1] = p.y - up.y * halfH;
      this.ribbonPos[i1 + 2] = p.z - up.z * halfH;
      this.ribbonPos[i1 + 3] = p.x + up.x * halfH;
      this.ribbonPos[i1 + 4] = p.y + up.y * halfH;
      this.ribbonPos[i1 + 5] = p.z + up.z * halfH;
    }
    (this.ribbonGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  update(params: {
    time: number;
    dt: number;
    activeGateIndex: number;
    showGates: boolean;
    isTitle?: boolean;
    dronePos: Vec3Tuple;
    droneQuat: QuatTuple;
    ghostPos?: Vec3Tuple;
    ghostQuat?: QuatTuple;
    showGhost: boolean;
  }): void {
    const { time, dt, activeGateIndex, showGates, isTitle = false, dronePos, droneQuat, ghostPos, ghostQuat, showGhost } =
      params;
    const n = this.gateVisuals.length;
    const pulse = 0.88 + 0.12 * Math.sin(time * 6.5);

    for (let i = 0; i < n; i++) {
      const gv = this.gateVisuals[i];
      gv.group.visible = showGates;
      if (!showGates) continue;

      if (gv.flash > 0) {
        gv.flash = Math.max(0, gv.flash - dt * 2.8);
      }

      const isActive = i === activeGateIndex % n;
      const isNext = i === (activeGateIndex + 1) % n;

      if (gv.flash > 0.01) {
        gv.tubeMat.color.setHex(0xd6ffe8);
        gv.tubeMat.emissive.copy(this.colPass);
        gv.tubeMat.emissiveIntensity = 1.4 + gv.flash * 2.2;
        gv.tubeMat.opacity = 0.96;
        gv.haloMat.color.setRGB(0.25, 1.0, 0.55);
        gv.haloMat.opacity = gv.flash * 0.22;
        gv.ledDotMat.color.setRGB(0.5, 3.0, 1.3);
        gv.badgeSprite.visible = false;
        for (const b of gv.pulseBeads) b.visible = false;
      } else if (isActive) {
        gv.tubeMat.color.setHex(0xffe6bd);
        gv.tubeMat.emissive.copy(this.colActive);
        gv.tubeMat.emissiveIntensity = (isTitle ? 1.02 : 1.25) * pulse;
        gv.tubeMat.opacity = 0.96;
        gv.haloMat.color.setRGB(1.0, 0.62, 0.14);
        gv.haloMat.opacity = (isTitle ? 0.035 : 0.055) + 0.02 * Math.sin(time * 5.2);
        gv.ledDotMat.color.setRGB(3.2, 1.9, 0.45);
        gv.ledDotMat.opacity = 0.95;
        gv.badgeSprite.visible = !isTitle;

        // Animated chasing warm amber-gold light pulses zipping around the active gate!
        for (let bi = 0; bi < gv.pulseBeads.length; bi++) {
          const bead = gv.pulseBeads[bi];
          bead.visible = true;
          const u = ((time * 0.62 + bi / gv.pulseBeads.length) % 1 + 1) % 1;
          const pt = gv.pulseCurve.getPointAt(u);
          bead.position.copy(pt);
          (bead.material as THREE.MeshBasicMaterial).color.setRGB(3.6, 2.2, 0.55);
        }
      } else if (isNext) {
        gv.tubeMat.color.setHex(0xb8f3ff);
        gv.tubeMat.emissive.copy(this.colNext);
        gv.tubeMat.emissiveIntensity = isTitle ? 0.62 : 0.78;
        gv.tubeMat.opacity = 0.86;
        gv.haloMat.color.setRGB(0.18, 0.88, 1.0);
        gv.haloMat.opacity = 0.022;
        gv.ledDotMat.color.setRGB(0.45, 2.4, 3.0);
        gv.ledDotMat.opacity = 0.88;
        gv.badgeSprite.visible = false;

        // Single calm cyan tracer pulse on the upcoming preview gate
        for (let bi = 0; bi < gv.pulseBeads.length; bi++) {
          const bead = gv.pulseBeads[bi];
          bead.visible = bi < 2;
          if (bead.visible) {
            const u = ((time * 0.38 + bi * 0.5) % 1 + 1) % 1;
            bead.position.copy(gv.pulseCurve.getPointAt(u));
            (bead.material as THREE.MeshBasicMaterial).color.setRGB(0.45, 2.5, 3.2);
          }
        }
      } else {
        // Dark anodized carbon frame with tiny dim standby LED dots (ZERO bright white clutter!)
        gv.tubeMat.color.setHex(0x1b1f26);
        gv.tubeMat.emissive.copy(this.colIdle);
        gv.tubeMat.emissiveIntensity = isTitle ? 0.03 : 0.07;
        gv.tubeMat.opacity = isTitle ? 0.28 : 0.62;
        gv.haloMat.opacity = 0.0;
        gv.ledDotMat.color.setRGB(0.42, 0.26, 0.1);
        gv.ledDotMat.opacity = isTitle ? 0.25 : 0.52;
        gv.badgeSprite.visible = false;
        for (const b of gv.pulseBeads) b.visible = false;
      }
    }

    // Update Floating Holographic Guiding Chevron (hidden on Title beauty camera)
    if (showGates && !isTitle && n > 0) {
      const activeGate = this.gateVisuals[activeGateIndex % n].gate;
      const dp = new THREE.Vector3(...dronePos);
      const gp = new THREE.Vector3(...activeGate.position);
      const toGate = gp.clone().sub(dp);
      const distToGate = toGate.length();

      if (distToGate > 1.35) {
        this.chevronGroup.visible = true;
        const dq = new THREE.Quaternion(...droneQuat);
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(dq);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(dq);
        const anchor = dp.clone().addScaledVector(fwd, 1.05).addScaledVector(up, 0.25);
        this.chevronGroup.position.copy(anchor);
        this.chevronGroup.lookAt(gp);
        const align = fwd.dot(toGate.clone().normalize());
        const needGuide = THREE.MathUtils.clamp(1.15 - align * 0.65, 0.28, 0.85);
        this.chevronMat.opacity = needGuide * (0.82 + 0.18 * Math.sin(time * 7.5));
      } else {
        this.chevronGroup.visible = false;
      }
    } else {
      this.chevronGroup.visible = false;
    }

    // Update Ghost Rival Tiny-Whoop Drone & 3D Aerodynamic Ribbon Trail
    const ghostActive = showGhost && Boolean(ghostPos) && Boolean(ghostQuat);
    this.ghostGroup.visible = ghostActive;
    this.ribbonMesh.visible = ghostActive;
    (this.ribbonMesh.material as THREE.ShaderMaterial).uniforms.uTime.value = time;

    if (ghostActive && ghostPos && ghostQuat) {
      this.ghostGroup.position.set(...ghostPos);
      this.ghostGroup.quaternion.set(...ghostQuat);
      for (let i = 0; i < this.ghostProps.length; i++) {
        this.ghostProps[i].rotation.y += dt * (i % 2 === 0 ? 52 : -52);
      }

      const rightVec = new THREE.Vector3(1, 0, 0).applyQuaternion(this.ghostGroup.quaternion).normalize();
      const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(this.ghostGroup.quaternion).normalize();
      if (!this.trailInit) {
        for (let i = 0; i < this.TRAIL_LEN; i++) {
          this.trailPoints[i].set(...ghostPos);
          this.trailRights[i].copy(rightVec);
          this.trailUps[i].copy(upVec);
        }
        this.trailInit = true;
        this.rebuildRibbonGeometry();
      } else {
        const head = this.trailPoints[0];
        const moveSq =
          (ghostPos[0] - head.x) ** 2 + (ghostPos[1] - head.y) ** 2 + (ghostPos[2] - head.z) ** 2;
        if (moveSq > 0.00015) {
          for (let i = this.TRAIL_LEN - 1; i > 0; i--) {
            this.trailPoints[i].copy(this.trailPoints[i - 1]);
            this.trailRights[i].copy(this.trailRights[i - 1]);
            this.trailUps[i].copy(this.trailUps[i - 1]);
          }
          this.trailPoints[0].set(...ghostPos);
          this.trailRights[0].copy(rightVec);
          this.trailUps[0].copy(upVec);
          this.rebuildRibbonGeometry();
        }
      }
    }
  }
}
