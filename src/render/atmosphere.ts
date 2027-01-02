import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { REMIX } from '../remix.config.ts';
import type { LoftManifest, Vec3Tuple } from '../types.ts';

/**
 * Warm Golden-Hour European / Parisian Atmospheric Sky Dome:
 * - Rich cornflower-cobalt zenith -> luminous apricot-gold mid-sky -> glowing sunlit horizon
 * - Procedural layered distant Parisian mansard rooftop silhouettes, classic stone chimneys,
 *   attic dormers & a subtle cathedral dome bathed in warm golden atmospheric haze!
 */
export function createGoldenSkyDome(sunDir: THREE.Vector3): THREE.Mesh {
  const geo = new THREE.SphereGeometry(42, 48, 28);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      varying vec3 vDir;

      float hash11(float p) {
        p = fract(p * 0.1031);
        p *= p + 33.33;
        p *= p + p;
        return fract(p);
      }

      // Procedural Parisian Haussmann mansard skyline profile along azimuth angle
      float skylineHeight(float az, float freq, float seed) {
        float cell = floor(az * freq);
        float f = fract(az * freq);
        float hBase = 0.032 + 0.072 * hash11(cell + seed);
        // Classic sloped zinc mansard roof edges
        float mansard = smoothstep(0.0, 0.12, f) * (1.0 - smoothstep(0.88, 1.0, f));
        float roofH = hBase * (0.76 + 0.24 * mansard);
        // Iconic narrow Parisian stone chimney pots rising along select rooflines
        float hasChimney = step(0.56, hash11(cell * 3.17 + seed + 7.0));
        float chimPos = 0.22 + 0.56 * hash11(cell * 5.31 + seed);
        float chim = hasChimney * smoothstep(0.07, 0.04, abs(f - chimPos)) * 0.028;
        // Occasional gentle architectural cupola / cathedral dome in distance
        float hasDome = step(0.91, hash11(cell * 7.91 + seed + 2.0));
        float dome = hasDome * sqrt(max(0.0, 1.0 - pow((f - 0.5) * 2.8, 2.0))) * 0.055;
        return roofH + chim + dome;
      }

      void main() {
        vec3 d = normalize(vDir);
        float az = atan(d.x, d.z); // 0 = straight out South French windows (+Z)!

        // 1. Luminous Golden-Hour Sky Gradient (deep Parisian blue zenith -> warm amber-apricot sunset horizon!)
        vec3 zenith  = vec3(0.20, 0.44, 0.96) * 1.15;
        vec3 midSky  = vec3(0.98, 0.72, 0.48) * 1.12;
        vec3 horizon = vec3(1.82, 1.04, 0.44) * 1.16;
        vec3 ground  = vec3(0.45, 0.34, 0.26) * 0.72;

        float upT = clamp(d.y, 0.0, 1.0);
        vec3 sky = mix(horizon, midSky, smoothstep(0.0, 0.20, upT));
        sky = mix(sky, zenith, pow(smoothstep(0.10, 0.65, upT), 0.72));
        if (d.y < 0.0) {
          sky = mix(horizon, ground, pow(clamp(-d.y, 0.0, 1.0), 0.42));
        }

        // Subtle wispy sunlit afternoon cirrus clouds high above rooftops
        float cloudBand = smoothstep(0.06, 0.28, d.y) * (1.0 - smoothstep(0.38, 0.72, d.y));
        float wisp = sin(az * 7.0 + d.y * 16.0) * cos(az * 13.0 - d.y * 9.0);
        sky += vec3(1.25, 0.84, 0.48) * cloudBand * smoothstep(0.22, 0.90, wisp) * 0.26;

        // Radiant Golden Afternoon Sun Bloom & Disc
        float sunCos = max(dot(d, uSunDir), 0.0);
        sky += vec3(1.25, 0.80, 0.38) * pow(sunCos, 6.0) * 0.52;
        sky += vec3(1.40, 0.94, 0.52) * pow(sunCos, 24.0) * 0.90;
        sky += vec3(1.65, 1.38, 0.98) * pow(sunCos, 240.0) * 3.0;

        // 2. Distant Sunlit Parisian Rooftop Silhouettes (2 depth layers bathed in warm golden haze!)
        float elev = d.y + 0.055;

        // Far hazy silhouette layer
        float farH = skylineHeight(az + 0.35, 6.5, 11.4) + 0.032;
        float farMask = 1.0 - smoothstep(farH - 0.004, farH + 0.004, elev);
        vec3 farCityCol = mix(vec3(0.76, 0.50, 0.38), vec3(1.10, 0.72, 0.46), pow(sunCos, 3.0)) * 0.82;
        sky = mix(sky, farCityCol, farMask * 0.78);

        // Closer warm zinc/terracotta Parisian mansard roofline layer with golden backlit rim edge
        float nearH = skylineHeight(az - 0.12, 4.2, 37.9);
        float nearMask = 1.0 - smoothstep(nearH - 0.003, nearH + 0.003, elev);
        float rimGlow = smoothstep(nearH - 0.011, nearH, elev) * nearMask;
        vec3 nearCityCol = mix(vec3(0.32, 0.24, 0.22), vec3(0.62, 0.42, 0.30), clamp((elev + 0.04) * 5.0, 0.0, 1.0));
        nearCityCol += vec3(1.35, 0.86, 0.42) * rimGlow * (0.55 + 0.55 * pow(sunCos, 2.0));
        vec3 hazyNear = mix(nearCityCol, horizon * 0.78, 0.18);
        sky = mix(sky, hazyNear, nearMask * 0.94);

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'GoldenSkyDome';
  return mesh;
}

export interface LoftAtmosphere {
  group: THREE.Group;
  spawnBumpParticles: (point: Vec3Tuple, normal: Vec3Tuple, intensity: number) => void;
  update: (time: number, dt: number, dronePos?: Vec3Tuple, droneDownwash?: number) => void;
  dispose: () => void;
}

/**
 * Rich Volumetric Window Sunbeam Shafts across all 3 tall French windows +
 * 680 Drifting Sunlit Dust Motes that physically swirl in your Tiny-Whoop's prop-wash vortex +
 * Tactile duct-guard bump dust/spark burst pool!
 */
export function createLoftAtmosphere(manifest: LoftManifest, pixelRatio: number): LoftAtmosphere {
  const group = new THREE.Group();
  group.name = 'LoftAtmosphere';

  const sunDir = new THREE.Vector3(...manifest.sun.direction).normalize();
  const beamDir = sunDir.clone().negate();

  // 1. Dual-Layer Volumetric Window Sunbeam Light Shafts (crepuscular rays angling across the loft!)
  const makeShaftMat = (opacity: number, rayFreq: number) =>
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(...REMIX.look.sunbeamColor) },
        uOpacity: { value: opacity },
        uRayFreq: { value: rayFreq },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vNormalW = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uRayFreq;
        varying vec2 vUv;
        varying vec3 vNormalW;
        varying vec3 vWorldPos;

        void main() {
          float along = smoothstep(0.0, 0.06, vUv.y) * pow(1.0 - vUv.y, 1.55);
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float facing = pow(abs(dot(normalize(vNormalW), viewDir)), 1.45);
          // Subtle mullion-cast crepuscular ray modulation + slow drifting warm air
          float streaks = 0.72 + 0.28 * sin(vUv.x * 6.28318 * uRayFreq + 0.8);
          float wisp = 0.88 + 0.12 * sin(vWorldPos.x * 2.1 + uTime * 0.24) * cos(vWorldPos.y * 1.9 - uTime * 0.18);
          float camDist = length(cameraPosition - vWorldPos);
          float nearFade = smoothstep(0.22, 0.90, camDist);
          float alpha = along * facing * streaks * wisp * nearFade * uOpacity;
          gl_FragColor = vec4(uColor * alpha * 1.45, alpha);
        }
      `,
    });

  const outerShaftMat = makeShaftMat(0.056, 3.0);
  const innerShaftMat = makeShaftMat(0.044, 6.0);
  const outerParts: THREE.BufferGeometry[] = [];
  const innerParts: THREE.BufferGeometry[] = [];
  const downAxis = new THREE.Vector3(0, -1, 0);
  const shaftQuat = new THREE.Quaternion().setFromUnitVectors(downAxis, beamDir);
  const shaftPos = new THREE.Vector3();
  const shaftScale = new THREE.Vector3();
  const shaftMatrix = new THREE.Matrix4();
  const shaftMat3 = new THREE.Matrix3();
  const tmpNormal = new THREE.Vector3();

  for (const wf of manifest.windowFrames) {
    shaftPos.set(...wf.center).addScaledVector(beamDir, 0.10);
    shaftScale.set(1.0, 1.0, (wf.height * 0.88) / Math.max(0.5, wf.width));
    shaftMatrix.compose(shaftPos, shaftQuat, shaftScale);
    shaftMat3.setFromMatrix4(shaftMatrix);

    for (const [parts, scaleW, length] of [
      [outerParts, 0.48, 7.4] as const,
      [innerParts, 0.30, 6.2] as const,
    ]) {
      const geom = new THREE.CylinderGeometry(wf.width * scaleW, wf.width * (scaleW * 1.52), length, 18, 1, true);
      geom.translate(0, -length * 0.5, 0);
      const uvAttr = geom.attributes.uv;
      for (let i = 0; i < uvAttr.count; i++) {
        uvAttr.setY(i, 1.0 - uvAttr.getY(i));
      }
      // Match the vertex shader's `normalize(mat3(modelMatrix) * normal)` before merging at identity transform.
      const rawNormals = geom.attributes.normal.clone();
      geom.applyMatrix4(shaftMatrix);
      const normalAttr = geom.attributes.normal;
      for (let i = 0; i < normalAttr.count; i++) {
        tmpNormal.fromBufferAttribute(rawNormals, i).applyMatrix3(shaftMat3).normalize();
        normalAttr.setXYZ(i, tmpNormal.x, tmpNormal.y, tmpNormal.z);
      }
      parts.push(geom);
    }
  }

  const shaftGeoms: THREE.BufferGeometry[] = [];
  for (const [parts, mat] of [
    [outerParts, outerShaftMat] as const,
    [innerParts, innerShaftMat] as const,
  ]) {
    if (parts.length === 0) continue;
    const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    if (merged) {
      if (parts.length > 1) {
        for (const p of parts) p.dispose();
      }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      shaftGeoms.push(merged);
      const mesh = new THREE.Mesh(merged, mat);
      mesh.renderOrder = 2;
      group.add(mesh);
    } else {
      for (const p of parts) {
        shaftGeoms.push(p);
        const mesh = new THREE.Mesh(p, mat);
        mesh.renderOrder = 2;
        group.add(mesh);
      }
    }
  }

  // 2. 680 Sunlit Golden Dust Motes with Real-Time Drone Prop-Wash Swirl Physics!
  const moteCount = 680;
  const basePositions = new Float32Array(moteCount * 3);
  const curPositions = new Float32Array(moteCount * 3);
  const swirlVel = new Float32Array(moteCount * 3);
  const seeds = new Float32Array(moteCount * 4);
  const bMin = manifest.roomBounds.min;
  const bMax = manifest.roomBounds.max;

  const minX = Math.min(bMin[0], bMax[0]) + 0.18;
  const maxX = Math.max(bMin[0], bMax[0]) - 0.18;
  const minY = Math.min(bMin[1], bMax[1]) + 0.08;
  const maxY = Math.max(bMin[1], bMax[1]) - 0.18;
  const minZ = Math.min(bMin[2], bMax[2]) + 0.18;
  const maxZ = Math.max(bMin[2], bMax[2]) - 0.18;

  let rng = 994213;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < moteCount; i++) {
    const sunlitBias = rand() < 0.72;
    const x = minX + (maxX - minX) * rand();
    const y = minY + (maxY - minY) * (sunlitBias ? Math.pow(rand(), 1.2) * 0.9 : rand());
    const z = sunlitBias
      ? maxZ - (maxZ - minZ) * Math.pow(rand(), 1.25) * 0.82
      : minZ + (maxZ - minZ) * rand();
    basePositions[i * 3 + 0] = x;
    basePositions[i * 3 + 1] = y;
    basePositions[i * 3 + 2] = z;
    curPositions[i * 3 + 0] = x;
    curPositions[i * 3 + 1] = y;
    curPositions[i * 3 + 2] = z;
    seeds[i * 4 + 0] = rand() * Math.PI * 2;
    seeds[i * 4 + 1] = 0.35 + rand() * 0.85;
    seeds[i * 4 + 2] = 0.7 + rand() * 1.2;
    seeds[i * 4 + 3] = rand();
  }

  const moteGeo = new THREE.BufferGeometry();
  const motePosAttr = new THREE.BufferAttribute(curPositions, 3);
  motePosAttr.setUsage(THREE.DynamicDrawUsage);
  moteGeo.setAttribute('position', motePosAttr);
  moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));

  const winCenters = manifest.windowFrames.map((w) => new THREE.Vector3(...w.center));
  const w0 = winCenters[0] ?? new THREE.Vector3(-3.1, 1.82, 3.4);
  const w1 = winCenters[1] ?? new THREE.Vector3(0.0, 1.82, 3.4);
  const w2 = winCenters[2] ?? new THREE.Vector3(3.1, 1.82, 3.4);

  const moteMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uBeamDir: { value: beamDir.clone() },
      uWin0: { value: w0 },
      uWin1: { value: w1 },
      uWin2: { value: w2 },
      uPixelRatio: { value: pixelRatio },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform vec3 uBeamDir;
      uniform vec3 uWin0;
      uniform vec3 uWin1;
      uniform vec3 uWin2;
      uniform float uPixelRatio;
      varying float vBright;

      float beamMask(vec3 p, vec3 winOrigin, vec3 dir) {
        vec3 rel = p - winOrigin;
        float t = dot(rel, dir);
        if (t < 0.0 || t > 7.6) return 0.0;
        vec3 perp = rel - dir * t;
        float r = length(vec2(perp.x * 0.82, perp.y * 0.70));
        float radial = 1.0 - smoothstep(0.55, 1.45 + t * 0.12, r);
        float axial = 1.0 - smoothstep(1.8, 7.2, t);
        return radial * axial;
      }

      void main() {
        float ph = aSeed.x;
        float spd = aSeed.y;
        vec3 pos = position;
        pos.x += sin(uTime * 0.25 * spd + ph) * 0.055;
        pos.y += cos(uTime * 0.20 * spd + ph * 1.6) * 0.045;
        pos.z += sin(uTime * 0.22 * spd + ph * 2.1) * 0.055;

        float inBeam = max(beamMask(pos, uWin0, uBeamDir), max(beamMask(pos, uWin1, uBeamDir), beamMask(pos, uWin2, uBeamDir)));
        float glint = 0.58 + 0.42 * sin(uTime * (1.3 + spd) + aSeed.w * 20.0);
        vBright = (0.14 + 0.92 * inBeam) * glint;

        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        float dist = max(0.12, -mv.z);
        gl_PointSize = clamp((3.6 * aSeed.z * uPixelRatio) / dist, 1.3, 18.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vBright;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c) * 2.0;
        if (r > 1.0) discard;
        float soft = exp(-r * r * 3.5);
        vec3 col = vec3(1.0, 0.89, 0.62) * vBright * 1.25;
        float alpha = soft * vBright * 0.56;
        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
  });

  const motes = new THREE.Points(moteGeo, moteMat);
  motes.frustumCulled = false;
  motes.renderOrder = 3;
  group.add(motes);

  // 3. Duct-Guard Impact Dust/Spark Particle Pool
  const MAX_SPARKS = 80;
  const sparkPos = new Float32Array(MAX_SPARKS * 3);
  const sparkVel = new Float32Array(MAX_SPARKS * 3);
  const sparkLife = new Float32Array(MAX_SPARKS);
  let sparkCursor = 0;

  const sparkGeo = new THREE.BufferGeometry();
  const sparkPosAttr = new THREE.BufferAttribute(sparkPos, 3);
  sparkPosAttr.setUsage(THREE.DynamicDrawUsage);
  const sparkLifeAttr = new THREE.BufferAttribute(sparkLife, 1);
  sparkLifeAttr.setUsage(THREE.DynamicDrawUsage);
  sparkGeo.setAttribute('position', sparkPosAttr);
  sparkGeo.setAttribute('aLife', sparkLifeAttr);
  const sparkMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uPixelRatio: { value: pixelRatio },
    },
    vertexShader: /* glsl */ `
      attribute float aLife;
      uniform float uPixelRatio;
      varying float vLife;
      void main() {
        vLife = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(0.1, -mv.z);
        gl_PointSize = aLife > 0.01 ? clamp((7.5 * aLife * uPixelRatio) / dist, 1.5, 18.0) : 0.0;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vLife;
      void main() {
        if (vLife <= 0.01) discard;
        vec2 c = gl_PointCoord - 0.5;
        float r = length(c) * 2.0;
        if (r > 1.0) discard;
        float a = exp(-r * r * 4.2) * vLife;
        gl_FragColor = vec4(vec3(1.0, 0.82, 0.48) * a * 1.8, a);
      }
    `,
  });
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.frustumCulled = false;
  sparks.renderOrder = 4;
  sparks.visible = false;
  group.add(sparks);

  // Freeze static atmosphere transforms; particles update in world-space vertex buffers.
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.matrixWorldAutoUpdate = false;
  });

  let hasActiveSparks = false;
  let disposed = false;

  return {
    group,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const geom of shaftGeoms) geom.dispose();
      outerShaftMat.dispose();
      innerShaftMat.dispose();
      moteGeo.dispose();
      moteMat.dispose();
      sparkGeo.dispose();
      sparkMat.dispose();
    },
    spawnBumpParticles(point, normal, intensity) {
      const count = Math.min(18, Math.max(6, Math.round(intensity * 10)));
      for (let i = 0; i < count; i++) {
        const idx = sparkCursor % MAX_SPARKS;
        sparkCursor++;
        sparkPos[idx * 3 + 0] = point[0] + normal[0] * 0.02;
        sparkPos[idx * 3 + 1] = point[1] + normal[1] * 0.02;
        sparkPos[idx * 3 + 2] = point[2] + normal[2] * 0.02;

        const spread = 0.65 + Math.random() * 1.1;
        sparkVel[idx * 3 + 0] = normal[0] * spread + (Math.random() - 0.5) * 1.4;
        sparkVel[idx * 3 + 1] = normal[1] * spread + Math.random() * 1.0;
        sparkVel[idx * 3 + 2] = normal[2] * spread + (Math.random() - 0.5) * 1.4;
        sparkLife[idx] = 0.45 + Math.random() * 0.35;
      }
      hasActiveSparks = true;
      sparks.visible = true;
      sparkPosAttr.needsUpdate = true;
      sparkLifeAttr.needsUpdate = true;
    },
    update(time, dt, dronePos, droneDownwash = 0) {
      outerShaftMat.uniforms.uTime.value = time;
      innerShaftMat.uniforms.uTime.value = time;
      moteMat.uniforms.uTime.value = time;

      // Subtle CPU prop-wash vortex swirl on dust motes within 1.25m of our Tiny-Whoop!
      if (dronePos && droneDownwash > 0.05) {
        const [dx, dy, dz] = dronePos;
        const damp = Math.exp(-dt * 2.4);
        const relax = Math.min(1, dt * 0.55);
        let motesDirty = false;

        for (let i = 0; i < moteCount; i++) {
          const i3 = i * 3;
          const rx = curPositions[i3 + 0] - dx;
          const ry = curPositions[i3 + 1] - dy;
          const rz = curPositions[i3 + 2] - dz;
          const distSq = rx * rx + ry * ry + rz * rz;

          if (distSq < 1.56 && distSq > 1e-4) {
            const dist = Math.sqrt(distSq);
            const push = (1.0 - dist / 1.25) * droneDownwash * 3.8 * dt;
            // Radial outward burst + tangential vortex curl + gentle downward propwash!
            swirlVel[i3 + 0] += ((rx / dist) * 0.85 - (rz / dist) * 0.65) * push;
            swirlVel[i3 + 1] += ((ry / dist) * 0.35 - 0.85) * push;
            swirlVel[i3 + 2] += ((rz / dist) * 0.85 + (rx / dist) * 0.65) * push;
            motesDirty = true;
          }

          const vx = swirlVel[i3 + 0];
          const vy = swirlVel[i3 + 1];
          const vz = swirlVel[i3 + 2];
          if (vx * vx + vy * vy + vz * vz > 1e-5) {
            curPositions[i3 + 0] += vx * dt;
            curPositions[i3 + 1] += vy * dt;
            curPositions[i3 + 2] += vz * dt;
            swirlVel[i3 + 0] = vx * damp;
            swirlVel[i3 + 1] = vy * damp;
            swirlVel[i3 + 2] = vz * damp;
            // Gently float back toward sunlit home zone over several seconds
            curPositions[i3 + 0] += (basePositions[i3 + 0] - curPositions[i3 + 0]) * relax * 0.25;
            curPositions[i3 + 1] += (basePositions[i3 + 1] - curPositions[i3 + 1]) * relax * 0.25;
            curPositions[i3 + 2] += (basePositions[i3 + 2] - curPositions[i3 + 2]) * relax * 0.25;
            motesDirty = true;
          }
        }
        if (motesDirty) {
          motePosAttr.needsUpdate = true;
        }
      }

      if (hasActiveSparks) {
        let sparksDirty = false;
        let anyAlive = false;
        for (let i = 0; i < MAX_SPARKS; i++) {
          if (sparkLife[i] > 0) {
            sparkLife[i] = Math.max(0, sparkLife[i] - dt * 1.8);
            sparkVel[i * 3 + 1] -= 4.2 * dt;
            sparkPos[i * 3 + 0] += sparkVel[i * 3 + 0] * dt;
            sparkPos[i * 3 + 1] += sparkVel[i * 3 + 1] * dt;
            sparkPos[i * 3 + 2] += sparkVel[i * 3 + 2] * dt;
            sparksDirty = true;
            if (sparkLife[i] > 0) anyAlive = true;
          }
        }
        if (sparksDirty) {
          sparkPosAttr.needsUpdate = true;
          sparkLifeAttr.needsUpdate = true;
        }
        if (!anyAlive) {
          hasActiveSparks = false;
          sparks.visible = false;
        }
      }
    },
  };
}
