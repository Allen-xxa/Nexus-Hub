const HOME = 'pending';
export const LIMIT = 64;
export const MIN_SIZE = { width: 212, height: 132 };
const DEFAULT_SIZE = { width: 250, height: 350 };
const ORIGINAL_BOX_SIZE = { width: 444, height: 588 };
export const CLOCK_SIZE = { width: 268, height: 150 };
export const TODO_SIZE = { width: 444, height: 420 };
const CONTROL_SIZE = { width: 390, height: 480 };
const WIDGET_SIZES = new Map([
  ['clock', CLOCK_SIZE], ['pomodoro', CLOCK_SIZE], ['control', CONTROL_SIZE], ['notes', { width: 340, height: 300 }], ['todo', TODO_SIZE],
  ['calendar', { width: 438, height: 382 }],
]);
export const isWidget = (kind) => WIDGET_SIZES.has(kind);
export const defaultPanelSize = (kind) => WIDGET_SIZES.get(kind) ?? (kind === 'mapped' ? ORIGINAL_BOX_SIZE : DEFAULT_SIZE);
const SNAP_STEP = 10;
const MAX_GAP = 50;
const OLD_STEP = { x: 116, y: 152 };
const LAYOUT_KEY = 'nexus-hub-layout-v5';

export function defaultLayout() {
  return { panels: [], links: [], groups: {} };
}

export function panelRect({ x, y, width, height }) {
  return { left: x, top: y, width, height };
}

export function placement({ x, y, width, height }, dx, dy, resize = '') {
  if (!resize) return { x: Math.round(x + dx), y: Math.round(y + dy), width, height };
  const west = resize.includes('w');
  const north = resize.includes('n');
  const nextWidth = Math.max(MIN_SIZE.width, Math.round(width + (west ? -dx : resize.includes('e') ? dx : 0)));
  const nextHeight = Math.max(MIN_SIZE.height, Math.round(height + (north ? -dy : resize.includes('s') ? dy : 0)));
  return { x: west ? x + width - nextWidth : x, y: north ? y + height - nextHeight : y, width: nextWidth, height: nextHeight };
}

export function fits({ x, y, width, height }, panels, bounds) {
  return x >= 0 && y >= 0 && width >= MIN_SIZE.width && height >= MIN_SIZE.height
    && x + width <= bounds.width && y + height <= bounds.height
    && panels.every((p) => x + width <= p.x || p.x + p.width <= x || y + height <= p.y || p.y + p.height <= y);
}

export function magneticPlacement(position, panels, bounds, resize) {
  return snapPlacement([position], panels, bounds, resize, 0).positions[0];
}

export function guidedPlacement(position, panels, bounds, resize, tolerance = 8) {
  const { positions, guides } = snapPlacement([position], panels, bounds, resize, tolerance);
  return { position: positions[0], guides };
}

export function guidedGroupPlacement(positions, panels, bounds, tolerance = 8) {
  return snapPlacement(positions, panels, bounds, undefined, tolerance);
}

function snapPlacement(positions, panels, bounds, resize, guideTolerance) {
  function offsets(axis, size, cross, crossSize, leading, trailing) {
    const moveStart = !resize || resize.includes(leading);
    const moveEnd = !resize || resize.includes(trailing);
    const alignments = new Map();
    if (!moveStart && !moveEnd) return { moves: [0], alignments };
    const moves = new Set();
    const addAlignment = (edge, target, panel, gap, member) => {
      const delta = target - edge;
      if (Math.abs(delta) > (guideTolerance || SNAP_STEP / 2)) return;
      if (!alignments.has(delta) || gap < alignments.get(delta).gap) {
        alignments.set(delta, { at: target, from: panel[cross], to: panel[cross] + panel[crossSize], gap, member });
      }
      moves.add(delta);
    };
    const addGap = (gap, direction) => {
      if (gap < -SNAP_STEP / 2 || gap > MAX_GAP) return;
      const target = Math.max(0, Math.round(gap / SNAP_STEP) * SNAP_STEP);
      if (target !== gap) moves.add((target - gap) * direction);
    };
    for (const [member, position] of positions.entries()) {
      const start = position[axis], end = start + position[size];
      const near = position[cross], far = near + position[crossSize];
      if (moveStart) addGap(start, 1);
      if (moveEnd) addGap(bounds[size] - end, -1);
      for (const panel of panels) {
        const crossGap = Math.max(panel[cross] - far, near - panel[cross] - panel[crossSize]);
        const first = panel[axis], last = first + panel[size];
        if (guideTolerance || (resize && crossGap <= MAX_GAP)) {
          const gap = Math.max(0, crossGap);
          for (const edge of [first, last]) {
            if (moveStart) addAlignment(start, edge, panel, gap, member);
            if (moveEnd) addAlignment(end, edge, panel, gap, member);
          }
        }
        if (crossGap >= 0) continue;
        if (moveStart) addGap(start - last, 1);
        if (moveEnd) addGap(first - end, -1);
      }
    }
    moves.add(0);
    return { moves: [...moves], alignments };
  }
  const xs = offsets('x', 'width', 'y', 'height', 'w', 'e');
  const ys = offsets('y', 'height', 'x', 'width', 'n', 's');
  // The editor gives edge matches priority over spacing snaps; the desktop keeps its existing order.
  const aligned = (x, y) => Number(xs.alignments.has(x)) + Number(ys.alignments.has(y));
  const snapped = (x, y) => Number(!!x || xs.alignments.has(x)) + Number(!!y || ys.alignments.has(y));
  const pairs = xs.moves.flatMap((x) => ys.moves.map((y) => [x, y]));
  pairs.sort(([x, y], [a, b]) => {
    const edgeOrder = aligned(a, b) - aligned(x, y);
    return (guideTolerance && edgeOrder) || snapped(a, b) - snapped(x, y) || edgeOrder
      || Math.hypot(x, y) - Math.hypot(a, b);
  });
  for (const [dx, dy] of pairs) {
    const candidates = dx || dy ? positions.map((rect) => placement(rect, dx, dy, resize)) : positions;
    if (resize) {
      const [position] = positions, [candidate] = candidates;
      if (candidate.width !== position.width + (resize.includes('w') ? -dx : dx)
        || candidate.height !== position.height + (resize.includes('n') ? -dy : dy)) continue;
    }
    // Group members share a translation, so their existing separation cannot change.
    if (!candidates.every((rect) => fits(rect, panels, bounds))) continue;
    const guides = [];
    if (guideTolerance) {
      const x = xs.alignments.get(dx), y = ys.alignments.get(dy);
      if (x) {
        const { y: top, height } = candidates[x.member];
        guides.push({ axis: 'x', at: x.at, from: Math.min(x.from, top), to: Math.max(x.to, top + height) });
      }
      if (y) {
        const { x: left, width } = candidates[y.member];
        guides.push({ axis: 'y', at: y.at, from: Math.min(y.from, left), to: Math.max(y.to, left + width) });
      }
    }
    return { positions: candidates, guides };
  }
  return { positions, guides: [] };
}

export function freePosition(panels, bounds, { width, height } = DEFAULT_SIZE) {
  const xs = [...new Set([0, ...panels.map((p) => p.x + p.width)])].sort((a, b) => a - b);
  const ys = [...new Set([0, ...panels.map((p) => p.y + p.height)])].sort((a, b) => a - b);
  for (const y of ys) {
    if (y + height > bounds.height) break;
    for (const x of xs) {
      if (x + width > bounds.width) break;
      const position = { x, y, width, height };
      if (fits(position, panels, bounds)) return position;
    }
  }
  return null;
}

function nearestPanelPosition(panels, bounds, [x, y], { width, height }) {
  const maxX = bounds.width - width, maxY = bounds.height - height;
  if (maxX < 0 || maxY < 0) return null;
  const clamp = (value, max) => Math.max(0, Math.min(value, max));
  const origin = { x: clamp(Math.round(x), maxX), y: clamp(Math.round(y), maxY), width, height };
  if (fits(origin, panels, bounds)) return origin;
  // A nearest free corner lies on the projected click or on a desktop or obstacle edge on each axis.
  const xs = new Set([origin.x, 0, maxX, ...panels.flatMap((p) => [p.x - width, p.x + p.width])]);
  const ys = new Set([origin.y, 0, maxY, ...panels.flatMap((p) => [p.y - height, p.y + p.height])]);
  let best = null, distance = Infinity;
  for (const left of xs) for (const top of ys) {
    const score = (left - x) ** 2 + (top - y) ** 2;
    if (score >= distance) continue;
    const candidate = { x: left, y: top, width, height };
    if (!fits(candidate, panels, bounds)) continue;
    best = candidate;
    distance = score;
  }
  return best;
}

export function newPanelPlacement(panels, bounds, point, kind, fromContextMenu = false) {
  const size = defaultPanelSize(kind);
  const sizes = isWidget(kind) ? [size] : [size, MIN_SIZE];
  if (!point) {
    for (const size of sizes) {
      const position = freePosition(panels, bounds, size);
      if (position) return position;
    }
    return null;
  }
  const [x, y] = point;
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return null;
  let position;
  for (const size of sizes) {
    if (fromContextMenu) {
      const nearby = nearestPanelPosition(panels, bounds, point, size);
      if (nearby) return nearby;
      continue;
    }
    const raw = placement({ x: 0, y: 0, ...size },
      Math.max(0, Math.min(bounds.width - size.width, x - size.width / 2)),
      Math.max(0, Math.min(bounds.height - size.height, y - size.height / 2)));
    position = magneticPlacement(raw, panels, bounds);
    if (fits(position, panels, bounds)) return position;
  }
  return position ?? null;
}

export function upgradeControlPanel(layout, bounds) {
  const legacy = layout.panels.find((panel) => panel.kind === 'control' && !panel.oceanSized);
  if (!legacy) return layout;
  const width = Math.max(legacy.width, CONTROL_SIZE.width);
  const height = Math.max(legacy.height, CONTROL_SIZE.height);
  const candidate = { x: Math.min(legacy.x, bounds.width - width), y: Math.min(legacy.y, bounds.height - height), width, height };
  const others = panelFrames(layout.panels, layout.boxStacks).filter((panel) => panel !== legacy);
  const expanded = fits(candidate, others, bounds) ? candidate : legacy;
  return { ...layout, panels: layout.panels.map((panel) => panel === legacy ? { ...legacy, ...expanded, oceanSized: true } : panel) };
}

export function visiblePanels(panels, size) {
  const bounds = { width: Math.max(MIN_SIZE.width, size.width), height: Math.max(MIN_SIZE.height, size.height) };
  const placed = [];
  const pending = [];
  for (const panel of panels) {
    if (fits(panel, placed, bounds)) placed.push(panel);
    else pending.push(panel);
  }
  for (const panel of pending) {
    const position = freePosition(placed, bounds, panel);
    if (position) placed.push({ ...panel, ...position });
  }
  const byId = new Map(placed.map((panel) => [panel.id, panel]));
  return panels.map(({ id }) => byId.get(id)).filter(Boolean);
}

export function manualItems(items, order) {
  const remaining = new Set(items);
  return [...(Array.isArray(order) ? order.filter((path) => remaining.delete(path)) : []), ...remaining];
}

export function insertManualItems(items, paths, before) {
  const moving = new Set(paths);
  const order = items.filter((path) => !moving.has(path));
  const index = items.indexOf(before);
  const next = index < 0 ? null : items.slice(index).find((path) => !moving.has(path));
  const target = order.indexOf(next);
  order.splice(target < 0 ? order.length : target, 0, ...moving);
  return order;
}

export function groupItems(layout, paths, target, external = [], insertion) {
  if (target !== null && !layout.panels.some((p) => p.id === target && !isWidget(p.kind) && p.kind !== 'mapped')) return layout;
  const groups = { ...layout.groups };
  for (const path of paths) {
    if (target === null) delete groups[path];
    else groups[path] = target;
  }
  const moving = new Set(paths);
  const panels = layout.panels.map((panel) => {
    if (panel.id === target && insertion) {
      return { ...panel, manualOrder: insertManualItems(insertion.items, paths, insertion.before) };
    }
    if (!Array.isArray(panel.manualOrder)) return panel;
    const manualOrder = panel.id === target ? [...new Set([...panel.manualOrder, ...moving])]
      : panel.manualOrder.filter((path) => !moving.has(path));
    return { ...panel, manualOrder };
  });
  return { ...layout, panels, groups, links: [...new Set([...layout.links, ...external])] };
}

export function relocateLayout(layout, roots) {
  if (roots.every((path, index) => path === layout.pathRoots?.[index])) return layout;
  const changes = Array.isArray(layout.pathRoots) && layout.pathRoots.length === roots.length
    && layout.pathRoots.every((path) => typeof path === 'string' && /^(?:[a-z]:[\\/]|\\\\)/i.test(path))
    ? layout.pathRoots.map((from, index) => [from.replace(/[\\/]+$/, ''), roots[index].replace(/[\\/]+$/, '')])
      .sort(([a], [b]) => b.length - a.length)
    : [];
  return { ...(changes.length ? rewriteFilePaths(layout, changes) : layout), pathRoots: roots };
}

export function rewriteFilePaths(layout, changes) {
  const normalize = (path) => path.replaceAll('/', '\\').toLowerCase();
  const paths = changes.map(([from, to]) => [normalize(from), to, from.length]);
  const rewrite = (path) => {
    const key = normalize(path);
    const match = paths.find(([from]) => key === from || key.startsWith(`${from}\\`));
    return match ? match[1] + path.slice(match[2]) : path;
  };
  const record = (value) => {
    const entries = Object.entries(value);
    return Object.fromEntries([
      ...entries.filter(([path]) => rewrite(path) === path),
      ...entries.filter(([path]) => rewrite(path) !== path).map(([path, data]) => [rewrite(path), data]),
    ]);
  };
  return {
    ...layout,
    links: [...new Set(layout.links.map(rewrite))],
    groups: record(layout.groups),
    panels: layout.panels.map((panel) => {
      const folder = panel.kind === 'mapped' ? { folder: rewrite(panel.folder) } : {};
      if (Array.isArray(panel.folderTrail)) folder.folderTrail = panel.folderTrail.map((path) => typeof path === 'string' ? rewrite(path) : path);
      const order = Array.isArray(panel.manualOrder) ? { manualOrder: [...new Set(panel.manualOrder.map(rewrite))] } : {};
      return { ...panel, ...folder, ...order };
    }),
    ...Object.fromEntries(['desktopPlacement', 'winrustDesktopPlacement'].filter((key) => layout[key]).map((key) =>
      [key, { ...layout[key], positions: record(layout[key].positions) }])),
  };
}

export function panelFrames(panels, stacks = {}) {
  const hidden = new Set(Object.entries(stacks).flatMap(([anchor, { tabs }]) => tabs.filter((id) => id !== anchor)));
  return panels.filter(({ id }) => !hidden.has(id));
}

export function combinePanels(layout, source, target) {
  const stacks = layout.boxStacks ?? {};
  const existing = Object.hasOwn(stacks, target) ? stacks[target] : { tabs: [target], active: target };
  if (source === target || Object.values(stacks).some(({ tabs }) => tabs.includes(source))
    || !panelFrames(layout.panels, stacks).some(({ id, kind }) => id === target && !isWidget(kind))
    || !layout.panels.some(({ id, kind }) => id === source && !isWidget(kind))) return layout;
  return { ...layout, boxStacks: { ...stacks, [target]: { ...existing, tabs: [...existing.tabs, source] } } };
}

export function detachPanelPosition(panel, others, bounds, point) {
  if (point && (point[0] < 0 || point[1] < 0 || point[0] >= bounds.width || point[1] >= bounds.height)) return null;
  for (const { width, height } of [panel, MIN_SIZE]) {
    if (!point) {
      const positions = [panel, ...others.flatMap((p) => [{ x: p.x + p.width, y: p.y }, { x: p.x, y: p.y + p.height },
        { x: p.x - width, y: p.y }, { x: p.x, y: p.y - height }])];
      positions.sort((a, b) => Math.hypot(a.x - panel.x, a.y - panel.y) - Math.hypot(b.x - panel.x, b.y - panel.y));
      for (const { x, y } of positions) if (fits({ x, y, width, height }, others, bounds)) return { x, y, width, height };
      const free = freePosition(others, bounds, { width, height });
      if (free) return free;
    } else {
      const [x, y] = point;
      const position = magneticPlacement(placement({ x: 0, y: 0, width, height },
        Math.max(0, Math.min(bounds.width - width, x - width / 2)),
        Math.max(0, Math.min(bounds.height - height, y - 18))), others, bounds);
      if (fits(position, others, bounds)) return position;
    }
  }
  return null;
}

export function outsideStack({ left, top, right, bottom }, x, y) {
  return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)) >= 16;
}

export function reorderTabs(tabs, id, before) {
  const rest = tabs.filter((tab) => tab !== id);
  const index = rest.indexOf(before);
  rest.splice(index === -1 ? rest.length : index, 0, id);
  return rest;
}

export function splitPanel(layout, id, detached, frame) {
  const entry = Object.entries(layout.boxStacks ?? {}).find(([, { tabs }]) => tabs.includes(id));
  if (!entry) return layout;
  const [anchor, stack] = entry;
  const tabs = stack.tabs.filter((tab) => tab !== id);
  const nextAnchor = anchor === id ? tabs[0] : anchor;
  const { x, y, width, height, screen } = frame ?? layout.panels.find((p) => p.id === anchor);
  const boxStacks = { ...layout.boxStacks };
  delete boxStacks[anchor];
  if (tabs.length > 1) boxStacks[nextAnchor] = { tabs, active: stack.active === id ? tabs[Math.min(stack.tabs.indexOf(id), tabs.length - 1)] : stack.active };
  return { ...layout, boxStacks, panels: layout.panels.map((p) => p.id === nextAnchor ? { ...p, x, y, width, height, ...(screen !== undefined || p.screen !== undefined ? { screen } : {}) }
    : p.id === id && detached ? { ...p, ...detached } : p) };
}

export function removePanel(layout, id, frame) {
  const next = splitPanel(layout, id, null, frame);
  return {
    ...next,
    panels: next.panels.filter((p) => p.id !== id),
    groups: Object.fromEntries(Object.entries(next.groups).filter(([, group]) => group !== id)),
  };
}

export function storeLayout(storage, layout) {
  return storage.setItem(LAYOUT_KEY, JSON.stringify(layout));
}

export function loadLayout(storage) {
  let version = 5;
  let saved = storage.getItem(LAYOUT_KEY);
  while (saved === null && version > 1) saved = storage.getItem(`nexus-hub-layout-v${--version}`);
  if (saved === null) return defaultLayout();
  const value = JSON.parse(saved);
  const integer = (n, min) => Number.isSafeInteger(n) && n >= min;
  const cell = (n, step) => integer(n, 0) && Number.isSafeInteger(n * step + 20);
  const validScreen = (id) => id === undefined || (typeof id === 'string' && id.length > 0);
  const validPosition = (p) => {
    if (version >= 4) return integer(p.x, 0) && integer(p.y, 0) && integer(p.width, MIN_SIZE.width) && integer(p.height, MIN_SIZE.height) && validScreen(p.screen);
    if (version === 1) return Number.isFinite(p.x) && Number.isFinite(p.y);
    const col = version === 3 ? p.col : p.x / 100;
    const row = version === 3 ? p.row : p.y / 100;
    return cell(col, OLD_STEP.x) && cell(row, OLD_STEP.y)
      && integer(p.cols, 1) && Number.isSafeInteger(p.cols * OLD_STEP.x)
      && integer(p.rows, 1) && Number.isSafeInteger(p.rows * OLD_STEP.y);
  };
  const validDesktop = [value?.desktopPlacement, value?.winrustDesktopPlacement].every((desktop) =>
    desktop === undefined || (typeof desktop?.sortKey === 'string'
      && desktop.positions && typeof desktop.positions === 'object' && !Array.isArray(desktop.positions)
      && Object.values(desktop.positions).every((point) => Array.isArray(point) && (point.length === 2 || point.length === 3)
        && integer(point[0], 0) && integer(point[1], 0) && validScreen(point[2]))));
  if (!validScreen(value?.homeScreen) || !validDesktop || !Array.isArray(value?.panels) || (version < 5 && value.panels[0]?.id !== HOME) || value.panels.length > LIMIT
    || !value.panels.every((p) => typeof p?.id === 'string' && typeof p.name === 'string' && validPosition(p)
      && (!isWidget(p.kind) || version === 5)
      && (p.kind !== 'mapped' || (version === 5 && typeof p.folder === 'string' && p.folder.length > 0)))
    || new Set(value.panels.map((p) => p.id)).size !== value.panels.length
    || !Array.isArray(value.links) || !value.links.every((path) => typeof path === 'string')
    || !value.groups || typeof value.groups !== 'object' || Array.isArray(value.groups)) {
    throw new Error('布局格式不正确');
  }
  if (version === 5) {
    if (value.boxStacks !== undefined) {
      const stacks = value.boxStacks;
      const members = new Set();
      const boxes = new Set(value.panels.filter(({ kind }) => !isWidget(kind)).map(({ id }) => id));
      if (!stacks || typeof stacks !== 'object' || Array.isArray(stacks) || !Object.entries(stacks).every(([anchor, stack]) =>
        Array.isArray(stack?.tabs) && stack.tabs.length >= 2 && stack.tabs.includes(anchor) && stack.tabs.includes(stack.active)
        && stack.tabs.every((id) => boxes.has(id) && !members.has(id) && members.add(id)))) throw new Error('布局格式不正确');
    }
    return value;
  }
  const panels = value.panels.filter(({ id }) => id !== HOME);
  const groups = Object.fromEntries(Object.entries(value.groups).filter(([, id]) => id !== HOME));
  if (version === 4) return { ...value, panels, groups };
  return { ...value, groups, panels: panels.map(({ col, row, cols, rows, x, y, ...panel }) => {
    if (version === 1) return { ...panel, ...ORIGINAL_BOX_SIZE, x: 20 + Math.max(0, Math.round(x / OLD_STEP.x)) * OLD_STEP.x, y: 20 + Math.max(0, Math.round(y / OLD_STEP.y)) * OLD_STEP.y };
    return { ...panel, x: 20 + (version === 3 ? col : x / 100) * OLD_STEP.x, y: 20 + (version === 3 ? row : y / 100) * OLD_STEP.y,
      width: Math.max(MIN_SIZE.width, cols * OLD_STEP.x - 20), height: rows * OLD_STEP.y - 20 };
  }) };
}
