import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// buildTmuxClientArgs writes the tmux config under HOME and re-reads it on the
// tmux socket: point both away from the real ones before the module loads.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ccui-term-tabs-'));
process.env.SHELL_TMUX_SOCKET = `ccui-test-${process.pid}`;

const {
  TERMINAL_TAB_PREFIX,
  isInsertableText,
  isUsableTabSize,
  INSERT_FORBIDDEN_CHARACTERS,
  parsePaneState,
  parseTerminalTabInit,
  TERMINAL_TAB_EXITED,
  nextFreeTab,
  parseTabParams,
  parseTerminalTabListing,
  terminalTabName,
  terminalTabClientEnv,
  terminalTabShellCommand,
} = await import('@/modules/websocket/services/shell-terminal-tabs.service.js');
const { buildTmuxAttachArgs, buildTmuxClientArgs } = await import('@/modules/websocket/services/shell-tmux.service.js');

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

test('a clean-environment tmux client passes only the given variables', () => {
  const args = buildTmuxClientArgs({
    name: 'ccui-term-s-1',
    cwd: '/p',
    command: 'bash -l',
    env: { A: '1' },
    cleanEnv: true,
  });
  assert.ok(!args.some((arg) => arg.startsWith('PATH=')));
  const envArgs = args.flatMap((arg, i) => (args[i - 1] === '-e' ? [arg] : []));
  assert.deepEqual(envArgs, ['A=1']);
  assert.equal(args.at(-1), 'bash -l');
});

test('a regular tmux client still passes the server environment', () => {
  const args = buildTmuxClientArgs({ name: 'ccui-x', cwd: '/p', command: 'claude', env: {} });
  assert.ok(args.some((arg) => arg.startsWith('PATH=')));
});

test('only one line of printable text may be typed into a tab', () => {
  assert.equal(isInsertableText('git status --short'), true);
  assert.equal(isInsertableText('printf "a\tb"'), true);
  assert.equal(isInsertableText('ls\tx'), true); // tab only completes
  assert.equal(isInsertableText('a\nb'), false);
  assert.equal(isInsertableText('ls\r'), false);
  assert.equal(isInsertableText('echo hi\x0f'), false); // Ctrl-O runs the line in bash
  assert.equal(isInsertableText('x\x1b[A'), false);
  assert.equal(isInsertableText('x\x7f'), false);
  assert.equal(isInsertableText('x\u009b'), false);
  assert.equal(isInsertableText(''), false);
  assert.equal(isInsertableText('x'.repeat(4001)), false);
  assert.equal(isInsertableText(42), false);
});

test('reads the pane state and tells a waiting shell from a busy program', () => {
  assert.deepEqual(parsePaneState('0 0 bash\n'), { inCopyMode: false, busy: false });
  assert.deepEqual(parsePaneState('1 0 bash'), { inCopyMode: true, busy: false });
  assert.deepEqual(parsePaneState('0 0 -bash'), { inCopyMode: false, busy: false });
  for (const shell of ['sh', 'zsh', 'dash', 'fish']) {
    assert.equal(parsePaneState(`0 0 ${shell}`)?.busy, false);
  }
  // A remote shell over ssh/mosh is a prompt too; a full-screen program there
  // still shows up as the alternate screen.
  for (const remote of ['ssh', 'mosh-client']) {
    assert.equal(parsePaneState(`0 0 ${remote}`)?.busy, false);
    assert.equal(parsePaneState(`0 1 ${remote}`)?.busy, true);
  }
  assert.equal(parsePaneState('0 1 bash')?.busy, true); // full-screen program on the alternate screen
  assert.equal(parsePaneState('0 0 python3')?.busy, true);
  assert.equal(parsePaneState('0 0 vim')?.busy, true);
  assert.equal(parsePaneState(''), null);
  assert.equal(parsePaneState('x y bash'), null);
});

test('reads the terminalTab field of init; only create: true may create the tab', () => {
  assert.deepEqual(parseTerminalTabInit({ sessionId: 's1', tab: 2, create: true }), { sessionId: 's1', tab: 2, create: true });
  assert.deepEqual(parseTerminalTabInit({ sessionId: 's1', tab: 2 }), { sessionId: 's1', tab: 2, create: false });
  assert.deepEqual(parseTerminalTabInit({ sessionId: 's1', tab: 2, create: 'yes' }), { sessionId: 's1', tab: 2, create: false });
  assert.equal(parseTerminalTabInit({ sessionId: 's1' }), null);
  assert.equal(parseTerminalTabInit({ sessionId: 'a/b', tab: 1 }), null);
  assert.equal(parseTerminalTabInit(null), null);
  assert.equal(parseTerminalTabInit('s1'), null);
});

test('an existing tab is attached without the power to create it again', () => {
  const args = buildTmuxAttachArgs('ccui-term-s-1');
  assert.ok(args.includes('attach-session'));
  assert.ok(!args.includes('new-session'));
  assert.deepEqual(args.slice(-2), ['-t', '=ccui-term-s-1']);
});

test('the exited message and close code are fixed for the client', () => {
  assert.deepEqual(TERMINAL_TAB_EXITED, { type: 'terminal-tab-exited', closeCode: 4001, closeReason: 'terminal-tab-exited' });
});

test('the characters refused in typed text are one documented class (the client copies it)', () => {
  assert.equal(INSERT_FORBIDDEN_CHARACTERS.source, String.raw`[\x00-\x08\x0a-\x1f\x7f-\x9f]`);
  assert.equal(INSERT_FORBIDDEN_CHARACTERS.flags, '');
});

test('a hidden tab reporting a tiny size does not shrink the shared tmux window', () => {
  assert.equal(isUsableTabSize(80, 24), true);
  assert.equal(isUsableTabSize(20, 5), true);
  assert.equal(isUsableTabSize(10, 6), false);
  assert.equal(isUsableTabSize(19, 40), false);
  assert.equal(isUsableTabSize(120, 4), false);
  assert.equal(isUsableTabSize(0, 0), false);
  assert.equal(isUsableTabSize(Number.NaN, 24), false);
});

test('the tmux client of a tab gets a minimal environment, so a tmux server it starts holds no secrets', () => {
  const env = terminalTabClientEnv({
    HOME: '/h', USER: 'u', LOGNAME: 'u', PATH: '/bin', LANG: 'pl_PL.UTF-8', SHELL: '/bin/bash',
    TERM: 'dumb', API_TOKEN: 'secret', DATABASE_PATH: '/x',
  });
  assert.deepEqual(env, {
    HOME: '/h', USER: 'u', LOGNAME: 'u', PATH: '/bin', LANG: 'pl_PL.UTF-8', SHELL: '/bin/bash', TERM: 'xterm-256color',
  });
  // tmux finds its socket directory through TMUX_TMPDIR: keep it when set.
  assert.equal(terminalTabClientEnv({ HOME: '/h', TMUX_TMPDIR: '/run/t' }).TMUX_TMPDIR, '/run/t');
  assert.equal(terminalTabClientEnv({ HOME: '/h' }).USER, undefined);
});
