import { useEffect } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

export function filePathHint(name, path) {
  const text = `${name}\n位置：${path}`;
  return isTauri() ? { 'data-file-path-tip': text, 'aria-description': `位置：${path}` } : { title: text };
}

export function useFilePathTooltip(workbench, enabled) {
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    const surface = workbench.current;
    let pending, row, shown;
    const send = (text) => invoke('file_path_tooltip', { text }).catch(() => {});
    const cancel = () => {
      clearTimeout(pending);
      row = null;
      if (shown) { shown = false; send(null); }
    };
    const enter = (event) => {
      if (event.pointerType !== 'mouse' || event.buttons) return;
      const next = event.target.closest('[data-file-path-tip]');
      if (!next || row === next) return;
      cancel();
      row = next;
      pending = setTimeout(() => {
        if (!next.isConnected || !next.matches(':hover')) return;
        shown = true;
        send(next.dataset.filePathTip);
      }, 650);
    };
    const leave = (event) => {
      if (row?.contains(event.target) && !row.contains(event.relatedTarget)) cancel();
    };
    const cancelOn = ['pointerdown', 'pointercancel', 'contextmenu', 'keydown', 'scroll'];
    surface.addEventListener('pointerover', enter);
    surface.addEventListener('pointerout', leave);
    for (const type of cancelOn) surface.addEventListener(type, cancel, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', cancel);
    return () => {
      cancel();
      surface.removeEventListener('pointerover', enter);
      surface.removeEventListener('pointerout', leave);
      for (const type of cancelOn) surface.removeEventListener(type, cancel, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
    };
  }, [workbench, enabled]);
}
