import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import pty, { type IPty } from 'node-pty';
import { WebSocket, type RawData } from 'ws';

import { sessionsDb } from '@/modules/database/index.js';
import { parseIncomingJsonObject } from '@/shared/utils.js';
import {
  buildTmuxAttachArgs,
  buildTmuxClientArgs,
  currentClaudeCliVersion,
  DERIVED_TOOLS_ENV,
  hasDerivedToolsTerminal,
  hasTmuxSession,
  isIdleEmptyPrompt,
  isMouseReport,
  readTerminalScreen,
  readTmuxSessionEnvironment,
  submitToTerminal,
  respawnTerminal,
  TERMINAL_CLI_ENV,
  TERMINAL_CONTRACT_ENV,
  terminalOutdatedReasons,
  type TerminalOutdatedReason,
  cancelTmuxCopyMode,
  leaveCopyModeBeforeTyping,
  closeTerminalIfOutdated,
  isTerminalOutdated,
  isTerminalOutdatedForChat,
  lastChatTurnAt,
  isTmuxEnabled,
  resizeTmuxWindow,
  resolveNewSessionId,
  tmuxSessionName,
  trackNewSessionClient,
} from '@/modules/websocket/services/shell-tmux.service.js';
import {
  isUsableTabSize,
  parseTerminalTabInit,
  TERMINAL_TAB_EXITED,
  terminalTabClientEnv,
  terminalTabName,
  terminalTabShellCommand,
} from '@/modules/websocket/services/shell-terminal-tabs.service.js';

type ShellIncomingMessage = {
  type?: string;
  data?: string;
  cols?: number;
  rows?: number;
  projectPath?: string;
  sessionId?: string;
  hasSession?: boolean;
  provider?: string;
  initialCommand?: string;
  isPlainShell?: boolean;
  chatRunOptions?: unknown;
  /** Set for a terminal tab beside the chat: a plain login shell in tmux, tied to the conversation. */
  terminalTab?: unknown;
};

type PtySessionEntry = {
  pty: IPty;
  ws: WebSocket | null;
  buffer: string[];
  timeoutId: NodeJS.Timeout | null;
  projectPath: string;
  sessionId: string | null;
  /** Conversation of a Claude CLI started here with the derived-sessions tools. */
  derivedToolsSessionId: string | null;
  /** When the PTY started (a terminal older than the chat's last turn is outdated). */
  startedAt: number;
};

const ptySessionsMap = new Map<string, PtySessionEntry>();
const PTY_SESSION_TIMEOUT = 30 * 60 * 1000;
const SHELL_URL_PARSE_BUFFER_LIMIT = 32768;

type ShellWebSocketDependencies = {
  getSessionById: (sessionId: string) => { cliSessionId?: string } | null | undefined;
  stripAnsiSequences: (content: string) => string;
  normalizeDetectedUrl: (url: string) => string | null;
  extractUrlsFromText: (content: string) => string[];
  shouldAutoOpenUrlFromOutput: (content: string) => boolean;
  /**
   * Writes the --mcp-config/--settings files that give a terminal's Claude
   * CLI the derived-sessions tools; null when they are unavailable.
   */
  prepareClaudeTerminal?: (
    sessionId: string,
    userId: string | number | null
  ) => { mcpConfigPath: string; settingsPath: string; browserPath?: string } | null;
  /** Reports from derived sessions waiting for a conversation. */
  getPendingReportCount?: (sessionId: string) => number;
  /** Fingerprint of what a terminal's CLI reads only at start (null: tools not served). */
  getTerminalFingerprint?: () => string | null;
  /** Records the permission mode / tool settings the Chat tab uses for a conversation. */
  rememberChatRunOptions?: (sessionId: string, options: Record<string, unknown>) => void;
};

const CLAUDE_PERMISSION_MODES = new Set(['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan']);
const TOOL_SETTINGS_KEYS = new Set(['allowedTools', 'disallowedTools', 'skipPermissions']);

/**
 * The browser's Chat settings for the conversation, reduced to what a run
 * accepts. The chat sends the same values with every message, so they carry
 * no more trust than a chat turn does.
 */
export function sanitizeChatRunOptions(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const input = value as Record<string, unknown>;
  const options: Record<string, unknown> = {};
  if (typeof input.permissionMode === 'string' && CLAUDE_PERMISSION_MODES.has(input.permissionMode)) {
    options.permissionMode = input.permissionMode;
  }
  const tools = input.toolsSettings;
  if (tools && typeof tools === 'object' && !Array.isArray(tools)) {
    const settings: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(tools as Record<string, unknown>)) {
      if (!TOOL_SETTINGS_KEYS.has(key)) {
        continue;
      }
      if (key === 'skipPermissions' && typeof entry === 'boolean') {
        settings[key] = entry;
      } else if (key !== 'skipPermissions' && Array.isArray(entry) && entry.every((item) => typeof item === 'string')) {
        settings[key] = entry;
      }
    }
    if (Object.keys(settings).length > 0) {
      options.toolsSettings = settings;
    }
  }
  return Object.keys(options).length > 0 ? options : null;
}

/**
 * Reads a string field from untyped payloads and falls back when absent.
 */
function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Reads a boolean field from untyped payloads and falls back when absent.
 */
function readBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Reads a finite number field from untyped payloads and falls back when absent.
 */
function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Parses incoming websocket shell messages and keeps processing safe when
 * malformed payloads are received.
 */
function parseShellMessage(rawMessage: RawData): ShellIncomingMessage | null {
  const payload = parseIncomingJsonObject(rawMessage);
  if (!payload) {
    return null;
  }

  return payload as ShellIncomingMessage;
}

/** Shell tabs showing a Claude conversation, for the "reports waiting" notice. */
const conversationSockets = new Map<string, Set<WebSocket>>();
/** tmux sessions started here per conversation (the name may use the client's path spelling). */
const conversationTmuxNames = new Map<string, Set<string>>();

function sendPendingReports(ws: WebSocket, sessionId: string, count: number): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'derived-reports', sessionId, pending: count }));
  }
}

/**
 * True while a Claude CLI that has the derived-sessions hooks runs in a
 * terminal on this conversation. A terminal without them (started before
 * this feature, or a fallback `claude`) does not count: reports for it are
 * delivered the chat's way, as before. Neither does a terminal that started
 * before the chat's last turn on the conversation: the user went on in the
 * chat, and a report queued for that terminal would wait until the user's
 * next message (a detached terminal with a draft is never woken).
 */
export function isConversationOpenInShell(sessionId: string): boolean {
  const chatTurnAt = lastChatTurnAt(sessionId);
  for (const entry of ptySessionsMap.values()) {
    // A plain PTY outlives its tab for PTY_SESSION_TIMEOUT.
    if (entry.derivedToolsSessionId === sessionId && !isTerminalOutdated(entry.startedAt, chatTurnAt)) {
      return true;
    }
  }
  return derivedToolsTerminalsOf(sessionId).length > 0;
}

/** The tmux terminals running the conversation's CLI with the derived-sessions hooks. */
function derivedToolsTerminalsOf(sessionId: string): string[] {
  if (!isTmuxEnabled()) {
    return [];
  }
  const names = new Set(conversationTmuxNames.get(sessionId) ?? []);
  const projectPath = sessionsDb.getSessionById(sessionId)?.project_path;
  if (projectPath) {
    names.add(tmuxSessionName(`${projectPath}_${sessionId}`));
  }
  return [...names].filter((name) => hasDerivedToolsTerminal(name) && !isTerminalOutdatedForChat(name, sessionId));
}

/** When someone last typed into a tmux terminal from a browser. */
const lastTypedAt = new Map<string, number>();
/** Typing this recently means the user may be about to type more: no wake-up. */
const RECENT_TYPING_MS = 20 * 1000;

/**
 * Submits `prompt` in the conversation's terminal when its CLI waits idle at
 * an empty prompt and nobody typed into it in the last moments, so reports
 * from derived sessions do not wait for the user's next message. A terminal
 * that is busy, holds a draft, shows a dialog or is scrolled back is left
 * alone (false); the reports then wait as before.
 */
export function wakeIdleClaudeTerminal(sessionId: string, prompt: string, now = Date.now()): boolean {
  for (const name of derivedToolsTerminalsOf(sessionId)) {
    if (now - (lastTypedAt.get(name) ?? 0) < RECENT_TYPING_MS) {
      continue;
    }
    const view = readTerminalScreen(name);
    if (!view || !isIdleEmptyPrompt(view.screen, view.cursorX, view.cursorY)) {
      continue;
    }
    if (submitToTerminal(name, prompt)) {
      console.log(`[INFO] Shell tmux: woke ${name} for reports from derived sessions`);
      return true;
    }
  }
  return false;
}

function sendTerminalOutdated(ws: WebSocket, reasons: TerminalOutdatedReason[]): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'terminal-outdated', reasons }));
  }
}

/**
 * A tmux terminal's command: when resuming the conversation fails, it says so
 * instead of starting a fresh CLI filed under this conversation.
 */
function wrapTmuxCommand(shellCommand: string): string {
  const fallback = ' || claude';
  return shellCommand.endsWith(fallback)
    ? `${shellCommand.slice(0, -fallback.length)} || { echo; echo "The conversation was not resumed. Open the Shell tab again to retry."; sleep 6; }`
    : shellCommand;
}

/** What a terminal started now records about its launch (see terminalOutdatedReasons). */
function launchEnvironment(dependencies: ShellWebSocketDependencies): Record<string, string> {
  const env: Record<string, string> = { [DERIVED_TOOLS_ENV]: '1' };
  const contract = dependencies.getTerminalFingerprint?.() ?? null;
  if (contract) {
    env[TERMINAL_CONTRACT_ENV] = contract;
  }
  const cli = currentClaudeCliVersion();
  if (cli) {
    env[TERMINAL_CLI_ENV] = cli;
  }
  return env;
}

/**
 * Opens a link the conversation's CLI asked for (its BROWSER script) in every
 * Shell tab showing that terminal. Returns how many tabs got it; with none the
 * script fails and the CLI prints the link for the user to open.
 */
export function openLinkInShellTabs(sessionId: string, url: string): number {
  let delivered = 0;
  for (const socket of conversationSockets.get(sessionId) ?? []) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'open-link', url }));
      delivered += 1;
    }
  }
  return delivered;
}

/** Tells every Shell tab showing the conversation how many reports wait for it. */
export function notifyShellPendingReports(sessionId: string, count: number): void {
  for (const socket of conversationSockets.get(sessionId) ?? []) {
    sendPendingReports(socket, sessionId, count);
  }
}

type DerivedToolsLaunch = { flags: string; env: Record<string, string> };

/**
 * `claude` flags that hand the CLI the derived-sessions tools and hooks for
 * `sessionId` (file paths only; the token stays inside the 0600 files), and
 * the environment that sends the links it opens to the browser tab.
 */
function derivedToolsLaunch(
  dependencies: ShellWebSocketDependencies,
  sessionId: string | null,
  userId: string | number | null
): DerivedToolsLaunch {
  const none = { flags: '', env: {} };
  if (!sessionId || os.platform() === 'win32' || !dependencies.prepareClaudeTerminal) {
    return none;
  }
  try {
    const launch = dependencies.prepareClaudeTerminal(sessionId, userId);
    if (!launch) {
      return none;
    }
    return {
      flags: ` --mcp-config "${launch.mcpConfigPath}" --settings "${launch.settingsPath}"`,
      env: {
        ...launchEnvironment(dependencies),
        ...(launch.browserPath ? { BROWSER: launch.browserPath } : {}),
      },
    };
  } catch (error) {
    console.error('[ERROR] Shell: derived-sessions config not written:', error instanceof Error ? error.message : String(error));
    return none;
  }
}

/**
 * Resolves provider command line for plain shell and agent-backed shell modes.
 */
function buildShellCommand(
  message: ShellIncomingMessage,
  dependencies: ShellWebSocketDependencies,
  newClaudeSessionId: string | null = null,
  claudeFlags = ''
): string {
  const hasSession = readBoolean(message.hasSession);
  const sessionId = readString(message.sessionId);
  const initialCommand = readString(message.initialCommand);
  const provider = readString(message.provider, 'claude');
  const safeSessionIdPattern = /^[a-zA-Z0-9_.\-:]+$/;
  const isPlainShell =
    readBoolean(message.isPlainShell) ||
    (!!initialCommand && !hasSession) ||
    provider === 'plain-shell';

  if (isPlainShell) {
    return initialCommand;
  }

  if (provider === 'cursor') {
    if (hasSession && sessionId) {
      return `cursor-agent --resume="${sessionId}"`;
    }
    return 'cursor-agent';
  }

  if (provider === 'codex') {
    if (hasSession && sessionId) {
      if (os.platform() === 'win32') {
        return `codex resume "${sessionId}"; if ($LASTEXITCODE -ne 0) { codex }`;
      }
      return `codex resume "${sessionId}" || codex`;
    }
    return 'codex';
  }

  if (provider === 'gemini') {
    const command = initialCommand || 'gemini';
    let resumeId = sessionId;
    if (hasSession && sessionId) {
      try {
        const existingSession = dependencies.getSessionById(sessionId);
        if (existingSession && existingSession.cliSessionId) {
          resumeId = existingSession.cliSessionId;
          if (!safeSessionIdPattern.test(resumeId)) {
            resumeId = '';
          }
        }
      } catch (error) {
        console.error('Failed to get Gemini CLI session ID:', error);
      }
    }

    if (hasSession && resumeId) {
      return `${command} --resume "${resumeId}"`;
    }
    return command;
  }

  if (provider === 'opencode') {
    if (hasSession && sessionId) {
      return `opencode --session "${sessionId}"`;
    }
    return initialCommand || 'opencode';
  }

  const command = initialCommand || 'claude';
  if (hasSession && sessionId) {
    if (os.platform() === 'win32') {
      return `claude --resume "${sessionId}"; if ($LASTEXITCODE -ne 0) { claude }`;
    }
    return `claude${claudeFlags} --resume "${sessionId}" || claude`;
  }
  if (newClaudeSessionId) {
    return `${command}${claudeFlags} --session-id "${newClaudeSessionId}"`;
  }
  return command;
}

/**
 * True when a brand-new Claude conversation is being started with the stock
 * command, i.e. when the server may pick the conversation id itself.
 */
function isFreshClaudeSession(message: ShellIncomingMessage): boolean {
  const provider = readString(message.provider, 'claude');
  const hasSession = readBoolean(message.hasSession) && !!readString(message.sessionId);
  return provider === 'claude' && !hasSession && !readString(message.initialCommand);
}

/**
 * Handles websocket connections used by the standalone shell terminal UI.
 */
export function handleShellConnection(
  ws: WebSocket,
  dependencies: ShellWebSocketDependencies,
  userId: string | number | null = null
): void {
  console.log('[INFO] Shell websocket connected');

  let shellProcess: IPty | null = null;
  let ptySessionKey: string | null = null;
  // Set when this connection is a tmux client: the session outlives the pty.
  let tmuxName: string | null = null;
  // Set when this connection shows a terminal tab beside the chat.
  let terminalTabNumber: number | null = null;
  let trackedNewSession: { projectPath: string; sessionId: string } | null = null;
  let urlDetectionBuffer = '';
  const announcedAuthUrls = new Set<string>();
  // The Claude terminal this connection shows, for "restart the terminal".
  let restartable: { tmuxName: string; conversationId: string; cwd: string } | null = null;
  // The Claude conversation this tab shows, for the "reports waiting" notice.
  let watchedConversation: string | null = null;
  const watchConversation = (conversationId: string | null) => {
    if (watchedConversation) {
      conversationSockets.get(watchedConversation)?.delete(ws);
    }
    watchedConversation = conversationId;
    if (!conversationId) {
      return;
    }
    const sockets = conversationSockets.get(conversationId) ?? new Set<WebSocket>();
    sockets.add(ws);
    conversationSockets.set(conversationId, sockets);
    const pending = dependencies.getPendingReportCount?.(conversationId) ?? 0;
    if (pending > 0) {
      sendPendingReports(ws, conversationId, pending);
    }
  };

  /** The terminal tab of this connection is gone: tell the client, then close with 4001. */
  const sendTerminalTabExited = (tab: number) => {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    ws.send(JSON.stringify({ type: TERMINAL_TAB_EXITED.type, tab }));
    ws.close(TERMINAL_TAB_EXITED.closeCode, TERMINAL_TAB_EXITED.closeReason);
  };

  /**
   * Spawns the pty of this connection (a shell, or a tmux client) and relays
   * its output to the websocket; the input/resize messages below write to it.
   */
  const startShellProcess = (options: {
    shell: string;
    args: string[];
    cwd: string;
    cols: number;
    rows: number;
    sessionEnv: Record<string, string>;
    entry: Pick<PtySessionEntry, 'projectPath' | 'sessionId' | 'derivedToolsSessionId'>;
    /** The whole environment of the spawned process; default: this process's plus sessionEnv. */
    env?: Record<string, string>;
    /** Replaces the "Process exited" line (terminal tabs: tell the client the tab is gone). */
    onExited?: () => void;
  }): void => {
    const spawned = pty.spawn(options.shell, options.args, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env ?? {
        ...process.env,
        TERM: 'xterm-256color',
        ...options.sessionEnv,
      },
    });
    shellProcess = spawned;

    ptySessionsMap.set(ptySessionKey as string, {
      pty: spawned,
      ws,
      buffer: [],
      timeoutId: null,
      ...options.entry,
      startedAt: Date.now(),
    });

    spawned.onData((chunk) => {
      if (!ptySessionKey) {
        return;
      }

      const session = ptySessionsMap.get(ptySessionKey);
      if (!session) {
        return;
      }

      if (session.buffer.length < 5000) {
        session.buffer.push(chunk);
      } else {
        session.buffer.shift();
        session.buffer.push(chunk);
      }

      if (session.ws && session.ws.readyState === WebSocket.OPEN) {
        let outputData = chunk;
        const cleanChunk = dependencies.stripAnsiSequences(chunk);
        urlDetectionBuffer = `${urlDetectionBuffer}${cleanChunk}`.slice(-SHELL_URL_PARSE_BUFFER_LIMIT);

        outputData = outputData.replace(
          /OPEN_URL:\s*(https?:\/\/[^\s\x1b\x07]+)/g,
          '[INFO] Opening in browser: $1'
        );

        const emitAuthUrl = (detectedUrl: string, autoOpen = false) => {
          const normalizedUrl = dependencies.normalizeDetectedUrl(detectedUrl);
          if (!normalizedUrl) {
            return;
          }

          const isNewUrl = !announcedAuthUrls.has(normalizedUrl);
          if (isNewUrl) {
            announcedAuthUrls.add(normalizedUrl);
            session.ws?.send(
              JSON.stringify({
                type: 'auth_url',
                url: normalizedUrl,
                autoOpen,
              })
            );
          }
        };

        const normalizedDetectedUrls = dependencies.extractUrlsFromText(urlDetectionBuffer)
          .map((url) => dependencies.normalizeDetectedUrl(url))
          .filter((url): url is string => Boolean(url));

        const dedupedDetectedUrls = Array.from(new Set(normalizedDetectedUrls)).filter(
          (url, _, urls) =>
            !urls.some((otherUrl) => otherUrl !== url && otherUrl.startsWith(url))
        );

        dedupedDetectedUrls.forEach((url) => emitAuthUrl(url, false));

        if (
          dependencies.shouldAutoOpenUrlFromOutput(cleanChunk) &&
          dedupedDetectedUrls.length > 0
        ) {
          const bestUrl = dedupedDetectedUrls.reduce((longest, current) =>
            current.length > longest.length ? current : longest
          );
          emitAuthUrl(bestUrl, true);
        }

        session.ws.send(
          JSON.stringify({
            type: 'output',
            data: outputData,
          })
        );
      }
    });

    spawned.onExit((exitCode) => {
      if (!ptySessionKey) {
        return;
      }

      const session = ptySessionsMap.get(ptySessionKey);
      if (options.onExited) {
        options.onExited();
      } else if (session && session.ws && session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(
          JSON.stringify({
            type: 'output',
            data: `\r\n\x1b[33mProcess exited with code ${exitCode.exitCode}${
              exitCode.signal != null ? ` (${exitCode.signal})` : ''
            }\x1b[0m\r\n`,
          })
        );
      }

      if (session?.timeoutId) {
        clearTimeout(session.timeoutId);
      }

      ptySessionsMap.delete(ptySessionKey);
      shellProcess = null;
    });
  };

  ws.on('message', async (rawMessage) => {
    try {
      const data = parseShellMessage(rawMessage);
      if (!data?.type) {
        throw new Error('Invalid websocket payload');
      }

      if (data.type === 'init' && data.terminalTab !== undefined) {
        // A terminal tab beside the chat: a login bash in its own tmux session.
        // No CLI, so no conversation watching, derived tools or "outdated" check.
        const tabParams = parseTerminalTabInit(data.terminalTab);
        if (!tabParams) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid terminal tab' }));
          return;
        }
        if (!isTmuxEnabled()) {
          ws.send(JSON.stringify({ type: 'error', message: 'Terminal tabs need tmux' }));
          return;
        }

        const projectPath = readString(data.projectPath, process.cwd());
        const resolvedProjectPath = path.resolve(projectPath);
        try {
          if (!fs.statSync(resolvedProjectPath).isDirectory()) {
            throw new Error('Not a directory');
          }
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid project path' }));
          return;
        }

        const name = terminalTabName(tabParams.sessionId, tabParams.tab);
        // Only a tab the user just added may be created; a reconnect to a tab
        // closed meanwhile (exit, × on another device) must not bring it back.
        if (!tabParams.create && !hasTmuxSession(name)) {
          sendTerminalTabExited(tabParams.tab);
          return;
        }

        urlDetectionBuffer = '';
        announcedAuthUrls.clear();
        tmuxName = name;
        terminalTabNumber = tabParams.tab;
        // Unique per connection: each websocket gets its own tmux client.
        ptySessionKey = `${projectPath}_${tmuxName}#${Date.now()}-${Math.random().toString(36).slice(2)}`;

        const tab = tabParams.tab;
        // An init from a hidden tab carries a tiny size; the client sends a
        // real one with its first resize once the tab is shown.
        const initCols = readNumber(data.cols, 80);
        const initRows = readNumber(data.rows, 24);
        const usable = isUsableTabSize(initCols, initRows);
        const tabCols = usable ? initCols : 80;
        const tabRows = usable ? initRows : 24;
        startShellProcess({
          shell: 'tmux',
          args: tabParams.create
            ? buildTmuxClientArgs({
              name: tmuxName,
              cwd: resolvedProjectPath,
              command: terminalTabShellCommand(process.env),
              env: {},
              cleanEnv: true,
            })
            : buildTmuxAttachArgs(tmuxName),
          cwd: resolvedProjectPath,
          cols: tabCols,
          rows: tabRows,
          sessionEnv: {},
          // A tmux server first started by this client must not hold this server's secrets.
          env: terminalTabClientEnv(process.env),
          entry: { projectPath, sessionId: tabParams.sessionId, derivedToolsSessionId: null },
          // The tmux client ends when the shell exits or the tab is killed.
          onExited: () => sendTerminalTabExited(tab),
        });
        return;
      }

      if (data.type === 'init') {
        const projectPath = readString(data.projectPath, process.cwd());
        const sessionId = readString(data.sessionId) || null;
        const hasSession = readBoolean(data.hasSession);
        const provider = readString(data.provider, 'claude');
        const initialCommand = readString(data.initialCommand);
        const isPlainShell =
          readBoolean(data.isPlainShell) ||
          (!!initialCommand && !hasSession) ||
          provider === 'plain-shell';

        urlDetectionBuffer = '';
        announcedAuthUrls.clear();

        const isLoginCommand =
          !!initialCommand &&
          (initialCommand.includes('setup-token') ||
            initialCommand.includes('cursor-agent login') ||
            initialCommand.includes('auth login'));

        const commandSuffix =
          isPlainShell && initialCommand
            ? `_cmd_${Buffer.from(initialCommand).toString('base64').slice(0, 16)}`
            : '';
        ptySessionKey = `${projectPath}_${sessionId ?? 'default'}${commandSuffix}`;

        const useTmux = !isPlainShell && !isLoginCommand && isTmuxEnabled();
        let newClaudeSessionId: string | null = null;
        if (useTmux) {
          if (isFreshClaudeSession(data)) {
            newClaudeSessionId = resolveNewSessionId(projectPath, (id) => `${projectPath}_${id}`);
            trackedNewSession = { projectPath, sessionId: newClaudeSessionId };
          }
          // Named after the conversation, so every device opening it lands in
          // the same tmux session. The pty map key is unique per connection:
          // each websocket gets its own tmux client.
          tmuxName = tmuxSessionName(`${projectPath}_${newClaudeSessionId ?? sessionId ?? 'default'}`);
          ptySessionKey = `${ptySessionKey}#${tmuxName}#${Date.now()}-${Math.random().toString(36).slice(2)}`;

          // The chat wrote to this conversation after the terminal started:
          // start a new terminal that resumes it with the full history.
          const conversationId = newClaudeSessionId ?? sessionId;
          if (conversationId && closeTerminalIfOutdated(tmuxName, conversationId)) {
            // A conversation first started here has a history now: resume it
            // rather than asking the CLI to create its id a second time.
            if (newClaudeSessionId) {
              data.sessionId = newClaudeSessionId;
              data.hasSession = true;
              newClaudeSessionId = null;
            }
          }
        }

        if (isLoginCommand) {
          const oldSession = ptySessionsMap.get(ptySessionKey);
          if (oldSession) {
            if (oldSession.timeoutId) {
              clearTimeout(oldSession.timeoutId);
            }
            oldSession.pty.kill();
            ptySessionsMap.delete(ptySessionKey);
          }
        }

        const isClaudeAgent = !isPlainShell && !isLoginCommand && provider === 'claude';
        const claudeConversationId = isClaudeAgent
          ? (readBoolean(data.hasSession) && readString(data.sessionId)) || newClaudeSessionId
          : null;
        watchConversation(claudeConversationId || null);
        if (claudeConversationId) {
          const chatRunOptions = sanitizeChatRunOptions(data.chatRunOptions);
          if (chatRunOptions) {
            dependencies.rememberChatRunOptions?.(claudeConversationId, chatRunOptions);
          }
        }

        const existingSession = isLoginCommand ? null : ptySessionsMap.get(ptySessionKey);
        if (existingSession) {
          shellProcess = existingSession.pty;
          if (existingSession.timeoutId) {
            clearTimeout(existingSession.timeoutId);
          }

          ws.send(
            JSON.stringify({
              type: 'output',
              data: '\x1b[36m[Reconnected to existing session]\x1b[0m\r\n',
            })
          );

          if (existingSession.buffer.length > 0) {
            existingSession.buffer.forEach((bufferedData) => {
              ws.send(
                JSON.stringify({
                  type: 'output',
                  data: bufferedData,
                })
              );
            });
          }

          existingSession.ws = ws;
          return;
        }

        const resolvedProjectPath = path.resolve(projectPath);
        try {
          const stats = fs.statSync(resolvedProjectPath);
          if (!stats.isDirectory()) {
            throw new Error('Not a directory');
          }
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid project path' }));
          return;
        }

        const safeSessionIdPattern = /^[a-zA-Z0-9_.\-:]+$/;
        if (sessionId && !safeSessionIdPattern.test(sessionId)) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid session ID' }));
          return;
        }

        // The tools need the conversation id up front: a resume or a new
        // conversation under an id chosen here (tmux).
        const derivedLaunch = claudeConversationId
          ? derivedToolsLaunch(dependencies, claudeConversationId, userId)
          : { flags: '', env: {} };
        const claudeFlags = derivedLaunch.flags;
        const shellCommand = buildShellCommand(data, dependencies, newClaudeSessionId, claudeFlags);
        const sessionEnv: Record<string, string> = { COLORTERM: 'truecolor', FORCE_COLOR: '3' };
        // Marks the tmux session as one whose CLI has the hooks, and what it
        // was started with; BROWSER sends the links it opens to this tab.
        Object.assign(sessionEnv, derivedLaunch.env);
        let shell = os.platform() === 'win32' ? 'powershell.exe' : 'bash';
        let shellArgs =
          os.platform() === 'win32' ? ['-Command', shellCommand] : ['-c', shellCommand];
        if (tmuxName) {
          shell = 'tmux';
          // The terminal is filed under its conversation. A fresh CLI started
          // as a fallback (resume declined at the trust prompt, or failed)
          // would stay attached there as if it were that conversation.
          const tmuxCommand = wrapTmuxCommand(shellCommand);
          // Attaching to a terminal that is already running: its CLI keeps
          // what it read when it started, however this server changed since.
          if (claudeConversationId && hasTmuxSession(tmuxName)) {
            const reasons = terminalOutdatedReasons(readTmuxSessionEnvironment(tmuxName) ?? {}, {
              contract: dependencies.getTerminalFingerprint?.() ?? null,
              cli: currentClaudeCliVersion(),
            });
            if (reasons.length > 0) {
              sendTerminalOutdated(ws, reasons);
            }
          }
          if (claudeConversationId) {
            restartable = { tmuxName, conversationId: claudeConversationId, cwd: resolvedProjectPath };
          }
          shellArgs = buildTmuxClientArgs({
            name: tmuxName,
            cwd: resolvedProjectPath,
            command: tmuxCommand,
            env: sessionEnv,
          });
          if (trackedNewSession) {
            trackNewSessionClient(trackedNewSession.projectPath, trackedNewSession.sessionId, 1);
          }
          if (claudeConversationId) {
            const names = conversationTmuxNames.get(claudeConversationId) ?? new Set<string>();
            names.add(tmuxName);
            conversationTmuxNames.set(claudeConversationId, names);
          }
        }
        const termCols = readNumber(data.cols, 80);
        const termRows = readNumber(data.rows, 24);

        startShellProcess({
          shell,
          args: shellArgs,
          cwd: resolvedProjectPath,
          cols: termCols,
          rows: termRows,
          sessionEnv,
          entry: {
            projectPath,
            sessionId,
            // tmux clients come and go; the tmux session itself is checked instead.
            derivedToolsSessionId: claudeFlags && !tmuxName ? claudeConversationId : null,
          },
        });

        if (tmuxName) {
          // tmux repaints the whole screen on attach; a banner would only flash.
          return;
        }

        let welcomeMsg = `\x1b[36mStarting terminal in: ${projectPath}\x1b[0m\r\n`;
        if (!isPlainShell) {
          const providerName =
            provider === 'cursor'
              ? 'Cursor'
              : provider === 'codex'
                ? 'Codex'
                : provider === 'gemini'
                  ? 'Gemini'
                  : provider === 'opencode'
                    ? 'OpenCode'
                  : 'Claude';
          welcomeMsg = hasSession
            ? `\x1b[36mResuming ${providerName} session ${sessionId} in: ${projectPath}\x1b[0m\r\n`
            : `\x1b[36mStarting new ${providerName} session in: ${projectPath}\x1b[0m\r\n`;
        }

        ws.send(
          JSON.stringify({
            type: 'output',
            data: welcomeMsg,
          })
        );
        return;
      }

      if (data.type === 'input') {
        if (shellProcess) {
          const input = readString(data.data);
          if (tmuxName) {
            leaveCopyModeBeforeTyping(tmuxName, input);
            // Mouse moves and focus changes are not typing.
            if (!isMouseReport(input) && input !== '\x1b[I' && input !== '\x1b[O') {
              lastTypedAt.set(tmuxName, Date.now());
            }
          }
          shellProcess.write(input);
        }
        return;
      }

      if (data.type === 'resize') {
        if (terminalTabNumber !== null && !isUsableTabSize(readNumber(data.cols, 80), readNumber(data.rows, 24))) {
          return; // a hidden tab: keep the shared window at its real size
        }
        if (shellProcess) {
          shellProcess.resize(readNumber(data.cols, 80), readNumber(data.rows, 24));
          if (tmuxName) {
            resizeTmuxWindow(tmuxName, readNumber(data.cols, 80), readNumber(data.rows, 24));
          }
        }
        return;
      }

      if (data.type === 'restart-terminal') {
        if (!restartable) {
          return;
        }
        const { tmuxName: name, conversationId, cwd } = restartable;
        // Resume the conversation when it has a history; a terminal that has
        // not run a turn yet starts it again under the same id.
        const hasHistory = Boolean(sessionsDb.getSessionById(conversationId));
        const { flags, env } = derivedToolsLaunch(dependencies, conversationId, userId);
        const command = wrapTmuxCommand(buildShellCommand(
          { provider: 'claude', hasSession: hasHistory, sessionId: conversationId },
          dependencies,
          hasHistory ? null : conversationId,
          flags
        ));
        if (respawnTerminal(name, cwd, command, env)) {
          console.log(`[INFO] Shell tmux: restarted the CLI of ${name} on request`);
          for (const socket of conversationSockets.get(conversationId) ?? [ws]) {
            sendTerminalOutdated(socket, []);
          }
        }
        return;
      }

      if (data.type === 'scroll-bottom') {
        if (tmuxName) {
          cancelTmuxCopyMode(tmuxName);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[ERROR] Shell WebSocket error:', message);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'output',
            data: `\r\n\x1b[31mError: ${message}\x1b[0m\r\n`,
          })
        );
      }
    }
  });

  ws.on('close', () => {
    watchConversation(null);
    if (!ptySessionKey) {
      return;
    }

    const session = ptySessionsMap.get(ptySessionKey);
    if (!session) {
      return;
    }

    session.ws = null;

    if (tmuxName) {
      // Only the tmux client goes away; the CLI keeps running in its session.
      if (trackedNewSession) {
        trackNewSessionClient(trackedNewSession.projectPath, trackedNewSession.sessionId, -1);
      }
      ptySessionsMap.delete(ptySessionKey);
      session.pty.kill();
      return;
    }

    session.timeoutId = setTimeout(() => {
      session.pty.kill();
      ptySessionsMap.delete(ptySessionKey as string);
    }, PTY_SESSION_TIMEOUT);
  });

  ws.on('error', (error) => {
    console.error('[ERROR] Shell WebSocket error:', error);
  });
}
