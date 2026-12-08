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
