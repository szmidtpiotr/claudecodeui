import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PANEL_PREFS_KEY,
  confirmFreshTabs,
  pruneSelections,
  shouldRetryInsert,
  tabAfterRemoval,
  initialPanelOpen,
  mergeTabs,
  nextFreeTab,
  readPanelPrefs,
  writePanelPrefs,
  isPanelOpenFor,
  rememberPanelOpen,
  OPEN_SESSIONS_KEY,
  MAX_REMEMBERED_SESSIONS,
} from './terminalPanelState';

const installStorage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
  return data;
};

test('empty, corrupt or missing storage gives the defaults', () => {
  installStorage();
  assert.deepEqual(readPanelPrefs(), { open: false, width: 560 });
  installStorage({ [PANEL_PREFS_KEY]: '{not json' });
  assert.deepEqual(readPanelPrefs(), { open: false, width: 560 });
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
  };
  assert.deepEqual(readPanelPrefs(), { open: false, width: 560 });
});

test('width is clamped to 320-1400', () => {
  installStorage({ [PANEL_PREFS_KEY]: JSON.stringify({ open: true, width: 50 }) });
  assert.deepEqual(readPanelPrefs(), { open: true, width: 320 });
  installStorage({ [PANEL_PREFS_KEY]: JSON.stringify({ open: true, width: 99999 }) });
  assert.equal(readPanelPrefs().width, 1400);
});

test('written prefs read back', () => {
  installStorage();
  writePanelPrefs({ open: true, width: 700 });
  assert.deepEqual(readPanelPrefs(), { open: true, width: 700 });
});

test('writing survives a storage that throws', () => {
  (globalThis as { localStorage?: unknown }).localStorage = {
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.doesNotThrow(() => writePanelPrefs({ open: true, width: 600 }));
});

test('mergeTabs sorts and removes duplicates', () => {
  assert.deepEqual(mergeTabs([2, 1], [3]), [1, 2, 3]);
  assert.deepEqual(mergeTabs([1, 2], [2, 1]), [1, 2]);
  assert.deepEqual(mergeTabs([], []), []);
});

test('nextFreeTab picks the smallest unused number from 1', () => {
  assert.equal(nextFreeTab([1, 2, 4]), 3);
  assert.equal(nextFreeTab([]), 1);
  assert.equal(nextFreeTab([2, 3]), 1);
});

test('a phone never starts with the panel open (it would cover every conversation)', () => {
  assert.equal(initialPanelOpen({ open: true, width: 560 }, true), false);
  assert.equal(initialPanelOpen({ open: true, width: 560 }, false), true);
  assert.equal(initialPanelOpen({ open: false, width: 560 }, false), false);
});

test('a fresh tab stays local until the server lists it, then the server owns it', () => {
  assert.deepEqual(confirmFreshTabs([3], [1, 2]), [3]);
  assert.deepEqual(confirmFreshTabs([3], [1, 2, 3]), []);
  assert.deepEqual(confirmFreshTabs([], [1]), []);
});

test('after a tab is removed the neighbour at the same place becomes active', () => {
  assert.equal(tabAfterRemoval([1, 2, 3], 2, 2), 3);
  assert.equal(tabAfterRemoval([1, 2, 3], 3, 3), 2);
  assert.equal(tabAfterRemoval([1, 2, 3], 2, 1), 1);
  assert.equal(tabAfterRemoval([1], 1, 1), null);
  assert.equal(tabAfterRemoval([1, 2], 2, null), null);
});

test('the stored "To chat" selection of a removed tab is forgotten', () => {
  assert.deepEqual(pruneSelections({ 1: 'a', 2: 'b' }, [1]), { 1: 'a' });
  const same = { 1: 'a' };
  assert.equal(pruneSelections(same, [1, 2]), same);
});

test('typing into a tab is retried only while the tab does not exist yet (404)', () => {
  assert.equal(shouldRetryInsert(404, 1000), true);
  assert.equal(shouldRetryInsert(404, 5000), false);
  // 409: a program is running in the tab; its message is shown, not retried.
  assert.equal(shouldRetryInsert(409, 0), false);
  assert.equal(shouldRetryInsert(400, 0), false);
  assert.equal(shouldRetryInsert(500, 0), false);
  assert.equal(shouldRetryInsert(undefined, 0), false);
});

test('remembers the open panel per conversation', () => {
  installStorage();
  assert.equal(isPanelOpenFor('s1'), false);
  rememberPanelOpen('s1', true);
  rememberPanelOpen('s2', false);
  assert.equal(isPanelOpenFor('s1'), true);
  assert.equal(isPanelOpenFor('s2'), false);
  rememberPanelOpen('s1', false);
  assert.equal(isPanelOpenFor('s1'), false);
  assert.equal(isPanelOpenFor(null), false);
});

test('keeps only the most recently opened conversations', () => {
  const data = installStorage();
  for (let i = 0; i < MAX_REMEMBERED_SESSIONS + 5; i += 1) rememberPanelOpen(`s${i}`, true);
  assert.equal(isPanelOpenFor('s0'), false);
  assert.equal(isPanelOpenFor(`s${MAX_REMEMBERED_SESSIONS + 4}`), true);
  assert.equal(JSON.parse(data.get(OPEN_SESSIONS_KEY)!).length, MAX_REMEMBERED_SESSIONS);
});

test('a broken stored list counts as nothing open', () => {
  installStorage({ [OPEN_SESSIONS_KEY]: '{oops' });
  assert.equal(isPanelOpenFor('s1'), false);
  rememberPanelOpen('s1', true);
  assert.equal(isPanelOpenFor('s1'), true);
});
