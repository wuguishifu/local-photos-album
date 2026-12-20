import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chunk, clock, duration } from './format.ts';

test('durations', () => {
  assert.equal(duration(null), 'Video');
  assert.equal(duration(200), '0:01');
  assert.equal(duration(70_000), '1:10');
  assert.equal(duration(3_725_000), '1:02:05');
});

test('positions in a video', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(65.9), '1:05');
  assert.equal(clock(3723), '1:02:03');
  assert.equal(clock(NaN), '0:00');
});

test('rows', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
});
