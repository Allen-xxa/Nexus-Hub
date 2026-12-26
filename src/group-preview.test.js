import assert from 'node:assert/strict';
import test from 'node:test';
import { previewBounds, previewOpacity } from './group-preview.js';

test('group preview keeps the grab point and covers both separated items', () => {
  const parts = [{ area: [20, 40, 85, 110] }, { area: [210, 165, 305, 230] }];
  const preview = previewBounds(parts, 45, 35);
  assert.deepEqual(preview.hotspot, [25, 0]);
  assert.deepEqual([preview.left, preview.top, preview.width, preview.height], [20, 35, 285, 195]);
  assert.equal(preview.radius, Math.hypot(260, 195));
  assert.equal(previewBounds([], 0, 0), null);
});

test('group preview is most opaque at the grab point and dims outwards', () => {
  const stops = [0, .25, .5, .75, 1].map(previewOpacity);
  assert.equal(stops[0], .98);
  assert.ok(stops.slice(1).every((opacity, i) => opacity < stops[i]));
  assert.ok(Math.abs(stops.at(-1) - .2) < 1e-9);
  assert.equal(previewOpacity(2), stops.at(-1));
});
