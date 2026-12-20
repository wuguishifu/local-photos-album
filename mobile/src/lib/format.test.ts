import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chunk, duration } from './format.ts';

test('durations', () => {
  assert.equal(duration(null), 'Video');
  assert.equal(duration(200), '0:01');
  assert.equal(duration(70_000), '1:10');
  assert.equal(duration(3_725_000), '1:02:05');
});

test('rows', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
});
