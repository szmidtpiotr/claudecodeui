import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PANEL_PREFS_KEY,
  mergeTabs,
  nextFreeTab,
  readPanelPrefs,
  writePanelPrefs,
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
