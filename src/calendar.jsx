import React, { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { calendarDay, calendarOptions, calendarToday, dayLabels, FIRST_YEAR, LAST_YEAR, monthDays, setCalendarDone, todosByDay } from './calendar.js';
import { desktopTooltip } from './file-path-tooltip.js';
import { dateKey } from './todo-state.js';
import './calendar.css';

const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
const checks = [['lunar', '农历'], ['festivals', '节日'], ['terms', '节气']];
const dateTitle = (date) => `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;

export function CalendarCard({ panel, preview, Icon, onToggle, saveOptions, todoStore }) {
  const [today, setToday] = useState(calendarToday);
  const [month, setMonth] = useState(() => new Date());
  const [selected, setSelected] = useState(null);
  const [focused, setFocused] = useState(null);
  const [draft, setDraft] = useState('');
  const [pendingOptions, setPendingOptions] = useState(null);
  const [settingsError, setSettingsError] = useState(false);
  const [jumpYear, setJumpYear] = useState('');
  const [jumpMonth, setJumpMonth] = useState(1);
  const card = useRef(null);
  const dayGrid = useRef(null);
  const pendingSlide = useRef(null);
  const agenda = useRef(null);
  const monthButton = useRef(null);
  const opener = useRef(null);
  const draftInput = useRef(null);
  const [agendaOpen, setAgendaOpen] = useState(false);
  const { todos, save, error } = todoStore;
  const options = pendingOptions ?? calendarOptions(panel.calendar);
  const year = month.getFullYear(), monthIndex = month.getMonth();
  const days = useMemo(() => monthDays(year, monthIndex, options.weekStart).map((date) => ({ date, key: dateKey(date), data: calendarDay(date) })), [year, monthIndex, options.weekStart]);
  const byDay = useMemo(() => todosByDay(todos, days[0].date, days.at(-1).date), [todos, days]);
  const selectedKey = selected && dateKey(selected);
  const focusKey = [focused, selectedKey, today].find((candidate) => days.some(({ key }) => key === candidate)) ?? dateKey(new Date(year, monthIndex, 1));
  const tasks = byDay.get(selectedKey) ?? [];
  const title = `${year} 年 ${monthIndex + 1} 月`;
  const prefix = `calendar-${panel.id}`;

  useEffect(() => {
    const refresh = () => setToday(calendarToday());
    const interval = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  useEffect(() => {
    const close = (event) => {
      if (!(event.target instanceof Node) || !card.current?.contains(event.target)) agenda.current?.hidePopover();
    };
    document.addEventListener('pointerdown', close);
    window.addEventListener('nexus-desktop-blank', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      window.removeEventListener('nexus-desktop-blank', close);
    };
  }, []);

  useLayoutEffect(() => {
    const slide = pendingSlide.current;
    pendingSlide.current = null;
    if (!slide) return;
    const { outgoing, direction, scrollTop } = slide;
    const incoming = dayGrid.current;
    incoming.parentElement.append(outgoing);
    outgoing.scrollTop = scrollTop;
    const timing = { duration: 360, easing: 'cubic-bezier(0.3, 0.6, 0.35, 1)', fill: 'both' };
    const enter = incoming.animate({ translate: [`0 ${direction * 100}%`, '0 0%'] }, timing);
    const exit = outgoing.animate({ translate: ['0 0%', `0 ${-direction * 100}%`] }, timing);
    const cleanup = () => { enter.cancel(); exit.cancel(); outgoing.remove(); };
    enter.onfinish = cleanup;
    return cleanup;
  }, [month]);

  const refreshAgendaRegion = useEffectEvent(onToggle);
  useLayoutEffect(() => {
    if (selected && agenda.current.matches(':popover-open')) refreshAgendaRegion();
  }, [selected]);

  const turnMonth = useEffectEvent((direction) => slideMonth(direction));
  useEffect(() => {
    if (preview) return;
    const element = card.current;
    let lastWheel = -Infinity;
    let lastDirection = 0;
    const wheel = (event) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.target.closest('.calendar-popup')) return;
      event.preventDefault();
      const direction = Math.sign(event.deltaY);
      // Treat a burst of wheel events (including trackpad momentum) as one turn.
      const newTurn = direction !== lastDirection || event.timeStamp - lastWheel > 140;
      lastWheel = event.timeStamp;
      lastDirection = direction;
      if (newTurn) turnMonth(direction);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [preview]);

  function slideMonth(direction) {
    showMonth(year, monthIndex + direction, direction);
  }
  function showMonth(year, index, direction = 0) {
    const next = new Date(year, index, 1);
    if (next.getFullYear() < FIRST_YEAR || next.getFullYear() > LAST_YEAR) return;
    pendingSlide.current = null;
    if (direction && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const grid = dayGrid.current;
      const outgoing = grid.cloneNode(true);
      outgoing.classList.add('calendar-days-outgoing');
      outgoing.inert = true;
      outgoing.setAttribute('aria-hidden', 'true');
      pendingSlide.current = { outgoing, direction, scrollTop: grid.scrollTop };
    }
    agenda.current.hidePopover();
    setFocused(null);
    setSelected(null);
    setMonth(next);
  }
  function openDay(date, source) {
    const key = dateKey(date);
    if (key !== selectedKey) setDraft('');
    setSelected(date);
    opener.current = source;
    if (date.getMonth() !== monthIndex) setMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    if (!agenda.current.matches(':popover-open')) agenda.current.showPopover({ source });
  }
  function closeDay() {
    agenda.current.hidePopover();
    (opener.current?.isConnected ? opener.current : monthButton.current)?.focus({ preventScroll: true });
  }
  async function applyOptions(patch) {
    if (pendingOptions) return;
    const next = { ...options, ...patch };
    setPendingOptions(next);
    setSettingsError(!await saveOptions(next));
    setPendingOptions(null);
  }
  async function addTodo(event) {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    if (await save([...todos, { id: crypto.randomUUID(), title, done: false, due: selectedKey, children: [] }])) {
      setDraft((value) => value === draft ? '' : value);
      draftInput.current?.focus({ preventScroll: true });
    }
  }

  return <div ref={card} className="calendar-face" style={{ '--calendar-active-day': `--${prefix}-day` }} inert={preview} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !agenda.current.matches(':popover-open') || card.current.querySelector('[popover="auto"]:popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    closeDay();
  }}>
    <header className="calendar-header">
      <button type="button" className="calendar-tool calendar-prev" aria-label="上个月" {...desktopTooltip('上个月')} disabled={year === FIRST_YEAR && monthIndex === 0} onClick={() => slideMonth(-1)}><Icon name="chevron" /></button>
      <button ref={monthButton} type="button" className="calendar-month" popoverTarget={`${prefix}-jump`} aria-label={`${title}，跳转年月`} {...desktopTooltip('跳转年月')} onClick={() => { setJumpYear(String(year)); setJumpMonth(monthIndex + 1); }}>
        {title}<span><Icon name="chevron" /></span>
      </button>
      <button type="button" className="calendar-tool" aria-label="下个月" {...desktopTooltip('下个月')} disabled={year === LAST_YEAR && monthIndex === 11} onClick={() => slideMonth(1)}><Icon name="chevron" /></button>
      <button type="button" className="calendar-today" onClick={() => { const now = new Date(); setToday(dateKey(now)); showMonth(now.getFullYear(), now.getMonth()); }}>今天</button>
      <button type="button" className="calendar-tool calendar-settings-trigger" popoverTarget={`${prefix}-settings`} aria-label="日历设置" {...desktopTooltip('日历设置')}><Icon name="gear" /></button>
      <div id={`${prefix}-jump`} className="panel-actions calendar-popup calendar-jump" popover="auto" role="dialog" aria-label="跳转年月" onToggle={onToggle}>
        <form onSubmit={(event) => {
          event.preventDefault();
          showMonth(Number(jumpYear), Number(jumpMonth) - 1);
          event.currentTarget.parentElement.hidePopover();
          monthButton.current.focus({ preventScroll: true });
        }}>
          <label>年份<input type="number" min={FIRST_YEAR} max={LAST_YEAR} step="1" required value={jumpYear} onChange={(event) => setJumpYear(event.target.value)} /></label>
          <label>月份<select value={jumpMonth} onChange={(event) => setJumpMonth(event.target.value)}>{Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{index + 1} 月</option>)}</select></label>
          <button type="submit" className="calendar-submit">跳转</button>
        </form>
      </div>
      <div id={`${prefix}-settings`} className="panel-actions calendar-popup calendar-settings" popover="auto" role="dialog" aria-label="日历设置" onToggle={onToggle}>
        {checks.map(([key, label]) => <label key={key}><span>显示{label}</span><input type="checkbox" checked={options[key]} aria-disabled={Boolean(pendingOptions) || undefined} onChange={(event) => applyOptions({ [key]: event.target.checked })} /></label>)}
        <fieldset><legend>每周第一天</legend><div>{[[1, '周一'], [0, '周日']].map(([value, label]) => <label key={value}><input type="radio" name={`${prefix}-start`} checked={options.weekStart === value} aria-disabled={Boolean(pendingOptions) || undefined} onChange={() => applyOptions({ weekStart: value })} />{label}</label>)}</div></fieldset>
        {settingsError && <p className="calendar-error" role="alert">设置未保存，请重试。</p>}
      </div>
    </header>
    <div className="calendar-week" aria-hidden="true">{weekdays.map((_, index) => <span key={index}>{weekdays[(index + options.weekStart) % 7]}</span>)}</div>
    <div className="calendar-days-viewport"><div ref={dayGrid} className="calendar-days" role="group" aria-label={`${title}日期`} onKeyDown={(event) => {
      const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
      if (!offset || event.target.parentElement !== event.currentTarget) return;
      event.preventDefault();
      const cells = Array.from(event.currentTarget.children);
      const next = cells[cells.indexOf(event.target) + offset];
      if (next && !next.disabled) next.focus();
    }}>
      {days.map(({ date, key, data }) => {
        const { label, kind, full } = dayLabels(data, options);
        const open = (byDay.get(key) ?? []).filter(({ item }) => !item.done);
        const outside = date.getMonth() !== monthIndex;
        return <button className="calendar-day" key={key} type="button" tabIndex={focusKey === key ? 0 : -1} disabled={date.getFullYear() < FIRST_YEAR || date.getFullYear() > LAST_YEAR}
          data-outside={outside || undefined} aria-current={key === today ? 'date' : undefined} aria-pressed={key === selectedKey} aria-haspopup="dialog" aria-controls={`${prefix}-agenda`}
          aria-label={[dateTitle(date), full, open.length ? `${open.length} 条待办` : ''].filter(Boolean).join('，')}
          {...desktopTooltip([dateTitle(date), full, ...open.map(({ item }) => item.title)].filter(Boolean).join('\n'))}
          onFocus={() => setFocused(key)} onClick={(event) => openDay(date, event.currentTarget)}>
          <span className="calendar-date-row"><span className="calendar-number">{date.getDate()}</span>{open.length > 0 && <span className="calendar-count">{open.length}</span>}</span>
          {label && <span className="calendar-annotation" data-kind={kind}>{label}</span>}
          {open.length > 0 && <span className="calendar-previews">{open.slice(0, 3).map(({ item }, index) =>
            <span className="calendar-preview-row" data-annual={Boolean(item.repeat) || undefined} key={index}>
              <span className="calendar-preview-title">{item.title}</span>
              {open.length > index + 1 && <span className="calendar-more">+{open.length - index - 1}</span>}
            </span>)}</span>}
        </button>;
      })}
    </div></div>
    <div ref={agenda} id={`${prefix}-agenda`} className="panel-actions calendar-popup calendar-agenda" popover="manual" role="dialog" aria-label="当天待办"
      onToggle={(event) => { setAgendaOpen(event.currentTarget.matches(':popover-open')); onToggle(); }}>
      <div className="calendar-agenda-head"><strong>{selected && dateTitle(selected)}</strong><button type="button" autoFocus aria-label="关闭当天待办" onClick={closeDay}><Icon name="close" /></button></div>
      {selected && <p className="calendar-agenda-date">{dayLabels(calendarDay(selected), options).full}</p>}
      <div className="calendar-agenda-list">
        {agendaOpen && (tasks.length ? [...tasks.filter(({ item }) => !item.done), ...tasks.filter(({ item }) => item.done)].map((entry) => {
          const { task, item, child } = entry;
          return <label key={child ? `${task.id}:${child.id}` : task.id}><input type="checkbox" checked={item.done} onChange={(event) => save(setCalendarDone(todos, entry, event.target.checked))} />
            <span data-done={item.done}>{item.title}{child && <small>{task.title}</small>}</span></label>;
        }) : <p>暂无待办</p>)}
      </div>
      <form className="calendar-add" onSubmit={addTodo}>
        <input ref={draftInput} aria-label="添加当天待办" placeholder="添加待办" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" className="calendar-submit" disabled={!draft.trim()}>添加</button>
      </form>
      {error && <p className="calendar-error" role="alert">{error}</p>}
    </div>
  </div>;
}
