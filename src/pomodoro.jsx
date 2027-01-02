import React, { useEffect, useRef, useState } from 'react';
import { desktopTooltip } from './file-path-tooltip.js';
import { changeTimer, initialTimer, phases, remainingTime } from './pomodoro-timer.js';

function chime(audio) {
  if (audio?.state !== 'running') return;
  [659.25, 880].forEach((frequency, index) => {
    const start = audio.currentTime + index * 0.17;
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    tone.type = 'sine';
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(0.001, start);
    envelope.gain.exponentialRampToValueAtTime(0.17, start + 0.025);
    envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.48);
    tone.connect(envelope).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.49);
  });
}

export function usePomodoro() {
  const [timer, setTimer] = useState(initialTimer);
  const current = useRef(initialTimer);
  const audio = useRef(null);
  function act(action) {
    const previous = current.current;
    if (action === 'toggle' && previous.deadline === null && window.AudioContext) {
      audio.current ??= new AudioContext();
      if (audio.current.state !== 'running') audio.current.resume().catch(() => {});
    }
    const next = action === 'clear' ? initialTimer : changeTimer(previous, action, Date.now());
    if (next.phase !== previous.phase && action !== 'clear') chime(audio.current);
    if (next !== previous) setTimer(current.current = next);
  }
  const { deadline } = timer;
  useEffect(() => {
    if (deadline === null) return;
    let timeout;
    function check() {
      clearTimeout(timeout);
      if (current.current.deadline !== deadline) return;
      const delay = deadline - Date.now();
      if (delay > 0) timeout = setTimeout(check, delay);
      else act('tick');
    }
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', check);
    };
  }, [deadline]);
  useEffect(() => () => { audio.current?.close().catch(() => {}); audio.current = null; }, []);
  return [timer, act];
}

export function PomodoroFace({ timer, act, preview, Icon }) {
  const [, refresh] = useState(0);
  const { phase, deadline, completed } = timer;
  const running = deadline !== null;
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      const remaining = deadline - Date.now();
      if (remaining > 0) timeout = setTimeout(tick, remaining % 1000 || 1000);
      refresh((n) => n + 1);
    };
    let timeout = setTimeout(tick, Math.max(1, (deadline - Date.now()) % 1000 || 1000));
    return () => clearTimeout(timeout);
  }, [deadline, running]);
  const { label, duration } = phases[phase];
  const remaining = remainingTime(timer, Date.now());
  const seconds = Math.ceil(remaining / 1000);
  const time = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  const paused = !running && remaining < duration;
  const done = completed ? 4 : Math.ceil(phase / 2);
  const state = completed ? '本轮完成' : paused ? `${label} · 已暂停` : label;
  const toggleLabel = running ? `暂停${label}` : paused ? `继续${label}` : completed ? '开始新一轮专注' : `开始${label}`;
  return <div className="pomodoro-face" data-rest={phase % 2 === 1 || completed}>
    <div className="pomodoro-heading">
      <span role="status">{state}<span className="pomodoro-sr">，本轮已完成 {done} 次专注，共 4 次</span></span>
      <span className="pomodoro-round" aria-hidden="true">{[0, 1, 2, 3].map((slot) => <i key={slot} data-step={slot < done ? 'done' : slot === done && phase % 2 === 0 ? 'current' : undefined} />)}</span>
    </div>
    <div className="pomodoro-readout">
      <span className="pomodoro-time" role="timer" aria-label={`剩余 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}>{time}</span>
      <div className="pomodoro-controls" inert={preview}>
        <button type="button" className="pomodoro-toggle" onClick={() => act('toggle')} aria-label={toggleLabel} {...desktopTooltip(toggleLabel)}><Icon name={running ? 'pause' : 'play'} /></button>
        <button type="button" className="pomodoro-reset" disabled={!running && !paused} onClick={() => act('reset')} aria-label={`重置${label}`} {...desktopTooltip(`重置${label}`)}><Icon name="reset" /></button>
      </div>
    </div>
    <div className="pomodoro-track" aria-hidden="true"><span style={{ width: `${completed ? 0 : 100 * Math.min(1, remaining / duration)}%` }} /></div>
  </div>;
}
