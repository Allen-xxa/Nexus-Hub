import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { defaults, imageType, preference, readAppearance } from './preferences.js';
import { storage } from './storage.js';
import './settings.css';

function Switch({ label, hint, checked, disabled, onChange }) {
  return <label className="settings-row">
    <span className="settings-label">{label}{hint && <small>{hint}</small>}</span>
    <input className="settings-switch" type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
  </label>;
}

async function loadImage(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error('请选择 20 MB 以内的 PNG、JPG 或 WebP 图片。');
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片，请换一张重试。'); });
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/webp', .9);
    if (!imageType.test(image)) throw new Error('无法保存这张图片。');
    return image;
  } finally { bitmap.close(); }
}

export default function Settings() {
  const [page, setPage] = useState('general');
  const [error, setError] = useState('');
  const [startup, setStartup] = useState(null);
  const [startupBusy, setStartupBusy] = useState(true);
  const [priority, setPriority] = useState(() => storage.getItem(preference.priority) === 'true');
  const [doubleClick, setDoubleClick] = useState(() => storage.getItem(preference.doubleClick) === 'true');
  const [mappedInPlace, setMappedInPlace] = useState(() => storage.getItem(preference.mappedInPlace) === 'true');
  const [appearance, setAppearance] = useState(() => readAppearance(storage.getItem(preference.appearance)));
  const [image, setImage] = useState(null);
  const [imageBusy, setImageBusy] = useState(true);
  const [resetting, setResetting] = useState(false);
  const fileInput = useRef();
  const revision = useRef(new Map());

  useEffect(() => {
    invoke('startup_status').then(setStartup).catch(setError).finally(() => setStartupBusy(false));
    storage.read(preference.image).then((value) => setImage(imageType.test(value) ? value : null))
      .catch((message) => setError(String(message))).finally(() => setImageBusy(false));
  }, []);

  async function save(key, value, setter, applied) {
    const ticket = (revision.current.get(key) ?? 0) + 1;
    revision.current.set(key, ticket);
    setter(applied);
    setError('');
    try { await storage.setItem(key, value); }
    catch (message) {
      if (revision.current.get(key) !== ticket) return;
      const saved = storage.getItem(key);
      setter(key === preference.appearance ? readAppearance(saved) : saved === 'true');
      setError(String(message));
    }
  }
  const changeAppearance = (next) => save(preference.appearance, JSON.stringify(next), setAppearance, next);
  async function changeStartup(enabled) {
    setStartupBusy(true);
    setError('');
    try { await invoke('set_startup', { enabled }); setStartup(enabled); }
    catch (message) { setError(String(message)); }
    finally { setStartupBusy(false); }
  }
  async function changeImage(file, reset = false) {
    setImageBusy(true);
    setResetting(reset);
    setError('');
    try {
      const next = file ? await loadImage(file) : null;
      await storage.setItem(preference.image, next);
      setImage(next);
      if (reset) await changeAppearance(defaults);
    } catch (message) { setError(message instanceof Error ? message.message : String(message)); }
    finally { setImageBusy(false); setResetting(false); }
  }
  const transparency = 100 - (appearance.opacity ?? 83);
  return <main className="settings-page">
    <nav className="settings-nav" aria-label="设置分类">
      <button type="button" id="settings-general" aria-current={page === 'general' ? 'page' : undefined} onClick={() => setPage('general')}>常规</button>
      <button type="button" id="settings-appearance" aria-current={page === 'appearance' ? 'page' : undefined} onClick={() => setPage('appearance')}>外观</button>
    </nav>
    <div className="settings-content" key={page} role="region" aria-labelledby={`settings-${page}`}>
      {page === 'general' ? <>
        <section className="settings-group" aria-labelledby="startup-options">
          <h2 id="startup-options">启动</h2>
          <Switch label="开机启动" hint={startup === null && !startupBusy ? '仅便携版可用' : '登录 Windows 后自动打开工作台'} checked={startup === true} disabled={startupBusy || startup === null} onChange={changeStartup} />
          <Switch label="高优先级启动" hint="下次启动生效，不影响自启顺序" checked={priority} onChange={(value) => save(preference.priority, String(value), setPriority, value)} />
        </section>
        <section className="settings-group" aria-labelledby="desktop-options">
          <h2 id="desktop-options">桌面</h2>
          <Switch label="双击桌面空白处隐藏桌面内容" hint="隐藏盒子、组件和图标，再双击恢复" checked={doubleClick} onChange={(value) => save(preference.doubleClick, String(value), setDoubleClick, value)} />
          <Switch label="在资源管理器中打开映射盒子里的文件夹" hint="关闭后，双击文件夹会在盒内打开" checked={!mappedInPlace} onChange={(value) => save(preference.mappedInPlace, String(!value), setMappedInPlace, !value)} />
        </section>
      </> : <>
        <section className="settings-group" aria-labelledby="background-options">
          <h2 id="background-options">组件背景</h2>
          <label className="settings-row"><span className="settings-label">透明度</span><span className="settings-slider">
            <input type="range" min="0" max="100" value={transparency} aria-label="组件背景透明度" aria-valuetext={`${transparency}%`} disabled={resetting} style={{ '--fill': `${transparency}%` }} onChange={(e) => changeAppearance({ ...appearance, opacity: 100 - Number(e.target.value) })} />
            <span className="settings-value" aria-hidden="true">{transparency}%</span>
          </span></label>
          <label className="settings-row"><span className="settings-label">颜色</span><span className="settings-inline">
            <input type="color" value={appearance.color ?? '#0c1927'} aria-label="组件背景颜色" disabled={resetting} onChange={(e) => changeAppearance({ ...appearance, color: e.target.value })} />
          </span></label>
          <div className="settings-row"><span className="settings-label">图片</span><span className="settings-inline">
            {image && <img className="settings-thumbnail" src={image} alt="当前组件背景" />}
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => {
              const file = e.target.files[0];
              e.target.value = '';
              if (file) changeImage(file);
            }} />
            <button type="button" disabled={imageBusy} onClick={() => fileInput.current.click()}>{image ? '更换图片' : '选择图片'}</button>
            {image && <button className="settings-quiet" type="button" disabled={imageBusy} onClick={() => changeImage(null)}>移除</button>}
          </span></div>
        </section>
        <section className="settings-group" aria-labelledby="shape-options">
          <h2 id="shape-options">边角与标题</h2>
          <label className="settings-row"><span className="settings-label">组件圆角</span><span className="settings-slider">
            <input type="range" min="0" max="64" value={appearance.radius} aria-label="组件圆角" aria-valuetext={`${appearance.radius} px`} disabled={resetting} style={{ '--fill': `${appearance.radius / 64 * 100}%` }} onChange={(e) => changeAppearance({ ...appearance, radius: Number(e.target.value) })} />
            <span className="settings-value" aria-hidden="true">{appearance.radius} px</span>
          </span></label>
          <Switch label="显示盒子标题" checked={appearance.titles} disabled={resetting} onChange={(titles) => changeAppearance({ ...appearance, titles })} />
        </section>
      </>}
      {error && <p className="settings-error" role="alert">{error}</p>}
    </div>
    {page === 'appearance' && <footer className="settings-footer"><button type="button" disabled={imageBusy} onClick={() => changeImage(null, true)}>恢复默认外观</button></footer>}
  </main>;
}
