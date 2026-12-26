import test from 'node:test';
import assert from 'node:assert/strict';
import { clockCalendar } from './clock-calendar.js';

test('时钟显示公历、ISO 周、农历、节日和干支年月日', () => {
  assert.deepEqual(clockCalendar(2026, 10, 1), {
    civil: '2026年10月1日 · 星期四 · 第40周', lunar: '农历八月廿一',
    pillars: '丙午年 · 丁酉月 · 戊申日', festivals: '国庆节',
  });
  assert.match(clockCalendar(2025, 12, 29).civil, /星期一 · 第1周$/);
  assert.match(clockCalendar(2021, 1, 1).civil, /星期五 · 第53周$/);
  assert.equal(clockCalendar(2026, 2, 16).festivals, '除夕');
  assert.equal(clockCalendar(2026, 2, 17).festivals, '春节');
  assert.equal(clockCalendar(2026, 4, 5).festivals, '清明节');
  assert.equal(clockCalendar(2023, 3, 22).lunar, '农历闰二月初一');
  assert.equal(clockCalendar(2023, 3, 22).festivals, '');
});
