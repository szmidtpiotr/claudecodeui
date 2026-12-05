import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

// A private tmux server, so the test never sees or touches real terminals.
const SOCKET = `ccui-test-${process.pid}`;
process.env.SHELL_TMUX_SOCKET = SOCKET;

const hasTmux = (() => {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCKET, ...args], { stdio: 'ignore' });

test('a terminal started before the chat\'s last turn is outdated; one started after is not', { skip: !hasTmux && 'tmux not installed' }, async () => {
  const { isTerminalOutdatedForChat, lastChatTurnAt, markSessionChangedByChat } = await import('@/modules/websocket/services/shell-tmux.service.js');
  const sessionId = `conv-${process.pid}`;
  try {
    // No chat turn since the server started: nothing is outdated.
    tmux('new-session', '-d', '-s', 'ccui-old', 'sleep 60');
    assert.equal(lastChatTurnAt(sessionId), undefined);
    assert.equal(isTerminalOutdatedForChat('ccui-old', sessionId), false);

    // tmux keeps whole seconds; step past the second the terminal started in.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    markSessionChangedByChat(sessionId);
    assert.ok(lastChatTurnAt(sessionId));
    assert.equal(isTerminalOutdatedForChat('ccui-old', sessionId), true, 'the user went on in the chat');

    await new Promise((resolve) => setTimeout(resolve, 1100));
    tmux('new-session', '-d', '-s', 'ccui-new', 'sleep 60');
    assert.equal(isTerminalOutdatedForChat('ccui-new', sessionId), false, 'opened after the chat turn');

    assert.equal(isTerminalOutdatedForChat('ccui-missing', sessionId), false, 'no such terminal');
  } finally {
    try {
      tmux('kill-server');
    } catch {
      // already gone
    }
  }
});
