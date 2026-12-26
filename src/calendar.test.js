import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarDay, calendarOptions, dayLabels, monthDays, setCalendarDone, todosByDay } from './calendar.js';
import { defaultLayout, groupItems, loadLayout, newPanelPlacement, storeLayout } from './layout.js';
import { activeTodo, dateKey, readTodos, todoSchedule, updateOccurrence, writeTodos } from './todo-state.js';

const day = (year, month, date) => calendarDay(new Date(year, month - 1, date));
const memory = () => { const values = new Map(); return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }; };

test('月历按周一或周日开头，日期连续跨年，闰日存在', () => {
  assert.equal(dateKey(monthDays(2026, 0, 1)[0]), '2025-12-29');
  assert.equal(dateKey(monthDays(2026, 0, 0)[0]), '2025-12-28');
  const february = monthDays(2024, 1, 1).map(dateKey);
  assert.equal(february.length, 35);
  assert.equal(february[february.indexOf('2024-02-29') + 1], '2024-03-01');
});

test('只补齐本月所在的周，不额外显示下一整周', () => {
  const april = monthDays(2026, 3, 1);
  assert.equal(april.length, 35);
  assert.equal(dateKey(april.at(-1)), '2026-05-03');
  assert.equal(dateKey(monthDays(2026, 3, 0).at(-1)), '2026-05-02');
  assert.equal(monthDays(2021, 1, 1).length, 28);
  assert.equal(monthDays(2021, 1, 0).length, 35);
  const may = monthDays(2021, 4, 1);
  assert.equal(may.length, 42);
  assert.ok(may.some((date) => dateKey(date) === '2021-05-31'));
});

test('节日、节气和农历独立显示；清明优先为节日，闰月不重复节日', () => {
  assert.equal(day(2025, 7, 25).lunar, '闰六月初一');
  assert.equal(day(2020, 6, 25).festivals[0], '端午节');
  assert.ok(!day(2009, 6, 27).festivals.includes('端午节'));
  assert.ok(day(2025, 1, 28).festivals.includes('除夕'));
  const spring = day(2026, 2, 17), qingming = day(2026, 4, 5);
  assert.equal(dayLabels(spring, calendarOptions({ lunar: false })).label, '春节');
  assert.equal(dayLabels(qingming, calendarOptions({ terms: false })).label, '清明节');
  assert.equal(dayLabels(qingming, calendarOptions({ festivals: false })).label, '清明');
  assert.equal(dayLabels(qingming, calendarOptions({ festivals: false, terms: false })).label, '十八');
  assert.equal(dayLabels(qingming, calendarOptions({ festivals: false, terms: false, lunar: false })).full, '');
  assert.ok(day(2026, 10, 1).festivals.includes('国庆节'));
});

test('日历与待办共用截止日期及完成状态，无日期待办不入格', () => {
  const due = '2026-02-17';
  const parent = { id: 'parent', title: '主项', due: null, done: false, children: [{ id: 'child', title: '子项', due, done: false }] };
  const direct = { id: 'direct', title: '当天新增', due, done: false, children: [] };
  const store = memory();
  writeTodos(store, [parent, direct]);
  const tasks = readTodos(store);
  const entries = todosByDay(tasks);
  assert.deepEqual([...entries.keys()], [due]);
  assert.deepEqual(entries.get(due).map(({ item }) => item.title), ['子项', '当天新增']);
  const next = setCalendarDone(tasks, entries.get(due)[0], true);
  writeTodos(store, next);
  assert.equal(readTodos(store)[0].children[0].done, true);
  assert.equal(readTodos(store)[0].done, false);
  assert.equal(readTodos(store)[1].done, false);
  assert.equal(tasks[0].children[0].done, false);
});

test('公历周期闰日回落、完成及跳过只影响单次，跨重启保留', () => {
  const task = { id: 'annual', title: '生日', done: false, children: [], ...todoSchedule(null, '2024-02-29', 'solar') };
  const range = (year) => [new Date(year, 1, 1), new Date(year, 1, 29)];
  const occurrence = todosByDay([task], ...range(2025)).get('2025-02-28')[0];
  const next = setCalendarDone([task], occurrence, true);
  const store = memory();
  writeTodos(store, next);
  const saved = readTodos(store)[0];
  assert.equal(activeTodo(saved, new Date(2025, 1, 27)).done, true);
  assert.equal(activeTodo(saved, new Date(2026, 1, 27)).done, false);
  assert.equal(todosByDay([saved], ...range(2028)).get('2028-02-29')[0].item.done, false);
  const skipped = updateOccurrence(saved, '2026-02-28', 'skipped');
  assert.equal(todosByDay([skipped], ...range(2026)).size, 0);
  assert.equal(activeTodo(skipped, new Date(2026, 1, 27)).due, '2027-02-28');
  assert.deepEqual(todoSchedule(saved, saved.due, 'solar').repeat, saved.repeat);
});

test('农历生日跨公历年、逢小月回落，闰月生日只在普通月重复', () => {
  const annual = (due) => ({ id: due, title: '农历生日', done: false, children: [], ...todoSchedule(null, due, 'lunar') });
  const eve = annual('2024-02-09'); // 农历腊月三十
  const entries = todosByDay([eve], new Date(2024, 11, 30), new Date(2025, 1, 2));
  assert.deepEqual([...entries.keys()], ['2025-01-28']);
  assert.equal(activeTodo(eve, new Date(2025, 0, 1)).due, '2025-01-28');
  const leap = annual('2020-05-23'); // 闰四月初一
  const later = todosByDay([leap], new Date(2020, 3, 20), new Date(2021, 5, 30));
  assert.deepEqual([...later.keys()], ['2021-05-12']);
});

test('月历设置随布局重读，日历不是文件归组目标', () => {
  const store = memory();
  const calendar = calendarOptions({ lunar: false, weekStart: 0 });
  const panel = { id: 'calendar', kind: 'calendar', name: '日历', calendar, ...newPanelPlacement([], { width: 800, height: 600 }, undefined, 'calendar') };
  const layout = { ...defaultLayout(), panels: [panel] };
  storeLayout(store, layout);
  const restored = loadLayout(store);
  assert.deepEqual(restored, layout);
  assert.equal(groupItems(restored, ['C:\\Desktop\\file.txt'], panel.id), restored);
});
