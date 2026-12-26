const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x
  && a.y < b.y + b.height && a.y + a.height > b.y;
const within = ({ x, y, width, height }, bounds) => x >= 0 && y >= 0
  && x + width <= bounds.width && y + height <= bounds.height;

export function desktopDrop(tile, x, y, grid, blocked, bounds) {
  const snap = (n, start, step) => grid ? start + Math.round((n - start) / step) * step : Math.round(n);
  const next = { ...tile, x: snap(x, grid?.[0], tile.width), y: snap(y, grid?.[1], tile.height) };
  return within(next, bounds) && !blocked.some((rect) => intersects(next, rect)) ? [next.x, next.y] : null;
}

export function desktopGroupDrop(items, [x, y], tile, grid, blocked, bounds) {
  const origin = desktopDrop(tile, x, y, grid, blocked, bounds);
  if (!origin) return null;
  const occupied = [...blocked];
  const positions = {};
  const place = (path, point) => {
    positions[path] = point;
    occupied.push({ ...tile, x: point[0], y: point[1] });
  };
  for (const { path, offset } of items) {
    if (!offset) continue;
    const point = desktopDrop(tile, origin[0] + offset[0], origin[1] + offset[1], null, occupied, bounds);
    if (!point) return null;
    place(path, point);
  }
  const incoming = items.filter(({ offset }) => !offset);
  if (incoming.length) {
    const cells = [];
    const [left, top] = grid ?? [origin[0] % tile.width, origin[1] % tile.height];
    for (let col = left; col + tile.width <= bounds.width; col += tile.width) {
      for (let row = top; row + tile.height <= bounds.height; row += tile.height) {
        const point = desktopDrop(tile, col, row, null, occupied, bounds);
        if (point) cells.push(point);
      }
    }
    if (cells.length < incoming.length) return null;
    const distance = ([col, row]) => (col - origin[0]) ** 2 + (row - origin[1]) ** 2;
    cells.sort((a, b) => distance(a) - distance(b));
    incoming.forEach(({ path }, index) => place(path, cells[index]));
  }
  return positions;
}

export function desktopTiles(paths, [width, height], panels, bounds, { automatic, overrides = {} } = {}) {
  const tiles = [];
  const deferred = [];
  const blocked = [...panels];
  for (const path of paths) {
    const origin = Object.hasOwn(overrides, path) ? overrides[path] : null;
    const tile = { path, x: origin?.[0] ?? 0, y: origin?.[1] ?? 0, width, height };
    if (!automatic && origin && within(tile, bounds) && !blocked.some((rect) => intersects(tile, rect))) {
      tiles.push(tile);
      blocked.push(tile);
    } else deferred.push(tile);
  }
  let index = 0;
  for (let x = 0; x + width <= bounds.width && index < deferred.length; x += width) {
    for (let y = 0; y + height <= bounds.height && index < deferred.length; y += height) {
      const slot = { x, y, width, height };
      if (!blocked.some((rect) => intersects(slot, rect))) tiles.push({ ...deferred[index++], ...slot });
    }
  }
  return { tiles, overflow: paths.length - tiles.length };
}
