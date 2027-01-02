import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { desktopTooltip, filePathHint, startDesktopTooltips } from './file-path-tooltip.js';

test('all WebView surfaces use shared hover hints instead of HTML title attributes', () => {
  const source = new URL('./', import.meta.url);
  for (const name of readdirSync(source).filter((name) => /\.(jsx|html)$/.test(name))) {
    const text = readFileSync(new URL(name, source), 'utf8');
    const match = text.match(/\s+title\s*=(?!=)\s*["'{]/);
    assert.equal(match?.[0].trim(), undefined, name);
  }
  assert.deepEqual(desktopTooltip(undefined), {});
  assert.deepEqual(filePathHint('文件', 'example.txt'), {
    'data-desktop-tooltip': '文件\n位置：example.txt',
    'aria-description': '位置：example.txt',
  });
});

test('mouse and keyboard share the delay and dismiss on exit, Escape and dynamic removal', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const document = new EventTarget();
  const window = Object.assign(new EventTarget(), {
    devicePixelRatio: 1.5,
    __TAURI_INTERNALS__: { invoke: (command, args) => { calls.push([command, args]); return Promise.resolve(); } },
  });
  let onMutation;
  Object.assign(globalThis, { document, window, MutationObserver: class {
    constructor(callback) { onMutation = callback; }
    observe() {}
    disconnect() {}
  } });
  t.after(() => { for (const name of ['document', 'window', 'MutationObserver']) delete globalThis[name]; });
  const item = {
    isConnected: true,
    dataset: { desktopTooltip: '时钟设置' },
    matches: () => true,
    closest: (selector) => selector === '[data-desktop-tooltip]' ? item : null,
    contains: (node) => node === item,
    getBoundingClientRect: () => ({ left: 2600, top: 20, right: 2620, bottom: 40 }),
  };
  const icon = { closest: () => item };
  const dispatch = (type, props) => {
    const event = new Event(type);
    for (const [name, value] of Object.entries(props)) Object.defineProperty(event, name, { value });
    document.dispatchEvent(event);
  };
  const mouse = { pointerType: 'mouse', buttons: 0 };
  const show = (anchor) => ['desktop_tooltip', { text: '时钟设置', anchor }];
  const hide = ['desktop_tooltip', { text: null, anchor: null }];
  startDesktopTooltips();
  dispatch('pointerover', { ...mouse, target: item });
  t.mock.timers.tick(649);
  assert.deepEqual(calls, []);
  dispatch('pointerout', { ...mouse, relatedTarget: icon });
  dispatch('pointerover', { ...mouse, target: icon });
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [show(null)]);
  dispatch('pointerout', { ...mouse, relatedTarget: null });
  document.activeElement = item;
  dispatch('focusin', { target: item });
  t.mock.timers.tick(650);
  assert.deepEqual(calls, [show(null), hide, show([3900, 30, 3930, 60])]);
  dispatch('keydown', { key: 'Escape' });
  assert.deepEqual(calls.at(-1), hide);
  dispatch('pointerover', { ...mouse, target: item });
  t.mock.timers.tick(650);
  item.isConnected = false;
  onMutation();
  assert.deepEqual(calls.slice(-2), [show(null), hide]);
});
