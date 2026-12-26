import test from 'node:test';
import assert from 'node:assert/strict';
import { changeTimer, initialTimer, phases, remainingTime } from './pomodoro-timer.js';

const minute = 60_000;

test('四次专注、三次短休息，长休息结束才完成一轮', () => {
  let timer = initialTimer;
  let now = 1_000;
  for (const [index, minutes] of [25, 5, 25, 5, 25, 5, 25, 20].entries()) {
    assert.equal(timer.phase, index);
    assert.equal(timer.remaining, minutes * minute);
    assert.equal(timer.deadline, null);
    assert.equal(timer.completed, false);
    timer = changeTimer(timer, 'toggle', now);
    assert.equal(timer.deadline, now + minutes * minute);
    assert.equal(changeTimer(timer, 'tick', timer.deadline - 1), timer);
    now = timer.deadline + minute; // A delayed refresh must not run the next phase.
    timer = changeTimer(timer, 'tick', now);
    assert.equal(changeTimer(timer, 'tick', now), timer);
  }
  assert.deepEqual(timer, { ...initialTimer, completed: true });
  assert.deepEqual(changeTimer(timer, 'toggle', now), { ...initialTimer, deadline: now + 25 * minute });
});

test('暂停冻结剩余时间，继续不补扣暂停时间，重置不清除前几段进度', () => {
  let timer = { phase: 3, remaining: phases[3].duration, deadline: null, completed: false };
  timer = changeTimer(timer, 'toggle', 100);
  timer = changeTimer(timer, 'toggle', 100 + minute);
  assert.equal(remainingTime(timer, 10 * minute), 4 * minute);
  timer = changeTimer(timer, 'toggle', 10 * minute);
  assert.equal(timer.deadline, 14 * minute);
  assert.deepEqual(changeTimer(timer, 'reset', 11 * minute), { phase: 3, remaining: 5 * minute, deadline: null, completed: false });
  assert.equal(changeTimer(timer, 'toggle', 14 * minute).phase, 4);
});
