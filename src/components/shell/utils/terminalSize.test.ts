import assert from 'node:assert/strict';
import test from 'node:test';

import { canFitTerminal, isUsableTerminalSize } from './terminalSize';

test('a hidden or zero-size container is never fitted', () => {
  assert.equal(canFitTerminal({ width: 0, height: 0 }, true), false);
  assert.equal(canFitTerminal({ width: 800, height: 0 }, true), false);
  assert.equal(canFitTerminal({ width: 0, height: 600 }, true), false);
  assert.equal(canFitTerminal(null, true), false);
});

test('an inactive tab is never fitted, even with a size', () => {
  assert.equal(canFitTerminal({ width: 800, height: 600 }, false), false);
});

test('a visible, active container is fitted', () => {
  assert.equal(canFitTerminal({ width: 800, height: 600 }, true), true);
});

test('sizes below 20 columns or 5 rows are not sent (same floor as the server)', () => {
  assert.equal(isUsableTerminalSize(10, 6), false);
  assert.equal(isUsableTerminalSize(80, 4), false);
  assert.equal(isUsableTerminalSize(20, 5), true);
  assert.equal(isUsableTerminalSize(120, 40), true);
});
