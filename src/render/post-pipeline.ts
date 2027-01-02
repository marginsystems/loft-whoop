import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { REMIX } from '../remix.config.ts';

/**
 * Clean, Zero-Headache Cinema Finishing Pass for BUZZ OUT:
 * - ZERO fisheye barrel warp (eliminates motion sickness completely!)
 * - Blender 4.4 AgX Punchy filmic tone mapping for warm sunlit Cycles loft
 * - Subtle edge speed shimmer ONLY during Buzz-Dash
 * - Subtle predator threat edge pulse ONLY when Rex locks onto you for a tongue strike
 */
class SunlitCinemaPass extends Pass {
  private readonly fsQuad: FullScreenQuad;
  readonly material: THREE.ShaderMaterial;

  constructor() {
    super();
    // SMAAPass swaps readBuffer/writeBuffer once; swapping back here keeps RenderPass always targeting
    // renderTarget2 (depthBuffer: true) and SMAAPass always writing into renderTarget1 (depthBuffer: false).
    this.needsSwap = true;
    this.material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: null },
        uTime: { value: 0 },
        uExposure: { value: REMIX.look.brightness },
        uDashBlur: { value: 0.0 },
        uDanger: { value: 0.0 },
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
        uniform float uDashBlur;
        uniform float uDanger;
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
          val = pow(max(val, vec3(0.0)), vec3(1.04));
          val = mix(vec3(luma), val, 1.10);
          return clamp(val, 0.0, 1.0);
        }

        void main() {
          vec2 uv = vUv;
          vec2 fromCenter = uv - 0.5;
          float r2 = dot(fromCenter, fromCenter);

          vec3 hdr = texture2D(tDiffuse, uv).rgb;

          // Subtle crisp outer-edge dash streak ONLY during Shift Buzz-Dash (center 55% untouched!)
          if (uDashBlur > 0.01) {
            float edgeMask = smoothstep(0.14, 0.48, r2);
            vec2 dir = normalize(fromCenter + vec2(1e-5)) * uDashBlur * edgeMask * 0.010;
            hdr = hdr * 0.50
                + texture2D(tDiffuse, clamp(uv - dir * 0.6, 0.001, 0.999)).rgb * 0.30
                + texture2D(tDiffuse, clamp(uv - dir * 1.4, 0.001, 0.999)).rgb * 0.20;
          }

          hdr *= uExposure;
          vec3 col = agxToneMapping(hdr);

          // Gentle natural cinema vignette
          float vig = 1.0 - r2 * 0.36;
          col *= clamp(vig, 0.68, 1.0);

          // Crisp predator danger amber-crimson edge pulse when Rex locks tongue onto you!
          if (uDanger > 0.01) {
            float edge = smoothstep(0.15, 0.55, r2);
            float pulse = 0.7 + 0.3 * sin(uTime * 22.0);
            col = mix(col, col + vec3(0.95, 0.24, 0.08) * 0.52, edge * uDanger * pulse);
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

export interface CinemaPostPipeline {
  /** What the scene itself is drawn into. */
  readonly sceneTarget: THREE.WebGLRenderTarget;
  render: (params: {
    time: number;
    dt: number;
    dashAmount: number;
    danger: number;
    targetExposure: number;
  }) => void;
  setSize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
}

/**
 * Bloom pass input dimensions for a given framebuffer pixel size.
 * Phones run bloom at half resolution to reduce mip-chain VRAM by 75%; desktop keeps full resolution.
 */
export function bloomResolution(width: number, height: number, phone: boolean): { width: number; height: number } {
  const scale = phone ? 0.5 : 1;
  return {
    width: Math.max(2, Math.floor(width * scale)),
    height: Math.max(2, Math.floor(height * scale)),
  };
}

type SmaaInternalTargets = {
  _edgesRT?: THREE.WebGLRenderTarget;
  _weightsRT?: THREE.WebGLRenderTarget;
  edgesRT?: THREE.WebGLRenderTarget;
  weightsRT?: THREE.WebGLRenderTarget;
};

/**
 * Updates SMAAPass internal edge/weight render-target texture types (RGBA8 on phones to halve SMAA mask VRAM).
 * Three.js 0.186 stores them on `_edgesRT` / `_weightsRT`; older typings used `edgesRT` / `weightsRT`.
 */
export function setSmaaMaskTextureType(smaaPass: SMAAPass, type: THREE.TextureDataType): number {
  const internal = smaaPass as unknown as SmaaInternalTargets;
  let updated = 0;
  for (const rt of [internal._edgesRT ?? internal.edgesRT, internal._weightsRT ?? internal.weightsRT]) {
    if (rt?.texture) {
      rt.texture.type = type;
      updated++;
    }
  }
  return updated;
}

export function createCinemaPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  phone = false,
): CinemaPostPipeline {
  const pixelRatio = renderer.getPixelRatio();
  const w = Math.max(2, Math.floor(window.innerWidth * pixelRatio));
  const h = Math.max(2, Math.floor(window.innerHeight * pixelRatio));

  const composerRT = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });

  const composer = new EffectComposer(renderer, composerRT);
  // renderTarget2 (composer.readBuffer) holds the scene depth buffer for RenderPass;
  // renderTarget1 (composer.writeBuffer) only receives SMAAPass output and needs no depth attachment.
  // SunlitCinemaPass swaps buffers back after drawing to screen so RenderPass always uses renderTarget2.
  composer.writeBuffer.depthBuffer = false;
  let currentPixelRatio = pixelRatio;
  composer.setPixelRatio(pixelRatio);
  composer.setSize(window.innerWidth, window.innerHeight);

  const renderPass = new RenderPass(scene, camera);
  const initialBloom = bloomResolution(w, h, phone);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(initialBloom.width, initialBloom.height),
    0.14,
    0.30,
    1.48,
  );
  const resizeBloom = bloomPass.setSize.bind(bloomPass);
  if (phone) {
    // EffectComposer.addPass and EffectComposer.setSize invoke pass.setSize(fullW, fullH).
    // Route through bloomResolution so phone bloom never momentarily resizes to full resolution.
    bloomPass.setSize = (fullWidth: number, fullHeight: number): void => {
      const scaled = bloomResolution(fullWidth, fullHeight, true);
      resizeBloom(scaled.width, scaled.height);
    };
  }

  const smaaPass = new SMAAPass();
  if (phone) {
    setSmaaMaskTextureType(smaaPass, THREE.UnsignedByteType);
  }
  const cinemaPass = new SunlitCinemaPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(smaaPass);
  composer.addPass(cinemaPass);

  let smoothExposure = REMIX.look.brightness;
  let smoothDash = 0.0;
  let smoothDanger = 0.0;

  return {
    get sceneTarget() {
      return composer.readBuffer;
    },

    render({ time, dt, dashAmount, danger, targetExposure }) {
      smoothExposure += (targetExposure - smoothExposure) * (1 - Math.exp(-dt * 3.0));
      smoothDash += (dashAmount - smoothDash) * (1 - Math.exp(-dt * 14.0));
      smoothDanger += (danger - smoothDanger) * (1 - Math.exp(-dt * 10.0));

      const u = cinemaPass.material.uniforms;
      u.uTime.value = time;
      u.uExposure.value = smoothExposure;
      u.uDashBlur.value = smoothDash;
      u.uDanger.value = smoothDanger;

      composer.render();
    },

    setSize(width, height, pr) {
      const safeW = Math.max(2, width);
      const safeH = Math.max(2, height);
      if (pr !== currentPixelRatio) {
        currentPixelRatio = pr;
        composer.setPixelRatio(pr);
      }
      // EffectComposer.setSize already resizes every pass (including phone-scaled bloomPass and cinemaPass).
      composer.setSize(safeW, safeH);
    },

    dispose() {
      bloomPass.materialHighPassFilter.dispose();
      bloomPass.dispose();
      smaaPass.dispose();
      cinemaPass.dispose();
      composerRT.dispose();
      composer.dispose();
    },
  };
}
