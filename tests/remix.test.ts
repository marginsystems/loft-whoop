import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REMIX } from '../src/remix.config.ts';

const guide = fs.readFileSync('REMIX.md', 'utf8');
/** Everything in single backticks outside the code blocks. */
const quoted = [...guide.replace(/^```[\s\S]*?^```/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

test('Every file named in REMIX.md exists', () => {
  // The file the worked example tells the remixer to make is only named inside its code block.
  const files = quoted.filter((q) => /^(src|public|blender|tests|scripts)\/[\w./-]*$|^[\w-]+\.(md|json|html|jpg)$|^LICENSE$/.test(q));
  const sounds = quoted.filter((q) => /^\w+\.mp3$/.test(q)).map((q) => `public/audio/${q}`);
  assert.ok(files.length > 20 && sounds.length > 5);
  for (const file of [...files, ...sounds]) assert.ok(fs.existsSync(file), `${file} is missing`);
});

test('Every config value named in REMIX.md is in the config, and the guide leaves no value out', () => {
  const groups: Record<string, object> = REMIX;
  const named = quoted.filter((q) => /^\w+\.\w+$/.test(q) && q.split('.')[0] in groups);
  assert.ok(named.length > 50);
  for (const value of named) {
    const [group, key] = value.split('.');
    assert.ok(key in groups[group], `${value} is not in src/remix.config.ts`);
  }
  for (const [group, values] of Object.entries(groups)) {
    for (const key of Object.keys(values)) assert.ok(named.includes(`${group}.${key}`), `REMIX.md does not name ${group}.${key}`);
  }
});

test('There are enough snack spots to open the window, and every id is used once', () => {
  assert.ok(REMIX.snacks.needed >= 1 && REMIX.snacks.needed <= REMIX.snacks.spots.length);
  assert.equal(new Set(REMIX.snacks.spots.map((s) => s.id)).size, REMIX.snacks.spots.length);
});
