/** What each label shows or is about to show, and which kind of text that is. */
const shown = new WeakMap<Element, { text: string; kind: string; swapping: boolean }>();

/**
 * Changes a label with a short fade instead of a jump. Its box, the parent, slides to the new width.
 * Text of the same `kind` is a running number, such as a distance, and changes in place.
 */
export function setLabel(label: HTMLElement | SVGElement, text: string, kind = text): void {
  const was = shown.get(label);
  if (was?.text === text) return;
  const now = { text, kind, swapping: was?.swapping ?? false };
  shown.set(label, now);
  if (was?.swapping) return;
  if (was?.kind === kind) {
    label.textContent = text;
    return;
  }

  const box = label.parentElement;
  const visible = label.isConnected && label.getClientRects().length > 0 && getComputedStyle(label).visibility === 'visible';
  if (!visible || !box) {
    label.textContent = text;
    return;
  }
  now.swapping = true;
  const out = label.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, easing: 'ease-in', fill: 'forwards' });
  out.onfinish = () => {
    const latest = shown.get(label)!;
    latest.swapping = false;
    const before = box.offsetWidth;
    label.textContent = latest.text;
    const after = box.offsetWidth;
    if (before !== after) {
      box.animate([{ width: `${before}px` }, { width: `${after}px` }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    out.cancel();
    label.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  };
}
