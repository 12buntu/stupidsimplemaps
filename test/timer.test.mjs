import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timerElapsed, suggestPace, formatClock } from '../app/js/timing.js';

test('timer elapsed comes from timestamps and skips pauses', () => {
  const t = { startedAt: 1000, pausedMs: 0 };
  assert.equal(timerElapsed(t, 61000), 60000);
  t.pausedAt = 31000; // paused at 30 s; time stands still while paused
  assert.equal(timerElapsed(t, 500000), 30000);
  t.pausedMs = 100000; // resumed 100 s later
  delete t.pausedAt;
  assert.equal(timerElapsed(t, 161000), 60000);
  t.endedAt = 161000;
  assert.equal(timerElapsed(t, 9e9), 60000);
  assert.equal(timerElapsed(null), 0);
});

test('pace suggestion = Tobler time / actual time, rounded to 0.05 and clamped', () => {
  assert.equal(suggestPace(3600, 3600), 1);
  assert.equal(suggestPace(3600, 4500), 0.8);
  assert.equal(suggestPace(3600, 3000), 1.2);
  assert.equal(suggestPace(3600, 60000), 0.5);
  assert.equal(suggestPace(3600, 600), 1.5);
  assert.equal(suggestPace(0, 600), null);
  assert.equal(suggestPace(3600, 0), null);
});

test('clock format', () => {
  assert.equal(formatClock(0), '0:00:00');
  assert.equal(formatClock(3725000), '1:02:05');
});
