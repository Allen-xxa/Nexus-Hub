import assert from 'node:assert/strict';
import test from 'node:test';
import { boxSelection, clickSelection, intersectsSelection } from './selection.js';

test('Ctrl toggles individual items and Shift uses an anchor in the current scope', () => {
  const order = ['a', 'c', 'b', 'd'];
  const start = clickSelection({ paths: new Set(), anchor: null }, 'c', order, {});
  const across = clickSelection(start, 'outside', ['outside'], { ctrlKey: true });
  assert.deepEqual([...across.paths], ['c', 'outside']);
  assert.deepEqual([...clickSelection(across, 'outside', ['outside'], { ctrlKey: true }).paths], ['c']);
  const range = clickSelection(start, 'd', order, { shiftKey: true });
  assert.deepEqual([...range.paths], ['c', 'b', 'd']);
  assert.deepEqual([...clickSelection(range, 'a', order, { shiftKey: true }).paths], ['a', 'c']);
  assert.deepEqual([...clickSelection(across, 'b', order, { shiftKey: true }).paths], ['b']);
  assert.deepEqual([...clickSelection(across, 'c', order, {}).paths], ['c']);
});

test('marquee updates from the selection at drag start and ignores zero-area intersections', () => {
  const previous = { paths: new Set(['a', 'outside']), anchor: 'a' };
  assert.deepEqual([...boxSelection(previous, ['a', 'b'], {}).paths], ['a', 'b']);
  assert.deepEqual([...boxSelection(previous, ['a', 'b'], { ctrlKey: true }).paths], ['outside', 'b']);
  assert.deepEqual([...boxSelection(previous, ['b'], { ctrlKey: true }).paths], ['a', 'outside', 'b']);
  assert.deepEqual([...boxSelection(previous, ['a', 'b'], { shiftKey: true }).paths], ['a', 'outside', 'b']);
  const item = { left: 10, right: 20, top: 10, bottom: 20 };
  assert.equal(intersectsSelection({ left: 5, right: 11, top: 5, bottom: 11 }, item), true);
  assert.equal(intersectsSelection({ left: 5, right: 10, top: 5, bottom: 11 }, item), false);
  assert.equal(intersectsSelection({ left: 12, right: 18, top: 18, bottom: 12 }, item), false);
});
