import type { FlyInputSample } from '../types.ts';

/** A finger turns the fly this many times further than a mouse moved over the same pixels. */
const TOUCH_LOOK = 2.6;

/**
 * Zero-Headache 1:1 Mouse + Keyboard + Gamepad Input Controller for BUZZ OUT.
 *
 * - Moving the mouse left/right turns the fly's heading smoothly 1:1 (zero horizon tilt!).
 * - Moving the mouse up/down pitches the fly's nose up/down smoothly 1:1.
 * - Works seamlessly via Pointer Lock (requested on Play or Canvas click),
 *   click-and-drag fallback if unlocked, AND smooth keyboard turning (Q/E or Left/Right Arrows).
 */
export class FlyInputController {
  private readonly keys = new Set<string>();
  private mouseDxAccum = 0;
  private mouseDyAccum = 0;
  private dashQueued = false;
  private pointerLocked = false;
  private dragging = false;
  private lastDragX = 0;
  private lastDragY = 0;
  private stickStrafe = 0;
  private stickForward = 0;
  private gamepadConnected = false;
  private readonly canvas: HTMLCanvasElement;
  private sensitivity = 0.0024;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      try {
        for (const pad of navigator.getGamepads()) {
          if (pad?.connected) {
            this.gamepadConnected = true;
            break;
          }
        }
      } catch {
        // Ignore restricted gamepad access
      }
    }
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousemove', this.onMouseMove);
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
  }

  private onGamepadConnected = (): void => {
    this.gamepadConnected = true;
  };

  private onGamepadDisconnected = (): void => {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      this.gamepadConnected = false;
      return;
    }
    try {
      let anyConnected = false;
      for (const pad of navigator.getGamepads()) {
        if (pad?.connected) {
          anyConnected = true;
          break;
        }
      }
      this.gamepadConnected = anyConnected;
    } catch {
      this.gamepadConnected = false;
    }
  };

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
    if (!e.repeat && (code === 'ShiftLeft' || code === 'ShiftRight')) {
      this.dashQueued = true;
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button === 2) {
      // Right-click triggers instant Buzz-Dash dodge!
      this.dashQueued = true;
      return;
    }
    if (e.button === 0 && !this.pointerLocked) {
      this.dragging = true;
      this.lastDragX = e.clientX;
      this.lastDragY = e.clientY;
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.dragging = false;
    }
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (this.pointerLocked) {
      // Clamp extreme pointer-lock resume spikes so camera NEVER snaps wildly
      const dx = Math.max(-95, Math.min(95, e.movementX));
      const dy = Math.max(-95, Math.min(95, e.movementY));
      this.mouseDxAccum += dx;
      this.mouseDyAccum += dy;
    } else if (this.dragging) {
      const dx = Math.max(-95, Math.min(95, e.clientX - this.lastDragX));
      const dy = Math.max(-95, Math.min(95, e.clientY - this.lastDragY));
      this.lastDragX = e.clientX;
      this.lastDragY = e.clientY;
      this.mouseDxAccum += dx * 1.15;
      this.mouseDyAccum += dy * 1.15;
    }
  };

  private onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
    this.dragging = false;
    this.mouseDxAccum = 0;
    this.mouseDyAccum = 0;
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
    this.mouseDxAccum = 0;
    this.mouseDyAccum = 0;
    this.dashQueued = false;
    this.setStick(0, 0);
  };

  /** Where the left thumb pushes, each from -1 to 1. It stays until the next call. */
  setStick(strafe: number, forward: number): void {
    this.stickStrafe = strafe;
    this.stickForward = forward;
  }

  /** The right thumb moved this many pixels. */
  addTouchLook(dx: number, dy: number): void {
    this.mouseDxAccum += dx * TOUCH_LOOK;
    this.mouseDyAccum += dy * TOUCH_LOOK;
  }

  queueDash(): void {
    this.dashQueued = true;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  clearAccumulators(): void {
    this.mouseDxAccum = 0;
    this.mouseDyAccum = 0;
    this.dashQueued = false;
  }

  private deadzone(v: number, dz = 0.12): number {
    if (Math.abs(v) < dz) return 0;
    const s = (Math.abs(v) - dz) / (1 - dz);
    return Math.sign(v) * Math.min(1, s);
  }

  sample(dt: number): FlyInputSample {
    // 1. Direct 1:1 mouse yaw/pitch (right = -yaw, up = +pitch)
    let yawDelta = -this.mouseDxAccum * this.sensitivity;
    let pitchDelta = -this.mouseDyAccum * this.sensitivity;
    this.mouseDxAccum = 0;
    this.mouseDyAccum = 0;

    // 2. Smooth keyboard turning fallback (Q/E or Left/Right Arrows)
    const keyTurnRate = 2.35; // rad/s
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyQ')) yawDelta += keyTurnRate * dt;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyE')) yawDelta -= keyTurnRate * dt;

    // 3. Crisp WASD movement + Space/Ctrl vertical altitude control
    let forward = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;

    let strafe = 0;
    if (this.keys.has('KeyD')) strafe += 1;
    if (this.keys.has('KeyA')) strafe -= 1;

    let vertical = 0;
    if (this.keys.has('Space')) vertical += 1;
    if (this.keys.has('KeyC') || this.keys.has('ControlLeft') || this.keys.has('ControlRight')) vertical -= 1;

    if (this.stickForward !== 0 || this.stickStrafe !== 0) {
      forward = this.stickForward;
      strafe = this.stickStrafe;
    }

    let dashPressed = this.dashQueued;
    this.dashQueued = false;

    // 4. Optional Standard Gamepad support (only poll when a gamepad is connected)
    if (this.gamepadConnected && typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (!pad || !pad.connected) continue;
        const lx = this.deadzone(pad.axes[0] ?? 0);
        const ly = this.deadzone(-(pad.axes[1] ?? 0));
        const rx = this.deadzone(pad.axes[2] ?? 0);
        const ry = this.deadzone(-(pad.axes[3] ?? 0));

        if (Math.abs(ly) > 0) forward = ly;
        if (Math.abs(lx) > 0) strafe = lx;
        if (Math.abs(rx) > 0) yawDelta -= rx * 2.8 * dt;
        if (Math.abs(ry) > 0) pitchDelta += ry * 2.1 * dt;
        if (pad.buttons[0]?.pressed || pad.buttons[5]?.pressed || pad.buttons[7]?.pressed) {
          dashPressed = true;
        }
        break;
      }
    }

    return {
      yawDelta,
      pitchDelta,
      forward,
      strafe,
      vertical,
      dashPressed,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
  }
}
