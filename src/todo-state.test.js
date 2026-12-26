import test from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, dateOffset, readTodos, TODO_KEY, writeTodos } from './todo-state.js';

test('待办日期使用本地日历，跨月和跨年正确', () => {
  const date = new Date(2026, 11, 31);
  assert.equal(dateKey(date), '2026-12-31');
  assert.equal(dateOffset(date, 1), '2027-01-01');
  assert.equal(dateOffset(date, -1), '2026-12-30');
});

test('待办写入并读取，损坏数据不会当成空列表覆盖', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const todos = [{ id: 'a', title: 'task', done: false, due: null, children: [] }];
  writeTodos(storage, todos);
  assert.deepEqual(readTodos(storage), todos);
  values.set(TODO_KEY, '{');
  assert.throws(() => readTodos(storage));
});
