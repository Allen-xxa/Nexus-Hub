import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

const send = (event) => invoke('desktop_trace', { event }).catch(() => false);

export function useDesktopTrace(state, screens, editing, wallpaperLoaded) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    send(null).then((active) => { if (live && active) setEnabled(true); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const page = (event) => send({ kind: 'page', event, hidden: document.hidden, focused: document.hasFocus(),
      width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio });
    const listeners = [
      [document, 'visibilitychange', () => page('visibility')],
      [window, 'focus', () => page('focus')],
      [window, 'blur', () => page('blur')],
      [window, 'error', () => page('error')],
      [window, 'unhandledrejection', () => page('rejection')],
    ];
    for (const [target, type, handler] of listeners) target.addEventListener(type, handler);
    const observer = globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask') ? new PerformanceObserver((list) => {
      const durationMs = Math.round(Math.max(0, ...list.getEntries().map(({ duration }) => duration)));
      if (durationMs >= 120) send({ kind: 'long_task', durationMs });
    }) : null;
    observer?.observe({ type: 'longtask' });
    page('loaded');
    const timer = setInterval(() => page('heartbeat'), 60_000);
    return () => {
      clearInterval(timer);
      observer?.disconnect();
      for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled) send({ kind: 'surface', state, screens: screens?.length ?? 0, editing, wallpaperLoaded });
  }, [enabled, state, screens, editing, wallpaperLoaded]);
}
