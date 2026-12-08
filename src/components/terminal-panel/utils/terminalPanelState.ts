/**
 * Panel preferences (open/closed, width) are a per-browser convenience kept in
 * localStorage. Every access is guarded: storage can be missing or blocked.
 */
export const PANEL_PREFS_KEY = 'terminal-panel-prefs';
export const PANEL_MIN_WIDTH = 320;
export const PANEL_MAX_WIDTH = 1400;
export const PANEL_DEFAULT_WIDTH = 560;
export const MAX_TERMINAL_TAB = 99;

export type TerminalPanelPrefs = { open: boolean; width: number };

export const clampPanelWidth = (width: number): number =>
  Math.round(Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, width)));

const storage = (): Storage | null => {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
};

export const readPanelPrefs = (): TerminalPanelPrefs => {
  const defaults: TerminalPanelPrefs = { open: false, width: PANEL_DEFAULT_WIDTH };
  try {
    const raw = storage()?.getItem(PANEL_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<TerminalPanelPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      open: parsed.open === true,
      width: typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? clampPanelWidth(parsed.width)
        : PANEL_DEFAULT_WIDTH,
    };
  } catch {
    return defaults;
  }
};

export const writePanelPrefs = (prefs: TerminalPanelPrefs): void => {
  try {
    storage()?.setItem(
      PANEL_PREFS_KEY,
      JSON.stringify({ open: prefs.open, width: clampPanelWidth(prefs.width) }),
    );
  } catch {
    // Storage full or blocked: the panel still works, it just forgets.
  }
};

/**
 * Which conversations had the panel open, so each one comes back the way it
 * was left. Newest last; only the most recent ones are kept.
 */
export const OPEN_SESSIONS_KEY = 'terminal-panel-open-sessions';
export const MAX_REMEMBERED_SESSIONS = 200;

const readOpenSessions = (): string[] => {
  try {
    const parsed = JSON.parse(storage()?.getItem(OPEN_SESSIONS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

export const isPanelOpenFor = (sessionId: string | null): boolean =>
  Boolean(sessionId) && readOpenSessions().includes(sessionId as string);

export const rememberPanelOpen = (sessionId: string | null, open: boolean): void => {
  if (!sessionId) return;
  const others = readOpenSessions().filter((id) => id !== sessionId);
  const next = open ? [...others, sessionId].slice(-MAX_REMEMBERED_SESSIONS) : others;
  try {
    storage()?.setItem(OPEN_SESSIONS_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the panel still works, it just forgets.
  }
};

/** Tabs known to the server plus tabs opened here that tmux has not listed yet. */
export const mergeTabs = (serverTabs: number[], localTabs: number[]): number[] =>
  Array.from(new Set([...serverTabs, ...localTabs])).sort((a, b) => a - b);

/** Smallest tab number from 1 that is not in use. */
export const nextFreeTab = (tabs: number[]): number => {
  const used = new Set(tabs);
  let candidate = 1;
  while (used.has(candidate)) candidate += 1;
  return candidate;
};

/**
 * On a phone the panel covers the chat, so a remembered "open" would open
 * every conversation on the terminal: phones always start with it closed.
 */
export const initialPanelOpen = (prefs: TerminalPanelPrefs, isMobile: boolean): boolean =>
  !isMobile && prefs.open;

/**
 * Tabs added here ("+" or ▶) whose tmux session the server has not listed
 * yet. Only these connect with `create: true`; once listed, the server's list
 * owns them, so a tab closed on another device disappears at the next refresh.
 */
export const confirmFreshTabs = (freshTabs: number[], listed: number[]): number[] =>
  freshTabs.filter((tab) => !listed.includes(tab));

/** The tab to show after `removed` goes: the active one if it stays, else its neighbour. */
export const tabAfterRemoval = (tabs: number[], removed: number, active: number | null): number | null => {
  if (active !== removed) return active;
  const index = tabs.indexOf(removed);
  const remaining = tabs.filter((tab) => tab !== removed);
  if (remaining.length === 0) return null;
  return remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
};

/** Keeps only the selections of tabs that still exist (same object when nothing goes). */
export const pruneSelections = (
  selections: Record<number, string>,
  tabs: number[],
): Record<number, string> => {
  const kept = Object.entries(selections).filter(([tab]) => tabs.includes(Number(tab)));
  if (kept.length === Object.keys(selections).length) return selections;
  return Object.fromEntries(kept) as Record<number, string>;
};

/** How long ▶ waits for a new tab's tmux session to appear. */
export const INSERT_TIMEOUT_MS = 5000;

/**
 * Only 404 (the tab's tmux session does not exist yet) is worth waiting for.
 * 409 means a program is running in the tab: its message goes to the user.
 */
export const shouldRetryInsert = (status: number | undefined, elapsedMs: number): boolean =>
  status === 404 && elapsedMs < INSERT_TIMEOUT_MS;
