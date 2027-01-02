import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopDrop, desktopGroupDrop, desktopTiles } from './desktop-tiles.js';
import { CLOCK_SIZE, combinePanels, defaultLayout, defaultPanelSize, detachPanelPosition, fits, freePosition, groupItems, guidedGroupPlacement, guidedPlacement, insertManualItems, loadLayout, magneticPlacement, manualItems, MIN_SIZE, newPanelPlacement, outsideStack, panelFrames, panelRect, placement, relocateLayout, removePanel, reorderTabs, rewriteFilePaths, splitPanel, storeLayout, upgradeControlPanel, visiblePanels } from './layout.js';

test('组件预览使用与默认落位相同的尺寸', () => {
  const bounds = { width: 1920, height: 1080 };
  for (const kind of ['box', 'clock', 'pomodoro', 'calendar', 'control', 'notes', 'todo']) {
    const { width, height } = newPanelPlacement([], bounds, [960, 540], kind);
    assert.deepEqual({ width, height }, defaultPanelSize(kind), kind);
  }
});

test('便携目录、桌面迁移时重定位，其他磁盘的引用保持原样', () => {
  const from = ['C:\\Users\\Old\\Desktop', 'C:\\Users\\Public\\Desktop', 'C:\\Users\\Old\\Desktop\\Hub'];
  const to = ['E:\\桌面', 'C:\\Users\\Public\\Desktop', 'D:\\Nexus Hub'];
  const appFile = `${from[2]}\\data\\照片.png`;
  const desktopFile = `${from[0]}\\工作.txt`;
  const outside = 'F:\\资料\\其他.txt';
  const layout = { ...defaultLayout(), pathRoots: from, links: [appFile, desktopFile, outside], groups: { [desktopFile]: 'a' },
    panels: [{ id: 'a', kind: 'mapped', folder: `${from[2]}\\data`, manualOrder: [appFile] }],
    desktopPlacement: { sortKey: 'name', positions: { [desktopFile]: [10, 20] } },
    winrustDesktopPlacement: { sortKey: 'winrust-default', positions: { [desktopFile]: [75, 100] } } };
  const moved = relocateLayout(layout, to);
  assert.deepEqual(moved.links, [`${to[2]}\\data\\照片.png`, `${to[0]}\\工作.txt`, outside]);
  assert.equal(moved.panels[0].folder, `${to[2]}\\data`);
  assert.deepEqual(moved.panels[0].manualOrder, [`${to[2]}\\data\\照片.png`]);
  assert.deepEqual(moved.groups, { [`${to[0]}\\工作.txt`]: 'a' });
  assert.deepEqual(moved.desktopPlacement.positions, { [`${to[0]}\\工作.txt`]: [10, 20] });
  assert.deepEqual(moved.winrustDesktopPlacement.positions, { [`${to[0]}\\工作.txt`]: [75, 100] });
  assert.equal(relocateLayout(moved, to), moved);
});

test('批量拖到桌面保留散图标相对位置，有空间才整组落位', () => {
  const tile = { width: 75, height: 100 };
  const items = [{ path: 'a', offset: [0, 0] }, { path: 'b', offset: [0, 100] }, { path: 'c', offset: null }];
  const blocked = [{ ...tile, x: 150, y: 0 }];
  assert.deepEqual(desktopGroupDrop(items, [145, 95], tile, [0, 0], blocked, bounds), {
    a: [150, 100], b: [150, 200], c: [75, 100],
  });
  assert.equal(desktopGroupDrop(items, [145, 95], tile, [0, 0], [...blocked, { ...tile, x: 150, y: 200 }], bounds), null);
  assert.equal(desktopGroupDrop(items, [0, 0], tile, [0, 0], [], { width: 75, height: 200 }), null);
});

const HOME = 'pending';
const oldHome = { id: HOME, name: '待整理', x: 20, y: 20, width: 444, height: 588 };
const bounds = { width: 1200, height: 800 };
const path = 'C:\\桌面\\测试.lnk';
const box = { x: 555, y: 133, ...MIN_SIZE };
const fixture = (version, value) => ({ getItem: (key) => key === `nexus-hub-layout-v${version}` ? JSON.stringify(value) : null });

test('盒子加入组合后只占目标外框，独立文件、视图和手动排序重启仍保留', () => {
  const a = { id: 'a', name: '甲', ...box, view: 'icons', manualOrder: [path] };
  const b = { id: 'b', name: '乙', ...box, x: 0, view: 'details' };
  const c = { id: 'c', name: '丙', ...box, x: 240, kind: 'mapped', folder: 'D:\\照片' };
  const clock = { id: 'clock', kind: 'clock', name: '时钟', ...box, x: 800 };
  const initial = { ...defaultLayout(), panels: [a, b, c, clock], groups: { [path]: a.id } };
  const pair = combinePanels(initial, b.id, a.id);
  const combined = combinePanels(pair, c.id, a.id);
  assert.deepEqual(combined.boxStacks, { a: { active: 'a', tabs: ['a', 'b', 'c'] } });
  assert.deepEqual(panelFrames(combined.panels, combined.boxStacks), [a, clock]);
  assert.equal(combined.groups, initial.groups);
  assert.deepEqual(combined.panels, initial.panels);
  assert.equal(combinePanels(pair, clock.id, a.id), pair);
  assert.equal(combinePanels(pair, c.id, b.id), pair);
  const saved = { ...combined, boxStacks: { a: { active: 'c', tabs: reorderTabs(combined.boxStacks.a.tabs, 'c', 'a') } } };
  const reloaded = loadLayout(fixture(5, saved));
  assert.deepEqual(reloaded.boxStacks.a, { active: 'c', tabs: ['c', 'a', 'b'] });
  assert.deepEqual(reloaded, saved);
  for (const invalid of [{ active: 'x', tabs: ['a', 'b'] }, { active: 'a', tabs: ['a', 'a'] }, { active: 'a', tabs: ['a', 'clock'] }]) {
    assert.throws(() => loadLayout(fixture(5, { ...saved, boxStacks: { a: invalid } })), /布局格式不正确/);
  }
});

test('拆出外框所属盒子时组合保留位置，剩一盒恢复标题且文件不离开自己的盒子', () => {
  const a = { id: 'a', name: '甲', ...box };
  const b = { id: 'b', name: '乙', ...box, x: 0, sort: { field: 'manual' } };
  const c = { id: 'c', name: '丙', ...box, x: 230 };
  const initial = { ...defaultLayout(), panels: [a, b, c], groups: { [path]: a.id } };
  const stack = combinePanels(combinePanels(initial, b.id, a.id), c.id, a.id);
  const frame = { ...box, x: 25, width: 300 };
  const detached = { ...box, x: 400 };
  const split = splitPanel(stack, a.id, detached, frame);
  assert.deepEqual(split.boxStacks, { b: { active: 'b', tabs: ['b', 'c'] } });
  assert.deepEqual(split.panels, [{ ...a, ...detached }, { ...b, ...frame }, c]);
  assert.equal(split.groups[path], a.id);
  const remaining = removePanel(split, b.id);
  assert.deepEqual(remaining.boxStacks, {});
  assert.deepEqual(remaining.panels, [{ ...a, ...detached }, { ...c, ...frame }]);
  assert.equal(remaining.groups[path], a.id);
});

test('解散组合中的指定盒子只释放该盒的归组，不改变其余标签和外框', () => {
  const a = { id: 'a', name: '甲', ...box };
  const b = { id: 'b', name: '乙', ...box, x: 0 };
  const c = { id: 'c', name: '丙', ...box, x: 230 };
  const initial = { ...defaultLayout(), panels: [a, b, c], groups: { [path]: 'a', other: 'b' }, links: [path] };
  const combined = combinePanels(combinePanels(initial, 'b', 'a'), 'c', 'a');
  const frame = { ...box, x: 25, width: 300 };
  const inactive = removePanel(combined, 'b', frame);
  assert.deepEqual(inactive.boxStacks, { a: { active: 'a', tabs: ['a', 'c'] } });
  assert.deepEqual(inactive.groups, { [path]: 'a' });
  const active = removePanel(inactive, 'a', frame);
  assert.deepEqual(active.boxStacks, {});
  assert.deepEqual(active.panels, [{ ...c, ...frame }]);
  assert.deepEqual(active.groups, {});
  assert.deepEqual(active.links, [path]);
});

test('拆分有防误触距离，并拒绝越界或放不下的落位', () => {
  const frame = { x: 0, y: 0, ...MIN_SIZE };
  const rect = { left: 0, top: 0, right: 212, bottom: 132 };
  assert.equal(outsideStack(rect, 217, 70), false);
  assert.equal(outsideStack(rect, 228, 70), true);
  assert.equal(detachPanelPosition(frame, [frame], bounds, [1200, 200]), null);
  assert.equal(detachPanelPosition(frame, [frame], MIN_SIZE, [210, 100]), null);
  const position = detachPanelPosition(frame, [frame], bounds, [340, 30]);
  assert.equal(fits(position, [frame], bounds), true);
  assert.deepEqual(detachPanelPosition(frame, [frame], { width: 424, height: 132 }), { ...frame, x: 212 });
});

test('布局预览拖入盒子保留真实尺寸、贴边并在拥挤处回退到最小尺寸', () => {
  assert.deepEqual(newPanelPlacement([], bounds, [1199, 799]), { x: 950, y: 450, width: 250, height: 350 });
  const neighbor = { x: 0, y: 0, width: 600, height: 200 };
  const tight = { width: 812, height: 200 };
  assert.deepEqual(newPanelPlacement([neighbor], tight, [801, 199]), { x: 600, y: 68, ...MIN_SIZE });
  const invalid = newPanelPlacement([neighbor], tight, [10, 10]);
  assert.equal(fits(invalid, [neighbor], tight), false);
  assert.equal(newPanelPlacement([], tight, [812, 50]), null);
});

test('桌面右键以落点为盒子左上角，越界贴边，碰撞选最近空位', () => {
  const size = { width: 250, height: 350 };
  const createAt = (point, panels = [], workArea = bounds) => newPanelPlacement(panels, workArea, point, undefined, true);
  assert.deepEqual(newPanelPlacement([], bounds), { x: 0, y: 0, ...size });
  assert.deepEqual(createAt([510, 130]), { x: 510, y: 130, ...size });
  assert.deepEqual(createAt([1199, 799]), { x: 950, y: 450, ...size });
  assert.deepEqual(createAt([420, 110], [{ x: 450, y: 130, ...size }]), { x: 200, y: 110, ...size });
  assert.deepEqual(createAt([1199, 799], [{ x: 950, y: 450, ...size }]), { x: 700, y: 450, ...size });
  assert.equal(createAt([10, 10], [{ x: 0, y: 0, ...size }], size), null);
  assert.deepEqual(newPanelPlacement([], bounds, undefined, 'mapped'), { x: 0, y: 0, width: 444, height: 588 });
});

test('时钟沿用默认尺寸，可自由缩放，且阻挡桌面图标但不接收文件归组', () => {
  const position = newPanelPlacement([], bounds, [135, 75], 'clock');
  assert.deepEqual(position, { x: 0, y: 0, ...CLOCK_SIZE });
  assert.equal(newPanelPlacement([], { width: 250, height: 140 }, undefined, 'clock'), null);
  const clock = { id: 'clock', kind: 'clock', name: '时钟', ...position };
  const work = { id: 'work', name: '文件', ...box };
  const initial = { ...defaultLayout(), panels: [clock, work], groups: { [path]: work.id } };
  const loaded = loadLayout(fixture(5, initial));
  assert.deepEqual(visiblePanels(loaded.panels, bounds), initial.panels);
  assert.equal(groupItems(loaded, [path], clock.id), loaded);
  assert.equal(fits(work, [clock], bounds), true);
  const { tiles } = desktopTiles(['loose'], [75, 100], [clock], bounds);
  assert.deepEqual([tiles[0].x, tiles[0].y], [0, 200]);
  assert.deepEqual(removePanel(loaded, clock.id), { ...initial, panels: [work] });
  const smaller = placement(clock, 130, 60, 'nw');
  assert.deepEqual(smaller, { x: 56, y: 18, ...MIN_SIZE });
  const resized = { ...initial, panels: [{ ...clock, ...smaller }, work] };
  assert.deepEqual(loadLayout(fixture(5, resized)), resized);
  assert.throws(() => loadLayout(fixture(5, { ...initial, panels: [{ ...clock, width: 211 }] })), /布局格式不正确/);
});

test('番茄时钟和时钟可并存并保存布局，番茄时钟不接收文件归组', () => {
  const clock = { id: 'clock', name: '时钟', kind: 'clock', ...newPanelPlacement([], bounds, undefined, 'clock') };
  const pomodoro = { id: 'pomodoro', name: '番茄时钟', kind: 'pomodoro', ...newPanelPlacement([clock], bounds, undefined, 'pomodoro') };
  assert.deepEqual(pomodoro, { id: 'pomodoro', name: '番茄时钟', kind: 'pomodoro', x: CLOCK_SIZE.width, y: 0, ...CLOCK_SIZE });
  const initial = { ...defaultLayout(), panels: [clock, pomodoro] };
  const loaded = loadLayout(fixture(5, initial));
  assert.deepEqual(loaded, initial);
  assert.equal(groupItems(loaded, [path], pomodoro.id), loaded);
  assert.deepEqual(removePanel(loaded, pomodoro.id).panels, [clock]);
});

test('多个便笺卡片独立保存位置，不接收文件归组', () => {
  const first = { id: 'notes-a', name: '便笺', kind: 'notes', ...newPanelPlacement([], bounds, undefined, 'notes') };
  const second = { id: 'notes-b', name: '便笺', kind: 'notes', ...newPanelPlacement([first], bounds, undefined, 'notes') };
  assert.equal(second.x, first.width);
  const layout = { ...defaultLayout(), panels: [first, second] };
  const loaded = loadLayout(fixture(5, layout));
  assert.deepEqual(loaded, layout);
  assert.equal(groupItems(loaded, [path], second.id), loaded);
  assert.deepEqual(removePanel(loaded, first.id).panels, [second]);
});

test('控制面板保存尺寸、可移动缩放，且不接收文件归组', () => {
  const position = newPanelPlacement([], bounds, [1199, 799], 'control');
  assert.deepEqual(position, { x: 810, y: 320, width: 390, height: 480 });
  const existing = { id: 'control', name: '控制面板', kind: 'control', ...position, height: 150 };
  assert.deepEqual(loadLayout(fixture(5, { ...defaultLayout(), panels: [existing] })).panels, [existing]);
  const panel = { ...existing, ...placement(position, 64, 20, 'nw') };
  const initial = { ...defaultLayout(), panels: [panel] };
  const loaded = loadLayout(fixture(5, initial));
  assert.deepEqual(loaded, initial);
  assert.equal(groupItems(loaded, [path], panel.id), loaded);
  assert.deepEqual(removePanel(loaded, panel.id), defaultLayout());
});

test('旧控制面板自动放大一次，不覆盖别的盒子或越出桌面', () => {
  const control = { id: 'control', name: '控制面板', kind: 'control', x: 900, y: 620, width: 300, height: 180 };
  const initial = { ...defaultLayout(), panels: [control] };
  const expanded = upgradeControlPanel(initial, bounds);
  assert.deepEqual(expanded.panels, [{ ...control, x: 810, y: 320, width: 390, height: 480, oceanSized: true }]);
  assert.equal(upgradeControlPanel(expanded, bounds), expanded);
  const resized = { ...expanded, panels: [{ ...expanded.panels[0], width: 280, height: 200 }] };
  assert.equal(upgradeControlPanel(resized, bounds), resized);
  const blocker = { id: 'blocker', x: 810, y: 320, width: 220, height: 132 };
  const crowded = { ...initial, panels: [control, blocker] };
  const safe = upgradeControlPanel(crowded, bounds);
  assert.deepEqual(safe.panels, [{ ...control, oceanSized: true }, blocker]);
  assert.deepEqual(upgradeControlPanel(initial, { width: 300, height: 200 }).panels, [{ ...control, oceanSized: true }]);
});

test('映射盒子重启后保留目录，不能接收虚拟归组，解散不改变其他引用', () => {
  const mapped = { id: 'mapped', name: '照片', kind: 'mapped', folder: 'D:\\照片', ...box };
  const regular = { id: 'regular', name: '常用', ...box, x: 0 };
  const initial = { panels: [mapped, regular], links: [path], groups: { [path]: regular.id } };
  const loaded = loadLayout(fixture(5, initial));
  assert.deepEqual(visiblePanels(loaded.panels, bounds), initial.panels);
  assert.equal(groupItems(loaded, [path], mapped.id), loaded);
  assert.deepEqual(removePanel(loaded, mapped.id), { ...initial, panels: [regular] });
  assert.throws(() => loadLayout(fixture(5, { ...initial, panels: [{ ...mapped, folder: null }] })), /布局格式不正确/);
});

test('重命名保留普通归组、手动顺序、桌面坐标和嵌套映射目录', () => {
  const from = 'C:\\工作';
  const to = 'C:\\项目';
  const document = `${from}\\文档.txt`;
  const renamed = `${to}\\文档.txt`;
  const other = `${from}备份\\文档.txt`;
  const initial = {
    panels: [{ id: 'mapped', kind: 'mapped', folder: `${from}\\映射`, manualOrder: [document, other] }],
    links: [document, other], groups: { [document]: 'work', [renamed]: 'stale', [other]: 'other' },
    desktopPlacement: { sortKey: 'name', positions: { [document]: [1, 2] } },
  };
  const next = rewriteFilePaths(initial, [[from, to]]);
  assert.deepEqual(next.links, [renamed, other]);
  assert.deepEqual(next.groups, { [renamed]: 'work', [other]: 'other' });
  assert.deepEqual(next.desktopPlacement.positions, { [renamed]: [1, 2] });
  assert.equal(next.panels[0].folder, `${to}\\映射`);
  assert.deepEqual(next.panels[0].manualOrder, [renamed, other]);
});

test('重启保留自由坐标、尺寸、视图偏好、排序和分组', () => {
  const initial = defaultLayout();
  const panel = { id: 'work', name: '工作', ...box, width: 553, view: 'icons', iconSize: 72, listColumns: 3, detailColumns: ['name', 'modified'], sort: { field: 'modified', descending: true } };
  assert.deepEqual(panelRect(panel), { left: 555, top: 133, width: 553, height: 132 });
  const grouped = groupItems({ ...initial, panels: [...initial.panels, panel] }, [path], 'work', [path]);
  const records = new Map();
  const storage = { getItem: (key) => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  storeLayout(storage, grouped);
  assert.deepEqual(JSON.parse(records.get('nexus-hub-layout-v5')), grouped);
  const loaded = loadLayout(storage);
  assert.deepEqual(visiblePanels(loaded.panels, bounds), grouped.panels);
  assert.equal(loaded.groups[path], 'work');
  const removed = removePanel(loaded, 'work');
  assert.equal(removed.groups[path], undefined);
  assert.deepEqual(removed.links, [path]);
  assert.deepEqual(removed.panels, initial.panels);
  assert.deepEqual(loadLayout(fixture(5, removed)), removed);
});

test('手动顺序去重、新项目排末尾，跨盒插入同时更新分组和两边顺序', () => {
  const initial = defaultLayout();
  const panels = [{ id: 'source', name: '来源', ...box, x: 0, manualOrder: ['a', 'b'] }, { id: 'work', name: '工作', ...box, manualOrder: ['c', 'd'] }];
  const layout = { ...initial, panels, groups: { c: 'work', d: 'work' } };
  assert.deepEqual(manualItems(['a', 'b', 'new'], ['missing', 'b', 'b', 'a']), ['b', 'a', 'new']);
  assert.deepEqual(insertManualItems(['a', 'b', 'c'], ['a'], 'c'), ['b', 'a', 'c']);
  assert.deepEqual(insertManualItems(['a', 'b', 'c', 'd'], ['b', 'c'], 'c'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(insertManualItems(['a', 'b', 'c', 'd'], ['a', 'c'], null), ['b', 'd', 'a', 'c']);
  const moved = groupItems(layout, ['a'], 'work', [], { items: ['c', 'd'], before: 'd' });
  assert.equal(moved.groups.a, 'work');
  assert.deepEqual(moved.panels.map(({ manualOrder }) => manualOrder), [['b'], ['c', 'a', 'd']]);
  const returned = groupItems(moved, ['a', 'a'], null);
  assert.equal(returned.groups.a, undefined);
  assert.deepEqual(returned.panels.map(({ manualOrder }) => manualOrder), [['b'], ['c', 'd']]);
});

test('无遮挡的移动与缩放不受网格约束，保留原最小像素尺寸', () => {
  const moved = placement(box, 17, 39);
  assert.deepEqual(moved, { ...box, x: 572, y: 172 });
  assert.equal(magneticPlacement(moved, [], bounds), moved);
  const resized = placement(box, 123, 79, 'se');
  assert.deepEqual(resized, { ...box, width: 335, height: 211 });
  assert.equal(magneticPlacement(resized, [], bounds, 'se'), resized);
  assert.deepEqual(placement(box, -116, -152, 'se'), box);
});

test('桌面边缘和相邻盒子同时提供 0–50 px 的六个吸附点', () => {
  const neighbor = { ...box, x: 100, y: 0, height: 400 };
  for (const gap of [0, 10, 20, 30, 40, 50]) {
    const nearby = gap === 0 ? -2 : gap - 2;
    const raw = { ...box, x: 312 + nearby, y: nearby };
    assert.deepEqual(magneticPlacement(raw, [neighbor], bounds), { ...box, x: 312 + gap, y: gap });
  }
  const far = { ...box, x: 365, y: 53 };
  assert.equal(magneticPlacement(far, [neighbor], bounds), far);
  const diagonal = { ...box, x: 330, y: 480 };
  assert.equal(magneticPlacement(diagonal, [neighbor], bounds), diagonal);
  const corner = { ...box, x: 986, y: 666 };
  assert.deepEqual(magneticPlacement(corner, [], bounds), { ...box, x: 988, y: 668 });
});

test('右下角保留原间距吸附；无效吸附不造成碰撞或突破最小尺寸', () => {
  const raw = { ...box, x: 18, y: 100, width: 245, height: 498 };
  const neighbor = { ...box, x: 281, y: 100 };
  assert.deepEqual(magneticPlacement(raw, [neighbor], { width: 1000, height: 600 }, 'se'), { ...raw, width: 243, height: 500 });
  const minimum = { ...box, x: 0, y: 0 };
  assert.equal(magneticPlacement(minimum, [], { width: 230, height: 150 }, 'se'), minimum);
  const blocked = { ...box, x: 18, y: 100 };
  const obstacle = { ...box, x: 230, y: 100 };
  assert.equal(magneticPlacement(blocked, [obstacle], bounds), blocked);
  assert.ok(fits(blocked, [obstacle], bounds));
  assert.ok(!fits({ ...blocked, x: 20 }, [obstacle], bounds));
  assert.ok(!fits({ ...box, x: -10 }, [], bounds));
});

test('四边四角只移动抓住的边；左上缩到下限时右下固定', () => {
  const start = { x: 200, y: 200, width: 300, height: 200 };
  const expected = { n: [200, 218, 300, 182], ne: [200, 218, 312, 182], e: [200, 200, 312, 200], se: [200, 200, 312, 218], s: [200, 200, 300, 218], sw: [212, 200, 288, 218], w: [212, 200, 288, 200], nw: [212, 218, 288, 182] };
  for (const [edge, rect] of Object.entries(expected)) assert.deepEqual(Object.values(placement(start, 12, 18, edge)), rect);
  assert.deepEqual(placement(start, 400, 400, 'nw'), { x: 288, y: 268, ...MIN_SIZE });
});

test('缩放可同时对齐两侧邻盒，保留固定边、桌面距离，并忽略远处边线和非法落位', () => {
  const right = { x: 540, y: 170, width: 212, height: 228 };
  const below = { x: 237, y: 440, width: 266, height: 132 };
  const raw = { x: 240, y: 200, width: 260, height: 201 };
  assert.deepEqual(magneticPlacement(raw, [right, below], bounds, 'se'), { ...raw, width: 263, height: 198 });
  assert.deepEqual(magneticPlacement(raw, [right, below], bounds, 'w'), { ...raw, x: 237, width: 263 });
  assert.deepEqual(magneticPlacement({ ...raw, x: 3 }, [], bounds, 'w'), { ...raw, x: 0, width: 263 });
  assert.equal(magneticPlacement(raw, [{ ...below, y: 600 }], bounds, 'e'), raw);
  const toMinimum = { x: 240, y: 200, ...MIN_SIZE };
  assert.equal(magneticPlacement(toMinimum, [{ ...below, x: 243, y: 352 }], bounds, 'w'), toMinimum);
  const obstacle = { x: 502, y: 200, ...MIN_SIZE };
  assert.deepEqual(magneticPlacement(raw, [below, obstacle], bounds, 'e'), { ...raw, width: 262 });
});

test('编辑器移动时同时对齐两轴，拉开就不显示辅助线，普通桌面仍自由移动', () => {
  const raw = { x: 304, y: 205, width: 260, height: 180 };
  const below = { x: 300, y: 460, ...MIN_SIZE };
  const right = { x: 700, y: 200, ...MIN_SIZE };
  const panels = [below, right];
  assert.deepEqual(guidedPlacement(raw, panels, bounds), {
    position: { ...raw, x: 300, y: 200 },
    guides: [{ axis: 'x', at: 300, from: 200, to: 592 }, { axis: 'y', at: 200, from: 300, to: 912 }],
  });
  assert.deepEqual(guidedPlacement({ ...raw, x: 313, y: 213 }, panels, bounds).guides, []);
  assert.equal(magneticPlacement(raw, panels, bounds), raw);

  const nearEdge = { ...raw, x: 24 };
  const offset = [{ ...below, x: 18 }];
  assert.equal(guidedPlacement(nearEdge, offset, bounds).position.x, 18);
  assert.equal(magneticPlacement(nearEdge, offset, bounds).x, 20);
});

test('整组用最近的实际组件边吸附，保持间距并拒绝让任意成员重叠或越界', () => {
  const first = { x: 300, y: 100, ...MIN_SIZE };
  const second = { x: 406, y: 306, ...MIN_SIZE };
  const target = { x: 410, y: 550, ...MIN_SIZE, width: 260 };
  const positions = [first, second];
  assert.deepEqual(guidedGroupPlacement(positions, [target], bounds), {
    positions: [{ ...first, x: 304 }, { ...second, x: 410 }],
    guides: [{ axis: 'x', at: 410, from: 306, to: 682 }],
  });
  const obstacle = { x: 512, y: 100, ...MIN_SIZE };
  const blocked = guidedGroupPlacement(positions, [target, obstacle], bounds);
  assert.deepEqual(blocked.positions, positions);
  assert.ok(blocked.guides.every(({ at }) => at !== 410));
  assert.deepEqual(guidedGroupPlacement(positions, [target], { width: 600, height: 900 }), { positions, guides: [] });
});

test('编辑器仅对齐正在缩放的边，拒绝重叠和低于最小尺寸的对齐', () => {
  const raw = { x: 300, y: 200, width: 257, height: 173 };
  const below = { x: 352, y: 460, ...MIN_SIZE };
  const right = { x: 700, y: 240, width: 212, height: 140 };
  const panels = [below, right];
  assert.deepEqual(guidedPlacement(raw, panels, bounds, 'se'), {
    position: { ...raw, width: 264, height: 180 },
    guides: [{ axis: 'x', at: 564, from: 200, to: 592 }, { axis: 'y', at: 380, from: 300, to: 912 }],
  });
  assert.deepEqual(guidedPlacement(raw, panels, bounds, 'e').guides.map(({ axis }) => axis), ['x']);

  const minimum = { x: 300, y: 200, ...MIN_SIZE };
  const obstacle = { x: 515, y: 200, ...MIN_SIZE };
  const blocked = guidedPlacement(minimum, [obstacle, { ...below, x: 304 }], bounds);
  assert.ok(fits(blocked.position, [obstacle], bounds));
  assert.ok(blocked.guides.every(({ axis, at }) => axis !== 'x' || at !== 304));
  assert.deepEqual(guidedPlacement(minimum, [{ ...below, x: 304 }], bounds, 'w'), { position: minimum, guides: [] });
});

test('允许零间距和零边距，新建可以使用正好够宽的空位', () => {
  const left = { ...box, x: 0, y: 0 };
  const right = { ...left, x: 212 };
  assert.ok(fits(right, [left], { width: 424, height: 132 }));
  assert.deepEqual(freePosition([left], { width: 424, height: 132 }, MIN_SIZE), right);
  assert.equal(freePosition([left], { width: 423, height: 132 }, MIN_SIZE), null);
});

test('v3 保留实际盒子坐标和尺寸，单列沿用两列宽下限', () => {
  const previous = {
    panels: [{ id: HOME, name: '待整理', col: 0, row: 0, cols: 4, rows: 4 }, { id: 'work', name: '工作', col: 5, row: 1, cols: 1, rows: 5, view: 'icons' }],
    links: [path], groups: { [path]: 'work' },
  };
  const migrated = loadLayout(fixture(3, previous));
  assert.deepEqual(migrated.panels, [{ id: 'work', name: '工作', x: 600, y: 172, width: 212, height: 740, view: 'icons' }]);
  assert.deepEqual(migrated.groups, previous.groups);
  assert.deepEqual(migrated.links, previous.links);
  assert.deepEqual(loadLayout(fixture(2, { ...previous, panels: previous.panels.map(({ col, row, ...panel }) => ({ ...panel, x: col * 100, y: row * 100 })) })), migrated);
});

test('旧记录找不到空位时只隐藏展示，不改原坐标和归组；不会挤走原位合法的盒子', () => {
  const previous = {
    panels: [{ id: HOME, name: '待整理', x: 80, y: 32 }, { id: 'work', name: '工作', x: 448, y: 32 }],
    links: [path], groups: { [path]: 'work' },
  };
  const migrated = loadLayout(fixture(1, previous));
  assert.deepEqual(migrated.panels.map(({ x, y, width, height }) => [x, y, width, height]), [[484, 20, 444, 588]]);
  assert.equal(visiblePanels(migrated.panels, bounds).length, 1);
  const [work] = visiblePanels(migrated.panels, { width: 500, height: 600 });
  assert.equal(work.id, 'work');
  assert.equal(visiblePanels(migrated.panels, { width: 500, height: 500 }).length, 0);
  assert.equal(migrated.panels[0].x, 484);
  assert.deepEqual(migrated.groups, previous.groups);
  const placed = { id: 'valid', x: 950, y: 0, ...MIN_SIZE };
  assert.deepEqual(visiblePanels([...migrated.panels, placed], bounds).at(-1), placed);
});

test('v4 只移除待整理，不改变其它盒子、归组或外部文件引用', () => {
  const work = { ...oldHome, id: 'work', x: 525, manualOrder: [path] };
  const migrated = loadLayout(fixture(4, { panels: [oldHome, work], links: [path], groups: { old: HOME, [path]: work.id } }));
  assert.deepEqual(migrated, { panels: [work], links: [path], groups: { [path]: work.id } });
});

test('未手动摆位的图标从左上逐列补齐，并跳过盒子和已摆位项目', () => {
  const result = desktopTiles(['A', 'b', 'c', 'new'], [80, 100], [{ x: 60, y: 0, width: 60, height: 99 }], { width: 320, height: 200 }, { overrides: { c: [0, 100] } });
  assert.deepEqual(result.tiles.map(({ path, x, y }) => [path, x, y]), [['c', 0, 100], ['A', 80, 100], ['b', 160, 0], ['new', 160, 100]]);
  assert.equal(result.overflow, 0);
  assert.equal(desktopTiles(['A'], [80, 100], [{ x: 0, y: 0, width: 80, height: 100 }], { width: 80, height: 100 }).overflow, 1);
});

test('WinRust 的 92 px 实测步距在 1392 px 工作区排满 15 行', () => {
  const paths = Array.from({ length: 16 }, (_, i) => `file-${i}`);
  const { tiles, overflow } = desktopTiles(paths, [78, 92], [], { width: 2560, height: 1392 });
  assert.deepEqual(tiles.slice(13).map(({ x, y }) => [x, y]), [[0, 1196], [0, 1288], [78, 0]]);
  assert.equal(overflow, 0);
});

test('散图标自由落位或跟随网格，自动排列按系统给出的顺序避开盒子', () => {
  const size = [80, 100];
  const limits = { width: 330, height: 210 };
  const tile = { width: 80, height: 100 };
  const box = { ...tile, x: 80, y: 0 };
  const drop = desktopDrop(tile, 175, 14, null, [box], limits);
  assert.deepEqual(drop, [175, 14]);
  assert.deepEqual(desktopDrop(tile, 175, 14, [0, 0], [box], limits), [160, 0]);
  assert.equal(desktopDrop(tile, 95, 12, null, [box], limits), null);
  const desktopPlacement = { sortKey: 'windows-sort', positions: { a: drop } };
  const winrustDesktopPlacement = { sortKey: 'winrust-default', positions: { a: [75, 100] } };
  const restored = loadLayout(fixture(5, { ...defaultLayout(), desktopPlacement, winrustDesktopPlacement }));
  assert.deepEqual(restored.desktopPlacement, desktopPlacement);
  assert.deepEqual(restored.winrustDesktopPlacement, winrustDesktopPlacement);
  const overrides = desktopPlacement.positions;
  assert.equal(desktopTiles(['a', 'b'], size, [box], limits, { overrides }).tiles[0].x, 175);
  assert.deepEqual(desktopTiles(['b', 'a'], size, [box], limits, { automatic: true, overrides }).tiles.map(({ path, x, y }) => [path, x, y]),
    [['b', 0, 0], ['a', 0, 100]]);
});

test('损坏的新布局不会静默降级到旧记录', () => {
  const work = { ...oldHome, id: 'work' };
  assert.throws(() => loadLayout(fixture(5, { ...defaultLayout(), panels: [{ ...work, width: 211 }] })), /布局格式不正确/);
});
