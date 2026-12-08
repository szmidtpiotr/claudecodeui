import { execFileSync } from 'node:child_process';

import { TMUX_SOCKET, hasTmuxSession, literalKeysAsHex } from '@/modules/websocket/services/shell-tmux.service.js';

/**
 * Terminal tabs beside the chat: plain login shells, each in its own tmux
 * session on the shared `-L ccui` socket, tied to one conversation. The name
 * is readable (no hash) so the tabs of a conversation can be listed by
 * prefix, and starts with `ccui-` so the idle reaper of shell-tmux.service
 * closes tabs nobody used for 12 hours.
 */

export const TERMINAL_TAB_PREFIX = 'ccui-term-';

const SESSION_ID_PATTERN = /^[a-zA-Z0-9_.\-:]+$/;
const MIN_TAB = 1;
const MAX_TAB = 99;
const DEFAULT_LINES = 200;
const MIN_LINES = 1;
const MAX_LINES = 2000;
const MAX_INSERT_LENGTH = 4000;
/**
 * Characters refused in text typed into a terminal tab: every C0 control
 * character except tab (0x09), DEL and the C1 range. A line break, but also
 * Ctrl-O or an escape sequence, would make bash run or rewrite the line.
 * The single source of this range; the chat's "run in terminal" button
 * (src/components/chat/utils/runnableCommand.ts) uses the same one.
 */
export const INSERT_FORBIDDEN_CHARACTERS = /[\x00-\x08\x0a-\x1f\x7f-\x9f]/;

function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

function isValidTab(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_TAB && value <= MAX_TAB;
}

/** tmux turns '.' and ':' in session names into '_'; name the tab the way tmux will store it. */
function tmuxSafeId(sessionId: string): string {
  return sessionId.replace(/[.:]/g, '_');
}

function tabPrefix(sessionId: string): string {
  return `${TERMINAL_TAB_PREFIX}${tmuxSafeId(sessionId)}-`;
}

export function terminalTabName(sessionId: string, tab: number): string {
  if (!isValidSessionId(sessionId)) {
    throw new Error('Invalid conversation id for a terminal tab');
  }
  if (!isValidTab(tab)) {
    throw new Error('Invalid terminal tab number');
  }
  return `${tabPrefix(sessionId)}${tab}`;
}

/** Reads a whole decimal number from a route/query value; null when it is anything else. */
function parseWholeNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string' && /^\d{1,6}$/.test(value)) {
    return Number(value);
  }
  return null;
}

/**
 * Validates the parameters of a terminal-tab request. `tab` is optional
 * (null when absent); `lines` defaults to 200 and is clamped to 1-2000.
 * Returns null when any present value is malformed.
 */
export function parseTabParams(
  sessionId: unknown,
  tab?: unknown,
  lines?: unknown
): { sessionId: string; tab: number | null; lines: number } | null {
  if (!isValidSessionId(sessionId)) {
    return null;
  }

  let tabNumber: number | null = null;
  if (tab !== undefined && tab !== null && tab !== '') {
    tabNumber = parseWholeNumber(tab);
    if (!isValidTab(tabNumber)) {
      return null;
    }
  }

  let lineCount = DEFAULT_LINES;
  if (lines !== undefined && lines !== null && lines !== '') {
    const parsed = parseWholeNumber(lines);
    if (parsed === null) {
      return null;
    }
    lineCount = Math.min(MAX_LINES, Math.max(MIN_LINES, parsed));
  }

  return { sessionId, tab: tabNumber, lines: lineCount };
}

/**
 * Sent to the client when its tab is gone (the shell exited, the tab was
 * closed elsewhere, or an init asked to attach to a tab that no longer
 * exists): `{ type, tab }`, then the websocket is closed with this code and
 * reason. The client then drops the tab instead of reconnecting.
 */
export const TERMINAL_TAB_EXITED = {
  type: 'terminal-tab-exited',
  closeCode: 4001,
  closeReason: 'terminal-tab-exited',
} as const;

/**
 * The `terminalTab` field of a websocket init: `{ sessionId, tab, create }`.
 * Only `create: true` (a tab the user just added) may start a new tmux
 * session; otherwise the tab is only attached, so a closed tab is not
 * brought back by a reconnect.
 */
export function parseTerminalTabInit(value: unknown): { sessionId: string; tab: number; create: boolean } | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const request = value as { sessionId?: unknown; tab?: unknown; create?: unknown };
  const params = parseTabParams(request.sessionId, request.tab);
  if (!params || params.tab === null) {
    return null;
  }
  return { sessionId: params.sessionId, tab: params.tab, create: request.create === true };
}

const MIN_TAB_COLS = 20;
const MIN_TAB_ROWS = 5;

/**
 * False for the size a hidden tab reports (its xterm fits a 0-size box). The
 * tmux window is shared by every device on the tab and `resize-window` leaves
 * it at that size, so such a resize is ignored.
 */
export function isUsableTabSize(cols: number, rows: number): boolean {
  return cols >= MIN_TAB_COLS && rows >= MIN_TAB_ROWS;
}

/** Picks the tabs of one conversation from `list-sessions -F '#{session_name}\t#{pane_current_path}'`. */
export function parseTerminalTabListing(listing: string, sessionId: string): Array<{ tab: number; cwd: string }> {
  const prefix = tabPrefix(sessionId);
  const tabs: Array<{ tab: number; cwd: string }> = [];

  for (const line of listing.split('\n')) {
    const separator = line.indexOf('\t');
    const name = separator >= 0 ? line.slice(0, separator) : line;
    const cwd = separator >= 0 ? line.slice(separator + 1).trim() : '';
    if (!name.startsWith(prefix)) {
      continue;
    }
    const rest = name.slice(prefix.length);
    if (!/^\d{1,2}$/.test(rest)) {
      continue; // a tab of another conversation whose id starts with this one
    }
    const tab = Number(rest);
    if (isValidTab(tab)) {
      tabs.push({ tab, cwd });
    }
  }

  return tabs.sort((a, b) => a.tab - b.tab);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command a tab's tmux session runs: a login bash with a clean
 * environment. What the terminal shows can reach the model (read_terminal),
 * so the server's own variables (tokens, keys) are not passed on.
 */
export function terminalTabShellCommand(env: NodeJS.ProcessEnv): string {
  const vars: Array<[string, string | undefined]> = [
    ['HOME', env.HOME],
    ['USER', env.USER],
    ['LOGNAME', env.LOGNAME ?? env.USER],
    ['SHELL', env.SHELL || '/bin/bash'],
    ['PATH', env.PATH || '/usr/local/bin:/usr/bin:/bin'],
    ['LANG', env.LANG],
    ['TERM', 'tmux-256color'],
    ['COLORTERM', 'truecolor'],
  ];

  const assignments = vars
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([name, value]) => `${name}=${shellQuote(value)}`);

  return ['env', '-i', ...assignments, 'bash', '-l'].join(' ');
}

/**
 * Environment of the tmux client process of a tab. A tmux server started by
 * that client copies it into its global environment, so it gets only what a
 * login needs (plus TMUX_TMPDIR, where tmux looks for its socket).
 */
export function terminalTabClientEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ['HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'SHELL', 'TMUX_TMPDIR']) {
    const value = env[name];
    if (typeof value === 'string' && value !== '') {
      result[name] = value;
    }
  }
  result.TERM = 'xterm-256color';
  return result;
}

/** The smallest tab number from 1 up that is not taken. */
export function nextFreeTab(tabs: number[]): number {
  const taken = new Set(tabs);
  let tab = MIN_TAB;
  while (taken.has(tab)) {
    tab += 1;
  }
  return tab;
}

function tmux(args: string[]): string {
  return execFileSync('tmux', ['-L', TMUX_SOCKET, ...args], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2000,
  }).toString();
}

/** The open tabs of a conversation; empty when there are none or no tmux server runs. */
export function listTerminalTabs(sessionId: string): Array<{ tab: number; cwd: string }> {
  if (!isValidSessionId(sessionId)) {
    return [];
  }
  try {
    return parseTerminalTabListing(tmux(['list-sessions', '-F', '#{session_name}\t#{pane_current_path}']), sessionId);
  } catch {
    return [];
  }
}

/**
 * Plain text (no colour codes) of a tab: the screen plus history, up to
 * `lines` lines back, wrapped lines joined. Null when the tab does not exist.
 */
export function captureTerminalTab(sessionId: string, tab: number, lines: number): string | null {
  let name: string;
  try {
    name = terminalTabName(sessionId, tab);
  } catch {
    return null;
  }
  if (!hasTmuxSession(name)) {
    return null;
  }
  const count = Math.min(MAX_LINES, Math.max(MIN_LINES, Math.floor(lines) || DEFAULT_LINES));
  try {
    const text = tmux(['capture-pane', '-p', '-J', '-S', `-${count}`, '-t', `=${name}:`]);
    return text.replace(/\s+$/, '');
  } catch {
    return null;
  }
}

/** One line of at most 4000 characters with no control character except tab. */
export function isInsertableText(text: unknown): text is string {
  return typeof text === 'string'
    && text.length > 0
    && text.length <= MAX_INSERT_LENGTH
    && !INSERT_FORBIDDEN_CHARACTERS.test(text);
}

// ssh/mosh: the user logged in to another machine and is at its prompt
// (a full-screen program there still sets the alternate screen).
const SHELL_COMMANDS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'ssh', 'mosh-client']);

/**
 * Parses `display -p '#{pane_in_mode} #{alternate_on} #{pane_current_command}'`.
 * Busy: a program other than the shell runs in the pane (or anything on the
 * alternate screen) - typed text would go to that program, not the prompt.
 */
export function parsePaneState(output: string): { inCopyMode: boolean; busy: boolean } | null {
  const match = /^([01]) ([01]) (\S+)/.exec(output.trim());
  if (!match) {
    return null;
  }
  const command = match[3].replace(/^-/, '');
  return { inCopyMode: match[1] === '1', busy: match[2] === '1' || !SHELL_COMMANDS.has(command) };
}

export type InsertResult = 'ok' | 'missing' | 'busy' | 'invalid';

/**
 * Types `text` into a tab without pressing Enter, so nothing runs until the
 * user presses it. Refuses anything but one line of printable text
 * ('invalid'), and a tab where a program other than the shell runs ('busy').
 */
export function insertIntoTerminalTab(sessionId: string, tab: number, text: string): InsertResult {
  if (!isInsertableText(text)) {
    return 'invalid';
  }
  let name: string;
  try {
    name = terminalTabName(sessionId, tab);
  } catch {
    return 'invalid';
  }
  if (!hasTmuxSession(name)) {
    return 'missing';
  }
  try {
    const state = parsePaneState(
      tmux(['display-message', '-p', '-t', `=${name}:`, '#{pane_in_mode} #{alternate_on} #{pane_current_command}'])
    );
    if (!state) {
      return 'missing';
    }
    if (state.busy) {
      return 'busy';
    }
    if (state.inCopyMode) {
      // Scrolled back in the history: copy mode would swallow the keys.
      tmux(['send-keys', '-t', `=${name}:`, '-X', 'cancel']);
    }
    tmux(['send-keys', '-t', `=${name}:`, ...literalKeysAsHex(text)]);
    return 'ok';
  } catch {
    return 'missing';
  }
}

/** Closes a tab (kills its tmux session). */
export function killTerminalTab(sessionId: string, tab: number): boolean {
  let name: string;
  try {
    name = terminalTabName(sessionId, tab);
  } catch {
    return false;
  }
  try {
    tmux(['kill-session', '-t', `=${name}`]);
    return true;
  } catch {
    return false;
  }
}
