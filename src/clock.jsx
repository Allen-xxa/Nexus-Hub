import React, { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clockCalendar } from './clock-calendar.js';
import { chinaDate, clockKey, clockOptions, loadClockAlerts, loadClockIndices, loadClockWeather, openWeatherGuide, searchCities } from './clock-weather.js';
import { desktopTooltip } from './file-path-tooltip.js';
import { storage } from './storage.js';

const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const beijing = { latitude: 39.9, longitude: 116.4 };

export function useClockWeather({ weather, city, provider, qweather }, visible) {
  const [result, setResult] = useState(null);
  const identity = weather && visible && city ? JSON.stringify([provider, city.latitude, city.longitude, provider === 'qweather' ? qweather.host : '']) : '';
  const { latitude, longitude } = city ?? {};
  const { host, key } = qweather;
  useEffect(() => {
    if (!identity) return;
    let active = true, pending = false, requestedDay, next = 0;
    const refresh = async () => {
      const day = chinaDate();
      if (pending || (requestedDay === day && Date.now() < next)) return;
      pending = true;
      requestedDay = day;
      try {
        const data = await loadClockWeather({ latitude, longitude }, provider, { host, key }, day);
        if (active) setResult({ identity, day, data });
        next = Date.now() + 3600000;
      } catch {
        if (active) setResult((previous) => previous?.identity === identity && previous.day === day && previous.data ? previous : { identity, day });
        next = Date.now() + 600000;
      } finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(refresh, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [identity, latitude, longitude, provider, host, key]);
  return result?.identity === identity && result.day === chinaDate() ? result : null;
}

function useWeatherDetails(settings, visible, day) {
  const { latitude, longitude } = settings.city ?? {};
  const { host, key } = settings.qweather;
  const location = visible && settings.weather && settings.city && settings.provider === 'qweather' ? `${host}:${latitude},${longitude}` : '';
  const [details, setDetails] = useState(null);
  useEffect(() => {
    if (!location) return;
    let stopped = false;
    let nextAlerts = 0, nextIndices = 0;
    const city = { latitude, longitude }, credentials = { host, key };
    const store = (field, value) => {
      if (!stopped) setDetails((previous) => ({ ...(previous?.location === location && previous.key === key && previous.day === day ? previous : { location, key, day }), [field]: value }));
    };
    const refresh = () => {
      const now = Date.now();
      if (now >= nextAlerts) {
        nextAlerts = now + 600000;
        loadClockAlerts(city, credentials).then((data) => store('alerts', data), () => store('alerts', null));
      }
      if (now >= nextIndices) {
        nextIndices = now + 3600000;
        loadClockIndices(city, credentials, day).then((data) => store('indices', data), () => {
          nextIndices = Date.now() + 600000;
          store('indices', null);
        });
      }
    };
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => { stopped = true; clearInterval(timer); };
  }, [location, key, day, latitude, longitude, host]);
  return details?.location === location && details.key === key && details.day === day ? details : null;
}

function Gear() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="M10.2 3.4h3.6l.7 2.3 2 .9 2.2-1.1 2.5 2.5-1.1 2.2.9 2 .1 0 2.2.7v3.6l-2.3.7-.9 2 1.1 2.2-2.5 2.5-2.2-1.1-2 .9-.7 2.3h-3.6l-.7-2.3-2-.9-2.2 1.1-2.5-2.5 1.1-2.2-.9-2-2.3-.7v-3.6l2.3-.7.9-2-1.1-2.2 2.5-2.5 2.2 1.1 2-.9z" transform="translate(2 .65) scale(.8)"/><circle cx="12" cy="12" r="2.75"/></svg>;
}

function WeatherMark({ condition }) {
  const sun = /晴|少云/.test(condition);
  const rain = /雨|雪|冰雹/.test(condition);
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    {sun && !rain ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/></> : <><path d="M6.5 16h11a3.5 3.5 0 1 0-.7-6.9 5 5 0 0 0-9.5 1.4A2.8 2.8 0 1 0 6.5 16Z"/>{rain && <path d="m9 19-1 2m5-2-1 2m5-2-1 2"/>}</>}
  </svg>;
}

export default function ClockFace({ settings, weather, preview, onToggle, onSave }) {
  const [now, setNow] = useState(() => new Date());
  const [source, setSource] = useState(null);
  const settingsId = useId();
  const detailsId = useId();
  useEffect(() => {
    let timer;
    const tick = () => {
      const current = new Date();
      setNow(current);
      timer = setTimeout(tick, 1000 - current.getMilliseconds());
    };
    tick();
    return () => clearTimeout(timer);
  }, []);
  const [year, month, day] = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  const calendar = useMemo(() => clockCalendar(year, month, day, settings.week), [year, month, day, settings.week]);
  const time = timeFormat.format(now);
  const festivals = settings.festivals && calendar.festivals;
  const today = chinaDate(now);
  const data = weather?.day === today ? weather.data : null;
  const condition = data && `${settings.city?.name} · ${data.condition}`;
  const detailed = settings.weather && settings.provider === 'qweather' && !!settings.city;
  const details = useWeatherDetails(settings, !preview, today);
  const alerts = details?.alerts?.items.filter((item) => !(item.expires <= now.getTime())) ?? [];
  const WeatherSummary = detailed && !preview ? 'button' : 'div';
  return <>
    {!preview && <button type="button" className="icon-control clock-settings-button" aria-label="时钟设置" {...desktopTooltip('时钟设置')} aria-expanded={!!source} aria-controls={source ? settingsId : undefined} onClick={(event) => setSource(source ? null : event.currentTarget)}><Gear /></button>}
    <div className="clock-header">
      <time className="clock-time" dateTime={time}><span className="clock-digits">{time}</span></time>
      {settings.weather && <WeatherSummary className="clock-weather" data-alert-color={alerts[0]?.color ?? undefined} {...(detailed && !preview ? { type: 'button', popoverTarget: detailsId, ...desktopTooltip('查看天气预警与生活指数'), 'aria-label': `查看天气详情${alerts.length ? `，${alerts.length}条预警` : ''}` } : {})}>
        {data ? <><span className="clock-temperature">{`${data.min} ~ ${data.max}°C`}</span><span className="clock-condition" {...desktopTooltip(condition)}><WeatherMark condition={data.condition} /><span>{condition}</span></span></>
          : <span>{!settings.city ? '请在设置中选择地区' : weather?.day === today ? '天气暂不可用' : '正在获取天气…'}</span>}
        {alerts.length > 0 && <span className="clock-alert-label" {...desktopTooltip(alerts[0].headline)}>{alerts[0].title}{alerts.length > 1 && ` +${alerts.length - 1}`}</span>}
      </WeatherSummary>}
    </div>
    <div className="clock-calendar">
      <p className="clock-date">{calendar.civil}</p>
      {(settings.lunar || festivals) && <p>{settings.lunar && calendar.lunar}{settings.lunar && festivals && ' · '}{festivals && <span className="clock-festivals">{festivals}</span>}</p>}
      {settings.pillars && <p>{calendar.pillars}</p>}
    </div>
    {!preview && detailed && <WeatherDetails key={`${settings.city.latitude},${settings.city.longitude},${settings.qweather.host}`} id={detailsId} city={settings.city.name} details={details} alerts={alerts} onToggle={onToggle} />}
    {!preview && source && <ClockSettings id={settingsId} source={source} settings={settings} credits={data?.attributions} onToggle={onToggle} onClose={() => setSource(null)} onSave={onSave} />}
  </>;
}

function WeatherDetails({ id, city, details, alerts, onToggle }) {
  const popup = useRef(null);
  const updateRegion = useEffectEvent(onToggle);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (popup.current?.matches(':popover-open')) updateRegion();
    });
    observer.observe(popup.current);
    return () => observer.disconnect();
  }, []);
  const credits = [...new Set([...(details?.alerts?.attributions ?? []), ...(details?.indices?.attributions ?? [])])];
  const indices = details?.indices?.items;
  return <div ref={popup} id={id} className="panel-actions clock-settings-popup clock-weather-details" popover="auto" role="dialog" aria-labelledby={`${id}-title`} onToggle={onToggle}>
    <header><h2 id={`${id}-title`}>{city}天气</h2><button type="button" className="clock-guide" popoverTarget={id} popoverTargetAction="hide" aria-label="关闭天气详情">关闭</button></header>
    <section aria-labelledby={`${id}-alerts`}>
      <h3 id={`${id}-alerts`}>天气预警</h3>
      {alerts.length ? alerts.map((entry) => <article key={entry.id}>
        <h4>{entry.headline}</h4>
        {entry.sender && <p className="clock-weather-muted">{entry.sender}</p>}
        {entry.description && <p>{entry.description}</p>}
        {entry.instruction && <p>{entry.instruction}</p>}
      </article>) : <p className="clock-weather-muted">{details?.alerts === undefined ? '正在查询预警…' : details.alerts ? '当前暂无预警' : '预警暂不可用，请以当地气象部门发布为准。'}</p>}
    </section>
    <section aria-labelledby={`${id}-indices`}>
      <h3 id={`${id}-indices`}>生活指数</h3>
      {indices?.length ? indices.map((entry) => <article key={entry.type}>
        <h4>{entry.name} <span className="clock-weather-muted">· {entry.category}</span></h4>
        {entry.text && <p>{entry.text}</p>}
      </article>) : <p className="clock-weather-muted">{details?.indices === undefined ? '正在查询指数…' : '生活指数暂不可用'}</p>}
    </section>
    <footer className="clock-weather-muted"><p>和风天气</p>{credits.map((credit) => <p key={credit}>{credit}</p>)}</footer>
  </div>;
}

function ClockSettings({ id, source, settings, credits, onToggle, onClose, onSave }) {
  const popover = useRef();
  const [draft, setDraft] = useState(settings);
  const [query, setQuery] = useState('');
  const [cities, setCities] = useState([]);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [tested, setTested] = useState('');
  const update = (values) => setDraft((value) => ({ ...value, ...values }));
  const credential = { host: draft.qweather.host.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, ''), key: draft.qweather.key.trim() };
  const signature = JSON.stringify(credential);
  const hadCredential = settings.qweather.host && settings.qweather.key && signature === JSON.stringify(settings.qweather);
  const requiresTest = draft.weather && draft.provider === 'qweather' && !hadCredential && tested !== signature;
  const updateRegion = useEffectEvent(onToggle);
  useLayoutEffect(() => {
    const element = popover.current;
    element.showPopover({ source });
    updateRegion();
    // Switching providers or showing search results changes the native hit region.
    const observer = new ResizeObserver(() => updateRegion());
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (element.matches(':popover-open')) element.hidePopover();
      updateRegion();
    };
  }, [source]);

  async function run(action, task) {
    if (busy) return;
    setError(''); setNotice(''); setBusy(action);
    try { await task(); } catch (err) { setError(err.message || String(err)); } finally { setBusy(''); }
  }
  function search() {
    if (!query.trim()) return;
    setCities([]);
    void run('search', async () => {
      const results = await searchCities(query.trim(), draft.provider, credential);
      setCities(results);
      if (!results.length) setNotice('未找到地区，试试城市名称。');
    });
  }
  function testConnection() {
    void run('test', async () => {
      await loadClockWeather(draft.city ?? beijing, 'qweather', credential);
      setTested(signature);
      setNotice('连接成功。保存后生效。');
    });
  }
  function save(event) {
    event.preventDefault();
    void run('save', async () => {
      if (requiresTest) throw new Error('请先测试和风天气连接。');
      const value = draft.weather ? { ...draft, qweather: draft.provider === 'qweather' ? credential : settings.qweather } : { ...draft, provider: settings.provider, qweather: settings.qweather };
      if (!await storage.setItem(clockKey, JSON.stringify(value))) throw new Error('未保存，请重试。');
      onSave(value);
      popover.current?.hidePopover();
    });
  }
  const guide = (name) => openWeatherGuide(name).catch((err) => setError(String(err)));
  return <div ref={popover} id={id} className="panel-actions clock-settings-popup" popover="auto" role="dialog" aria-labelledby={`${id}-title`} onToggle={(event) => {
    if (!event.currentTarget.matches(':popover-open')) onClose();
  }}>
    <form onSubmit={save}>
      <h2 id={`${id}-title`}>时钟设置</h2>
      <fieldset className="clock-options" disabled={!!busy}>
        {clockOptions.map(([key, label]) => <label key={key}><input type="checkbox" checked={draft[key]} onChange={(event) => update({ [key]: event.target.checked })} />{label}</label>)}
      </fieldset>
      {draft.weather && <fieldset className="clock-weather-options" disabled={!!busy}>
        <label className="clock-field">数据源<select value={draft.provider} onChange={(event) => { update({ provider: event.target.value }); setCities([]); setError(''); setNotice(''); }}>
          <option value="open">Open-Meteo（默认，免配置）</option><option value="qweather">和风天气（自定义）</option>
        </select></label>
        <div className="clock-source-details"><button type="button" className="clock-guide" onClick={() => guide(draft.provider === 'qweather' ? 'qweather' : 'open-meteo')}>来源与许可</button>{draft.provider === settings.provider && credits?.map((credit, index) => <p key={index}>{credit}</p>)}</div>
        {draft.provider === 'qweather' && <div className="clock-provider">
          <div className="clock-guides"><button type="button" className="clock-guide" onClick={() => guide('console')}>注册 / 登录和风天气</button><button type="button" className="clock-guide" onClick={() => guide('key')}>如何获取 API Key</button></div>
          <label className="clock-field">API Host<input type="text" value={draft.qweather.host} placeholder="项目专属域名" maxLength={264} autoComplete="off" spellCheck={false} onChange={(event) => { setNotice(''); update({ qweather: { ...draft.qweather, host: event.target.value } }); }} /></label>
          <label className="clock-field">API Key<input type="password" value={draft.qweather.key} maxLength={128} autoComplete="off" onChange={(event) => { setNotice(''); update({ qweather: { ...draft.qweather, key: event.target.value } }); }} /></label>
          <div className="clock-test"><button type="button" className="clock-action" disabled={!credential.host || !credential.key} onClick={testConnection}>{busy === 'test' ? '正在测试…' : '测试连接'}</button><button type="button" className="clock-guide" onClick={() => guide('host')}>在哪里找 API Host？</button></div>
        </div>}
        <label className="clock-field" htmlFor="clock-region">地区</label>
        <div className="clock-search"><input id="clock-region" type="search" value={query} placeholder="输入城市名" maxLength={60} onChange={(event) => { setQuery(event.target.value); setCities([]); setNotice(''); }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); search(); } }} />
          <button type="button" className="clock-action" onClick={search} disabled={!query.trim() || requiresTest}>{busy === 'search' ? '搜索中…' : '搜索'}</button></div>
        {cities.length > 0 && <ul className="clock-cities">{cities.map((city, index) => <li key={index}><button type="button" onClick={() => { update({ city }); setCities([]); setQuery(''); setNotice(''); }}>{city.name}<span>{city.area}</span></button></li>)}</ul>}
        {draft.city && <p className="clock-chosen">已选：{draft.city.name}{draft.city.area && ` · ${draft.city.area}`}</p>}
      </fieldset>}
      {error ? <p className="clock-feedback" role="alert">{error}</p> : notice && <p className="clock-feedback" role="status">{notice}</p>}
      <div className="clock-settings-actions"><button type="button" className="clock-action" autoFocus disabled={!!busy} onClick={() => popover.current.hidePopover()}>取消</button><button type="submit" className="clock-action clock-save" disabled={!!busy || requiresTest}>{busy === 'save' ? '保存中…' : '保存'}</button></div>
    </form>
  </div>;
}
