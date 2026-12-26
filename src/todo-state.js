import lunar from 'lunar-javascript';

export const TODO_KEY = 'nexus-hub-todos-v1';

function dateValid(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime()) && dateKey(date) === value;
}

function repeatValid(task) {
  const repeat = task.repeat;
  return repeat == null || (dateValid(task.due) && ['solar', 'lunar'].includes(repeat.calendar)
    && [repeat.completed, repeat.skipped].every((dates) => Array.isArray(dates) && dates.every(dateValid)));
}

export function readTodos(storage) {
  const raw = storage.getItem(TODO_KEY);
  if (raw === null) return [];
  const value = JSON.parse(raw);
  if (!Array.isArray(value) || value.some((task) => typeof task?.id !== 'string' || typeof task.title !== 'string'
    || typeof task.done !== 'boolean' || (task.due != null && !dateValid(task.due)) || !repeatValid(task)
    || !Array.isArray(task.children) || task.children.some((child) => typeof child?.id !== 'string' || typeof child.title !== 'string'
      || typeof child.done !== 'boolean' || (child.due != null && !dateValid(child.due))))) {
    throw new Error('待办数据格式不正确');
  }
  return value;
}

export function writeTodos(storage, todos) {
  return storage.setItem(TODO_KEY, JSON.stringify(todos));
}

export function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dateOffset(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  return dateKey(next);
}

const moonFor = (date) => lunar.Solar.fromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate()).getLunar();
export function todoLunarLabel(date, full = false) {
  const moon = moonFor(date);
  if (!full) return moon.getDay() === 1 ? `${moon.getMonthInChinese()}月` : moon.getDayInChinese();
  return `${lunar.LunarUtil.MONTH[Math.abs(moon.getMonth())]}月${moon.getDayInChinese()}`;
}

export function todoSchedule(task, due, calendar) {
  const previous = task?.repeat;
  const repeat = due && calendar ? previous?.calendar === calendar && task.due === due
    ? previous : { calendar, completed: [], skipped: [] } : null;
  return { due, repeat, ...(repeat || previous ? { done: false } : {}) };
}

export function annualOccurrences(task, firstDate, lastDate = firstDate) {
  const { repeat } = task;
  const base = new Date(`${task.due}T12:00:00`);
  const isLunar = repeat.calendar === 'lunar';
  const yearFor = (date) => isLunar ? moonFor(date).getYear() : date.getFullYear();
  const moon = isLunar ? moonFor(base) : null;
  const month = moon ? Math.abs(moon.getMonth()) : base.getMonth() + 1;
  const day = moon ? moon.getDay() : base.getDate();
  const first = Math.max(yearFor(base), yearFor(firstDate));
  const last = Math.max(first, yearFor(lastDate));
  const dates = [];
  for (let year = first; year <= last; year += 1) {
    const length = isLunar ? lunar.LunarYear.fromYear(year).getMonth(month).getDayCount() : new Date(year, month, 0).getDate();
    const validDay = Math.min(day, length);
    const due = isLunar ? lunar.Lunar.fromYmd(year, month, validDay).getSolar().toYmd() : dateKey(new Date(year, month - 1, validDay));
    if (due >= task.due && !repeat.skipped.includes(due)) dates.push({ ...task, due, done: repeat.completed.includes(due) });
  }
  return dates;
}

export function activeTodo(task, now) {
  if (!task.repeat) return task;
  // Look past skipped years without generating or storing future task copies.
  const end = new Date(Math.max(now.getFullYear(), Number(task.due.slice(0, 4))) + task.repeat.skipped.length + 2, 11, 31);
  return annualOccurrences(task, now, end)[0];
}

export function updateOccurrence(task, due, action, enabled = true) {
  const dates = task.repeat[action].filter((date) => date !== due);
  return { ...task, repeat: { ...task.repeat, [action]: enabled ? [...dates, due] : dates } };
}
