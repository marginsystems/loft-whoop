import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { FeedMode } from '../types.ts';

/**
 * Custom FPV Optical Finishing Pass:
 * - Authentic 2.1mm 116-degree wide-angle FPV barrel lens curvature
 * - Subtle speed-reactive radial edge motion blur (center sightline remains razor sharp!)
 * - Blender 4.4 AgX Punchy filmic tone mapping
 * - Toggleable HD Digital (DJI O3/Vista crispness) vs Analog DVR Mode
 *   (authentic scanlines, chromatic fringe, analog warmth, and micro RF static when clipping behind walls!)
 */
class FpvOpticsPass extends Pass {
  private readonly fsQuad: FullScreenQuad;
  readonly material: THREE.ShaderMaterial;

  constructor() {
    super();
    this.needsSwap = false;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uExposure: { value: 1.06 },
        uDistortion: { value: 0.068 },
        uSpeedBlur: { value: 0.0 },
        uDvrMode: { value: 0.0 },
        uInterference: { value: 0.0 },
        uImpactFlash: { value: 0.0 },
        uResolution: { value: new THREE.Vector2(1280, 720) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uTime;
        uniform float uExposure;
        uniform float uDistortion;
        uniform float uSpeedBlur;
        uniform float uDvrMode;
        uniform float uInterference;
        uniform float uImpactFlash;
        uniform vec2 uResolution;
        varying vec2 vUv;

        vec3 agxDefaultContrastApprox(vec3 x) {
          vec3 x2 = x * x;
          vec3 x4 = x2 * x2;
          return + 15.5     * x4 * x2
                 - 40.14    * x4 * x
                 + 31.96    * x4
                 - 6.868    * x2 * x
                 + 0.4298   * x2
                 + 0.1191   * x
                 - 0.00232;
        }

        vec3 agxToneMapping(vec3 color) {
          const mat3 agx_mat = mat3(
            0.842479062253094, 0.0423282422610123, 0.0423756549057051,
            0.0784335999999992, 0.878468636469772, 0.0784336,
            0.0792237451477643, 0.0791661274605434, 0.879142973793104
          );
          const mat3 agx_mat_inv = mat3(
            1.19687900512017, -0.0528968517574562, -0.0529716355144438,
            -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
            -0.0990297440797205, -0.0989611768448433, 1.15107367264116
          );
          const float min_ev = -12.47393;
          const float max_ev = 4.026069;

          vec3 val = max(color, vec3(1e-6));
          val = agx_mat * val;
          val = clamp(log2(val), min_ev, max_ev);
          val = (val - min_ev) / (max_ev - min_ev);
          val = agxDefaultContrastApprox(val);
          val = agx_mat_inv * val;

          vec3 lumaW = vec3(0.2126, 0.7152, 0.0722);
          float luma = dot(val, lumaW);
          val = pow(max(val, vec3(0.0)), vec3(1.05));
          val = mix(vec3(luma), val, 1.10);
          return clamp(val, 0.0, 1.0);
        }

        vec2 barrel(vec2 uv, float k) {
          vec2 p = uv * 2.0 - 1.0;
          float r2 = dot(p, p);
          vec2 warped = p * (1.0 + k * r2) / (1.0 + k * 0.90);
          return warped * 0.5 + 0.5;
        }

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        vec3 sampleOptic(vec2 uv, vec2 caOff) {
          float r = texture2D(tDiffuse, clamp(uv + caOff, 0.001, 0.999)).r;
          float g = texture2D(tDiffuse, clamp(uv, 0.001, 0.999)).g;
          float b = texture2D(tDiffuse, clamp(uv - caOff, 0.001, 0.999)).b;
          return vec3(r, g, b);
        }

        void main() {
          float distK = uDistortion + uDvrMode * 0.025;
          vec2 uv = barrel(vUv, distK);

          // Analog DVR subtle horizontal sync jitter on heavy wall RF interference
          if (uDvrMode > 0.5) {
            float band = sin(uv.y * 42.0 + uTime * 28.0) * sin(uv.y * 9.0 - uTime * 7.5);
            float jitter = (hash12(vec2(floor(uv.y * 220.0), floor(uTime * 36.0))) - 0.5);
            uv.x += (band * 0.0007 + jitter * 0.006 * uInterference);
          }

          vec2 fromCenter = uv - 0.5;
          float r2 = dot(fromCenter, fromCenter);

          // Lateral chromatic aberration (ultra-subtle in HD, pronounced nostalgic 5.8GHz fringe in DVR)
          float caStrength = mix(0.0015, 0.0068 + uInterference * 0.005, uDvrMode);
          vec2 caOff = fromCenter * (0.25 + r2 * 2.6) * caStrength;

          vec3 hdr = sampleOptic(uv, caOff);

          // Subtle speed-reactive radial edge motion blur (zero blur in center 35% so gates stay crisp!)
          float edgeMask = smoothstep(0.08, 0.42, r2);
          float blurAmt = uSpeedBlur * edgeMask * 0.014;
          if (blurAmt > 0.0005) {
            vec2 dir = normalize(fromCenter + vec2(1e-5)) * blurAmt;
            vec3 acc = hdr * 0.40;
            acc += sampleOptic(uv - dir * 0.5, caOff) * 0.25;
            acc += sampleOptic(uv - dir * 1.1, caOff) * 0.20;
            acc += sampleOptic(uv - dir * 1.8, caOff) * 0.15;
            hdr = acc;
          }

          hdr *= uExposure;
          vec3 col = agxToneMapping(hdr);

          // Subtle edge optical vignette
          float vig = 1.0 - r2 * mix(0.54, 0.86, uDvrMode);
          col *= clamp(vig, 0.46, 1.0);

          // Authentic Analog 5.8GHz DVR Mode treatment (refined scanlines + warm NTSC vibe + subtle RF micro-static!)
          if (uDvrMode > 0.5) {
            float scanline = 0.93 + 0.07 * sin(gl_FragCoord.y * 3.14159 * 0.72);
            col *= scanline;

            // Subtle analog rolling faint sync hum bar
            float humBar = smoothstep(0.92, 1.0, sin(vUv.y * 6.283 - uTime * 1.6));
            col += vec3(0.028, 0.026, 0.022) * humBar;

            // Micro static snow flicker intensified when flying close behind thick walls/obstructions
            float snow = hash12(floor(gl_FragCoord.xy * 0.5) + floor(uTime * 60.0) * 19.37);
            float staticAmt = 0.03 + uInterference * 0.16;
            float streak = step(0.988 - uInterference * 0.05, hash12(vec2(floor(vUv.y * 180.0), floor(uTime * 45.0))));
            col = mix(col, vec3(snow), staticAmt * (0.38 + 0.62 * streak));

            // Slight nostalgic analog contrast/warm shift
            col = mix(col, col * vec3(1.03, 1.01, 0.95), 0.30);
          } else {
            // Whisper-fine photographic sensor grain in HD mode
            float n = hash12(gl_FragCoord.xy + fract(uTime * 17.31) * 100.0) - 0.5;
            float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = clamp(col + n * 0.012 * (1.0 - smoothstep(0.68, 1.0, luma)), 0.0, 1.0);
          }

          // Subtle tactile rim pulse on duct-guard bump
          if (uImpactFlash > 0.001) {
            float rim = smoothstep(0.18, 0.58, r2);
            col += vec3(0.95, 0.65, 0.35) * rim * uImpactFlash * 0.28;
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(null);
    this.fsQuad.render(renderer);
  }

  override setSize(width: number, height: number): void {
    this.material.uniforms.uResolution.value.set(width, height);
  }

  override dispose(): void {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

export interface FpvPostPipeline {
  render: (params: {
    time: number;
    dt: number;
    speed: number;
    feedMode: FeedMode;
    wallInterference: number;
    impactFlash: number;
    targetExposure: number;
    isTitle: boolean;
  }) => void;
  setSize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
}

export function createFpvPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
): FpvPostPipeline {
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(2, Math.floor(window.innerWidth * pixelRatio));
  const h = Math.max(2, Math.floor(window.innerHeight * pixelRatio));

  const composerRT = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });

  const composer = new EffectComposer(renderer, composerRT);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(window.innerWidth, window.innerHeight);

  const renderPass = new RenderPass(scene, camera);
  // Crisp selective HDR bloom ONLY on glowing LED gates, sunbeams, desk lamp & ghost aura!
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.13, 0.28, 1.55);
  const smaaPass = new SMAAPass();
  const opticsPass = new FpvOpticsPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(smaaPass);
  composer.addPass(opticsPass);

  let smoothExposure = 1.06;
  let smoothBlur = 0.0;
  let smoothInterf = 0.0;

  return {
    render({ time, dt, speed, feedMode, wallInterference, impactFlash, targetExposure, isTitle }) {
      const alphaExp = 1 - Math.exp(-dt * 2.5);
      smoothExposure += (targetExposure - smoothExposure) * alphaExp;

      const targetBlur = isTitle ? 0.0 : THREE.MathUtils.clamp((speed - 3.2) / 7.5, 0, 1);
      smoothBlur += (targetBlur - smoothBlur) * (1 - Math.exp(-dt * 8));

      smoothInterf += (wallInterference - smoothInterf) * (1 - Math.exp(-dt * 12));

      const u = opticsPass.material.uniforms;
      u.uTime.value = time;
      u.uExposure.value = smoothExposure;
      u.uDistortion.value = isTitle ? 0.028 : 0.068;
      u.uSpeedBlur.value = smoothBlur;
      u.uDvrMode.value = feedMode === 'dvr' ? 1.0 : 0.0;
      u.uInterference.value = smoothInterf;
      u.uImpactFlash.value = impactFlash;

      composer.render();
    },

    setSize(width, height, pr) {
      const rw = Math.max(2, Math.floor(width * pr));
      const rh = Math.max(2, Math.floor(height * pr));
      composer.setPixelRatio(pr);
      composer.setSize(width, height);
      bloomPass.setSize(rw, rh);
      opticsPass.setSize(rw, rh);
    },

    dispose() {
      bloomPass.dispose();
      smaaPass.dispose();
      opticsPass.dispose();
      composerRT.dispose();
      composer.dispose();
    },
  };
}
