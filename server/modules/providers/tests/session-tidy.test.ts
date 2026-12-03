import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeSessionTidySettings,
  splitInactiveFamilies,
} from '../../../../shared/sessionTidy.js';

type Row = { session: { id: string; at: number | null }; depth: number };

const HOUR = 60 * 60 * 1000;
const NOW = 1_000 * HOUR;

const row = (id: string, hoursAgo: number | null, depth = 0): Row => ({
  session: { id, at: hoursAgo === null ? null : NOW - hoursAgo * HOUR },
  depth,
});

const split = (rows: Row[], keep: string[] = [], minVisibleFamilies = 0) =>
  splitInactiveFamilies(rows, {
    hideAfterMs: 72 * HOUR,
    now: NOW,
    activityOf: (r) => r.session.at,
    keepVisibleIds: new Set(keep),
    minVisibleFamilies,
  });

const ids = (rows: Row[]) => rows.map((r) => r.session.id);

test('sessions older than the threshold fold under Older', () => {
  const result = split([row('new', 1), row('edge', 71), row('old', 73), row('ancient', 900)]);
  assert.deepEqual(ids(result.visibleRows), ['new', 'edge']);
  assert.deepEqual(ids(result.olderRows), ['old', 'ancient']);
  assert.equal(result.olderSessionCount, 2);
});

test('a family moves as one: an active fork keeps its old parent visible', () => {
  const result = split([row('parent', 500), row('fork', 2, 1), row('lonely', 500), row('stale-fork', 400, 1)]);
  assert.deepEqual(ids(result.visibleRows), ['parent', 'fork']);
  assert.deepEqual(ids(result.olderRows), ['lonely', 'stale-fork']);
  assert.equal(result.olderSessionCount, 2);
});

test('pinned, running, attention or open sessions never fold', () => {
  const result = split([row('a', 500), row('b', 500), row('c', 500, 1)], ['a', 'c']);
  assert.deepEqual(ids(result.visibleRows), ['a', 'b', 'c']);
  assert.deepEqual(ids(result.olderRows), []);
});

test('the newest families stay visible even when all are old', () => {
  const result = split([row('a', 200), row('a1', 300, 1), row('b', 300), row('c', 400), row('d', 500)], [], 3);
  assert.deepEqual(ids(result.visibleRows), ['a', 'a1', 'b', 'c']);
  assert.deepEqual(ids(result.olderRows), ['d']);
});

test('unknown activity counts as recent', () => {
  const result = split([row('x', null), row('y', 500)]);
  assert.deepEqual(ids(result.visibleRows), ['x']);
});

test('a zero threshold turns hiding off', () => {
  const rows = [row('a', 5000), row('b', 9000)];
  const result = splitInactiveFamilies(rows, {
    hideAfterMs: 0,
    now: NOW,
    activityOf: (r) => r.session.at,
    keepVisibleIds: new Set(),
  });
  assert.deepEqual(ids(result.visibleRows), ['a', 'b']);
  assert.equal(result.olderSessionCount, 0);
});

test('settings are clamped and fall back to defaults', () => {
  assert.deepEqual(normalizeSessionTidySettings(undefined), { hideAfterHours: 72, archiveAfterDays: 30 });
  assert.deepEqual(normalizeSessionTidySettings({ hideAfterHours: -4, archiveAfterDays: '7' }), {
    hideAfterHours: 0,
    archiveAfterDays: 7,
  });
  assert.deepEqual(normalizeSessionTidySettings({ hideAfterHours: 'x', archiveAfterDays: 99999 }), {
    hideAfterHours: 72,
    archiveAfterDays: 3650,
  });
});
