import { fits, freePosition } from './layout.js';
import { desktopGroupDrop, desktopTiles } from './desktop-tiles.js';

export const screenAt = (screens, x, y) => screens.find((s) => x >= s.x && y >= s.y && x < s.x + s.width && y < s.y + s.height);
export const local = (rect, s) => ({ ...rect, x: rect.x - s.x, y: rect.y - s.y });
export const global = (rect, s) => ({ ...rect, x: rect.x + s.x, y: rect.y + s.y });
export const screenForRect = (screens, rect) => screens.find((s) => fits(local(rect, s), [], s));
export const savedPanelPosition = (rect, s) => ({ x: rect.x - s.x, y: rect.y - s.y, width: rect.width, height: rect.height, screen: s.id });

const scaledRect = (rect, scale) => {
  const [x, y, right, bottom] = rect.map((n) => Math.round(n / scale));
  return { x, y, width: right - x, height: bottom - y };
};

export function workAreas(raw, { width, height, scale }) {
  return raw?.length ? raw.map(({ id, rect }) => ({ id, ...scaledRect(rect, scale) }))
    : [{ id: undefined, x: 0, y: 0, width, height }];
}

export function screenPreview(area, monitor, scale) {
  const frame = monitor ? scaledRect(monitor, scale) : area;
  const reserved = [area.y - frame.y, frame.x + frame.width - area.x - area.width,
    frame.y + frame.height - area.y - area.height, area.x - frame.x].map((n) => Math.max(0, n));
  return { frame, reserved };
}

export function wallpaperRects(screens, scale) {
  return (screens ?? []).map(({ id, monitor: [left, top, right, bottom] }) => ({
    id, x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom - top) / scale,
  }));
}

export function projectPanels(panels, screens, home) {
  const placed = [];
  const pending = [];
  const candidates = new Map(screens.map((s) => [s.id, []]));
  for (const panel of panels) {
    const screen = screens.find((s) => s.id === (panel.screen ?? home));
    const peers = screen && candidates.get(screen.id);
    if (peers && fits(panel, peers, screen)) {
      peers.push(panel);
      placed.push(global(panel, screen));
    } else pending.push([panel, screen]);
  }
  for (const [panel, preferred] of pending) {
    for (const screen of preferred ? [preferred, ...screens.filter((s) => s !== preferred)] : screens) {
      const peers = candidates.get(screen.id);
      const position = freePosition(peers, screen, panel);
      if (!position) continue;
      peers.push(position);
      placed.push(global({ ...panel, ...position }, screen));
      break;
    }
  }
  const byId = new Map(placed.map((panel) => [panel.id, panel]));
  return panels.map(({ id }) => byId.get(id)).filter(Boolean);
}

export function projectTiles(paths, spacing, panels, screens, { automatic, overrides, home }) {
  const manual = new Map();
  const positioned = new Set();
  const onScreen = (s, entries, positions) => desktopTiles(entries, spacing, panels.map((p) => local(p, s)), s, { automatic, overrides: positions });
  for (const s of screens) {
    const entries = automatic ? [] : paths.filter((path) => overrides && Object.hasOwn(overrides, path) && (overrides[path][2] ?? home) === s.id);
    const { tiles } = onScreen(s, entries, overrides);
    // Only placements actually accepted by the grid reserve a cell before filling any screen.
    const fixed = tiles.filter(({ path, x, y }) => x === overrides[path][0] && y === overrides[path][1]);
    manual.set(s.id, fixed);
    fixed.forEach(({ path }) => positioned.add(path));
  }
  let loose = paths.filter((path) => !positioned.has(path));
  const tiles = [];
  for (const s of screens) {
    const fixed = manual.get(s.id);
    const all = [...fixed.map(({ path }) => path), ...loose];
    const accepted = onScreen(s, all, Object.fromEntries(fixed.map(({ path, x, y }) => [path, [x, y]]))).tiles;
    tiles.push(...accepted.map((tile) => global(tile, s)));
    loose = loose.slice(accepted.length - fixed.length);
  }
  return { tiles, overflow: loose.length };
}

export function retainDesktopPositions(tiles, screens, overrides, moved) {
  const visible = tiles.map(({ path, x, y }) => {
    const { x: left, y: top, id } = screenAt(screens, x, y);
    return [path, id === undefined ? [x - left, y - top] : [x - left, y - top, id]];
  });
  // Keep saved positions for icons temporarily displaced by a monitor or panel change.
  return { ...Object.fromEntries(visible), ...overrides, ...moved };
}

export function dropTiles(items, origin, tile, grid, blocked, s) {
  const positions = desktopGroupDrop(items, [origin[0] - s.x, origin[1] - s.y], tile, grid, blocked.map((p) => local(p, s)), s);
  return positions && Object.fromEntries(Object.entries(positions).map(([path, point]) => [path, s.id === undefined ? point : [...point, s.id]]));
}
