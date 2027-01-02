/** What the thumbs can do. The flight decides what each one means. */
export interface TouchActions {
  /** Left thumb: strafe and fly, each from -1 to 1. */
  fly: (strafe: number, forward: number) => void;
  /** Right thumb: how far the finger moved since the last call, in pixels. */
  look: (dx: number, dy: number) => void;
  dash: () => void;
  /** Any touch, so the browser lets sound play. */
  wake: () => void;
}

/** How far the thumb travels from where it landed to fly at full speed. */
const REACH = 44;

/** The stick's push for a thumb that moved this far: full at REACH, never more, and still near the centre. */
export function stickPush(dx: number, dy: number): { strafe: number; forward: number } {
  const far = Math.hypot(dx, dy);
  if (far < 5) return { strafe: 0, forward: 0 };
  const scale = Math.min(far, REACH) / REACH / far;
  return { strafe: dx * scale, forward: -dy * scale };
}

export interface TouchControlsHandle {
  dispose: () => void;
}

/**
 * Follows one finger from the moment it lands on an area until it lifts or the browser takes it away.
 * Returns handles to let go early or detach all DOM listeners. Finger numbers can be negative on iPhones, so "no finger" is null.
 */
function follow(
  area: HTMLElement,
  on: { down?: (x: number, y: number) => void; move?: (x: number, y: number) => void; up?: () => void },
): { release: () => void; dispose: () => void } {
  let finger: number | null = null;
  const letGo = () => {
    if (finger === null) return;
    finger = null;
    on.up?.();
  };
  const onDown = (e: PointerEvent) => {
    e.preventDefault();
    if (finger !== null) return;
    finger = e.pointerId;
    area.setPointerCapture(e.pointerId);
    on.down?.(e.clientX, e.clientY);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId === finger) on.move?.(e.clientX, e.clientY);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === finger) letGo();
  };
  area.addEventListener('pointerdown', onDown);
  area.addEventListener('pointermove', onMove);
  area.addEventListener('pointerup', end);
  area.addEventListener('pointercancel', end);
  area.addEventListener('lostpointercapture', end);
  return {
    release: letGo,
    dispose: () => {
      letGo();
      area.removeEventListener('pointerdown', onDown);
      area.removeEventListener('pointermove', onMove);
      area.removeEventListener('pointerup', end);
      area.removeEventListener('pointercancel', end);
      area.removeEventListener('lostpointercapture', end);
    },
  };
}

export function installTouchControls(actions: TouchActions): TouchControlsHandle {
  const part = (id: string) => document.getElementById(id)!;
  const stick = part('touch-stick');
  const knob = stick.firstElementChild as HTMLElement;
  const dash = part('touch-dash');

  let homeX = 0;
  let homeY = 0;
  const stickTracker = follow(part('touch-fly'), {
    down: (x, y) => {
      actions.wake();
      homeX = x;
      homeY = y;
      const box = stick.getBoundingClientRect();
      const at = new DOMMatrix(getComputedStyle(stick).transform);
      stick.style.transform = `translate(${x - box.left - box.width / 2 + at.e}px, ${y - box.top - box.height / 2 + at.f}px)`;
      stick.classList.add('held');
    },
    move: (x, y) => {
      const push = stickPush(x - homeX, y - homeY);
      actions.fly(push.strafe, push.forward);
      knob.style.transform = `translate(${push.strafe * REACH}px, ${-push.forward * REACH}px)`;
    },
    up: () => {
      actions.fly(0, 0);
      stick.classList.remove('held');
      stick.style.transform = '';
      knob.style.transform = '';
    },
  });

  let lastX = 0;
  let lastY = 0;
  const lookTracker = follow(part('touch-look'), {
    down: (x, y) => {
      actions.wake();
      lastX = x;
      lastY = y;
    },
    move: (x, y) => {
      actions.look(x - lastX, y - lastY);
      lastX = x;
      lastY = y;
    },
  });

  const dashTracker = follow(dash, {
    down: () => {
      actions.wake();
      dash.classList.add('held');
      actions.dash();
    },
    up: () => dash.classList.remove('held'),
  });

  const releaseAll = () => {
    stickTracker.release();
    lookTracker.release();
    dashTracker.release();
  };
  const onVisibilityChange = () => {
    if (document.hidden) releaseAll();
  };
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', onVisibilityChange);

  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stickTracker.dispose();
      lookTracker.dispose();
      dashTracker.dispose();
    },
  };
}
