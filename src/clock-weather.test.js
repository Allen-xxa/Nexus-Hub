import test from 'node:test';
import assert from 'node:assert/strict';
import { alertsFor, chinaDate, forecastFor, indicesFor, readClockSettings } from './clock-weather.js';

test('已有时钟仍默认显示日历，天气默认关闭，保存的开关彼此独立', () => {
  const defaults = readClockSettings(null);
  assert.deepEqual([defaults.lunar, defaults.week, defaults.pillars, defaults.festivals, defaults.weather, defaults.provider], [true, true, true, true, false, 'open']);
  assert.deepEqual(readClockSettings('{broken'), defaults);
  assert.equal(readClockSettings('{"lunar":false,"festivals":true}').festivals, true);
  assert.equal(readClockSettings('{"lunar":false,"festivals":true}').lunar, false);
});

test('天气取所选地区当天的最高最低，不能把昨天当成今天', () => {
  const day = chinaDate(new Date('2026-12-25T16:05:00Z'));
  assert.equal(day, '2026-12-26');
  const open = { daily: { time: ['2026-12-25', day], weather_code: [1, 71], temperature_2m_min: [2, -2.1], temperature_2m_max: [9, 4.2] } };
  assert.deepEqual(forecastFor(open, 'open', day), { min: -2, max: 4, condition: '小雪', attributions: [] });
  assert.throws(() => forecastFor(open, 'open', '2026-12-27'), /未返回当天/);
  const qweather = { metadata: { attributions: ['https://developer.qweather.com/attribution.html'] }, days: [{ forecastStartTime: `${day}T00:00+08:00`, temperatureMin: { value: 4 }, temperatureMax: { value: 12 }, daytime: { condition: { text: '小雨' } }, nighttime: { condition: { text: '阴' } } }] };
  assert.deepEqual(forecastFor(qweather, 'qweather', day), { min: 4, max: 12, condition: '白天小雨 / 夜间阴', attributions: qweather.metadata.attributions });
});

test('预警只显示当前有效且未取消或替换的消息，严重预警优先；空结果与错误不同', () => {
  const now = Date.parse('2026-12-26T12:00+08:00');
  const alert = (id, extra = {}) => ({ id, headline: '气象台发布大风预警', eventType: { name: '大风' }, color: { code: 'blue' }, severity: 'minor', ...extra });
  const data = { metadata: { attributions: ['数据声明'] }, alerts: [
    alert('old'), alert('cancelled'), alert('expired', { expireTime: '2026-12-26T11:00+08:00' }),
    alert('future', { effectiveTime: '2026-12-26T13:00+08:00' }),
    alert('new', { messageType: { code: 'update', supersedes: ['old'] } }),
    alert('cancellation', { messageType: { code: 'cancel', supersedes: ['cancelled'] } }),
    alert('serious', { severity: 'severe', color: { code: 'red' } }),
    alert('yellow', { severity: 'moderate', color: { code: 'yellow' } }),
    alert('unknown', { severity: 'unknown', color: { code: '__proto__' } }),
  ] };
  const parsed = alertsFor(data, now);
  assert.deepEqual(parsed.items.map(({ id, title, color }) => [id, title, color]), [
    ['serious', '大风红色预警', 'red'], ['yellow', '大风黄色预警', 'yellow'],
    ['new', '大风蓝色预警', 'blue'], ['unknown', '大风预警', null],
  ]);
  assert.deepEqual(parsed.attributions, ['数据声明']);
  assert.deepEqual(alertsFor({ metadata: { zeroResult: true } }, now).items, []);
  assert.throws(() => alertsFor({ code: '403' }, now));
});

test('生活指数取当天穿衣、紫外线和运动，并保留来源信息', () => {
  const day = '2026-12-26';
  const index = (type, name, date = day) => ({ type, date, name, category: '适宜', text: '建议' });
  const data = { code: '200', daily: [index('1', '运动'), index('2', '洗车'), index('3', '旧数据', '2026-12-25'), index('3', '穿衣'), index('5', '紫外线')], refer: { sources: ['数据来源'], license: ['数据许可'] } };
  const parsed = indicesFor(data, day);
  assert.deepEqual(parsed.items.map(({ name }) => name), ['穿衣', '紫外线', '运动']);
  assert.deepEqual(parsed.attributions, ['数据来源', '数据许可']);
  assert.throws(() => indicesFor({ code: '403' }, day));
});
