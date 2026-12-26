import lunar from 'lunar-javascript';
import { annualOccurrences, dateKey, updateOccurrence } from './todo-state.js';

export const FIRST_YEAR = 1900;
export const LAST_YEAR = 2100;

export function calendarOptions(saved) {
  return { lunar: saved?.lunar !== false, festivals: saved?.festivals !== false,
    terms: saved?.terms !== false, weekStart: saved?.weekStart === 0 ? 0 : 1 };
}

export function monthDays(year, month, weekStart) {
  const offset = (new Date(year, month, 1).getDay() - weekStart + 7) % 7;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const length = Math.ceil((offset + lastDay) / 7) * 7;
  return Array.from({ length }, (_, index) => new Date(year, month, index + 1 - offset));
}

export function calendarDay(date) {
  const solar = lunar.Solar.fromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
  const moon = solar.getLunar();
  const lunarMonth = `${moon.getMonthInChinese()}月`;
  const lunarDay = moon.getDayInChinese();
  const term = moon.getJieQi();
  return {
    lunar: `${lunarMonth}${lunarDay}`,
    shortLunar: moon.getDay() === 1 ? lunarMonth : lunarDay,
    festivals: [...new Set([...solar.getFestivals(), ...moon.getFestivals(), ...(term === '清明' ? ['清明节'] : [])])],
    term,
  };
}

export function dayLabels(day, options) {
  const festivals = options.festivals ? day.festivals : [];
  const term = options.terms ? day.term : '';
  return {
    label: festivals[0] || term || (options.lunar ? day.shortLunar : ''),
    kind: festivals.length ? 'festival' : term ? 'term' : 'lunar',
    full: [...(options.lunar ? [`农历${day.lunar}`] : []), ...festivals, ...(term ? [term] : [])].join(' · '),
  };
}

export function todosByDay(todos, first, last) {
  const days = new Map();
  const add = (task, child, item = child ?? task) => {
    if (!item.due) return;
    if (!days.has(item.due)) days.set(item.due, []);
    days.get(item.due).push({ item, task, child });
  };
  for (const task of todos) {
    if (!task.repeat) add(task);
    else if (first && last) {
      const start = dateKey(first), end = dateKey(last);
      for (const occurrence of annualOccurrences(task, first, last)) {
        if (occurrence.due >= start && occurrence.due <= end) add(task, null, occurrence);
      }
    }
    for (const child of task.children) add(task, child);
  }
  return days;
}

export function setCalendarDone(todos, { task, child, item: occurrence }, done) {
  return todos.map((item) => item.id !== task.id ? item : child
    ? { ...item, children: item.children.map((entry) => entry.id === child.id ? { ...entry, done } : entry) }
    : item.repeat ? updateOccurrence(item, occurrence.due, 'completed', done) : { ...item, done });
}

export const calendarToday = () => dateKey(new Date());
