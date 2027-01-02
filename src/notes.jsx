import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { desktopTooltip } from './file-path-tooltip.js';
import { cleanNoteHtml, defaultListStyles, listPrefixes, listStyles, noteColors, noteExcerpt, notesKey, readNotes } from './notes.js';
import { editors, storage } from './storage.js';
import './notes.css';

const formats = [['bold', '加粗', 'B'], ['italic', '斜体', 'I'], ['underline', '下划线', 'U'], ['strikeThrough', '删除线', 'S']];
const sizes = [12, 14, 16, 18, 24, 32, 48];
const blocks = ['p', 'h1', 'h2', 'h3', 'h4', 'h5'];
const blockLabel = (tag) => tag === 'p' ? '正文' : tag.toUpperCase();
const keepSelection = (event) => event.preventDefault();
const selectionElement = (selection) => {
  const node = selection?.anchorNode;
  return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
};

const colorValues = noteColors.map((hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`);

function listLevel(list) {
  let level = -1;
  for (; list; list = list.parentElement.closest('ol')) level++;
  return level;
}

function sizeListMarkers(editor) {
  const lists = editor.querySelectorAll('ol');
  if (!lists.length) return;
  const sizes = new Map();
  const gutters = new Map();
  const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let node; (node = text.nextNode());) {
    const item = node.parentElement.closest('li');
    if (!item || sizes.has(item) || !node.data.trim()) continue;
    const size = parseFloat(getComputedStyle(node.parentElement).fontSize);
    sizes.set(item, size);
    const list = item.parentElement;
    gutters.set(list, Math.max(gutters.get(list) ?? 0, size));
  }
  for (const item of editor.querySelectorAll('li')) {
    if (sizes.has(item)) item.style.setProperty('--note-marker-size', `${sizes.get(item)}px`);
    else item.style.removeProperty('--note-marker-size');
  }
  for (const list of lists) {
    if (gutters.has(list)) list.style.setProperty('--note-marker-gutter', `${gutters.get(list) * 1.65}px`);
    else list.style.removeProperty('--note-marker-gutter');
  }
}

function currentFormat() {
  const element = selectionElement(document.getSelection());
  const list = element?.closest('ol');
  const color = document.queryCommandValue('foreColor').toLowerCase();
  return {
    ...Object.fromEntries(formats.map(([name]) => [name, document.queryCommandState(name)])),
    level: listLevel(list),
    listStyle: list?.dataset.noteList,
    color: noteColors.includes(color) ? color : noteColors[colorValues.indexOf(color)] ?? noteColors[0],
    size: sizes[Number(document.queryCommandValue('fontSize')) - 1] ?? 14,
    block: element?.closest('h1,h2,h3,h4,h5')?.localName ?? 'p',
  };
}

export function NotesCard({ id, Icon, preview = false, sample = false, floating = false, onPin, onMove, onResize }) {
  const card = useRef(null);
  const editor = useRef(null);
  const viewport = useRef(null);
  const range = useRef(null);
  const rendered = useRef(null);
  const focusAfterSwitch = useRef(false);
  const composing = useRef(false);
  const stylingList = useRef(false);
  const dirty = useRef(false);
  const saving = useRef(null);
  const flushRef = useRef(null);
  const selectedRef = useRef(null);
  const activeKey = `${notesKey}:active:${id}`;
  const [notes, setNotes] = useState([]);
  const [editorEpoch, resetEditor] = useState(0);
  const [selected, select] = useState(() => { if (!sample) try { return (selectedRef.current = storage.getItem(activeKey)); } catch { /* Optional view state. */ } return null; });
  const [listOpen, showList] = useState(false);
  const [format, setFormat] = useState({});
  const [deleted, setDeleted] = useState(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const note = notes.find((item) => item.id === selected);
  const styles = note?.styles ?? defaultListStyles;
  const level = Math.min(format.level ?? -1, defaultListStyles.length - 1);
  const listStyle = level < 0 ? 'off' : format.listStyle ?? styles[level] ?? defaultListStyles[level];
  const scrollKey = `${notesKey}:scroll:${id}:${note?.id ?? ''}`;

  useLayoutEffect(() => {
    if (preview) return;
    let active = true;
    let sequence = 0;
    const update = async () => {
      const id = ++sequence;
      try {
        const raw = await storage.read(notesKey);
        if (active && id === sequence) { setNotes(readNotes({ getItem: () => raw })); setReady(true); }
      } catch { if (active && id === sequence) { setReady(false); setNotice('无法读取便笺，原记录未覆盖。'); } }
    };
    let loaded = false;
    const stop = listen('portable-notes-changed', () => { if (loaded) update(); }).catch(() => undefined);
    (async () => {
      await stop;
      try {
        const selected = await storage.read(activeKey);
        if (!active) return;
        selectedRef.current = selected;
        select(selected);
        loaded = true;
        await update();
      } catch { if (active) { setReady(false); setNotice('无法读取便笺，原记录未覆盖。'); } }
    })();
    return () => { active = false; stop.then((unlisten) => unlisten?.()); };
  }, [preview, activeKey]);

  useLayoutEffect(() => {
    if (!editor.current || composing.current || dirty.current) return;
    const previous = rendered.current;
    const html = note?.html ?? '';
    if (previous?.id === (note?.id ?? null) && previous.html === html) return;
    const changed = previous?.id !== (note?.id ?? null);
    range.current = null;
    editor.current.innerHTML = cleanNoteHtml(html);
    sizeListMarkers(editor.current);
    rendered.current = { id: note?.id ?? null, html };
    if (changed) {
      const element = viewport.current;
      storage.read(scrollKey).then((value) => {
        if (element && element === viewport.current && rendered.current?.id === (note?.id ?? null)) element.scrollTop = Number(value) || 0;
      }).catch(() => { /* Optional view state. */ });
    }
    if (focusAfterSwitch.current) {
      focusAfterSwitch.current = false;
      editor.current.focus({ preventScroll: true });
    }
  }, [note, preview, scrollKey, editorEpoch]);

  useEffect(() => {
    if (preview) return;
    const outside = (event) => {
      if (!card.current?.contains(event.target)) showList(false);
    };
    const leave = () => {
      showList(false);
      // Explorer receives the click outside the WebView hit region without clearing its DOM focus.
      const focused = document.activeElement;
      if (!card.current?.contains(focused)) return;
      focused.blur();
      range.current = null;
      setFormat({});
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', leave);
    window.addEventListener('nexus-desktop-blank', leave);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', leave);
      window.removeEventListener('nexus-desktop-blank', leave);
    };
  }, [preview]);

  useEffect(() => {
    if (preview) return;
    const capture = () => {
      const selection = document.getSelection();
      if (document.activeElement !== editor.current || !selection?.rangeCount || !editor.current?.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
      range.current = selection.getRangeAt(0).cloneRange();
      const next = currentFormat();
      setFormat((previous) => Object.keys(next).every((key) => next[key] === previous[key]) ? previous : next);
    };
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [preview]);

  function remember(next) {
    selectedRef.current = next;
    select(next);
    return storage.setItem(activeKey, next).catch(() => { /* Optional view state. */ });
  }

  async function change(update) {
    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        const raw = await storage.read(notesKey);
        const next = update(readNotes({ getItem: () => raw }));
        if (await storage.setItem(notesKey, JSON.stringify(next), raw)) {
          const committed = await storage.read(notesKey).catch(() => JSON.stringify(next));
          setNotes(readNotes({ getItem: () => committed }));
          setNotice('');
          return true;
        }
      }
      throw new Error('便笺同时更新');
    } catch { setNotice('便笺未保存，请检查应用数据目录后重试。'); return false; }
  }

  async function save(stylesUpdate) {
    while (saving.current) await saving.current;
    const element = editor.current;
    if (!element || !ready || composing.current) return false;
    const html = cleanNoteHtml(element.innerHTML);
    const excerpt = noteExcerpt(element.innerText);
    const existing = rendered.current?.id;
    if (!existing && !excerpt.title && !stylesUpdate && !element.querySelector('ol')) { dirty.current = false; return true; }
    if (existing && rendered.current?.html === html && !stylesUpdate && !dirty.current) return true;
    const id = existing ?? crypto.randomUUID();
    const pending = (async () => {
      if (!await change((current) => {
        const latest = current.find((item) => item.id === id);
        if (existing && !latest) throw new Error('便笺已在其他卡片删除');
        const next = { id, html, ...excerpt, styles: stylesUpdate ?? latest?.styles ?? defaultListStyles };
        return latest ? current.map((item) => item.id === id ? next : item) : [next, ...current];
      })) { dirty.current = true; return false; }
      dirty.current = element !== editor.current || cleanNoteHtml(element.innerHTML) !== html;
      rendered.current = { id, html };
      if (!existing) await remember(id);
      return true;
    })();
    saving.current = pending;
    try { return await pending; }
    finally { if (saving.current === pending) saving.current = null; }
  }

  async function flush() {
    while (!composing.current && (dirty.current || saving.current)) {
      if (!await (saving.current ?? save())) return false;
    }
    return !composing.current;
  }
  flushRef.current = flush;
  useLayoutEffect(() => {
    if (preview) return;
    const flushEditor = () => flushRef.current();
    editors.add(flushEditor);
    return () => { editors.delete(flushEditor); };
  }, [preview]);

  async function switchTo(next) {
    if (!await flush()) return;
    if (next !== selectedRef.current) {
      // The browser's edit history belongs to one note, not to the card slot.
      rendered.current = null;
      focusAfterSwitch.current = true;
      resetEditor((value) => value + 1);
      await remember(next);
      setFormat({});
    } else editor.current?.focus({ preventScroll: true });
    showList(false);
  }

  async function create() {
    if (!await flush()) return;
    const blank = { id: crypto.randomUUID(), html: '', title: '', summary: '', styles: defaultListStyles };
    if (await change((current) => [blank, ...current])) await switchTo(blank.id);
  }

  async function remove() {
    if (!note || !await flush()) return;
    const position = notes.findIndex((item) => item.id === note.id);
    if (await change((current) => current.filter((item) => item.id !== note.id))) {
      dirty.current = false;
      setDeleted({ note, position });
      await switchTo((notes[position + 1] ?? notes[position - 1])?.id ?? null);
    }
  }

  async function restore() {
    if (!deleted || !await flush()) return;
    if (await change((current) => current.some(({ id }) => id === deleted.note.id) ? current : [...current.slice(0, deleted.position), deleted.note, ...current.slice(deleted.position)])) {
      await switchTo(deleted.note.id);
      setDeleted(null);
    }
  }

  function focusSelection() {
    const element = editor.current;
    element.focus({ preventScroll: true });
    const selection = document.getSelection();
    if (range.current && element.contains(range.current.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range.current);
    }
    return selection;
  }

  function command(name, value) {
    if (!ready || composing.current) return;
    focusSelection();
    document.execCommand('styleWithCSS', false, 'false');
    document.execCommand(name, false, value);
    setFormat(currentFormat());
  }

  async function setListStyle(style) {
    if (composing.current || !ready) return;
    const selection = focusSelection();
    let ol = selectionElement(selection)?.closest('ol');
    if (!ol) {
      stylingList.current = true;
      try { command('insertOrderedList'); }
      finally { stylingList.current = false; }
      ol = selectionElement(selection)?.closest('ol');
    }
    if (!ol) return;
    if (ol.dataset.noteList) {
      ol.dataset.noteList = style;
      if (await save()) setFormat(currentFormat());
      return;
    }
    const next = [...styles];
    next[Math.min(listLevel(ol), defaultListStyles.length - 1)] = style;
    if (await save(next)) setFormat(currentFormat());
  }

  function recognizeList(event) {
    const selection = document.getSelection();
    if (event.ctrlKey || event.altKey || event.metaKey || !selection?.isCollapsed || !selection.rangeCount) return;
    const element = selectionElement(selection);
    if (!element || element.closest('li, h1, h2, h3, h4, h5')) return;
    const block = element.closest('p,div');
    if (!block || !editor.current.contains(block)) return;
    const prefix = selection.getRangeAt(0).cloneRange();
    const node = selection.anchorNode;
    // At the root, the first plain line may be followed by other block nodes.
    const line = block === editor.current && node.parentNode === block && node === block.firstChild ? node : block;
    prefix.setStart(line, 0);
    const index = listPrefixes.indexOf(prefix.toString());
    if (index < 0 || (line.nodeType === Node.TEXT_NODE ? line.data : line.textContent) !== listPrefixes[index]) return;
    event.preventDefault();
    const lists = new Set(editor.current.querySelectorAll('ol[data-note-list]'));
    selection.removeAllRanges();
    selection.addRange(prefix);
    document.execCommand('insertHTML', false, `<ol data-note-list="${listStyles[index]}"><li><br></li></ol>`);
    const list = [...editor.current.querySelectorAll('ol[data-note-list]')].find((ol) => !lists.has(ol));
    if (list?.firstElementChild) selection.collapse(list.firstElementChild, 0);
    setFormat(currentFormat());
  }

  async function pin() {
    if (busy || !await flush()) return;
    setBusy(true);
    try { await onPin(); }
    catch (error) { setNotice(`无法${floating ? '取消' : ''}置顶：${error}`); }
    finally { setBusy(false); }
  }

  const action = (name, label, handler, extra = {}) => <button type="button" className="notes-action" {...desktopTooltip(label)} aria-label={label} onClick={handler} {...extra}><Icon name={name} /></button>;
  const closeList = () => { showList(false); card.current.querySelector('.notes-list-toggle')?.focus(); };
  return <div className="notes-surface" ref={card} data-floating={floating || undefined} onKeyDown={(event) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    if (listOpen) { event.stopPropagation(); closeList(); }
  }}>
    <header className="notes-header" onPointerDown={onMove ? (event) => { if (event.button === 0 && !event.target.closest('button')) onMove(event); } : undefined}>
      <span>便笺</span>
      {(!preview || sample) && <div className="notes-header-actions">
        {action('notesList', '便笺列表', () => showList(!listOpen), { className: 'notes-action notes-list-toggle', 'aria-controls': `notes-list-${id}`, 'aria-expanded': listOpen })}
        {action('add', '新建便笺', create, { disabled: !ready })}
        <button type="button" className="notes-action" {...desktopTooltip('删除当前便笺')} aria-label="删除当前便笺" disabled={!note || !ready} onClick={remove}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7" /></svg>
        </button>
        {action('pin', floating ? '取消置顶' : '置顶此卡片', pin, { 'aria-pressed': floating, disabled: busy || !onPin || !ready })}
      </div>}
    </header>
    {preview && !sample ? <div className="notes-placeholder">写点什么…</div> : <div className="notes-body" data-list-open={listOpen || undefined}>
      <aside className="notes-list" id={`notes-list-${id}`} aria-label="便笺列表">
        <div className="notes-list-top"><span>便笺列表</span>{action('close', '关闭列表', closeList)}</div>
        {notes.length ? notes.map((item) => <button type="button" key={item.id} className="notes-list-item" aria-current={item.id === selected || undefined} onClick={() => switchTo(item.id)}>
          <span>{item.title || '无标题'}</span>{item.summary && <small>{item.summary}</small>}
        </button>) : <p>暂无便笺</p>}
      </aside>
      <div className="notes-writing" onPointerDown={() => { if (listOpen) showList(false); }} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFormat({});
      }}>
        <div className="notes-scroll" key={editorEpoch} ref={viewport} onScroll={(event) => {
          if (!note) return;
          storage.setItem(scrollKey, String(event.currentTarget.scrollTop)).catch(() => { /* Optional view state. */ });
        }}>
          {sample ? <div className="notes-editor"><p><strong>随手记</strong></p><p>把灵感和临时想法记在这里。</p></div>
            : <div className="notes-editor" aria-label="便笺正文" role="textbox" aria-multiline="true" aria-readonly={!ready} contentEditable={ready} ref={editor} spellCheck={false}
            style={Object.fromEntries(styles.map((style, index) => [`--notes-level-${index + 1}`, `notes-${style}`]))}
            onInput={(event) => { sizeListMarkers(event.currentTarget); dirty.current = true; if (!composing.current && !stylingList.current) save(); }}
            onFocus={(event) => { if (event.currentTarget.contains(selectionElement(document.getSelection()))) setFormat(currentFormat()); }}
            onBlur={() => { if (dirty.current && !composing.current) save(); }}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; if (dirty.current) save(); }}
            onPaste={(event) => { event.preventDefault(); if (ready && !composing.current) document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); }}
            onDragOver={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || composing.current) return;
              if (event.key === ' ') return recognizeList(event);
              if (event.key !== 'Tab') return;
              const li = selectionElement(document.getSelection())?.closest('li');
              const depth = li?.parentElement;
              if (!li || !editor.current.contains(li) || depth.localName !== 'ol') return;
              if ((event.shiftKey && !depth.parentElement.closest('ol')) || (!event.shiftKey && !li.previousElementSibling)) return;
              event.preventDefault();
              document.execCommand(event.shiftKey ? 'outdent' : 'indent');
            }} />}
        </div>
        <div className="notes-toolbar" aria-label="文字样式" onPointerDown={(event) => event.stopPropagation()}>
          {formats.map(([name, label, glyph]) => <button className="notes-action notes-format" key={name} type="button" {...desktopTooltip(label)} aria-label={label}
            data-format={name} aria-pressed={Boolean(format[name])} disabled={!ready} onMouseDown={keepSelection} onClick={() => command(name)}>{glyph}</button>)}
          <div className="notes-format-choices">
            <select className="notes-size-choice" aria-label="字号" {...desktopTooltip('字号')} value={format.size ?? 14} disabled={!ready}
              onChange={(event) => command('fontSize', String(sizes.indexOf(Number(event.target.value)) + 1))}>
              {sizes.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
            <label className="notes-icon-choice">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m6 16 6-12 6 12M8 12h8M4 20h16" /></svg>
              <select aria-label="字色" {...desktopTooltip('字色')} value={format.color ?? noteColors[0]} disabled={!ready} onChange={(event) => command('foreColor', event.target.value)}>
                {noteColors.map((color, index) => <option key={color} value={color} style={{ color }}>{['默认色', '红色', '黄色', '绿色', '蓝色', '紫色'][index]}</option>)}
              </select>
            </label>
            <label className="notes-icon-choice">
              <Icon name="noteOrdered" />
              <select aria-label="编号" {...desktopTooltip('编号')} value={listStyle} disabled={!ready} onChange={(event) => {
                if (event.target.value === 'off') command('insertOrderedList');
                else setListStyle(event.target.value);
              }}>
                <option value="off">无编号</option>
                {listStyles.map((style, index) => <option key={style} value={style}>{listPrefixes[index]}</option>)}
              </select>
            </label>
            <select aria-label="标题级别" {...desktopTooltip('标题级别')} value={format.block ?? 'p'} disabled={!ready} onChange={(event) => command('formatBlock', event.target.value)}>
              {blocks.map((tag) => <option key={tag} value={tag}>{blockLabel(tag)}</option>)}
            </select>
          </div>
        </div>
      </div>
    </div>}
    {!preview && (notice || deleted) && <div className="notes-notice" role="status"><span>{notice || '已删除便笺'}</span>
      {notice ? <button type="button" className="notes-text-button" onClick={() => { if (dirty.current) save(); else setNotice(''); }}>{dirty.current ? '重试' : '关闭'}</button>
        : <><button className="notes-text-button" type="button" onClick={restore}>撤销</button>{action('close', '关闭删除提示', () => setDeleted(null))}</>}
    </div>}
    {onResize && action('resize', '调整大小', undefined, { className: 'notes-action notes-floating-resize', onPointerDown: onResize })}
  </div>;
}
