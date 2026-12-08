import assert from 'node:assert/strict';
import test from 'node:test';

import { canRunInTerminal, commandFromBlock, isRunnableCommand } from './runnableCommand';

test('one-line shell commands are runnable', () => {
  assert.equal(isRunnableCommand('bash', 'ls -la'), true);
  assert.equal(isRunnableCommand(undefined, 'git status'), true);
  assert.equal(isRunnableCommand('', 'pwd'), true);
  for (const language of ['sh', 'shell', 'console', 'zsh']) {
    assert.equal(isRunnableCommand(language, 'echo hi'), true, language);
  }
});

test('a fenced block ending in a newline still counts as one line', () => {
  assert.equal(isRunnableCommand('bash', 'ls -la\n'), true);
  assert.equal(isRunnableCommand('bash', 'ls -la\r\n'), true);
});

test('other languages, several lines and empty blocks are not runnable', () => {
  assert.equal(isRunnableCommand('python', 'print(1)'), false);
  assert.equal(isRunnableCommand('text', 'ls'), false);
  assert.equal(isRunnableCommand('bash', 'a\nb'), false);
  assert.equal(isRunnableCommand('bash', 'a\rb'), false);
  assert.equal(isRunnableCommand('bash', '   '), false);
});

test('commandFromBlock trims and drops the console prompt', () => {
  assert.equal(commandFromBlock('console', '$ npm test'), 'npm test');
  assert.equal(commandFromBlock('console', '$ npm test\n'), 'npm test');
  assert.equal(commandFromBlock('bash', '  ls -la\n'), 'ls -la');
  assert.equal(commandFromBlock('bash', '$ ls'), '$ ls');
});

test('a conversation without an id gets no run button', () => {
  assert.equal(canRunInTerminal(null, 'bash', 'ls\n'), false);
  assert.equal(canRunInTerminal('', 'bash', 'ls\n'), false);
  assert.equal(canRunInTerminal(undefined, undefined, 'ls'), false);
  assert.equal(canRunInTerminal('abc-123', 'bash', 'ls\n'), true);
  assert.equal(canRunInTerminal('abc-123', 'bash', 'a\nb'), false);
});

test('isRunnableCommand refuses control characters the server would refuse', () => {
  assert.equal(isRunnableCommand('bash', 'ls\x0f'), false);
  assert.equal(isRunnableCommand('bash', 'echo \x1b[31m'), false);
  assert.equal(isRunnableCommand('bash', 'printf "a\tb"'), true);
});

test('C1 control characters (U+0080-U+009F) are refused like the server does', () => {
  assert.equal(isRunnableCommand('bash', 'ls\u0085rm'), false);
  assert.equal(isRunnableCommand('bash', 'ls\u009b'), false);
  assert.equal(isRunnableCommand('bash', 'ls\tx'), true);
  assert.equal(isRunnableCommand('bash', 'echo żółw'), true);
});
