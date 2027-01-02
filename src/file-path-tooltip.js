import { invoke } from '@tauri-apps/api/core';

const hintSelector = '[data-desktop-tooltip]';

export function desktopTooltip(text, description = text) {
  return text ? { 'data-desktop-tooltip': text, 'aria-description': description || undefined } : {};
}

export function filePathHint(name, path) {
  const description = `位置：${path}`;
  return desktopTooltip(`${name}\n${description}`, description);
}

// One delegated handler per WebView also covers portaled menus and floating notes.
export function startDesktopTooltips() {
  let target, pending, shown, mode, observer;
  const send = (text, anchor = null) => invoke('desktop_tooltip', { text, anchor }).catch(() => {});
  const cancel = () => {
    clearTimeout(pending);
    observer?.disconnect();
    target = null;
    if (shown) { shown = false; send(null); }
  };
  const hint = (node) => node?.closest?.(hintSelector);
  const begin = (next, input) => {
    if (target === next && mode === input) return;
    cancel();
    if (!next) return;
    target = next;
    mode = input;
    pending = setTimeout(() => {
      const valid = () => next.isConnected && !next.closest('[hidden], [inert]')
        && (input === 'mouse' ? next.matches(':hover') : next.contains(document.activeElement));
      const text = next.dataset.desktopTooltip;
      if (!text || !valid()) { cancel(); return; }
      let anchor = null;
      if (input === 'keyboard') {
        const { left, top, right, bottom } = next.getBoundingClientRect();
        const scale = window.devicePixelRatio;
        anchor = [left, top, right, bottom].map((value) => Math.round(value * scale));
      }
      shown = true;
      send(text, anchor);
      observer ??= new MutationObserver(() => {
        if (!valid() || next.dataset.desktopTooltip !== text) cancel();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['data-desktop-tooltip', 'hidden', 'inert'] });
    }, 650);
  };
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'mouse' && !event.buttons) begin(hint(event.target), 'mouse');
  });
  document.addEventListener('pointerout', (event) => {
    if (event.pointerType === 'mouse' && mode === 'mouse' && target !== hint(event.relatedTarget)) cancel();
  });
  document.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible')) begin(hint(event.target), 'keyboard');
  });
  document.addEventListener('focusout', () => { if (mode === 'keyboard') cancel(); });
  document.addEventListener('keydown', (event) => { if (event.key !== 'Tab') cancel(); }, true);
  for (const type of ['pointerdown', 'pointercancel', 'contextmenu', 'scroll', 'toggle', 'visibilitychange']) {
    document.addEventListener(type, cancel, true);
  }
  for (const type of ['blur', 'resize', 'nexus-desktop-blank', 'pagehide']) window.addEventListener(type, cancel);
}
