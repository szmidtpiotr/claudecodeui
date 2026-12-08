import assert from 'node:assert/strict';
import test from 'node:test';

import { isSystemClipboard, shouldPasteOnRightClick } from './mouseClipboard';

test('right-click pastes only for a mouse without Shift', () => {
  assert.equal(shouldPasteOnRightClick({ shiftKey: false }, 'mouse'), true);
  // Shift+right-click keeps the browser menu.
  assert.equal(shouldPasteOnRightClick({ shiftKey: true }, 'mouse'), false);
  // A long press on a touch screen opens "Select" in the panel, not a paste.
  assert.equal(shouldPasteOnRightClick({ shiftKey: false }, 'touch'), false);
  assert.equal(shouldPasteOnRightClick({ shiftKey: false }, 'pen'), false);
});

test('the copy from a tmux selection (empty OSC 52 field) reaches the clipboard', () => {
  assert.equal(isSystemClipboard(''), true);
  assert.equal(isSystemClipboard('c'), true);
  assert.equal(isSystemClipboard('p'), false);
});
