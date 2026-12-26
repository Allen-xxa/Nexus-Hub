export function previewBounds(parts, x, y) {
  if (!parts.length) return null;
  let left = x, top = y, right = x, bottom = y;
  for (const { area: [l, t, r, b] } of parts) {
    left = Math.min(left, l);
    top = Math.min(top, t);
    right = Math.max(right, r);
    bottom = Math.max(bottom, b);
  }
  const width = right - left;
  const height = bottom - top;
  const hotspot = [x - left, y - top];
  const radius = Math.max(160, Math.hypot(Math.max(hotspot[0], right - x), Math.max(hotspot[1], bottom - y)));
  return { left, top, width, height, hotspot, radius };
}

function paintText(ctx, element, wrap) {
  const box = element.getBoundingClientRect();
  const { color, fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(element);
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.left, box.top, box.width, box.height);
  ctx.clip();
  ctx.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  const node = element.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) { ctx.restore(); return; }
  const range = document.createRange();
  range.selectNodeContents(element);
  const draw = (text, rect) => ctx.fillText(text, rect.left, rect.top + rect.height / 2);
  const { data } = node;
  if (!wrap) {
    let text = data;
    if (ctx.measureText(text).width > box.width) {
      const glyphs = Array.from(text);
      while (glyphs.length && ctx.measureText(`${glyphs.join('')}…`).width > box.width) glyphs.pop();
      text = `${glyphs.join('')}…`;
    }
    draw(text, range.getBoundingClientRect());
  } else {
    // Take line breaks from the actual DOM, including long names broken inside a word.
    const lines = new Map();
    let offset = 0;
    for (const glyph of data) {
      range.setStart(node, offset);
      offset += glyph.length;
      range.setEnd(node, offset);
      const rect = range.getBoundingClientRect();
      if (rect.top >= box.bottom) break;
      const line = lines.get(rect.top);
      if (line) line.text += glyph;
      else lines.set(rect.top, { text: glyph, rect });
    }
    for (const { text, rect } of lines.values()) draw(text, rect);
  }
  ctx.restore();
}

export function previewOpacity(t) {
  const distance = Math.min(1, Math.max(0, t));
  return 0.98 - 0.78 * distance * (2 - distance);
}

export function nativeGroupPreview(parts, geometry, scale) {
  if (!geometry) return null;
  const { left, top, width, height, hotspot, radius } = geometry;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' });
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.translate(-left, -top);
  for (const { row, view, face, rect, area: [l, t, r, b] } of parts) {
    const style = getComputedStyle(face);
    ctx.save();
    ctx.beginPath();
    ctx.rect(l, t, r - l, b - t);
    ctx.clip();
    ctx.beginPath();
    ctx.roundRect(rect.left, rect.top, rect.width, rect.height, parseFloat(style.borderTopLeftRadius) || 0);
    const panel = row.closest('.container-panel');
    if (panel && view !== 'icons') {
      ctx.fillStyle = getComputedStyle(panel).backgroundColor;
      ctx.fill();
    }
    ctx.fillStyle = style.backgroundColor;
    ctx.fill();
    if (style.borderTopStyle !== 'none' && parseFloat(style.borderTopWidth)) {
      ctx.strokeStyle = style.borderTopColor;
      ctx.lineWidth = parseFloat(style.borderTopWidth);
      ctx.stroke();
    }
    const image = face.querySelector('.item-image > *');
    if (image) {
      const { left: x, top: y, width: w, height: h } = image.getBoundingClientRect();
      if (image instanceof HTMLImageElement && image.complete && image.naturalWidth) {
        const factor = Math.min(w / image.naturalWidth, h / image.naturalHeight);
        const iw = image.naturalWidth * factor, ih = image.naturalHeight * factor;
        ctx.drawImage(image, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
      } else if (image instanceof SVGElement) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(w / 24, h / 24);
        ctx.strokeStyle = getComputedStyle(image).color;
        ctx.lineWidth = 1.7;
        ctx.stroke(new Path2D(image.querySelector('path').getAttribute('d')));
        ctx.restore();
      }
    }
    for (const text of face.querySelectorAll('.desktop-name, .item-name, .item-meta')) paintText(ctx, text, view === 'desktop' || view === 'icons');
    ctx.restore();
  }
  const [x, y] = hotspot;
  const gradient = ctx.createRadialGradient(left + x, top + y, 0, left + x, top + y, radius);
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    gradient.addColorStop(t, `rgb(0 0 0 / ${previewOpacity(t)})`);
  }
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = gradient;
  ctx.fillRect(left, top, width, height);
  const png = canvas.toDataURL('image/png').split(',')[1];
  return png ? { png, hotspot: hotspot.map((n) => Math.round(n * scale)) } : null;
}
