export function fileInsertion(scroller, x, y) {
  const list = scroller.querySelector('.item-list');
  const { left, right } = list.getBoundingClientRect();
  const clip = scroller.getBoundingClientRect();
  const top = Math.max(clip.top, scroller.querySelector('.detail-heading')?.getBoundingClientRect().bottom ?? 0);
  const bottom = clip.top + scroller.clientHeight;
  if (y < top || y >= bottom || bottom - top < 3) return null;

  const horizontal = list.dataset.view !== 'icons';
  const rows = Array.from(list.children, (element) => ({ element, rect: element.getBoundingClientRect() }));
  let best;
  let distance = Infinity;
  for (const entry of rows) {
    const r = entry.rect;
    if (r.bottom <= top || r.top >= bottom) continue;
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const dx = Math.max(r.left - x, 0, x - r.right);
    if (dy < distance || (dy === distance && dx < best.dx)) {
      best = { ...entry, dx };
      distance = dy;
    }
  }
  const clampY = (value) => Math.max(top + 1, Math.min(bottom - 2, value));
  if (!best) return { before: null, rect: [left + 2, clampY(y), Math.max(2, right - left - 4), 2] };

  const { element, rect } = best;
  const tail = rows.at(-1).rect;
  const head = rows[0].rect;
  // Above or below an entire grid row, use the row's actual first or last slot.
  if (y >= tail.bottom || y < head.top) {
    const edge = y >= tail.bottom ? rows.at(-1) : rows[0];
    return insertionAt(edge.element, edge.rect, y >= tail.bottom);
  }
  return insertionAt(element, rect, horizontal ? y >= (rect.top + rect.bottom) / 2 : x >= (rect.left + rect.right) / 2);

  function insertionAt(item, r, trailing) {
    const sibling = trailing ? item.nextElementSibling : item.previousElementSibling;
    const neighbor = sibling?.getBoundingClientRect();
    const before = (trailing ? item.nextElementSibling : item)?.dataset.path ?? null;
    if (horizontal) {
      const edge = trailing ? r.bottom : r.top;
      const adjacent = neighbor && Math.abs(neighbor.left - r.left) < 1;
      const at = adjacent ? (edge + (trailing ? neighbor.top : neighbor.bottom)) / 2 : edge;
      return { before, rect: [r.left + 2, clampY(at - 1), Math.max(2, r.width - 4), 2] };
    }
    const edge = trailing ? r.right : r.left;
    const adjacent = neighbor && Math.abs(neighbor.top - r.top) < 1;
    const at = adjacent ? (edge + (trailing ? neighbor.left : neighbor.right)) / 2 : edge;
    const start = clampY(r.top + 5);
    const end = clampY(r.bottom - 5);
    return { before, rect: [Math.max(clip.left + 1, Math.min(clip.right - 3, at - 1)), start, 2, Math.max(2, end - start)] };
  }
}
