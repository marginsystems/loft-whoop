import type { ControlInput, FlightMode } from '../types.ts';

/**
 * Unified Keyboard + Pointer-Lock Mouse + Web Gamepad (Mode 2 RC/Xbox/PS) Input Manager.
 * Calls preventDefault() on Arrows & Space so the browser never scrolls mid-flight!
 */
export class WhoopInputController {
  private readonly keys = new Set<string>();
  private mouseYawAccum = 0;
  private mousePitchAccum = 0;
  private smoothKeyYaw = 0;
  private pointerLocked = false;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Tab'
    ) {
      e.preventDefault();
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;
    // Clamp sudden pointer-lock spikes
    const dx = Math.max(-80, Math.min(80, e.movementX));
    const dy = Math.max(-80, Math.min(80, e.movementY));
    this.mouseYawAccum += dx;
    this.mousePitchAccum += dy;
  };

  private onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
    if (!this.pointerLocked) {
      this.mouseYawAccum = 0;
      this.mousePitchAccum = 0;
    }
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.mouseYawAccum = 0;
    this.mousePitchAccum = 0;
  };

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  private deadzone(v: number, dz = 0.08): number {
    if (Math.abs(v) < dz) return 0;
    const s = (Math.abs(v) - dz) / (1 - dz);
    return Math.sign(v) * Math.min(1, s);
  }

  sample(flightMode: FlightMode, dt: number): ControlInput {
    // 1. Keyboard inputs
    let pitch = 0;
    if (this.keys.has('KeyW')) pitch += 1;
    if (this.keys.has('KeyS')) pitch -= 1;

    let roll = 0;
    if (this.keys.has('KeyD')) roll += 1;
    if (this.keys.has('KeyA')) roll -= 1;

    let rawKeyYaw = 0;
    if (this.keys.has('KeyE') || this.keys.has('ArrowRight')) rawKeyYaw += 1;
    if (this.keys.has('KeyQ') || this.keys.has('ArrowLeft')) rawKeyYaw -= 1;
    // Silky progressive ramp on Q/E & Arrows so keyboard-only players can make both micro-aims and fast hairpins without pointer lock!
    const yawResp = rawKeyYaw !== 0 ? 11.5 : 18.0;
    this.smoothKeyYaw += (rawKeyYaw - this.smoothKeyYaw) * Math.min(1, dt * yawResp);
    let yaw = Math.abs(this.smoothKeyYaw) < 0.01 ? 0 : this.smoothKeyYaw;

    let throttle = 0;
    if (this.keys.has('Space') || this.keys.has('ArrowUp')) throttle += 1;
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('ArrowDown')) throttle -= 1;

    const turtle = this.keys.has('KeyT') || this.keys.has('KeyF');

    // 2. Smooth Pointer-Lock Mouse Yaw (and subtle Acro pitch assist if mouse Y moved)
    if (this.pointerLocked) {
      const rateScale = 1 / Math.max(dt, 1 / 144);
      const mouseYaw = Math.max(-1, Math.min(1, (this.mouseYawAccum * 0.0055 * rateScale) / 60));
      yaw = Math.max(-1, Math.min(1, yaw + mouseYaw * 1.45));
      if (flightMode === 'acro') {
        const mousePitch = Math.max(-1, Math.min(1, (-this.mousePitchAccum * 0.0045 * rateScale) / 60));
        pitch = Math.max(-1, Math.min(1, pitch + mousePitch));
      }
      this.mouseYawAccum = 0;
      this.mousePitchAccum = 0;
    }

    // 3. Web Gamepad Mode 2 Dual-Stick Support (Left stick = Throttle/Yaw, Right stick = Pitch/Roll!)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const pad of pads) {
      if (!pad || !pad.connected) continue;
      const lx = this.deadzone(pad.axes[0] ?? 0);
      const ly = this.deadzone(-(pad.axes[1] ?? 0)); // Up = +1 throttle
      const rx = this.deadzone(pad.axes[2] ?? 0);
      const ry = this.deadzone(-(pad.axes[3] ?? 0)); // Up = +1 pitch forward

      if (Math.abs(lx) > 0) yaw = lx;
      if (Math.abs(ly) > 0) throttle = ly;
      if (Math.abs(rx) > 0) roll = rx;
      if (Math.abs(ry) > 0) pitch = ry;
      break;
    }

    return { pitch, roll, yaw, throttle, turtle };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onBlur);
  }
}
