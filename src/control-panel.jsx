import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { version } from '../package.json';

const power = [
  { id: 'display_off', label: '息屏', icon: 'displayOff' },
  { id: 'lock', label: '锁屏', icon: 'lock' },
  { id: 'restart', label: '重启', icon: 'reset', confirm: '请先保存尚未保存的工作。' },
  { id: 'shutdown', label: '关机', icon: 'power', confirm: '请先保存尚未保存的工作。' },
];
const exitApp = { id: 'exit_app', label: '退出应用', icon: 'exit', confirm: '退出后将恢复 Windows 原生桌面图标。' };
const apps = [
  { id: 'layout', label: '自定义布局', icon: 'view' },
  { id: 'settings', label: '设置', icon: 'settings' },
  { id: 'reset_takeover', label: '重置接管', icon: 'control', title: '恢复桌面图标、清除原生选中状态并重新接管' },
  { id: 'restart_app', label: '重启应用', icon: 'reset' },
  exitApp,
];
const previewAudio = { level: 68, muted: false };

function useSystemAudio(enabled) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const changeAudio = useRef(null);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let running = false;
    let pending = null;

    async function sync() {
      if (running) return;
      running = true;
      try {
        do {
          const change = pending;
          pending = null;
          try {
            const next = await invoke('control_audio', { change });
            if (!stopped && !pending) { setState(next); setError(''); }
          } catch (message) {
            if (!stopped && !pending) { setState(null); setError(String(message)); }
          }
        } while (!stopped && pending);
      } finally { running = false; }
    }

    changeAudio.current = (change) => {
      pending = { ...pending, ...change };
      setState((current) => ({ ...current, ...change }));
      void sync();
    };
    void sync();
    const timer = setInterval(sync, 1000);
    return () => { stopped = true; changeAudio.current = null; clearInterval(timer); };
  }, [enabled]);

  return [state, error, (change) => changeAudio.current?.(change)];
}

export function ControlConfirmForm({ action, onConfirm, onCancel }) {
  return <form onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
    <h2 id="control-dialog-title">{action.id === 'restart' ? '重启电脑' : action.label}？</h2>
    <p id="control-dialog-description" className="text-sm">{action.confirm}</p>
    <div className="file-dialog-actions">
      <button type="button" className="control" autoFocus onClick={onCancel}>取消</button>
      <button type="submit" className="control control-confirm-action">{action.label}</button>
    </div>
  </form>;
}

export function ExitConfirmation() {
  const dialog = useRef(null);
  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  const answer = (confirmed) => invoke('answer_control_exit', { confirmed }).catch(console.error);
  return <dialog ref={dialog} className="exit-confirm-dialog" aria-labelledby="control-dialog-title" aria-describedby="control-dialog-description"
    onCancel={(event) => { event.preventDefault(); answer(false); }}>
    <form onSubmit={(event) => { event.preventDefault(); answer(true); }}>
      <h2 id="control-dialog-title">退出万象工作台？</h2>
      <p id="control-dialog-description">退出后将恢复 Windows 桌面图标。</p>
      <div className="exit-confirm-actions">
        <button type="button" autoFocus onClick={() => answer(false)}>取消</button>
        <button type="submit">退出</button>
      </div>
    </form>
  </dialog>;
}

export function ControlPanel({ preview, online, busy, onAction, Icon }) {
  const [actualAudio, audioError, setAudio] = useSystemAudio(!preview && online);
  const audio = preview ? previewAudio : online ? actualAudio : null;
  const renderActions = (actions) => actions.map((action) => <button key={action.id} className="control" type="button"
    data-danger={action.id === 'shutdown' || undefined} disabled={busy || (!online && ['settings', 'layout'].includes(action.id))}
    onClick={() => onAction(action)} title={action.title}><Icon name={action.icon} /><span>{action.label}</span></button>);

  return <>
    <h2 className="control-panel-title"><span>控制面板</span><span className="control-panel-version">万象 v{version}</span></h2>
    <div className="control-panel-groups" inert={preview}>
      <section className="control-panel-group" aria-label="系统">
        <h3>系统</h3>
        <div className="control-panel-actions control-panel-power">{renderActions(power)}</div>
        <div className="control-panel-audio" title={audioError || undefined}>
          <button className="control-panel-mute" type="button" aria-label="静音" aria-pressed={audio?.muted ?? false}
            disabled={busy || !audio} onClick={() => setAudio({ muted: !audio.muted })}>
            <Icon name={audio?.muted ? 'muted' : 'volume'} />
          </button>
          <input type="range" aria-label="系统音量" min="0" max="100" value={audio?.level ?? 0}
            disabled={busy || !audio || audio.muted} onChange={(event) => setAudio({ level: event.currentTarget.valueAsNumber })} />
          <span className="control-panel-volume">{audio ? audio.muted ? '静音' : `${audio.level}%` : audioError ? '不可用' : '—'}</span>
        </div>
      </section>
      <section className="control-panel-group" aria-label="应用">
        <h3>应用</h3>
        <div className="control-panel-actions control-panel-apps">{renderActions(apps)}</div>
      </section>
    </div>
  </>;
}
