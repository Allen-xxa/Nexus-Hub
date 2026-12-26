import { invoke } from '@tauri-apps/api/core';

export const clockKey = 'nexus-hub-clock-v1';
export const clockOptions = [['lunar', '农历'], ['week', '周数'], ['pillars', '干支纪年'], ['festivals', '节日'], ['weather', '天气']];
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
export const chinaDate = (time = new Date()) => dateFormat.format(time);

export function readClockSettings(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { /* Preserve defaults for unreadable settings. */ }
  return {
    ...Object.fromEntries(clockOptions.map(([key]) => [key, key === 'weather' ? value?.[key] === true : value?.[key] !== false])),
    provider: value?.provider === 'qweather' && value.qweather?.host && value.qweather?.key ? 'qweather' : 'open',
    city: place(value?.city),
    qweather: typeof value?.qweather?.host === 'string' && typeof value.qweather.key === 'string' ? value.qweather : { host: '', key: '' },
  };
}

function place(value) {
  if (typeof value?.name !== 'string' || !value.name || !Number.isFinite(value.latitude) || Math.abs(value.latitude) > 90 || !Number.isFinite(value.longitude) || Math.abs(value.longitude) > 180) return null;
  return { name: value.name, area: typeof value.area === 'string' ? value.area : '', latitude: value.latitude, longitude: value.longitude };
}

const conditions = new Map([
  [0, '晴'], [1, '少云'], [2, '多云'], [3, '阴'], [45, '雾'], [48, '雾凇'],
  [51, '小毛毛雨'], [53, '毛毛雨'], [55, '强毛毛雨'], [56, '小冻毛毛雨'], [57, '强冻毛毛雨'],
  [61, '小雨'], [63, '中雨'], [65, '大雨'], [66, '小冻雨'], [67, '强冻雨'],
  [71, '小雪'], [73, '中雪'], [75, '大雪'], [77, '雪粒'], [80, '小阵雨'], [81, '阵雨'], [82, '强阵雨'],
  [85, '小阵雪'], [86, '强阵雪'], [95, '雷雨'], [96, '雷雨伴冰雹'], [99, '强雷雨伴冰雹'],
]);

export function forecastFor(data, provider, day) {
  let min, max, condition, attributions;
  if (provider === 'qweather') {
    const entry = data?.days?.find((item) => item.forecastStartTime?.slice(0, 10) === day);
    min = entry?.temperatureMin?.value;
    max = entry?.temperatureMax?.value;
    const light = entry?.daytime?.condition?.text, dark = entry?.nighttime?.condition?.text;
    condition = light && dark && light !== dark ? `白天${light} / 夜间${dark}` : light || dark;
    attributions = Array.isArray(data?.metadata?.attributions) ? data.metadata.attributions.filter((text) => typeof text === 'string' && text) : [];
  } else {
    const daily = data?.daily;
    const index = daily?.time?.indexOf(day) ?? -1;
    min = daily?.temperature_2m_min?.[index];
    max = daily?.temperature_2m_max?.[index];
    condition = conditions.get(daily?.weather_code?.[index]) ?? '天气未知';
    attributions = [];
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max || typeof condition !== 'string' || !condition) throw new Error('天气服务未返回当天预报。');
  return { min: Math.round(min), max: Math.round(max), condition, attributions };
}

async function queryWeather(query, qweather) {
  try { return JSON.parse(await invoke('clock_weather', { query, qweather })); }
  catch (error) { throw new Error(typeof error === 'string' ? error : '天气服务返回了无法读取的数据。'); }
}

export async function searchCities(name, provider, qweather) {
  const data = await queryWeather({ type: 'search', name }, provider === 'qweather' ? qweather : null);
  if (provider === 'qweather' && data.code !== '200' && data.code !== '404') {
    throw new Error(`和风天气地区查询失败（${data.code || '无状态'}）。`);
  }
  const entries = provider === 'qweather' ? data.location : data.results;
  if (!Array.isArray(entries)) return [];
  return entries.map((item) => place({
    name: item.name, area: [...new Set([item.admin1 ?? item.adm1, item.admin2 ?? item.adm2, item.admin3].filter(Boolean))].filter((part) => part !== item.name).join(' · '),
    latitude: Number(item.latitude ?? item.lat), longitude: Number(item.longitude ?? item.lon),
  })).filter(Boolean);
}

export async function loadClockWeather(city, provider, qweather, day = chinaDate()) {
  const { latitude, longitude } = city;
  return forecastFor(await queryWeather({ type: 'daily', latitude, longitude }, provider === 'qweather' ? qweather : null), provider, day);
}

const textList = (items) => Array.isArray(items) ? items.filter((text) => typeof text === 'string' && text) : [];
const textOrEmpty = (text) => typeof text === 'string' ? text : '';
const alertSeverity = ['unknown', 'minor', 'moderate', 'severe', 'extreme'];
const alertColors = { blue: '蓝色', yellow: '黄色', orange: '橙色', red: '红色' };
const indexTypes = ['3', '5', '1'];

export function alertsFor(data, now = Date.now()) {
  const attributions = textList(data?.metadata?.attributions);
  if (data?.metadata?.zeroResult === true) return { items: [], attributions };
  if (!Array.isArray(data?.alerts)) throw new Error('和风天气未返回预警数据。');
  const superseded = new Set(data.alerts.flatMap((entry) => textList(entry?.messageType?.supersedes)));
  const items = data.alerts.flatMap((entry) => {
    if (typeof entry?.id !== 'string' || typeof entry.headline !== 'string' || !entry.headline
        || superseded.has(entry.id) || entry.messageType?.code === 'cancel') return [];
    const expires = Date.parse(entry.expireTime);
    if (expires <= now || Date.parse(entry.effectiveTime) > now) return [];
    const code = entry.color?.code;
    const color = typeof code === 'string' && Object.hasOwn(alertColors, code) ? code : null;
    const event = entry.eventType?.name;
    return [{ id: entry.id, color, title: typeof event === 'string' && event ? `${event}${alertColors[color] ?? ''}预警` : entry.headline,
      headline: entry.headline, sender: textOrEmpty(entry.senderName), description: textOrEmpty(entry.description), instruction: textOrEmpty(entry.instruction),
      expires, priority: alertSeverity.indexOf(entry.severity), time: Date.parse(entry.issuedTime) || 0 }];
  }).sort((a, b) => b.priority - a.priority || b.time - a.time);
  if (data.alerts.length && !data.alerts.some((entry) => typeof entry?.id === 'string')) throw new Error('和风天气预警格式有误。');
  return { items, attributions };
}

export function indicesFor(data, day) {
  if (data?.code !== '200' || !Array.isArray(data.daily)) throw new Error('和风天气未返回生活指数。');
  const items = indexTypes.flatMap((type) => {
    const entry = data.daily.find((item) => item?.date === day && item.type === type && typeof item.name === 'string' && typeof item.category === 'string');
    return entry ? [{ type, name: entry.name, category: entry.category, text: textOrEmpty(entry.text) }] : [];
  });
  return { items, attributions: [...textList(data.refer?.sources), ...textList(data.refer?.license)] };
}

export async function loadClockAlerts(city, qweather) {
  return alertsFor(await queryWeather({ type: 'alerts', ...city }, qweather));
}

export async function loadClockIndices(city, qweather, day) {
  return indicesFor(await queryWeather({ type: 'indices', ...city }, qweather), day);
}

export function openWeatherGuide(guide) { return invoke('open_clock_weather_guide', { guide }); }
