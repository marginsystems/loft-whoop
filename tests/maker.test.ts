import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync('index.html', 'utf8');

test('The title screen says who built the game and links there', () => {
  const title = page.slice(page.indexOf('id="title-overlay"'), page.indexOf('id="modal-overlay"'));
  const [, tag, text] = title.match(/<a id="maker"([^>]*)>([^<]*)<\/a>/) ?? [];
  assert.equal(text, 'Built by Mergestorm');
  assert.ok(tag.includes('href="https://mergestorm.ai/?utm_source=loft-whoop&amp;utm_medium=game&amp;utm_campaign=built-by"'));
  assert.ok(tag.includes('target="_blank"') && tag.includes('rel="noopener"'));
});
