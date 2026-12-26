import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, readAppearance } from './preferences.js';

test('外观缺失或损坏时保留默认值，零透明度和直角可保存', () => {
  for (const raw of [null, '{', '{"opacity":120,"radius":-1,"color":"url(other)"}']) {
    assert.deepEqual(readAppearance(raw), defaults);
  }
  const custom = { opacity: 0, radius: 0, color: '#ff9300', titles: false };
  assert.deepEqual(readAppearance(JSON.stringify(custom)), custom);
});
