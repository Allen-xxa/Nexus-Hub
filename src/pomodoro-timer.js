const minute = 60_000;
const focus = { label: '专注', duration: 25 * minute };
const shortBreak = { label: '短休息', duration: 5 * minute };
const longBreak = { label: '长休息', duration: 20 * minute };
export const phases = [focus, shortBreak, focus, shortBreak, focus, shortBreak, focus, longBreak];
export const initialTimer = { phase: 0, deadline: null, remaining: focus.duration, completed: false };

export function remainingTime(timer, now) {
  return timer.deadline === null ? timer.remaining : Math.max(0, timer.deadline - now);
}

export function changeTimer(timer, action, now) {
  const { phase, deadline } = timer;
  const remaining = remainingTime(timer, now);
  if (deadline !== null && remaining === 0) {
    const next = (phase + 1) % phases.length;
    return { phase: next, deadline: null, remaining: phases[next].duration, completed: next === 0 };
  }
  if (action === 'toggle') return { phase, deadline: deadline === null ? now + remaining : null, remaining, completed: false };
  if (action === 'reset') return { phase, deadline: null, remaining: phases[phase].duration, completed: false };
  return timer;
}
