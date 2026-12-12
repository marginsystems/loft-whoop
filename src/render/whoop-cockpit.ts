import * as THREE from 'three';

/**
 * Tactile 3D Foreground 65mm Dark-Frosted Polycarbonate Ducted Prop-Guard Rims &
 * Spinning Iridescent Motion-Blurred Prop Discs tucked ~15% lower and wider into the
 * far bottom corners of the 116-degree FPV camera viewport (authentic Meteor65/Mobula6 framing, toggle with G!).
 */
export class WhoopCockpitView {
  readonly group = new THREE.Group();
  private readonly leftProp: THREE.Mesh;
  private readonly rightProp: THREE.Mesh;
  private readonly fcLed: THREE.Mesh;
  private readonly leftLed: THREE.Mesh;
  private readonly rightLed: THREE.Mesh;
  private readonly basePos = new THREE.Vector3(0, -0.104, -0.102);
  private rattle = 0;

  constructor() {
    this.group.name = 'WhoopCockpitView';
    this.group.position.copy(this.basePos);
    // Crisp 25-degree upturned FPV lens framing: only sleek curved top-front crescents peek into bottom corners!
    this.group.rotation.x = 0.45;

    // Semi-translucent dark-frosted smoky polycarbonate ducts (Meteor65 Pro / Mobula6 aesthetic!)
    const ductMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0x232932),
      roughness: 0.28,
      metalness: 0.14,
      transparent: true,
      opacity: 0.56,
      reflectivity: 0.92,
      clearcoat: 0.6,
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.45,
    });

    const rimEdgeMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0x4a5564),
      roughness: 0.18,
      metalness: 0.28,
      transparent: true,
      opacity: 0.68,
      envMapIntensity: 1.65,
    });

    const strutMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x14171c),
      roughness: 0.42,
      metalness: 0.35,
    });

    // Subtle spinning iridescent polycarbonate prop-blur disc
    const propDiscMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uSpin: { value: 0 },
        uThrottle: { value: 0.35 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uSpin;
        uniform float uThrottle;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0 || r < 0.16) discard;
          float a = atan(p.y, p.x) + uSpin;
          float blades = 0.38 + 0.62 * pow(abs(cos(a * 1.5)), 2.4);
          float ringFade = smoothstep(1.0, 0.78, r) * smoothstep(0.16, 0.30, r);
          // Subtle iridescent cyan/gold sheen at prop tips catching the loft sunlight!
          vec3 irid = mix(vec3(0.35, 0.85, 0.98), vec3(1.0, 0.78, 0.38), 0.5 + 0.5 * sin(a * 2.0 + r * 4.0));
          vec3 col = mix(vec3(0.42, 0.52, 0.62), irid, smoothstep(0.45, 0.95, r) * 0.65);
          float alpha = ringFade * blades * (0.12 + uThrottle * 0.19);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const buildFrontDuct = (side: -1 | 1) => {
      const sub = new THREE.Group();
      sub.position.set(side * 0.102, 0.0, 0.0);
      sub.scale.setScalar(0.84);

      const wall = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.035, 0.015, 28, 1, true), ductMat);
      const topRim = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.0023, 8, 28), rimEdgeMat);
      topRim.rotation.x = Math.PI * 0.5;
      topRim.position.y = 0.0072;

      const s1 = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.0022, 0.0036), strutMat);
      s1.position.y = -0.004;
      const s2 = new THREE.Mesh(new THREE.BoxGeometry(0.0036, 0.0022, 0.068), strutMat);
      s2.position.y = -0.004;

      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.0058, 0.0058, 0.0085, 12), strutMat);
      hub.position.y = -0.001;

      const prop = new THREE.Mesh(new THREE.PlaneGeometry(0.066, 0.066), propDiscMat.clone());
      prop.rotation.x = -Math.PI * 0.5;
      prop.position.y = 0.0026;

      // Tiny inner-duct micro nav/FC status LED glint (amber left / emerald-green right)
      const ledMat = new THREE.MeshBasicMaterial({
        color: side < 0 ? new THREE.Color(2.6, 1.35, 0.25) : new THREE.Color(0.35, 2.6, 1.25),
      });
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.0022, 8, 8), ledMat);
      led.position.set(-side * 0.031, 0.0062, 0.014);

      sub.add(wall, topRim, s1, s2, hub, prop, led);
      return { sub, prop, led };
    };

    const left = buildFrontDuct(-1);
    const right = buildFrontDuct(1);
    this.leftProp = left.prop;
    this.rightProp = right.prop;
    this.leftLed = left.led;
    this.rightLed = right.led;

    // Subtle tiny green/amber Flight Controller status glint on lower-center canopy bridge
    const fcMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.38, 2.8, 1.15) });
    this.fcLed = new THREE.Mesh(new THREE.SphereGeometry(0.0018, 6, 6), fcMat);
    this.fcLed.position.set(0.0, 0.004, 0.018);

    this.group.add(left.sub, right.sub, this.fcLed);
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = false;
        o.receiveShadow = false;
      }
    });
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  triggerBump(strength: number): void {
    this.rattle = Math.min(1, this.rattle + strength * 0.85);
  }

  update(time: number, dt: number, motors: [number, number, number, number], throttle: number): void {
    if (!this.group.visible) return;

    this.rattle = Math.max(0, this.rattle - dt * 4.5);

    const lMat = this.leftProp.material as THREE.ShaderMaterial;
    const rMat = this.rightProp.material as THREE.ShaderMaterial;
    lMat.uniforms.uSpin.value += dt * (30 + motors[0] * 98);
    lMat.uniforms.uThrottle.value = motors[0];
    rMat.uniforms.uSpin.value -= dt * (30 + motors[1] * 98);
    rMat.uniforms.uThrottle.value = motors[1];

    const vib = 0.00032 * throttle + 0.0036 * this.rattle;
    const jx = Math.sin(time * 95.0) * vib;
    const jy = Math.cos(time * 112.0) * vib - throttle * 0.0026;
    const jz = throttle * 0.0032;
    this.group.position.set(this.basePos.x + jx, this.basePos.y + jy, this.basePos.z + jz);
    this.group.rotation.z = (motors[1] - motors[0]) * 0.085 + Math.sin(time * 74.0) * this.rattle * 0.065;

    const pulse = 0.8 + 0.2 * Math.sin(time * 9.0);
    this.leftLed.scale.setScalar(pulse);
    this.rightLed.scale.setScalar(pulse);
    this.fcLed.scale.setScalar(0.75 + 0.35 * Math.sin(time * 14.0));
  }
}
