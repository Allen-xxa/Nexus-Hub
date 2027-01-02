import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeTodo, dateKey, dateOffset, readTodos, todoLunarLabel, todoSchedule, updateOccurrence, writeTodos } from './todo-state.js';
import { desktopTooltip } from './file-path-tooltip.js';
import { storage } from './storage.js';
import './todo.css';

const todayKey = () => dateKey(new Date());
const shortDate = (key) => {
  if (!key) return '无日期';
  const today = todayKey();
  if (key === today) return '今天';
  if (key === dateOffset(new Date(), 1)) return '明天';
  if (key === dateOffset(new Date(), 2)) return '后天';
  const [, month, day] = key.split('-');
  return `${Number(month)}月${Number(day)}日`;
};
const monthTitle = (date) => `${date.getFullYear()}年${date.getMonth() + 1}月`;
const makeId = () => crypto.randomUUID();

export function useTodos() {
  const [todos, setTodos] = useState(() => { try { return readTodos(storage); } catch { return null; } });
  const saving = useRef(false);
  const [error, setError] = useState(todos === null ? '无法读取待办，原记录未覆盖。' : '');

  async function save(next, onCommit) {
    if (todos === null || saving.current) return false;
    saving.current = true;
    try {
      if (!await writeTodos(storage, next)) throw new Error('待办未保存');
      onCommit?.();
      setTodos(next);
      setError('');
      return true;
    } catch { setError('待办未保存，请检查应用数据目录。'); return false; }
    finally { saving.current = false; }
  }
  return { todos: todos ?? [], save, error };
}

export function TodoCard({ preview = false, Icon, onPickerChange, todoStore }) {
  const { todos, error, save: saveTodos } = todoStore;
  const [tab, setTab] = useState('open');
  const [draft, setDraft] = useState('');
  const [schedule, setSchedule] = useState(null);
  const [annual, setAnnual] = useState('');
  const [today, setToday] = useState(todayKey);
  const [dateFor, setDateFor] = useState(null);
  const [month, setMonth] = useState(() => { const date = new Date(); return new Date(date.getFullYear(), date.getMonth(), 1); });
  const [dateDraft, setDateDraft] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [childFor, setChildFor] = useState(null);
  const [childDraft, setChildDraft] = useState('');
  const [editing, setEditing] = useState(null);
  const [swipe, setSwipe] = useState(null);
  const [leaving, setLeaving] = useState(() => new Set());
  const picker = useRef(null);
  const openList = useRef(null);
  const entry = useRef(null);
  const itemsForToday = useMemo(() => todos.map((task) => activeTodo(task, new Date(`${today}T12:00:00`))), [todos, today]);
  const open = itemsForToday.filter((task) => !task.done);
  const completed = itemsForToday.filter((task) => task.done);
  useEffect(() => {
    const refresh = () => setToday(todayKey());
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  function save(next, completedId) {
    return saveTodos(next, () => {
      const list = openList.current;
      if (completedId && list) {
        const rows = [...list.querySelectorAll('.todo-task:not(.is-leaving)')];
        const index = rows.findIndex((row) => row.dataset.taskId === completedId);
        if (rows[index]?.contains(document.activeElement)) {
          ((rows[index + 1] ?? rows[index - 1])?.querySelector('.todo-check') ?? entry.current)?.focus({ preventScroll: true });
        }
        if (index >= 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          setLeaving((current) => new Set(current).add(completedId));
        }
      }
    });
  }
  function update(id, patch) { return save(todos.map((task) => task.id === id ? { ...task, ...patch } : task), patch.done === true ? id : null); }
  function toggleDone(task, done) {
    if (!task.repeat) return update(task.id, { done });
    return save(todos.map((raw) => raw.id === task.id ? updateOccurrence(raw, task.due, 'completed', done) : raw), done ? task.id : null);
  }
  function changeTab(next) {
    if (next === tab) return;
    setLeaving(new Set());
    setTab(next);
  }
  async function addTask(event) {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    if (await save([...todos, { id: makeId(), title, done: false, due: null, children: [], ...schedule }])) {
      setDraft((current) => current === draft ? '' : current);
      setSchedule((current) => current === schedule ? null : current);
    }
  }
  async function addChild(event, task) {
    event.preventDefault();
    const title = childDraft.trim();
    if (!title || !await update(task.id, { children: [...task.children, { id: makeId(), title, done: false, due: null }] })) return;
    setChildDraft('');
    setChildFor(null);
    setExpanded((previous) => new Set(previous).add(task.id));
  }
  function setChildDone(task, childId, done) {
    update(task.id, { children: task.children.map((child) => child.id === childId ? { ...child, done } : child) });
  }
  function editTitle(task, child) {
    if (child?.done || (!child && task.done)) return;
    const id = child ? `${task.id}:${child.id}` : task.id;
    setEditing({ id, value: child?.title ?? task.title });
  }
  async function commitEdit(task, child) {
    const title = editing.value.trim();
    if (!title || await update(task.id, child ? { children: task.children.map((item) => item.id === child.id ? { ...item, title } : item) } : { title })) setEditing((current) => current === editing ? null : current);
  }
  const makeItemKey = (task, child) => child ? `${task.id}:${child.id}` : task.id;
  async function selectDue(task, due, child) {
    if (!task) {
      setSchedule(due ? todoSchedule(schedule, due, annual) : null);
      setDateFor(null);
      entry.current?.focus();
      return;
    }
    if (await update(task.id, child ? { children: task.children.map((item) => item.id === child.id ? { ...item, due } : item) }
      : todoSchedule(task, due, annual))) setDateFor(null);
  }
  function openDate(task, child) {
    const saved = task ? todos.find(({ id }) => id === task.id) : schedule;
    const current = child ? child.due : saved?.due;
    const key = task ? makeItemKey(task, child) : 'new';
    setDateFor((currentId) => currentId === key ? null : key);
    setAnnual(child ? '' : saved?.repeat?.calendar ?? '');
    const due = current ? new Date(`${current}T12:00:00`) : new Date();
    setMonth(new Date(due.getFullYear(), due.getMonth(), 1));
    setDateDraft(current ?? dateKey(due));
  }
  function deleteTask(task) {
    if (task.repeat) setDateFor(`delete:${task.id}`);
    else save(todos.filter(({ id }) => id !== task.id));
  }
  async function deleteAnnual(task, wholeSeries) {
    const next = wholeSeries ? todos.filter(({ id }) => id !== task.id)
      : todos.map((raw) => raw.id === task.id ? updateOccurrence(raw, task.due, 'skipped') : raw);
    if (await save(next)) setDateFor(null);
  }
  function beginSwipe(event, task, child) {
    if (event.button !== 0 || event.target.closest('button, input')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setSwipe({ taskId: task.id, childId: child?.id, pointerId: event.pointerId, x: event.clientX, dx: 0 });
  }
  function moveSwipe(event) {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const dx = Math.max(0, Math.min(110, event.clientX - swipe.x));
    setSwipe((current) => current ? { ...current, dx } : null);
  }
  function endSwipe(event) {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const current = swipe;
    setSwipe(null);
    if (current.dx >= 64) {
      if (current.childId) {
        const task = todos.find((item) => item.id === current.taskId);
        const child = task?.children.find((item) => item.id === current.childId);
        if (task && child) setChildDone(task, child.id, !child.done);
      } else {
        const task = itemsForToday.find((item) => item.id === current.taskId);
        if (task) toggleDone(task, !task.done);
      }
    }
  }
  useLayoutEffect(() => {
    const panel = picker.current;
    if (!panel) { onPickerChange?.(null); return; }
    const position = () => {
      panel.style.top = '';
      const bottom = panel.getBoundingClientRect().bottom;
      const overflow = bottom - window.innerHeight + 8;
      if (overflow > 0) panel.style.top = `${panel.offsetTop - overflow}px`;
      onPickerChange?.(panel.getBoundingClientRect());
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [dateFor, annual, onPickerChange]);
  useEffect(() => {
    const outside = (event) => { if (!picker.current?.contains(event.target)) setDateFor(null); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);

  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const startDate = new Date(month.getFullYear(), month.getMonth(), 1 - offset);
    return Array.from({ length: 42 }, (_, index) => new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + index));
  }, [month]);
  const shown = tab === 'open' ? itemsForToday.filter((task) => !task.done || leaving.has(task.id)) : completed;
  const groups = [...shown.reduce((map, task) => {
    const key = task.due || '';
    map.set(key, [...(map.get(key) ?? []), task]);
    return map;
  }, new Map())].sort(([a], [b]) => a === '' ? -1 : b === '' ? 1 : a.localeCompare(b));

  const row = (task, child) => {
    const id = child ? `${task.id}:${child.id}` : task.id;
    const item = child ?? task;
    const done = item.done;
    const activeSwipe = swipe?.taskId === task.id && swipe?.childId === child?.id ? swipe.dx : 0;
    return <div key={id} className={`todo-row${child ? ' todo-child' : ''}${done ? ' is-done' : ''}`} data-done={done} style={{ '--swipe-x': `${activeSwipe}px` }}
      onPointerDown={(event) => beginSwipe(event, task, child)} onPointerMove={moveSwipe} onPointerUp={endSwipe} onPointerCancel={() => setSwipe(null)}>
      <button className="todo-check" type="button" aria-label={`${done ? '重新打开' : '完成'}：${item.title}`} aria-pressed={done}
        onClick={() => child ? setChildDone(task, child.id, !done) : toggleDone(task, !done)} />
      {editing?.id === id ? <input autoFocus className="todo-edit" value={editing.value} onChange={(event) => setEditing({ ...editing, value: event.target.value })}
        onBlur={() => commitEdit(task, child)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setEditing(null); }} />
        : <button type="button" className="todo-title" {...desktopTooltip('双击编辑')} onDoubleClick={() => editTitle(task, child)} onClick={(event) => { if (event.detail === 0) editTitle(task, child); }}>{item.title}</button>}
      {!child && <>
        {task.children.length > 0 && <><span className="todo-progress"><span style={{ width: `${100 * task.children.filter((item) => item.done).length / task.children.length}%` }} /></span>
          <span className="todo-progress-label">{task.children.filter((item) => item.done).length}/{task.children.length}</span>
          <button type="button" className="todo-expand" aria-label={`${expanded.has(task.id) ? '收起' : '展开'}子待办`} aria-expanded={expanded.has(task.id)} onClick={() => setExpanded((previous) => {
            const next = new Set(previous); next.has(task.id) ? next.delete(task.id) : next.add(task.id); return next;
          })}><span className={`todo-expand-icon${expanded.has(task.id) ? ' is-open' : ''}`}><Icon name="chevron" /></span></button>
        </>}
        <button type="button" className={`todo-date${task.due && task.due < todayKey() && !done ? ' is-overdue' : ''}`} aria-label={`${task.due ? '修改' : '设置'}日期`} {...desktopTooltip(task.repeat ? (task.repeat.calendar === 'lunar' ? '农历每年重复' : '公历每年重复') : undefined)} onClick={() => openDate(task)}><Icon name="calendar" /><span>{task.due ? shortDate(task.due) : '日期'}</span></button>
        {!done && <button type="button" className="todo-action" aria-label="添加子待办" {...desktopTooltip('添加子待办')} onClick={() => { setChildFor(task.id); setExpanded((previous) => new Set(previous).add(task.id)); }}><Icon name="add" /></button>}
        <button type="button" className="todo-action todo-delete" aria-label="删除待办" {...desktopTooltip('删除待办')} onClick={() => deleteTask(task)}><Icon name="trash" /></button>
      </>}
      {child && !done && <><button type="button" className={`todo-date${child.due && child.due < todayKey() ? ' is-overdue' : ''}`} aria-label={`${child.due ? '修改' : '设置'}子待办日期`} onClick={() => openDate(task, child)}><Icon name="calendar" /><span>{child.due ? shortDate(child.due) : '日期'}</span></button><button type="button" className="todo-action todo-delete" aria-label="删除子待办" {...desktopTooltip('删除子待办')} onClick={() => update(task.id, { children: task.children.filter((item) => item.id !== child.id) })}><Icon name="trash" /></button></>}
    </div>;
  };

  return <div className="todo-face" inert={preview} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !dateFor) return;
    event.stopPropagation();
    setDateFor(null);
  }}>
    <header className="todo-header"><h2><span className="todo-list-icon" aria-hidden="true"><Icon name="todo" /></span>待办</h2>
      <div className="todo-tabs" role="tablist" aria-label="待办状态">
        <button type="button" role="tab" aria-selected={tab === 'open'} onClick={() => changeTab('open')}>待办 <span>{open.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === 'done'} onClick={() => changeTab('done')}>已完成 <span>{completed.length}</span></button>
      </div>
    </header>
    <form className="todo-entry" onSubmit={addTask}><input ref={entry} aria-label="添加待办" placeholder="添加待办，回车确认" value={draft} onChange={(event) => setDraft(event.target.value)} />
      <button type="button" className="todo-date todo-entry-date" aria-label="设置新待办日期" aria-expanded={dateFor === 'new'} onClick={() => openDate()}><Icon name="calendar" />{schedule?.due && <span>{shortDate(schedule.due)}</span>}</button>
    </form>
    <p className="todo-hint">回车添加，双击待办可编辑</p>
    {error && <p className="todo-error" role="alert">{error}</p>}
    <div ref={tab === 'open' ? openList : null} className="todo-list" role="tabpanel" aria-label={tab === 'open' ? '待办列表' : '已完成列表'}>
      {!shown.length && <p className="todo-empty">{tab === 'open' ? '暂无待办' : '暂无已完成'}</p>}
      {groups.map(([key, items]) => <section className="todo-group" key={key || 'none'}>
        <h3><span>{shortDate(key)}</span><span>{items.filter((task) => !leaving.has(task.id)).length}</span></h3>
        {items.map((task) => <div key={task.id} data-task-id={task.id} className={`todo-task${leaving.has(task.id) ? ' is-leaving' : ''}`} inert={leaving.has(task.id)}
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget || event.animationName !== 'todo-collapse') return;
            setLeaving((current) => { const next = new Set(current); next.delete(task.id); return next; });
          }}><div className="todo-task-body">{row(task)}
          {expanded.has(task.id) && <div className="todo-children">{task.children.map((child) => row(task, child))}
            {childFor === task.id && <form className="todo-child-entry" onSubmit={(event) => addChild(event, task)}><input autoFocus aria-label="添加子待办" placeholder="添加子待办，回车确认" value={childDraft} onChange={(event) => setChildDraft(event.target.value)} onBlur={() => { if (!childDraft.trim()) setChildFor(null); }} /></form>}
          </div>}</div></div>)}
      </section>)}
    </div>
    {dateFor && (() => {
      const [taskId, childId] = dateFor.split(':');
      if (taskId === 'delete') {
        const task = itemsForToday.find(({ id }) => id === childId);
        if (!task) return null;
        return <div ref={picker} className="todo-picker todo-delete-picker" role="dialog" aria-label="删除周期待办">
          <strong>删除周期待办</strong>
          <button type="button" onClick={() => deleteAnnual(task, false)}>仅删除这次（{shortDate(task.due)}）</button>
          <button type="button" onClick={() => deleteAnnual(task, true)}>删除整个周期</button>
          <footer><button type="button" autoFocus onClick={() => setDateFor(null)}>取消</button></footer>
        </div>;
      }
      const task = todos.find((item) => item.id === taskId);
      const child = task?.children.find((item) => item.id === childId);
      if (taskId !== 'new' && !task) return null;
      return <div ref={picker} className="todo-picker" role="dialog" aria-label="截止日期">
        <strong>截止日期</strong>
        <div className="todo-date-shortcuts">{[['今天', 0], ['明天', 1], ['下周', 7]].map(([label, days]) => <button key={label} type="button" onClick={() => setDateDraft(dateOffset(new Date(), days))}>{label}</button>)}</div>
        <div className="todo-month"><strong>{monthTitle(month)}</strong><div><button type="button" aria-label="上个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button><button type="button" aria-label="下个月" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button></div></div>
        <div className="todo-calendar" role="grid" aria-label={monthTitle(month)}>{['一', '二', '三', '四', '五', '六', '日'].map((day) => <span role="columnheader" key={day}>{day}</span>)}
          {days.map((day) => { const key = dateKey(day); return <button key={key} role="gridcell" type="button" data-outside={day.getMonth() !== month.getMonth()} aria-pressed={key === dateDraft} onClick={() => setDateDraft(key)}>{day.getDate()}{annual === 'lunar' && <small>{todoLunarLabel(day)}</small>}</button>; })}</div>
        {!child && <div className="todo-repeat-options">
          <label><input type="checkbox" checked={Boolean(annual)} onChange={(event) => setAnnual(event.target.checked ? 'solar' : '')} />每年重复</label>
          <label><input type="checkbox" disabled={!annual} checked={annual === 'lunar'} onChange={(event) => setAnnual(event.target.checked ? 'lunar' : 'solar')} />农历</label>
        </div>}
        {annual === 'lunar' && dateDraft && <p className="todo-repeat-date">每年农历{todoLunarLabel(new Date(`${dateDraft}T12:00:00`), true)}</p>}
        <footer><button type="button" onClick={() => selectDue(task, null, child)}>清除</button><button type="button" className="todo-confirm" onClick={() => selectDue(task, dateDraft, child)}>确定</button></footer>
      </div>;
    })()}
  </div>;
}
