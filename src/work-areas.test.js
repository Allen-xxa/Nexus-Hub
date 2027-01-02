import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLayout, rewriteFilePaths, splitPanel, storeLayout } from './layout.js';
import { dropTiles, projectPanels, projectTiles, retainDesktopPositions, savedPanelPosition, screenAt, screenForRect, screenPreview, wallpaperRects, workAreas } from './work-areas.js';

const main = { id: 'main', x: 400, y: 0, width: 800, height: 600 };
const side = { id: 'side', x: 0, y: 120, width: 400, height: 400 };
const panel = { id: 'box', name: 'Box', x: 20, y: 30, width: 250, height: 140, screen: 'side' };

test('工作区保留左右错位和间隙，不允许盒子跨缝落位', () => {
  const screens = workAreas([{ id: 'main', rect: [500, 0, 1500, 750] }, { id: 'side', rect: [0, 150, 500, 650] }], { scale: 1.25 });
  assert.deepEqual(screens, [main, side]);
  assert.equal(screenAt(screens, 399, 119), undefined);
  assert.equal(screenAt(screens, 400, 119), screens[0]);
  assert.equal(screenForRect(screens, { ...panel, x: 380, y: 180 }), undefined);
});

test('壁纸按每块完整显示器独立铺设，不受任务栏和屏幕错位影响', () => {
  const screens = [
    { id: 'main', rect: [500, 0, 1500, 750], monitor: [500, -50, 1500, 750] },
    { id: 'side', rect: [0, 150, 500, 650], monitor: [0, 150, 500, 700] },
  ];
  assert.deepEqual(wallpaperRects(screens, 1.25), [
    { id: 'main', x: 400, y: -40, width: 800, height: 640 },
    { id: 'side', x: 0, y: 120, width: 400, height: 440 },
  ]);
  assert.deepEqual(wallpaperRects(screens.slice(0, 1), 1.25).map(({ id }) => id), ['main']);
});

test('单屏预览包含该屏实际任务栏，组件仍只能放在工作区内', () => {
  const data = [
    { id: 'main', rect: [0, 0, 1920, 1040], monitor: [0, 0, 1920, 1080] },
    { id: 'side', rect: [-1240, -100, 0, 924], monitor: [-1280, -100, 0, 924] },
  ];
  const screens = workAreas(data, { scale: 1.25 });
  assert.deepEqual(screenPreview(screens[0], data[0].monitor, 1.25), {
    frame: { x: 0, y: 0, width: 1536, height: 864 }, reserved: [0, 0, 32, 0],
  });
  assert.deepEqual(screenPreview(screens[1], data[1].monitor, 1.25), {
    frame: { x: -1024, y: -80, width: 1024, height: 819 }, reserved: [0, 0, 0, 32],
  });
  assert.equal(screenAt([screens[0]], 30, 850), undefined);
  assert.equal(screenAt([screens[0]], -30, 50), undefined);
  assert.deepEqual(screenPreview(screens[1], undefined, 1.25), { frame: screens[1], reserved: [0, 0, 0, 0] });
});

test('副屏断开时临时落在剩余屏，不移动已有盒子，重接按原屏坐标恢复', () => {
  const homeBox = { ...panel, id: 'home', x: 0, y: 0, screen: undefined };
  const saved = [panel, homeBox];
  const primary = { ...main, x: 0 };
  const [temporary, native] = projectPanels(saved, [primary], 'main');
  assert.deepEqual(native, homeBox);
  assert.equal(temporary.x, 250);
  assert.deepEqual(projectPanels(saved, [main, side], 'main')[0], { ...panel, y: 150 });
  assert.deepEqual(savedPanelPosition(temporary, primary), { x: 250, y: 0, width: 250, height: 140, screen: 'main' });
  assert.equal(panel.x, 20);
});

test('散图标每屏独立填充，手动摆位不重复，断开后可自动回填', () => {
  const s = { ...side, x: 100, y: 0, width: 100, height: 100 };
  const p = { ...main, x: 0, width: 100, height: 100 };
  const opts = { overrides: { fixed: [50, 0, 'side'] }, home: 'main' };
  const paths = ['a', 'b', 'c', 'd', 'e', 'fixed'];
  const result = projectTiles(paths, [50, 50], [], [p, s], opts);
  assert.deepEqual(result.tiles.map(({ path, x, y }) => [path, x, y]), [
    ['a', 0, 0], ['b', 0, 50], ['c', 50, 0], ['d', 50, 50], ['fixed', 150, 0], ['e', 100, 0],
  ]);
  assert.deepEqual(projectTiles(['fixed'], [50, 50], [], [p], opts).tiles.map(({ x, y }) => [x, y]), [[0, 0]]);
});

test('散图标移到空位后，其余图标原地不动，旧空位不补齐', () => {
  const s = { ...main, x: 0, width: 150, height: 150 };
  const paths = ['a', 'b', 'c'];
  const opts = { home: s.id };
  const before = projectTiles(paths, [50, 50], [], [s], opts).tiles;
  const drop = dropTiles([{ path: 'a', offset: [0, 0] }], [50, 50], before[0], [0, 0], before.slice(1), s);
  assert.ok(drop);
  const overrides = retainDesktopPositions(before, [s], {}, drop);
  const after = projectTiles(paths, [50, 50], [], [s], { ...opts, overrides }).tiles;
  assert.deepEqual(after, [{ ...before[0], x: 50, y: 50 }, ...before.slice(1)]);
  assert.deepEqual(projectTiles(paths, [50, 50], [], [s], { ...opts, automatic: true, overrides }).tiles, before);
});

test('散图标改名改变排序时仍留在原屏原位，保留其他宿主和当前未显示的摆位', () => {
  const p = { ...main, x: 0, width: 100, height: 50 };
  const s = { ...side, x: 100, y: 0, width: 100, height: 50 };
  const screens = [p, s];
  const options = { home: p.id };
  const before = projectTiles(['a', 'b', 'c', 'd'], [50, 50], [], screens, options).tiles;
  const positions = retainDesktopPositions(before, screens, { offline: [10, 20, 'other'] });
  const desktopPlacement = { sortKey: 'sort', positions: { c: [30, 40, p.id] } };
  const next = rewriteFilePaths({ panels: [], links: [], groups: {}, desktopPlacement,
    winrustDesktopPlacement: { sortKey: 'winrust-default', positions } }, [['c', 'z']]);
  assert.deepEqual(next.desktopPlacement.positions, { z: [30, 40, p.id] });
  assert.deepEqual(next.winrustDesktopPlacement.positions.offline, [10, 20, 'other']);
  const { tiles } = projectTiles(['a', 'b', 'd', 'z'], [50, 50], [], screens, { ...options, overrides: next.winrustDesktopPlacement.positions });
  assert.deepEqual(tiles.sort((a, b) => a.x - b.x), before.map((tile) => tile.path === 'c' ? { ...tile, path: 'z' } : tile));
});

test('整组跨屏落位存屏内坐标，超出目标屏不做部分摆放', () => {
  const files = [{ path: 'a', offset: [0, 0] }, { path: 'b', offset: [50, 0] }];
  assert.deepEqual(dropTiles(files, [17, 146], { width: 50, height: 50 }, [0, 0], [], side), {
    a: [0, 50, 'side'], b: [50, 50, 'side'],
  });
  assert.equal(dropTiles(files, [350, 150], { width: 50, height: 50 }, [0, 0], [], side), null);
});

test('保存、改名和拆组保留显示器归属，且继续读取旧坐标', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const layout = { panels: [panel, { ...panel, id: 'tab', screen: 'main' }], links: [], groups: {}, homeScreen: 'main',
    boxStacks: { box: { tabs: ['box', 'tab'], active: 'box' } }, desktopPlacement: { sortKey: 's', positions: { old: [0, 0], a: [2, 3, 'side'] } } };
  storeLayout(storage, layout);
  assert.deepEqual(loadLayout(storage), layout);
  assert.deepEqual(rewriteFilePaths(layout, [['a', 'b']]).desktopPlacement.positions, { old: [0, 0], b: [2, 3, 'side'] });
  const split = splitPanel(layout, 'box', { ...panel, screen: 'main' });
  assert.equal(split.panels.find((p) => p.id === 'tab').screen, 'side');
});
