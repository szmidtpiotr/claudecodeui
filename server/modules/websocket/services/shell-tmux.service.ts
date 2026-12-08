import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Keeps agent terminals of the Shell tab inside tmux, so the CLI survives a
 * closed browser tab, a sleeping phone and a restart of this server. The Shell
 * websocket spawns a tmux *client* per connection; the session itself lives in
 * the tmux server. Two devices opening the same session attach to the same
 * tmux session and see the same screen.
 *
 * A dedicated tmux socket (`-L ccui`) keeps these sessions apart from tmux
 * sessions the user runs by hand.
 */

export const TMUX_SOCKET = process.env.SHELL_TMUX_SOCKET || 'ccui';
const SESSION_PREFIX = 'ccui-';
const IDLE_HOURS = Number(process.env.SHELL_TMUX_IDLE_HOURS) || 12;
const REAPER_INTERVAL_MS = 10 * 60 * 1000;
// How long a detached "new session" terminal is still offered when the user
// opens "New session" for the same project again (same window the plain pty
// path uses before it kills an abandoned terminal).
const NEW_SESSION_REUSE_MS = 30 * 60 * 1000;

export const TMUX_CONFIG_PATH = path.join(os.homedir(), '.config', 'claudecodeui', 'tmux.conf');

// prefix None: Ctrl+B must reach the CLI (Claude Code uses it), and the web
// terminal has no use for tmux key bindings. Mouse stays on so wheel/touch
// scrolling walks the tmux history.
export const TMUX_CONFIG = `# Written by claudecodeui on every start - edits are overwritten.
set -g prefix None
set -g prefix2 None
set -g status off
set -g mouse on
set -g history-limit 50000
set -sg escape-time 10
set -g default-terminal "tmux-256color"
set -as terminal-features ",xterm-256color:RGB:clipboard:hyperlinks:extkeys:focus"
set -s set-clipboard on
set -g allow-passthrough on
set -s extended-keys on
set -g focus-events on
set -s exit-empty off
set -g window-size latest
# Right-click belongs to the browser (its menu pastes). tmux's own pane menu
# opened on top and swallowed the first keys of that paste; programs that ask
# for the mouse still get the click.
bind -n MouseDown3Pane if -F -t = '#{mouse_any_flag}' 'send-keys -M'
unbind -n M-MouseDown3Pane
`;

let tmuxAvailable: boolean | null = null;
let configWritten = false;
let reaperStarted = false;

type PendingNewSession = {
  sessionId: string;
  attachedClients: number;
  lastDetachedAt: number;
};

// projectPath -> the session id handed to the last "new session" terminal.
const pendingNewSessions = new Map<string, PendingNewSession>();

export function isTmuxEnabled(): boolean {
  if (process.env.SHELL_TMUX === 'off' || os.platform() === 'win32') {
    return false;
  }

  if (tmuxAvailable === null) {
    try {
      execFileSync('tmux', ['-V'], { stdio: 'ignore' });
      tmuxAvailable = true;
    } catch {
      tmuxAvailable = false;
    }
  }

  return tmuxAvailable;
}

function ensureConfig(): void {
  if (configWritten) {
    return;
  }

  fs.mkdirSync(path.dirname(TMUX_CONFIG_PATH), { recursive: true });
  fs.writeFileSync(TMUX_CONFIG_PATH, TMUX_CONFIG);
  configWritten = true;

  // A tmux server that outlived a restart of this process keeps its old
  // options; re-read the file. Fails harmlessly when no server is running.
  execFile('tmux', ['-L', TMUX_SOCKET, 'source-file', TMUX_CONFIG_PATH], () => {});
}

export function tmuxSessionName(sessionKey: string): string {
  return SESSION_PREFIX + crypto.createHash('sha1').update(sessionKey).digest('hex').slice(0, 16);
}

/** Set in the tmux session of a Claude CLI started with the derived-sessions hooks. */
export const DERIVED_TOOLS_ENV = 'CCUI_DERIVED_TOOLS';

/** True when the named tmux session exists and its CLI was started with the derived-sessions hooks. */
export function hasDerivedToolsTerminal(name: string): boolean {
  try {
    const value = execFileSync(
      'tmux',
      ['-L', TMUX_SOCKET, 'show-environment', '-t', `=${name}`, DERIVED_TOOLS_ENV],
      { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }
    ).toString().trim();
    return value === `${DERIVED_TOOLS_ENV}=1`;
  } catch {
    return false;
  }
}

/** The launch fingerprint and Claude Code version a terminal's CLI was started with. */
export const TERMINAL_CONTRACT_ENV = 'CCUI_TERMINAL_CONTRACT';
export const TERMINAL_CLI_ENV = 'CCUI_TERMINAL_CLI';

export type TerminalOutdatedReason = 'no-tools' | 'contract' | 'cli';

/**
 * Why a running terminal's CLI does not have what a new one would get. It
 * reads its tool list, hooks and config only when it starts, so a rebuild of
 * this server reaches it only after a restart of the CLI.
 */
export function terminalOutdatedReasons(
  env: Record<string, string | undefined>,
  current: { contract: string | null; cli: string | null }
): TerminalOutdatedReason[] {
  if (!current.contract) {
    return []; // the tools are not served: nothing to catch up with
  }
  if (env[DERIVED_TOOLS_ENV] !== '1') {
    return ['no-tools'];
  }
  const reasons: TerminalOutdatedReason[] = [];
  if (env[TERMINAL_CONTRACT_ENV] !== current.contract) {
    reasons.push('contract');
  }
  if (current.cli && env[TERMINAL_CLI_ENV] && env[TERMINAL_CLI_ENV] !== current.cli) {
    reasons.push('cli');
  }
  return reasons;
}

/** The session environment of a tmux session (only plain NAME=value entries). */
export function readTmuxSessionEnvironment(name: string): Record<string, string> | null {
  try {
    const listing = execFileSync('tmux', ['-L', TMUX_SOCKET, 'show-environment', '-t', `=${name}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).toString();
    const env: Record<string, string> = {};
    for (const line of listing.split('\n')) {
      const separator = line.indexOf('=');
      if (separator > 0 && !line.startsWith('-')) {
        env[line.slice(0, separator)] = line.slice(separator + 1);
      }
    }
    return env;
  } catch {
    return null;
  }
}

/**
 * The installed Claude Code version (the native installer links `claude` to
 * versions/<version>); null when it cannot be told.
 */
export function currentClaudeCliVersion(): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    try {
      return path.basename(fs.realpathSync(path.join(dir, 'claude')));
    } catch {
      // not in this directory
    }
  }
  return null;
}

/**
 * Replaces the CLI of a terminal with `command` in the same tmux window: the
 * devices attached to it stay attached and see the new CLI start. `env` is
 * recorded in the session environment (the launch fingerprint).
 */
export function respawnTerminal(name: string, cwd: string, command: string, env: Record<string, string>): boolean {
  try {
    for (const [key, value] of Object.entries(env)) {
      execFileSync('tmux', ['-L', TMUX_SOCKET, 'set-environment', '-t', `=${name}`, key, value], { stdio: 'ignore', timeout: 2000 });
    }
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'respawn-pane', '-k', '-t', `=${name}:`, '-c', cwd, command], {
      stdio: 'ignore',
      timeout: 5000,
    });
    return true;
  } catch (error) {
    console.error('[ERROR] Shell tmux: restarting the terminal failed:', error instanceof Error ? error.message : String(error));
    return false;
  }
}

const ANSI_SEQUENCE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const DIM_TEXT = /\x1b\[2m[^\x1b]*/g;

/**
 * True when a Claude CLI screen (captured with its colours) shows it waiting
 * at an empty prompt: no turn running (the status line offers "esc to
 * interrupt" during one), the cursor right after "❯ " on the input line, and
 * that line alone between the input box's rules (so no multi-line draft, no
 * dialog in its place). Dimmed text in the box is a hint or a suggested next
 * prompt the CLI shows in an empty box; anything typed is not dimmed.
 */
export function isIdleEmptyPrompt(screen: string, cursorX: number, cursorY: number): boolean {
  const styled = screen.split('\n');
  const plain = styled.map((line) => line.replace(ANSI_SEQUENCE, ''));
  if (plain.some((line) => line.includes('esc to interrupt'))) {
    return false;
  }
  const line = plain[cursorY] ?? '';
  const isRule = (text: string | undefined) => /^─{3,}/.test(text ?? '');
  if (cursorX !== 2 || !line.startsWith('❯') || !isRule(plain[cursorY - 1]) || !isRule(plain[cursorY + 1])) {
    return false;
  }
  const typed = (styled[cursorY] ?? '').replace(DIM_TEXT, '').replace(ANSI_SEQUENCE, '');
  return typed.replace(/^\s*❯/, '').trim() === '';
}

/** The visible screen of a terminal (with colours) and where its cursor is; null when unreadable or scrolled back (copy mode). */
export function readTerminalScreen(name: string): { screen: string; cursorX: number; cursorY: number } | null {
  try {
    const [inMode, cursorX, cursorY] = execFileSync(
      'tmux',
      ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{pane_in_mode} #{cursor_x} #{cursor_y}'],
      { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }
    ).toString().trim().split(' ').map(Number);
    if (inMode !== 0 || !Number.isInteger(cursorX) || !Number.isInteger(cursorY)) {
      return null;
    }
    const screen = execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-e', '-t', `=${name}:`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).toString();
    return { screen, cursorX, cursorY };
  } catch {
    return null;
  }
}

/**
 * `send-keys` arguments that type `text` exactly. With `-l` tmux still treats
 * an argument ending in ';' as a command separator: it drops a trailing ';'
 * and turns a trailing '\;' into ';' (`find … -exec rm {} \;`). Hex bytes
 * (`-H`) carry every character as is, UTF-8 included.
 */
export function literalKeysAsHex(text: string): string[] {
  return ['-H', ...Array.from(Buffer.from(text, 'utf8'), (byte) => byte.toString(16).padStart(2, '0'))];
}

/** Types `text` into the terminal and presses Enter. */
export function submitToTerminal(name: string, text: string): boolean {
  try {
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', `=${name}:`, ...literalKeysAsHex(text)], { stdio: 'ignore', timeout: 2000 });
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', `=${name}:`, 'Enter'], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch (error) {
    console.error('[ERROR] Shell tmux: typing into the terminal failed:', error instanceof Error ? error.message : String(error));
    return false;
  }
}

export function hasTmuxSession(name: string): boolean {
  try {
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'has-session', '-t', `=${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Variables handed to a newly created session. The tmux server may have been
 * started by another unit with a bare environment, so the CLI gets this
 * process's environment explicitly.
 */
function sessionEnvironmentArgs(extraEnv: Record<string, string>, cleanEnv = false): string[] {
  const skipped = new Set(['TERM', 'TMUX', 'TMUX_PANE']);
  const merged: Record<string, string> = {};

  for (const [name, value] of Object.entries(cleanEnv ? {} : process.env)) {
    if (value === undefined || skipped.has(name) || name.startsWith('npm_')) {
      continue;
    }
    // tmux splits `-e` on the first '=', so the name must not contain one.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      continue;
    }
    merged[name] = value;
  }

  Object.assign(merged, extraEnv);

  return Object.entries(merged).flatMap(([name, value]) => ['-e', `${name}=${value}`]);
}

/**
 * Arguments for a tmux client that attaches to the named session, creating it
 * with `command` when it does not exist yet. `cleanEnv` hands the session only
 * `env`, not this process's environment (terminal tabs: what they show can
 * reach the model).
 */
export function buildTmuxClientArgs(options: {
  name: string;
  cwd: string;
  command: string;
  env: Record<string, string>;
  cleanEnv?: boolean;
}): string[] {
  ensureConfig();
  startIdleReaper();

  return [
    '-L',
    TMUX_SOCKET,
    '-f',
    TMUX_CONFIG_PATH,
    'new-session',
    '-A',
    '-s',
    options.name,
    '-c',
    options.cwd,
    ...sessionEnvironmentArgs(options.env, options.cleanEnv),
    options.command,
  ];
}

/** Arguments for a tmux client that attaches to an existing session and never creates it. */
export function buildTmuxAttachArgs(name: string): string[] {
  ensureConfig();
  startIdleReaper();

  return ['-L', TMUX_SOCKET, '-f', TMUX_CONFIG_PATH, 'attach-session', '-t', `=${name}`];
}

/**
 * Picks the session id for a "new session" terminal of a project. A terminal
 * that is still attached somewhere, or was left less than 30 minutes ago, is
 * reused so a dropped connection lands back in the same conversation. Otherwise
 * a fresh id is issued; the CLI is started with it (`--session-id`), so opening
 * that conversation from the sidebar later attaches to the same tmux session
 * instead of starting a second CLI on it.
 */
export function resolveNewSessionId(
  projectPath: string,
  sessionKeyFor: (sessionId: string) => string
): string {
  const pending = pendingNewSessions.get(projectPath);
  if (pending) {
    const stillFresh =
      pending.attachedClients > 0 || Date.now() - pending.lastDetachedAt < NEW_SESSION_REUSE_MS;
    if (stillFresh && hasTmuxSession(tmuxSessionName(sessionKeyFor(pending.sessionId)))) {
      return pending.sessionId;
    }
  }

  const sessionId = crypto.randomUUID();
  pendingNewSessions.set(projectPath, { sessionId, attachedClients: 0, lastDetachedAt: Date.now() });
  return sessionId;
}

export function trackNewSessionClient(projectPath: string, sessionId: string, delta: 1 | -1): void {
  const pending = pendingNewSessions.get(projectPath);
  if (!pending || pending.sessionId !== sessionId) {
    return;
  }

  pending.attachedClients = Math.max(0, pending.attachedClients + delta);
  if (delta === -1) {
    pending.lastDetachedAt = Date.now();
  }
}

// sessionId -> when the chat last ran a turn on that conversation.
const changedByChatAt = new Map<string, number>();

/**
 * The chat and the terminal are two separate CLI processes on one
 * conversation. A terminal that was already running keeps the history it
 * loaded at start, so a turn sent from the chat never shows up in it (and its
 * next turn would continue from the older state). Chat turns are recorded
 * here; the Shell tab replaces a terminal that predates one.
 */
export function markSessionChangedByChat(sessionId: string): void {
  changedByChatAt.set(sessionId, Date.now());
}

/** True when `created` (when the terminal started) is older than the last chat turn. */
export function isTerminalOutdated(createdAtMs: number, chatTurnAtMs: number | undefined): boolean {
  return chatTurnAtMs !== undefined && createdAtMs < chatTurnAtMs;
}

/** When the chat last ran a turn on the conversation (undefined: not since this server started). */
export function lastChatTurnAt(sessionId: string): number | undefined {
  return changedByChatAt.get(sessionId);
}

/**
 * True when the tmux terminal `name` exists and started before the chat's
 * last turn on `sessionId`: its CLI holds an older copy of the conversation.
 * Such a terminal is not where the conversation goes on (a detached terminal
 * left open in the Shell tab hours earlier, for one).
 */
export function isTerminalOutdatedForChat(name: string, sessionId: string): boolean {
  const chatTurnAt = changedByChatAt.get(sessionId);
  if (chatTurnAt === undefined) {
    return false;
  }

  let createdAtMs: number;
  try {
    const created = execFileSync(
      'tmux',
      ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', `=${name}:`, '#{session_created}'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    ).toString().trim();
    // A missing terminal prints nothing and still exits 0.
    if (!created) {
      return false;
    }
    // tmux reports whole seconds; count the terminal as created at the end of
    // that second so a turn in the same second does not close a new terminal.
    createdAtMs = Number(created) * 1000 + 999;
  } catch {
    return false; // no such terminal
  }

  return Number.isFinite(createdAtMs) && isTerminalOutdated(createdAtMs, chatTurnAt);
}

/**
 * Closes the terminal of a conversation if the chat has run a turn on it since
 * the terminal started, so the caller starts a fresh one that resumes the
 * conversation with the full history. Returns whether a terminal was closed.
 */
export function closeTerminalIfOutdated(name: string, sessionId: string): boolean {
  if (!isTerminalOutdatedForChat(name, sessionId)) {
    return false;
  }

  try {
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'kill-session', '-t', `=${name}`], { stdio: 'ignore' });
  } catch {
    return false;
  }
  console.log(`[INFO] Shell tmux: restarting terminal ${name} - the chat ran a turn on its conversation`);
  return true;
}

/**
 * Sizes the shared terminal for the device that just asked. With two devices
 * on one conversation the terminal can only have one size; the device in use
 * claims it, so its lines wrap to its own width instead of being cut off at
 * the width of the other one.
 */
export function resizeTmuxWindow(name: string, cols: number, rows: number): void {
  if (!(cols > 0) || !(rows > 0)) {
    return;
  }

  execFile(
    'tmux',
    ['-L', TMUX_SOCKET, 'resize-window', '-t', `=${name}:`, '-x', String(Math.floor(cols)), '-y', String(Math.floor(rows))],
    () => {}
  );
}

/** Leaves tmux copy mode (history scrolling) so the live screen is shown again. */
export function cancelTmuxCopyMode(name: string): void {
  execFile('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', `=${name}:`, '-X', 'cancel'], () => {});
}

// Terminals that received a mouse report since their last key press, so they
// may be showing history (tmux copy mode) instead of the live screen.
const maybeInCopyMode = new Set<string>();

/** True for input that is only mouse reports (wheel or touch scrolling). */
export function isMouseReport(data: string): boolean {
  return data.startsWith('\x1b[<') || data.startsWith('\x1b[M');
}

/**
 * Call before writing client input to the terminal. Scrolling puts tmux into
 * copy mode, where it swallows every key - a menu of the CLI then looks frozen.
 * The first real key after scrolling returns to the live screen, so the key
 * reaches the CLI.
 */
export function leaveCopyModeBeforeTyping(name: string, data: string): void {
  if (isMouseReport(data)) {
    maybeInCopyMode.add(name);
    return;
  }

  if (!maybeInCopyMode.delete(name)) {
    return;
  }

  try {
    // Synchronous: the key must not overtake the cancel.
    execFileSync('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', `=${name}:`, '-X', 'cancel'], {
      stdio: 'ignore',
      timeout: 1000,
    });
  } catch {
    // Not in copy mode - nothing to leave.
  }
}

/**
 * Parses `list-sessions` output and returns sessions nobody is attached to and
 * that produced no output for longer than the idle limit.
 */
export function selectIdleSessions(listing: string, nowSeconds: number, idleSeconds: number): string[] {
  const idle: string[] = [];

  for (const line of listing.split('\n')) {
    const [name, attached, activity] = line.trim().split('\t');
    if (!name || !name.startsWith(SESSION_PREFIX)) {
      continue;
    }

    const lastActivity = Number(activity);
    if (attached !== '0' || !Number.isFinite(lastActivity)) {
      continue;
    }

    if (nowSeconds - lastActivity > idleSeconds) {
      idle.push(name);
    }
  }

  return idle;
}

function reapIdleSessions(): void {
  execFile(
    'tmux',
    ['-L', TMUX_SOCKET, 'list-sessions', '-F', '#{session_name}\t#{session_attached}\t#{session_activity}'],
    (error, stdout) => {
      if (error) {
        return; // no server running - nothing to reap
      }

      const idle = selectIdleSessions(stdout, Math.floor(Date.now() / 1000), IDLE_HOURS * 3600);
      for (const name of idle) {
        console.log(`[INFO] Shell tmux: closing idle session ${name} (no client, quiet for ${IDLE_HOURS}h)`);
        execFile('tmux', ['-L', TMUX_SOCKET, 'kill-session', '-t', `=${name}`], () => {});
      }
    }
  );
}

/**
 * An idle CLI still holds a few hundred MB. Sessions nobody looks at and that
 * print nothing are closed after SHELL_TMUX_IDLE_HOURS (default 12); the
 * conversation itself stays on disk and resumes from the sidebar.
 */
function startIdleReaper(): void {
  if (reaperStarted) {
    return;
  }

  reaperStarted = true;
  setInterval(reapIdleSessions, REAPER_INTERVAL_MS).unref();
}
