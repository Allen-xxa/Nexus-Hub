import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultListStyles, noteExcerpt, notesKey, readNotes, writeNotes } from './notes.js';

const note = (id, text) => ({ id, html: text, ...noteExcerpt(text), styles: defaultListStyles });
const memory = () => {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
};

test('便笺保存格式、稳定的列表顺序和首行标题', () => {
  const storage = memory();
  assert.deepEqual(readNotes(storage), []);
  const first = note('a', ' \n今天\n事项一\n事项二');
  const second = note('b', '<b>另一条</b>');
  writeNotes(storage, (current) => [...current, first, second]);
  writeNotes(storage, (current) => current.map((item) => item.id === first.id ? { ...item, styles: ['paired'] } : item));
  assert.deepEqual(readNotes(storage), [{ ...first, styles: ['paired'] }, second]);
  assert.equal(first.title, '今天');
  assert.equal(first.summary, '事项一 事项二');
});

test('读到损坏记录时不覆盖原数据', () => {
  const storage = memory();
  storage.setItem(notesKey, '{broken');
  assert.throws(() => writeNotes(storage, () => []));
  assert.equal(storage.getItem(notesKey), '{broken');
});
