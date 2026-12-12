import { chromium } from '/tmp/owa-qa/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/Users/maratarguinbaev/Dev/loft-whoop';
const OUT = path.join(ROOT, 'qa_shots');
fs.mkdirSync(OUT, { recursive: true });

const URL = process.env.QA_URL || 'http://127.0.0.1:5203/';

const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=metal',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--window-size=1280,720',
  ],
});

const page = await browser.newPage({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
});

const pageErrors = [];
const consoleErrors = [];

page.on('console', (msg) => {
  const txt = msg.text();
  if (msg.type() === 'error') {
    console.error('[console.error]', txt);
    consoleErrors.push(txt);
  } else if (msg.type() === 'warning') {
    console.log('[console.warn]', txt);
  }
});
page.on('pageerror', (err) => {
  console.error('[pageerror]', err.message);
  pageErrors.push(err.message);
});
page.on('response', (res) => {
  if (res.status() >= 400) {
    console.error(`[HTTP ${res.status()}]`, res.url());
  }
});

console.log(`[QA] Navigating to ${URL}`);
await page.goto(URL, { waitUntil: 'domcontentloaded' });

await page.waitForFunction(
  () => {
    const b = document.getElementById('arm-btn');
    return b && !b.disabled && Boolean(window.__LOFT_WHOOP__?.ready);
  },
  { timeout: 60000 },
);

// Let title beauty fly-through & exposure settle
await page.waitForTimeout(1400);

// Measure real Chrome Metal WebGL2 FPS across 45 rAF ticks
const fps = await page.evaluate(
  () =>
    new Promise((resolve) => {
      let frames = 0;
      const t0 = performance.now();
      function step() {
        frames++;
        if (frames >= 45) {
          resolve(Math.round((frames * 1000) / (performance.now() - t0)));
        } else {
          requestAnimationFrame(step);
        }
      }
      requestAnimationFrame(step);
    }),
);
console.log(`[QA] Measured Chrome Metal WebGL2 FPS: ${fps}`);

async function snap(filename) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      ),
  );
  const fullPath = path.join(OUT, filename);
  await page.screenshot({ path: fullPath });
  const bytes = fs.statSync(fullPath).size;
  if (bytes < 500_000) {
    // Retry once after an extra frame if Metal compositor caught mid-swap
    await page.waitForTimeout(120);
    await page.screenshot({ path: fullPath });
  }
  console.log(`[QA] Saved qa_shots/${filename} (${Math.round(fs.statSync(fullPath).size / 1024)} KB)`);
}

// 1. Title screen (Cycles-baked sunlit loft, dimmed carbon inactive gates, track selector!)
await snap('01_title.png');

// 2. Live keyboard-only interactive flight test (NO pointer lock required: WASD + Q/E yaw + Space throttle!)
await page.click('#arm-btn');
await page.waitForTimeout(250);
const beforePos = await page.evaluate(() => [...window.__LOFT_WHOOP__.getState().whoopState.position]);
await page.keyboard.down('KeyW');
await page.keyboard.down('Space');
await page.keyboard.down('KeyE');
await page.waitForTimeout(650);
await page.keyboard.up('KeyW');
await page.keyboard.up('Space');
await page.keyboard.up('KeyE');
const afterPos = await page.evaluate(() => [...window.__LOFT_WHOOP__.getState().whoopState.position]);
const movedDist = Math.hypot(afterPos[0] - beforePos[0], afterPos[1] - beforePos[1], afterPos[2] - beforePos[2]);
console.log(
  `[QA] Interactive keyboard-only flight test: moved ${movedDist.toFixed(2)}m from [${beforePos.map((n) => n.toFixed(2))}] -> [${afterPos.map((n) => n.toFixed(2))}]`,
);
if (movedDist < 0.25) {
  throw new Error(`Drone did not fly during keyboard-only test! movedDist=${movedDist}`);
}

// 3. Shot 02: Mid-flight Gate Attack approaching glowing gold Gate 01 + cyan Gate 02 + Ghost Drone aerodynamic ribbon!
await page.evaluate(() => {
  window.__LOFT_WHOOP__.configureQaShot({
    mode: 'gate-attack',
    trackId: 'grand-loft',
    flightMode: 'angle',
    feedMode: 'hd',
    guards: true,
    pos: [-2.48, 1.16, 2.38],
    target: [-2.28, 1.16, -1.55],
    fov: 84,
    rollDeg: -8,
    activeGate: 0,
    ghostTimeSec: 5.55,
    simSpeed: 8.6,
  });
});
await page.waitForTimeout(350);
await snap('02_gate_flight.png');

// 4. Shot 03: Low-altitude under-dining-table / chair-leg gap shot (Micro Slalom Dining Underpass!)
await page.evaluate(() => {
  window.__LOFT_WHOOP__.configureQaShot({
    mode: 'gate-attack',
    trackId: 'micro-slalom',
    flightMode: 'angle',
    feedMode: 'hd',
    guards: true,
    pos: [2.62, 0.36, 1.15],
    target: [-0.95, 0.35, 1.15],
    fov: 84,
    rollDeg: 4,
    activeGate: 5,
    ghostTimeSec: 11.4,
    simSpeed: 9.4,
    callout: 'DINING UNDERPASS -0.34S',
  });
});
await page.waitForTimeout(350);
await snap('03_low_gap.png');

// 5. Shot 04: High mezzanine / chandelier stunt overview showing Parisian golden-hour skyline, sunbeams & dark carbon gates!
await page.evaluate(() => {
  window.__LOFT_WHOOP__.configureQaShot({
    mode: 'gate-attack',
    trackId: 'grand-loft',
    flightMode: 'acro',
    feedMode: 'hd',
    guards: false,
    pos: [3.18, 2.74, -1.68],
    target: [-2.35, 1.52, 0.35],
    fov: 82,
    rollDeg: -9,
    activeGate: 9,
    ghostTimeSec: 21.8,
    simSpeed: 7.9,
  });
});
await page.waitForTimeout(350);
await snap('04_chandelier_overview.png');

// 6. Shot 05: Analog DVR Mode + Freestyle Combo Trick HUD threading the Shelf Arch!
await page.evaluate(() => {
  window.__LOFT_WHOOP__.configureQaShot({
    mode: 'freestyle',
    trackId: 'grand-loft',
    flightMode: 'acro',
    feedMode: 'dvr',
    guards: true,
    pos: [-1.88, 1.32, -0.55],
    target: [2.45, 1.25, -0.55],
    fov: 84,
    rollDeg: 14,
    activeGate: 2,
    simSpeed: 10.2,
    dangerClose: true,
    freestyleScore: 4280,
    freestyleMult: 4,
    callout: 'SHELF ARCH THREAD +1600',
  });
});
await page.waitForTimeout(350);
await snap('05_dvr_freestyle.png');

// 7. Cinema-grade cover.jpg action frame (cleanFooter: true -> NO noisy bottom keybind bar! Golden sunbeams, Parisian windows, gold gate + cyan gate + glowing sweeping ghost ribbon!)
await page.evaluate(() => {
  window.__LOFT_WHOOP__.configureQaShot({
    mode: 'gate-attack',
    trackId: 'grand-loft',
    flightMode: 'angle',
    feedMode: 'hd',
    guards: true,
    cleanFooter: true,
    pos: [-3.32, 1.36, 2.52],
    target: [0.42, 1.18, -0.35],
    fov: 82,
    rollDeg: -7,
    activeGate: 0,
    ghostTimeSec: 5.55,
    simSpeed: 8.9,
  });
});
await page.waitForTimeout(350);
await snap('cover_candidate.png');

await browser.close();

if (pageErrors.length > 0 || consoleErrors.length > 0) {
  console.error('[QA] Errors encountered:', { pageErrors, consoleErrors });
  process.exit(1);
}
console.log('[QA] ALL 5 SHOTS, COVER & KEYBOARD FLIGHT TEST PASSED WITH 0 ERRORS!');
