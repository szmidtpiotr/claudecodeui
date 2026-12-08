import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TERMINAL_TAB_PREFIX,
  nextFreeTab,
  parseTabParams,
  parseTerminalTabListing,
  terminalTabName,
  terminalTabShellCommand,
} from '@/modules/websocket/services/shell-terminal-tabs.service.js';

test('names a terminal tab after its conversation and number, under the ccui- prefix', () => {
  assert.equal(terminalTabName('abc-1', 2), 'ccui-term-abc-1-2');
  assert.ok(TERMINAL_TAB_PREFIX.startsWith('ccui-'));
});

test('refuses a conversation id with a slash and tab numbers outside 1-99', () => {
  assert.throws(() => terminalTabName('a/b', 1));
  assert.throws(() => terminalTabName('abc', 0));
  assert.throws(() => terminalTabName('abc', 100));
  assert.throws(() => terminalTabName('abc', 1.5));
});

test('parses route parameters, clamping lines to 1-2000 and defaulting to 200', () => {
  assert.deepEqual(parseTabParams('s1', '3', '5000'), { sessionId: 's1', tab: 3, lines: 2000 });
  assert.deepEqual(parseTabParams('s1', undefined, undefined), { sessionId: 's1', tab: null, lines: 200 });
  assert.deepEqual(parseTabParams('s1', 2, '0'), { sessionId: 's1', tab: 2, lines: 1 });
});

test('rejects bad route parameters', () => {
  assert.equal(parseTabParams('../x', '1'), null);
  assert.equal(parseTabParams('s1', 'abc'), null);
  assert.equal(parseTabParams('s1', '0'), null);
  assert.equal(parseTabParams('s1', '100'), null);
  assert.equal(parseTabParams(undefined, '1'), null);
  assert.equal(parseTabParams('s1', '1', 'many'), null);
});

test('lists only the tabs of the given conversation, sorted by number', () => {
  const listing = 'ccui-term-s1-2\t/a\nccui-term-s1-1\t/b\nccui-term-s10-1\t/c\nccui-abcdef\t/d\n';
  assert.deepEqual(parseTerminalTabListing(listing, 's1'), [
    { tab: 1, cwd: '/b' },
    { tab: 2, cwd: '/a' },
  ]);
});

test('does not take tabs of a conversation whose id extends this one', () => {
  const listing = 'ccui-term-s1-2-1\t/x\nccui-term-s1-3\t/y\n';
  assert.deepEqual(parseTerminalTabListing(listing, 's1'), [{ tab: 3, cwd: '/y' }]);
});

test('starts the tab shell with a clean, quoted environment', () => {
  const command = terminalTabShellCommand({
    HOME: '/h',
    USER: 'u',
    PATH: "/b'x",
    LANG: 'pl_PL.UTF-8',
    SECRET: 's',
  });
  assert.ok(command.startsWith('env -i '));
  assert.ok(command.includes("PATH='/b'\\''x'"), command);
  assert.ok(command.includes("HOME='/h'"));
  assert.ok(command.includes("TERM='tmux-256color'"));
  assert.ok(command.includes("COLORTERM='truecolor'"));
  assert.ok(command.endsWith('bash -l'));
  assert.ok(!command.includes('SECRET'));
});

test('picks the smallest free tab number', () => {
  assert.equal(nextFreeTab([1, 2, 4]), 3);
  assert.equal(nextFreeTab([]), 1);
  assert.equal(nextFreeTab([2, 3]), 1);
});
