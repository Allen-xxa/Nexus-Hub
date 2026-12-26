export function clickSelection(previous, path, order, { ctrlKey, shiftKey }) {
  const from = shiftKey ? order.indexOf(previous.anchor) : -1;
  const to = from < 0 ? -1 : order.indexOf(path);
  const range = to < 0 ? [path] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
  const paths = new Set(ctrlKey ? previous.paths : []);
  for (const item of range) {
    if (ctrlKey && !shiftKey && paths.has(item)) paths.delete(item);
    else paths.add(item);
  }
  return { paths, anchor: to < 0 ? path : previous.anchor };
}

export function boxSelection(previous, hits, { ctrlKey, shiftKey }) {
  const paths = new Set(ctrlKey || shiftKey ? previous.paths : []);
  for (const path of hits) {
    if (ctrlKey && !shiftKey && paths.has(path)) paths.delete(path);
    else paths.add(path);
  }
  return { paths, anchor: hits[0] ?? (ctrlKey || shiftKey ? previous.anchor : null) };
}

export function intersectsSelection(box, item) {
  return Math.max(box.left, item.left) < Math.min(box.right, item.right)
    && Math.max(box.top, item.top) < Math.min(box.bottom, item.bottom);
}
