import type { MutableRefObject, RefObject } from 'react';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

import type { Project, ProjectSession } from '../../../types/app';

export type AuthCopyStatus = 'idle' | 'copied' | 'failed';

/** A plain bash tab of the terminal panel beside the chat (tmux, per conversation). */
export type TerminalTabRef = {
  sessionId: string;
  tab: number;
  /** True only for a tab just added here ("+" or ▶): the server may create it. */
  create?: boolean;
};

export type ShellTerminalTabInitMessage = {
  type: 'init';
  projectPath: string;
  cols: number;
  rows: number;
  terminalTab: { sessionId: string; tab: number; create: boolean };
};

export type ShellInitMessage = {
  type: 'init';
  projectPath: string;
  sessionId: string | null;
  hasSession: boolean;
  provider: string;
  cols: number;
  rows: number;
  initialCommand: string | null | undefined;
  isPlainShell: boolean;
  /** What the Chat tab uses for this conversation (derived sessions inherit it). */
  chatRunOptions?: { permissionMode?: string; toolsSettings?: Record<string, unknown> };
};

export type ShellResizeMessage = {
  type: 'resize';
  cols: number;
  rows: number;
};

export type ShellInputMessage = {
  type: 'input';
  data: string;
};

// Asks the server to leave tmux history scrolling and show the live screen.
export type ShellScrollBottomMessage = {
  type: 'scroll-bottom';
};

// Restarts the CLI of this tab's tmux terminal on the same conversation.
export type ShellRestartTerminalMessage = {
  type: 'restart-terminal';
};

export type ShellOutgoingMessage =
  | ShellRestartTerminalMessage
  | ShellInitMessage
  | ShellTerminalTabInitMessage
  | ShellResizeMessage
  | ShellInputMessage
  | ShellScrollBottomMessage;

export type ShellIncomingMessage =
  | { type: 'output'; data: string }
  | { type: 'auth_url'; url?: string }
  | { type: 'url_open'; url?: string }
  | { type: 'derived-reports'; sessionId?: string; pending?: number }
  | { type: 'terminal-outdated'; reasons?: unknown[] }
  | { type: 'open-link'; url?: string }
  | { type: string; [key: string]: unknown };

export type UseShellRuntimeOptions = {
  selectedProject: Project | null | undefined;
  selectedSession: ProjectSession | null | undefined;
  initialCommand: string | null | undefined;
  isPlainShell: boolean;
  /** Set: connect to this terminal-panel tab instead of the conversation's CLI. */
  terminalTab?: TerminalTabRef | null;
  /** Receives `{type:'error'}` messages of a terminal-panel tab. */
  onServerErrorRef?: MutableRefObject<((message: string) => void) | null>;
  /** The tab's process ended (`terminal-tab-exited` or close code 4001). */
  onTabExitedRef?: MutableRefObject<(() => void) | null>;
  /** A terminal-panel tab's socket closed (for any reason). */
  onTabSocketClosedRef?: MutableRefObject<(() => void) | null>;
  minimal: boolean;
  autoConnect: boolean;
  /** False while the terminal's tab is hidden (no fitting, no resize). */
  isActive?: boolean;
  isRestarting: boolean;
  onProcessComplete?: ((exitCode: number) => void) | null;
  onOutputRef?: MutableRefObject<(() => void) | null>;
  /** Rewrites keyboard input before it is sent (on-screen CTRL / ALT). */
  inputTransformRef?: MutableRefObject<((data: string) => string) | null>;
  /** Receives images pasted or dropped onto the terminal. */
  onImageFilesRef?: MutableRefObject<((files: File[]) => void) | null>;
};

export type ShellSharedRefs = {
  wsRef: MutableRefObject<WebSocket | null>;
  terminalRef: MutableRefObject<Terminal | null>;
  fitAddonRef: MutableRefObject<FitAddon | null>;
  authUrlRef: MutableRefObject<string>;
  selectedProjectRef: MutableRefObject<Project | null | undefined>;
  selectedSessionRef: MutableRefObject<ProjectSession | null | undefined>;
  initialCommandRef: MutableRefObject<string | null | undefined>;
  isPlainShellRef: MutableRefObject<boolean>;
  onProcessCompleteRef: MutableRefObject<((exitCode: number) => void) | null | undefined>;
};

export type UseShellRuntimeResult = {
  terminalContainerRef: RefObject<HTMLDivElement>;
  terminalRef: MutableRefObject<Terminal | null>;
  wsRef: MutableRefObject<WebSocket | null>;
  isConnected: boolean;
  isInitialized: boolean;
  isConnecting: boolean;
  /** Reports from derived sessions waiting for this conversation's next turn. */
  pendingDerivedReports: number;
  terminalOutdatedReasons: string[];
  restartTerminal: () => void;
  blockedLink: string;
  dismissBlockedLink: () => void;
  authUrl: string;
  authUrlVersion: number;
  connectToShell: () => void;
  disconnectFromShell: () => void;
  openAuthUrlInBrowser: (url?: string) => boolean;
  copyAuthUrlToClipboard: (url?: string) => Promise<boolean>;
};
