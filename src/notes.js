export const notesKey = 'nexus-hub-notes-v1';
export const listStyles = ['han', 'decimal', 'comma', 'paren', 'paired'];
export const listPrefixes = ['一、', '1.', '1、', '1）', '（1）'];
export const defaultListStyles = ['han', 'decimal', 'paired', 'comma', 'paren'];
export const noteColors = ['#f6faff', '#ffb4b4', '#fbd782', '#a9e4be', '#9bdbff', '#d5bfff'];

export function readNotes(storage) {
  const raw = storage.getItem(notesKey);
  if (raw === null) return [];
  const notes = JSON.parse(raw);
  if (!Array.isArray(notes) || notes.some((note) => !note || ['id', 'html', 'title', 'summary'].some((key) => typeof note[key] !== 'string')
    || !Array.isArray(note.styles) || note.styles.some((style) => !listStyles.includes(style)))
    || new Set(notes.map(({ id }) => id)).size !== notes.length) throw new Error('便笺数据无法读取');
  return notes;
}

export function writeNotes(storage, change) {
  const next = change(readNotes(storage));
  storage.setItem(notesKey, JSON.stringify(next));
  return next;
}

export function noteExcerpt(text) {
  const [title = '', ...lines] = text.split('\n').map((line) => line.trim()).filter(Boolean);
  return { title: title.slice(0, 120), summary: lines.join(' ').slice(0, 160) };
}

const tags = new Set(['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'span', 'font', 'ol', 'li']);

export function cleanNoteHtml(html) {
  const input = document.createElement('template');
  const output = document.createElement('template');
  input.innerHTML = html;
  function copy(from, to) {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { to.append(node.textContent); continue; }
      const tag = node.localName;
      if (!tag || !tags.has(tag)) continue;
      const element = document.createElement(tag);
      if (tag === 'font') {
        const size = node.getAttribute('size');
        const color = node.getAttribute('color')?.toLowerCase();
        if (/^[1-7]$/.test(size || '')) element.setAttribute('size', size);
        if (noteColors.includes(color)) element.setAttribute('color', color);
      }
      if (tag === 'ol') {
        const start = node.getAttribute('start');
        if (/^[1-9]\d{0,6}$/.test(start || '')) element.setAttribute('start', start);
        const style = node.getAttribute('data-note-list');
        if (listStyles.includes(style)) element.setAttribute('data-note-list', style);
      }
      const { fontWeight, fontStyle, textDecorationLine, color } = node.style ?? {};
      if (/^(bold|[4-7]00)$/.test(fontWeight)) element.style.fontWeight = fontWeight;
      if (['normal', 'italic'].includes(fontStyle)) element.style.fontStyle = fontStyle;
      if (['line-through', 'underline', 'underline line-through', 'none'].includes(textDecorationLine)) element.style.textDecorationLine = textDecorationLine;
      if (noteColors.some((hex) => color === `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`)) element.style.color = color;
      copy(node, element);
      to.append(element);
    }
  }
  copy(input.content, output.content);
  return output.innerHTML;
}
