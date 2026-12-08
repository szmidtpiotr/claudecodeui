import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TMUX_CONFIG,
  isIdleEmptyPrompt,
  literalKeysAsHex,
  isMouseReport,
  isTerminalOutdated,
  selectIdleSessions,
  terminalOutdatedReasons,
  tmuxSessionName,
} from '@/modules/websocket/services/shell-tmux.service.js';

const HOUR = 3600;
const NOW = 1_000_000;

test('closes a session nobody is attached to once it has been quiet past the limit', () => {
  const listing = `ccui-aaaa\t0\t${NOW - 13 * HOUR}\n`;
  assert.deepEqual(selectIdleSessions(listing, NOW, 12 * HOUR), ['ccui-aaaa']);
});

test('keeps a quiet session that a client is still attached to', () => {
  const listing = `ccui-aaaa\t1\t${NOW - 48 * HOUR}\n`;
  assert.deepEqual(selectIdleSessions(listing, NOW, 12 * HOUR), []);
});

test('keeps a detached session that printed something recently', () => {
  const listing = `ccui-aaaa\t0\t${NOW - 2 * HOUR}\n`;
  assert.deepEqual(selectIdleSessions(listing, NOW, 12 * HOUR), []);
});

test('never touches sessions that are not ours', () => {
  const listing = `dev new\t0\t${NOW - 99 * HOUR}\nccui-bbbb\t0\t${NOW - 99 * HOUR}\n`;
  assert.deepEqual(selectIdleSessions(listing, NOW, 12 * HOUR), ['ccui-bbbb']);
});

test('ignores blank and malformed lines', () => {
  assert.deepEqual(selectIdleSessions('\n\nccui-cccc\t0\tnot-a-number\n', NOW, 12 * HOUR), []);
});

test('gives the same conversation the same tmux name, and a tmux-safe one', () => {
  const name = tmuxSessionName('/home/claude/projects/x.y_3f1c:abc');
  assert.equal(name, tmuxSessionName('/home/claude/projects/x.y_3f1c:abc'));
  assert.match(name, /^ccui-[0-9a-f]{16}$/);
  assert.notEqual(name, tmuxSessionName('/home/claude/projects/x.y_other'));
});

test('a terminal started before the last chat turn is outdated', () => {
  assert.equal(isTerminalOutdated(1_000, 2_000), true);
});

test('a terminal started after the last chat turn is current', () => {
  assert.equal(isTerminalOutdated(3_000, 2_000), false);
});

test('a terminal is current when the chat never touched the conversation', () => {
  assert.equal(isTerminalOutdated(1_000, undefined), false);
});

test('tells scrolling reports from typed keys', () => {
  assert.equal(isMouseReport('\x1b[<64;10;5M'), true);
  assert.equal(isMouseReport('\x1b[B'), false);
  assert.equal(isMouseReport('a'), false);
});

test('a terminal started with the current launch contract and Claude Code is up to date', () => {
  const env = { CCUI_DERIVED_TOOLS: '1', CCUI_TERMINAL_CONTRACT: 'abc', CCUI_TERMINAL_CLI: '2.1.332' };
  assert.deepEqual(terminalOutdatedReasons(env, { contract: 'abc', cli: '2.1.332' }), []);
});

test('a terminal started before a rebuild that changed what the CLI reads at start is outdated', () => {
  const env = { CCUI_DERIVED_TOOLS: '1', CCUI_TERMINAL_CONTRACT: 'old', CCUI_TERMINAL_CLI: '2.1.332' };
  assert.deepEqual(terminalOutdatedReasons(env, { contract: 'new', cli: '2.1.332' }), ['contract']);
  // Started by a version that recorded no fingerprint at all.
  assert.deepEqual(terminalOutdatedReasons({ CCUI_DERIVED_TOOLS: '1' }, { contract: 'new', cli: '2.1.332' }), ['contract']);
});

test('a terminal without the tools, or on an older Claude Code, is outdated', () => {
  assert.deepEqual(terminalOutdatedReasons({}, { contract: 'abc', cli: '2.1.332' }), ['no-tools']);
  const env = { CCUI_DERIVED_TOOLS: '1', CCUI_TERMINAL_CONTRACT: 'abc', CCUI_TERMINAL_CLI: '2.1.320' };
  assert.deepEqual(terminalOutdatedReasons(env, { contract: 'abc', cli: '2.1.332' }), ['cli']);
});

test('nothing to catch up with when the tools are not served', () => {
  assert.deepEqual(terminalOutdatedReasons({}, { contract: null, cli: '2.1.332' }), []);
});

const RULE = '─'.repeat(40);
const screen = (prompt: string, status = '  ⏵⏵ auto mode on (shift+tab to cycle)', extra: string[] = []) =>
  ['● Done.', '', '✻ Churned for 14s · done 12:57 PM', '', RULE, prompt, ...extra, RULE, '  Opus 5.5 · medium', status].join('\n');

test('an idle Claude CLI at an empty prompt can be woken', () => {
  assert.equal(isIdleEmptyPrompt(screen('❯ '), 2, 5), true);
  // A rule that carries the session name still is the input box.
  assert.equal(isIdleEmptyPrompt(screen('❯ ').replace(RULE, `${RULE} Sesja Projektowa ─`), 2, 5), true);
  // A dimmed hint or suggested next prompt in the empty box (as captured with colours).
  assert.equal(isIdleEmptyPrompt(screen('\x1b[39m❯\u00a0\x1b[2mTry sending PEACH to Owoc again\x1b[0m'), 2, 5), true);
  assert.equal(isIdleEmptyPrompt(screen('\x1b[39m❯\u00a0'), 2, 5), true);
});

test('a busy CLI, a draft, a hint, a dialog or a cursor elsewhere is left alone', () => {
  // A turn is running.
  assert.equal(isIdleEmptyPrompt(screen('❯ ', '  ⏵⏵ auto mode on · esc to interrupt'), 2, 5), false);
  // The user has typed something (cursor after it, or moved back to the start).
  assert.equal(isIdleEmptyPrompt(screen('❯ half a sentence'), 18, 5), false);
  assert.equal(isIdleEmptyPrompt(screen('❯ half a sentence'), 2, 5), false);
  // A multi-line draft: the line under the cursor is not followed by the rule.
  assert.equal(isIdleEmptyPrompt(screen('❯ ', undefined, ['second line']), 2, 5), false);
  // Typed text as the CLI draws it (default colour) is a draft.
  assert.equal(isIdleEmptyPrompt(screen('\x1b[39m❯\u00a0ab'), 2, 5), false);
  // A permission dialog uses ❯ for its choice, without the input box rules.
  assert.equal(isIdleEmptyPrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n'), 2, 1), false);
  // Cursor not on the prompt.
  assert.equal(isIdleEmptyPrompt(screen('❯ '), 0, 9), false);
});

test('text for send-keys goes as hex bytes, so a trailing ; or \\; survives tmux', () => {
  assert.deepEqual(literalKeysAsHex('a;'), ['-H', '61', '3b']);
  assert.deepEqual(literalKeysAsHex('{} \\;'), ['-H', '7b', '7d', '20', '5c', '3b']);
  assert.deepEqual(literalKeysAsHex('ł'), ['-H', 'c5', '82']);
});

test('right-click in a pane does not open the tmux menu, which ate the start of a browser paste', () => {
  assert.match(TMUX_CONFIG, /^bind -n MouseDown3Pane if -F -t = '#\{mouse_any_flag\}' 'send-keys -M'$/m);
  assert.match(TMUX_CONFIG, /^unbind -n M-MouseDown3Pane$/m);
});
